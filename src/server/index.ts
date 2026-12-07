import { cdpStatus, startCdp } from './cdp';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { ServerResponse } from 'node:http';
import { createJob } from './jobs';
import { runTool } from './tools';
import { runQueue } from '../engine/queue';

function validTarget(raw: unknown, queue: boolean) {
  if (typeof raw !== 'string' || raw.length > 8192) return false;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return false;
    if (url.hostname === '127.0.0.1' && url.origin === process.env.QUEUE_FIXTURE_ORIGIN) return true;
    return (
      url.protocol === 'https:' &&
      !url.port &&
      (queue
        ? url.hostname === 'wait.thaiticketmajor.com'
        : /^(?:[a-z0-9-]+\.)*thaiticketmajor\.com$/.test(url.hostname))
    );
  } catch {
    return false;
  }
}

export function buildServer(run = runQueue) {
  const app = Fastify({ bodyLimit: 16384, forceCloseConnections: true });
  const cdp = process.env.CDP_URL || 'http://127.0.0.1:9222';
  const jobs = new Map<string, ReturnType<typeof createJob>>();
  const clients = new Set<ServerResponse>();
  function send(event: string, data: unknown) {
    const frame = 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
    for (const client of clients) {
      if (client.writableLength > 1024 * 1024) client.destroy();
      else client.write(frame);
    }
  }
  const delay = monitorEventLoopDelay({ resolution: 20 });
  delay.enable();
  let cpu = process.cpuUsage(),
    at = performance.now(),
    cpuPercent = 0,
    lagMs = 0;
  const sample = setInterval(() => {
    const now = performance.now(),
      current = process.cpuUsage();
    cpuPercent = Math.round((current.user + current.system - cpu.user - cpu.system) / (now - at) / 10);
    cpu = current;
    at = now;
    lagMs = Math.max(0, Math.round(delay.percentile(95) / 1e6) - 20);
    delay.reset();
  }, 1000).unref();
  const heartbeat = setInterval(() => {
    for (const c of clients) c.write(': ping\n\n');
  }, 15000).unref();
  app.addHook('preClose', async () => {
    clearInterval(sample);
    clearInterval(heartbeat);
    delay.disable();
    for (const c of clients) c.end();
    await Promise.all([...jobs.values()].map((j) => j.action('close')));
  });
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (
      !['127.0.0.1', 'localhost'].includes(req.hostname) ||
      (origin && origin !== 'http://' + req.headers.host) ||
      req.headers['sec-fetch-site'] === 'cross-site'
    )
      return reply.code(403).send({ error: 'Local requests only' });
  });
  app.get('/api/cdp', () => cdpStatus(cdp));
  app.post('/api/cdp/start', () => startCdp(cdp));
  app.get('/api/config', async () => ({ queueUrl: process.env.QUEUE_URL || '' }));
  app.get('/api/metrics', async () => ({
    rssMB: Math.round(process.memoryUsage().rss / 1048576),
    cpuPercent,
    lagMs,
  }));
  app.get('/api/jobs', async () => [...jobs.values()].map((j) => j.state));
  app.get<{ Params: { id: string } }>(
    '/api/jobs/:id',
    async (req, reply) => jobs.get(req.params.id)?.state ?? reply.code(404).send({ error: 'Job not found' }),
  );
  app.post('/api/jobs', async (req, reply) => {
    const input = req.body as { url?: string; tabs?: number } | undefined;
    const url = input?.url || process.env.QUEUE_URL || '';
    const tabs = input?.tabs ?? 3;
    if (!validTarget(url, true) || !Number.isInteger(tabs) || tabs < 1 || tabs > 20)
      return reply.code(400).send({ error: 'กรุณาใช้ URL ห้องรอของ ThaiTicketMajor และเลือก 1–20 แท็บ' });
    const live = [...jobs.values()].filter((j) => j.state.status !== 'closed');
    if (live.reduce((n, j) => n + j.state.tabs, 0) + tabs > 20)
      return reply.code(409).send({ error: 'กรุณาปิดแท็บงานเดิมก่อน รวมได้สูงสุด 20 แท็บ' });
    if (jobs.size >= 50)
      for (const [id, j] of jobs)
        if (j.state.status === 'closed') {
          jobs.delete(id);
          break;
        }
    const job = createJob(url, tabs, cdp, send, run);
    jobs.set(job.state.id, job);
    send('job', job.state);
    return reply.code(201).send(job.state);
  });
  app.post<{ Params: { id: string; command: string } }>('/api/jobs/:id/:command', async (req, reply) => {
    const job = jobs.get(req.params.id);
    if (!job) return reply.code(404).send({ error: 'Job not found' });
    try {
      return await job.action(req.params.command);
    } catch (e) {
      return reply.code(409).send({ error: String(e) });
    }
  });
  app.get('/api/events', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    clients.add(res);
    res.on('close', () => clients.delete(res));
    res.write(': connected\n\n');
    for (const job of jobs.values()) res.write('event: job\ndata: ' + JSON.stringify(job.state) + '\n\n');
  });
  for (const path of ['/book', '/check-avail'])
    app.get(path, (req, reply) => {
      const url = new URL(req.url, 'http://localhost');
      if (!validTarget(url.searchParams.get('url'), false))
        return reply.code(400).send({ error: 'Invalid ThaiTicketMajor URL' });
      reply.hijack();
      runTool(url, reply.raw, cdp);
    });
  app.register(fastifyStatic, { root: join(process.cwd(), 'dist/client') });
  return app;
}
