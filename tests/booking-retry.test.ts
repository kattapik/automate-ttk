import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { expect, test } from 'vitest';

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const executablePath = [chromium.executablePath(), edge].find(existsSync);

type Scenario = 'payment' | 'pre-submit-home' | 'ambiguous-home' | 'invalid-count' | 'seat-lost' | 'stalled';

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP port');
  return address.port;
}

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

function fixture(scenario: Scenario, invalidZone = false) {
  const state = { zonesRequests: [] as string[], homeVisits: 0, bookClicks: 0, submissions: 0 };
  let firstHomeRedirect = scenario === 'pre-submit-home';
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    const html = (body: string) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`);
    };
    if (url.pathname === '/zones.php') {
      if (scenario === 'stalled' && !state.homeVisits++) {
        return;
      }
      if (firstHomeRedirect) {
        firstHomeRedirect = false;
        response.writeHead(302, { location: '/home.php?before-submit=1' });
        return response.end();
      }
      return html(`<form name="frm"><input name="k" value="fixture-session"></form>
        <select id="rdId"><option value="R1" selected>Round 1</option></select>
        <map><area href="/zones.php#A" shape="rect"><area href="/zones.php#B" shape="rect"></map>`);
    }
    if (url.pathname === '/home.php') {
      state.homeVisits++;
      return html('<main>Home page after transient redirect</main>');
    }
    if (url.pathname === '/fixed.php') {
      const zone = url.searchParams.get('zone') || '';
      // The engine probes these URLs with fetch before navigating to the chosen zone.
      if (request.headers['sec-fetch-dest'] !== 'document') {
        state.zonesRequests.push(zone);
        if (zone !== (invalidZone ? 'A' : 'B')) {
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          return response.end('<html><body>No seats</body></html>');
        }
        return response.end('<html><body><span class="seatuncheck" id="seat-1">Seat 1</span></body></html>');
      }
      if (scenario === 'seat-lost' && state.zonesRequests.length === 1) return html('<p>ที่นั่งถูกจองแล้ว</p>');
      if (scenario === 'invalid-count' && state.zonesRequests.length === 1)
        return html(
          `<table><tr><td onclick="this.append(Object.assign(document.createElement('input'),{name:'chkSeats[]',value:'seat-1'}))"><span id="seat-1" class="seatuncheck">1</span></td></tr></table><button id="booknow" onclick="alert('ข้อมูลไม่ถูกต้อง กรุณาเลือกจำนวนบัตรใหม่อีกครั้ง - Incorrect data. Please select number of seat(s).')">Book</button>`,
        );
      return html(`<table><tr><td title="A1"  onclick="if(!this.querySelector('input')){const input=document.createElement('input');input.type='hidden';input.name='chkSeats[]';input.value='seat-1';this.append(input)}"><span class="seatuncheck" id="seat-1">Seat 1</span></td></tr></table>
        <button id="booknow" onclick="window.location.href='/pre-submit?zone=${encodeURIComponent(zone)}'">Book</button>`);
    }
    if (url.pathname === '/pre-submit') {
      state.bookClicks++;
      response.writeHead(302, {
        location: `/submit?zone=${encodeURIComponent(url.searchParams.get('zone') || '')}`,
      });
      return response.end();
    }
    if (url.pathname === '/submit') {
      state.submissions++;
      if (scenario === 'ambiguous-home' && state.submissions === 1) {
        response.writeHead(302, { location: '/home.php?ambiguous=1' });
        return response.end();
      }
      response.writeHead(302, {
        location: '/paymentall.php?zone=' + encodeURIComponent(url.searchParams.get('zone') || ''),
      });
      return response.end();
    }
    if (url.pathname === '/paymentall.php') return html('<form id="payment"><h1>ชำระเงิน</h1></form>');
    return html('fixture page');
  });
  return { server, state };
}

async function runBooking(scenario: Scenario, zones = 'B', timeoutMs = 22000, watch = true) {
  if (!executablePath) throw new Error('No Playwright Chromium or Microsoft Edge executable found');
  const { server, state } = fixture(scenario);
  const port = await listen(server);
  const cdpPort = await freePort();
  const profile = mkdtempSync(join(tmpdir(), 'booking-cli-test-'));
  let browser: ChildProcess | undefined;
  let cli: ChildProcess | undefined;
  let attached: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
  try {
    browser = spawn(
      executablePath,
      [
        '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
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
            (r) => r.ok,
            () => false,
          ),
        { timeout: 5000 },
      )
      .toBe(true);
    attached = await chromium.connectOverCDP(cdp);
    cli = spawn(
      process.execPath,
      [
        join(process.cwd(), 'auto_book.js'),
        `http://127.0.0.1:${port}/zones.php`,
        ...(zones ? [zones] : []),
        ...(watch ? ['--watch'] : []),
      ],
      {
        cwd: process.cwd(),
        env: { ...process.env, CDP_URL: cdp, RETRY_MS: '60' },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';
    cli.stdout?.on('data', (chunk) => (output += chunk.toString()));
    cli.stderr?.on('data', (chunk) => (output += chunk.toString()));
    const result = await Promise.race([
      once(cli, 'exit').then(([code, signal]) => ({
        code: code as number | null,
        signal: signal as string | null,
        output,
      })),
      new Promise<{ code: null; signal: string; output: string }>((resolve) =>
        setTimeout(() => {
          cli?.kill();
          resolve({ code: null, signal: 'timeout', output });
        }, timeoutMs),
      ),
    ]);
    const paymentPage = attached
      .contexts()
      .flatMap((context) => context.pages())
      .find((page) => page.url().includes('/paymentall.php'));
    const paymentForm = paymentPage
      ? await paymentPage
          .locator('#payment')
          .isVisible()
          .then(
            async (visible) =>
              visible && (await paymentPage.locator('#payment').innerText()).includes('ชำระเงิน'),
          )
      : false;
    return { ...result, state, paymentForm };
  } finally {
    await attached?.close().catch(() => {});
    if (cli && cli.exitCode === null) {
      const exited = once(cli, 'exit');
      cli.kill();
      await exited;
    }
    if (browser && browser.exitCode === null) {
      const exited = once(browser, 'exit');
      browser.kill();
      await exited;
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    server.close();
  }
}

for (const scenario of [
  'pre-submit-home',
  'seat-lost',
  'invalid-count',
  'ambiguous-home',
  'stalled',
] as const) {
  test.skipIf(!executablePath)(
    'recovers from ' + scenario + ' with Retry enabled',
    async () => {
      const result = await runBooking(scenario);
      expect(result.code, result.output).toBe(0);
      expect(result.paymentForm).toBe(true);
      expect(result.output).toContain('Retry:');
      expect(result.state.submissions).toBe(scenario === 'ambiguous-home' ? 2 : 1);
    },
    30000,
  );
}
test.skipIf(!executablePath)(
  'stops on a rejected seat count with Retry disabled',
  async () => {
    const result = await runBooking('invalid-count', 'B', 12000, false);
    expect(result.code, result.output).toBe(1);
    expect(result.state.zonesRequests).toHaveLength(1);
    expect(result.state.submissions).toBe(0);
  },
  20000,
);
