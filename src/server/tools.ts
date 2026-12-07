import { spawn, ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { chromium } from 'playwright';
import type { ServerResponse } from 'node:http';
const SCRIPT = join(process.cwd(), 'auto_book.js');
let runningJob: Set<ChildProcess> | null = null;
export function runTool(url: URL, res: ServerResponse, QUEUE_CDP: string) {
  if (url.pathname === '/book') {
    const targetUrl = url.searchParams.get('url');
    const zones = url.searchParams.get('zones') || '';
    const ticketName = url.searchParams.get('name') || '';
    const watch = url.searchParams.get('watch') === '1';
    const except = url.searchParams.get('except') || '';
    if (!targetUrl) {
      res.writeHead(400);
      res.end('Missing url param');
      return;
    }

    const tabs = Number(url.searchParams.get('tabs') ?? 1);
    if (!Number.isInteger(tabs) || tabs < 1 || tabs > 10) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('event: error\ndata: {"message":"เลือกได้ 1–10 แท็บ"}\n\n');
      return;
    }

    if (runningJob) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('event: error\ndata: {"message":"มีงานอื่นกำลังทำงานอยู่ โหลดหน้าใหม่ก่อน"}\n\n');
      res.end();
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.flushHeaders();

    const args = [SCRIPT, targetUrl];
    if (zones) args.push(zones);
    if (ticketName) args.push('--name', ticketName);
    if (watch) args.push('--watch');
    if (except) args.push('--except', except);
        const children = new Set<ChildProcess>();
    runningJob = children;
    let nextTab = 1;
    let groupCode = 0;
    let cancelled = false;
    const send = (text: unknown, type?: string) => {
      if (res.destroyed || res.writableEnded) return;
      if (type) res.write(`event: ${type}\n`);
      res.write(`data: ${JSON.stringify(text)}\n\n`);
    };

    function launchNext() {
      if (cancelled || nextTab > tabs) return;
      const tab = nextTab++;
      const prefix = tabs > 1 ? `[แท็บ ${tab}/${tabs}] ` : '';
      const child = spawn(process.execPath, args, { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
      children.add(child);
      // Each worker listens for the next page on the same CDP browser.
      // Let it acquire its own page before starting the next worker.
      let pageAcquired = false;
      const advance = () => {
        if (pageAcquired) return;
        pageAcquired = true;
        launchNext();
      };
      const buffer = (stream: NodeJS.ReadableStream, stderr = false) => {
        let leftover = '';
        stream.setEncoding('utf8');
        function line(text: string) {
          if (!text.trim()) return;
          send(prefix + (stderr ? '✗ ' : '') + text.trim());
          if (!stderr && text.trim() === '→ Opening...') advance();
        }
        stream.on('data', chunk => {
          const lines = (leftover + chunk).split('\n');
          leftover = lines.pop() ?? '';
          lines.forEach(line);
        });
        stream.on('end', () => line(leftover));
      };
      buffer(child.stdout);
      buffer(child.stderr, true);
      child.on('error', error => send(prefix + error.message));
      child.on('close', code => {
        children.delete(child);
        if (code !== 0) groupCode = code ?? 1;
        advance();
        if (children.size === 0) {
          runningJob = null;
          send({code: groupCode}, 'done');
          if (!res.destroyed) res.end();
        }
      });
    }

    res.on('close', () => {
      cancelled = true;
      for (const child of children) child.kill('SIGTERM');
    });
    launchNext();
return;
  }

  if (url.pathname === '/check-avail') {
    const zonesUrl = url.searchParams.get('url') || '';
    if (!zonesUrl) {
      res.writeHead(400);
      res.end('Missing url');
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.flushHeaders();

    const send = (data: unknown, event: string) => {
      if (res.destroyed || res.writableEnded) return;
      if (event) res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };
    const ts = () => new Date().toLocaleTimeString('th-TH', { hour12: false });

    (async () => {
      let ctx: import('playwright').BrowserContext | null = null;
      let connection: import('playwright').Browser | undefined;
      res.on('close', () => void ctx?.close().catch(() => {}));
      try {
        send({ msg: `Connecting CDP...`, ts: ts() }, 'log');
        const browser = (connection = await chromium.connectOverCDP(QUEUE_CDP));
        ctx = await browser.newContext();
        if (res.destroyed) return;
        const page = await ctx.newPage();
        send({ msg: `Opening zones page...`, ts: ts() }, 'log');

        await page.goto(zonesUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
        await new Promise((r) => setTimeout(r, 2000));

        const roundOpts = await page.evaluate(() => {
          const sel = document.querySelector<HTMLSelectElement>('#rdId');
          if (!sel) return [];
          return [...sel.options]
            .map((o) => ({ value: o.value, label: o.text.trim() }))
            .filter((o) => o.value);
        });
        send({ msg: `Found ${roundOpts.length} rounds`, ts: ts() }, 'log');

        const allResults = [];
        for (const rd of roundOpts) {
          await page.selectOption('#rdId', rd.value);
          await new Promise((r) => setTimeout(r, 2000));
          await page.click('#popup-avail', { timeout: 5000 }).catch(() => {});
          await new Promise((r) => setTimeout(r, 800));

          const zones = await page.evaluate(() => {
            const rows = [...document.querySelectorAll('#popup-event-zone table tr')];
            return rows
              .slice(1)
              .map((tr) => {
                const tds = tr.querySelectorAll('td');
                if (tds.length < 2) return null;
                return { zone: tds[0].innerText?.trim(), seats: parseInt(tds[1].innerText) || 0 };
              })
              .filter((z) => z !== null);
          });

          const avail = zones.filter((z) => z.seats > 0);
          const total = avail.reduce((s, z) => s + z.seats, 0);
          allResults.push({ round: rd.label, value: rd.value, zones, avail, total });
          send(
            {
              round: rd.label,
              value: rd.value,
              avail: avail.slice(0, 40),
              total,
              msg: `${rd.label}: ${avail.length} zones with seats, ${total} seats total`,
            },
            'round',
          );
        }

        send({ results: allResults, ts: ts() }, 'done');
      } catch (e) {
        send({ msg: `Error: ${String(e).split('\n')[0]}`, ts: ts() }, 'log');
      } finally {
        await ctx?.close().catch(() => {});
        await connection?.close().catch(() => {});
        if (!res.writableEnded) res.end();
      }
    })();
    return;
  }
}
