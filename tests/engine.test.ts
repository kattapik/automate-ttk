import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext } from 'playwright';
import { expect, test } from 'vitest';
import { runQueue } from '../src/engine/queue';

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const executablePath = [chromium.executablePath(), edge].find(existsSync);

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP port');
  return address.port;
}

test.skipIf(!executablePath)(
  'observes manual challenges and preserves pages when stopped',
  async () => {
    let releaseSlowPage: (() => void) | undefined;
    const fixture = createServer((_request, response) => {
      if (_request.url === '/queue' && !releaseSlowPage) {
        releaseSlowPage = () =>
          response.end('<body class="queue"><span id="MainPart_lbQueueNumber">43</span></body>');
        return;
      }
      response.setHeader('content-type', 'text/html');
      response.end('<body class="queue"><span id="MainPart_lbQueueNumber">42</span></body>');
    });
    const reserved = createServer();
    const fixturePort = await listen(fixture);
    const cdpPort = await listen(reserved);
    await new Promise<void>((resolve) => reserved.close(() => resolve()));
    const contexts = new Set<BrowserContext>();
    const stop = new AbortController();
    const events: Array<{ type: string; data: Record<string, unknown> }> = [];
    const resumeCallbacks = new Set<() => void>();
    let paused = false;
    const profile = mkdtempSync(join(tmpdir(), 'queue-engine-test-'));
    let browser: ChildProcess | undefined;
    let run: Promise<void> | undefined;
    try {
      if (!executablePath) throw new Error('Expected a browser executable');
      browser = spawn(
        executablePath,
        [
          '--headless=new',
          '--no-first-run',
          `--user-data-dir=${profile}`,
          `--remote-debugging-port=${cdpPort}`,
          '--remote-debugging-address=127.0.0.1',
          'about:blank',
        ],
        { windowsHide: true, stdio: 'ignore' },
      );
      const cdp = `http://127.0.0.1:${cdpPort}`;
      await expect
        .poll(
          async () =>
            fetch(`${cdp}/json/version`).then(
              (response) => response.ok,
              () => false,
            ),
          { timeout: 5000 },
        )
        .toBe(true);
      run = runQueue(
        {
          url: `http://127.0.0.1:${fixturePort}/queue`,
          cdp,
          tabs: 2,
          isPaused: () => paused,
          onResume: (callback) => {
            resumeCallbacks.add(callback);
            return () => {
              resumeCallbacks.delete(callback);
            };
          },
        },
        stop.signal,
        (type, data) => events.push({ type, data }),
        contexts,
      );
      void run.catch(() => {});
      await expect
        .poll(() => events.some((event) => event.data.queueNum === '42'), { timeout: 8000 })
        .toBe(true);
      expect(events.some((event) => event.data.queueNum === '43')).toBe(false);
      releaseSlowPage?.();
      await Promise.race([
        run.then(() => {
          throw new Error('Queue stopped before producing two rows');
        }),
        expect
          .poll(() => events.filter((event) => event.data.status === 'queued').length, { timeout: 8000 })
          .toBe(2),
      ]);
      const page = [...contexts][0]?.pages()[0];
      if (!page) throw new Error('Expected a browser page');
      paused = true;
      await page.evaluate(() => {
        const challenge = document.createElement('button');
        challenge.id = 'buttonChallenge';
        challenge.textContent = 'Verify manually';
        challenge.onclick = () => {
          document.title = 'Clicked';
        };
        document.body.append(challenge);
      });
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(events.some((event) => event.type === 'alert')).toBe(false);
      paused = false;
      for (const callback of resumeCallbacks) callback();
      await expect
        .poll(() =>
          events.some(
            (event) => event.type === 'alert' && String(event.data.msg).includes('ต้องยืนยันด้วยตัวเอง'),
          ),
        )
        .toBe(true);
      expect(await page.title()).toBe('');
      stop.abort();
      await run;
      expect(resumeCallbacks.size).toBe(0);
      expect(contexts.size).toBe(2);
      expect(page.isClosed()).toBe(false);
      await Promise.all([...contexts].map((context) => context.close()));
      expect(contexts.size).toBe(0);
      expect(page.isClosed()).toBe(true);
    } finally {
      stop.abort();
      await run?.catch(() => {});
      if (browser && browser.exitCode === null) {
        const exited = once(browser, 'exit');
        browser.kill();
        await exited;
      }
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
      fixture.close();
    }
  },
  20_000,
);
