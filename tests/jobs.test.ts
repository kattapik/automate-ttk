import { describe, it, expect, vi } from 'vitest';
import { buildServer } from '../src/server';
import { createJob } from '../src/server/jobs';
import type { runQueue } from '../src/engine/queue';

const url = 'https://wait.thaiticketmajor.com/view?test=1';
describe('queue jobs', () => {
  it('keeps a single worker and its context across two viewers and reconnects', async () => {
    const close = vi.fn(async () => {});
    const run = vi.fn<typeof runQueue>(async (opts, signal, emit, contexts) => {
      contexts.add({ close } as any);
      emit('tab', { id: 1, status: 'queued', ahead: '7' });
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
    });
    const server = buildServer(run);
    const base = await server.listen({ host: '127.0.0.1', port: 0 });
    const streams: ReadableStreamDefaultReader<Uint8Array>[] = [];
    try {
      const result = await server.inject({ method: 'POST', url: '/api/jobs', payload: { url, tabs: 1 } });
      expect(result.statusCode).toBe(201);
      const path = '/api/jobs/' + result.json().id;
      const command = (op: string) => server.inject({ method: 'POST', url: path + '/' + op });
      for (let i = 0; i < 3; i++) {
        const reader = (await fetch(base + '/api/events')).body!.getReader();
        streams.push(reader);
        const chunk = await reader.read();
        expect(new TextDecoder().decode(chunk.value)).toContain('"ahead":"7"');
        if (i === 1) await streams[0].cancel();
      }
      expect(run).toHaveBeenCalledTimes(1);
      expect((await command('pause')).json().status).toBe('paused');
      expect((await command('resume')).json().status).toBe('running');
      await command('stop');
      await command('stop');
      expect(close).not.toHaveBeenCalled();
      await Promise.all([command('close'), command('close')]);
      expect(close).toHaveBeenCalledTimes(1);
      expect((await command('resume')).statusCode).toBe(409);
    } finally {
      await Promise.all(streams.map((s) => s.cancel()));
      await server.close();
    }
  });
  it('bounds logs and surfaces CDP failures', async () => {
    const job = createJob(
      url,
      1,
      '',
      () => {},
      async (_, signal, emit) => {
        for (let i = 0; i < 600; i++) emit('log', { msg: String(i) });
        throw Error('CDP offline');
      },
    );
    await job.finished;
    expect(job.state.status).toBe('error');
    expect(job.state.logs).toHaveLength(500);
    expect(job.state.logs.at(-1)).toContain('CDP offline');
  });
  it('rejects cross-site commands, invalid destinations and excess tabs', async () => {
    const server = buildServer();
    try {
      for (const payload of [
        { url, tabs: 21 },
        { url, tabs: 0 },
        { url: 'https://wait.thaiticketmajor.com.example.org/' },
      ])
        expect((await server.inject({ method: 'POST', url: '/api/jobs', payload })).statusCode).toBe(400);
      expect(
        (
          await server.inject({
            method: 'POST',
            url: '/api/jobs',
            payload: { url },
            headers: { origin: 'https://example.org' },
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      await server.close();
    }
  });
});

it('keeps one row per tab and 500 logs across two hours of simulated updates', async () => {
  vi.useFakeTimers();
  try {
    const job = createJob(
      url,
      3,
      '',
      () => {},
      async (_, signal, emit) => {
        for (let tick = 0; tick < 2400; tick++) {
          for (let id = 1; id <= 3; id++) emit('tab', { id, status: 'queued', ahead: 2400 - tick });
          emit('log', { msg: String(tick) });
          vi.advanceTimersByTime(3000);
        }
      },
    );
    await job.finished;
    expect(Object.keys(job.state.rows)).toHaveLength(3);
    expect(job.state.rows[1].ahead).toBe(1);
    expect(job.state.logs).toHaveLength(500);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
