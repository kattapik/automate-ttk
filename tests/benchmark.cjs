'use strict';

// Exercise the real server and queue engine against a CPU-active local queue page.
// Usage: node tests/benchmark.cjs [--mode both|api|legacy] [--tabs 1,3,5] [--duration 15]
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync, existsSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const opts = {};
for (let i = 2; i < process.argv.length; i++)
  if (process.argv[i].startsWith('--')) {
    const [key, inline] = process.argv[i].slice(2).split('=');
    opts[key] =
      inline ?? (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : 'true');
  }
const modes = opts.mode === 'both' || !opts.mode ? ['legacy', 'api'] : opts.mode.split(',');
const counts = (opts.tabs || '1,3,5').split(',').map(Number);
const durationMs = Math.max(1000, Number(opts.duration || 15) * 1000);
const fixturePort = Number(opts['fixture-port'] || 3467);
const fixtureOrigin = `http://127.0.0.1:${fixturePort}`;
const LEGACY_BASELINE = '31232b2da2edde40cc6fcd42f8d09349754f5471';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function request(url, method = 'GET', body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      { method, headers: body ? { 'content-type': 'application/json' } : {} },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => resolve({ status: res.statusCode, data }));
      },
    );
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}
async function waitFor(url, predicate = (r) => r.status === 200, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await request(url);
      if (predicate(r)) return r;
    } catch {}
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}
function sse(url) {
  const req = http.get(url);
  return new Promise((resolve, reject) => {
    req.on('response', (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Legacy endpoint returned ${res.statusCode}`));
      }
      resolve(() => {
        res.destroy();
        req.destroy();
      });
    });
    req.on('error', reject);
  });
}
function browserMetrics(browser) {
  return browser
    .newBrowserCDPSession()
    .then(async (cdp) => {
      try {
        const data = await cdp.send('SystemInfo.getProcessInfo');
        return data.processInfo
          .filter((p) => ['browser', 'renderer'].includes(p.type))
          .reduce((n, p) => n + Number(p.cpuTime || 0), 0);
      } finally {
        await cdp.detach();
      }
    })
    .catch(() => null);
}
function processMetrics(pid) {
  if (process.platform === 'win32') {
    const raw = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `(Get-Process -Id ${Number(pid)} | Select-Object CPU,WorkingSet64 | ConvertTo-Json -Compress)`,
      ],
      { encoding: 'utf8' },
    );
    const value = JSON.parse(raw);
    return { cpuSeconds: value.CPU || 0, rssBytes: value.WorkingSet64 || 0 };
  }
  const raw = execFileSync('ps', ['-p', String(pid), '-o', 'time=,rss='], { encoding: 'utf8' })
    .trim()
    .split(/\s+/);
  const [h = 0, m = 0, s = 0] = (raw[0] || '0:0').split(':').map(Number);
  return { cpuSeconds: h * 3600 + m * 60 + s, rssBytes: Number(raw[1] || 0) * 1024 };
}
function edgePath() {
  const candidates = [
    process.env.EDGE_PATH,
    chromium.executablePath(),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  const found = candidates.find(existsSync);
  if (!found) throw new Error('Playwright Chromium and Microsoft Edge were not found');
  return found;
}
async function main() {
  if (
    !counts.length ||
    counts.some((n) => !Number.isInteger(n) || n < 1 || n > 20) ||
    modes.some((m) => !['legacy', 'api'].includes(m))
  )
    throw new Error('Use mode legacy|api|both and tab counts from 1 to 20');
  for (const port of [fixturePort, fixturePort + 1, fixturePort + 2, fixturePort + 3]) {
    await new Promise((resolve, reject) => {
      const probe = require('node:net').createServer();
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', () => probe.close(resolve));
    });
  }
  const fixture = spawn(
    process.execPath,
    [path.join(__dirname, 'fixtures', 'queue-server.cjs'), String(fixturePort)],
    { stdio: 'ignore', windowsHide: true },
  );
  const temp = mkdtempSync(path.join(os.tmpdir(), 'arirang-benchmark-'));
  const browserPort = fixturePort + 1;
  const cdp = `http://127.0.0.1:${browserPort}`;
  let chrome, attached;
  try {
    await waitFor(`${fixtureOrigin}/health`);
    chrome = spawn(
      edgePath(),
      [
        '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu',
        `--remote-debugging-port=${browserPort}`,
        `--user-data-dir=${path.join(temp, 'profile')}`,
      ],
      { stdio: 'ignore', windowsHide: true },
    );
    await waitFor(`${cdp}/json/version`);
    const candidate = await chromium.connectOverCDP(cdp);
    const probe = await candidate.newBrowserCDPSession();
    const processes = await probe.send('SystemInfo.getProcessInfo');
    await probe.detach();
    if (!processes.processInfo.some((p) => p.type === 'browser' && p.id === chrome.pid)) {
      await candidate.close();
      throw Error('CDP endpoint does not belong to the benchmark browser');
    }
    attached = candidate;
    console.log(
      JSON.stringify({
        benchmark: 'real-queue-engine',
        browser: await attached.version(),
        modes,
        counts,
        durationSeconds: durationMs / 1000,
        fixtureOrigin,
      }),
    );
    for (const mode of modes)
      for (const count of counts) {
        const serverPort = fixturePort + 2 + (mode === 'api' ? 1 : 0);
        const serverOrigin = `http://127.0.0.1:${serverPort}`;
        let server;
        let stopSse;
        let jobId;
        let legacyDir;
        try {
          if (mode === 'legacy') {
            legacyDir = path.join(temp, `legacy-${count}`);
            require('node:fs').mkdirSync(legacyDir, { recursive: true });
            for (const file of ['server.js', 'auto_book.js', 'ui.html', 'env.js']) {
              const content = execFileSync('git', ['show', `${LEGACY_BASELINE}:${file}`], {
                encoding: 'utf8',
                cwd: path.join(__dirname, '..'),
              });
              writeFileSync(path.join(legacyDir, file), content);
            }
            const legacyModules = path.join(path.dirname(require.resolve('playwright')), '..');
            server = spawn(process.execPath, [path.join(legacyDir, 'server.js')], {
              cwd: legacyDir,
              env: { ...process.env, PORT: String(serverPort), CDP_URL: cdp, NODE_PATH: legacyModules },
              stdio: 'ignore',
              windowsHide: true,
            });
          } else {
            server = spawn(process.execPath, ['server.js'], {
              cwd: path.join(__dirname, '..'),
              env: {
                ...process.env,
                PORT: String(serverPort),
                CDP_URL: cdp,
                QUEUE_FIXTURE_ORIGIN: fixtureOrigin,
              },
              stdio: 'ignore',
              windowsHide: true,
            });
          }
          if (mode === 'api') await waitFor(`${serverOrigin}/api/metrics`, (r) => r.status === 200, 20000);
          else await waitFor(`${serverOrigin}/`, (r) => r.status === 200, 20000);
          if (mode === 'api') {
            const r = await request(`${serverOrigin}/api/jobs`, 'POST', {
              url: `${fixtureOrigin}/fixture`,
              tabs: count,
            });
            if (r.status !== 201) throw new Error(`POST /api/jobs failed (${r.status}): ${r.data}`);
            jobId = JSON.parse(r.data).id;
          } else {
            stopSse = await sse(
              `${serverOrigin}/queue?url=${encodeURIComponent(`${fixtureOrigin}/fixture`)}&tabs=${count}`,
            );
          }
          // Start the timed sample only after the real engine has navigated all fixture tabs.
          const openDeadline = Date.now() + 20000;
          while (Date.now() < openDeadline) {
            const openPages = attached
              .contexts()
              .flatMap((context) => context.pages())
              .filter((page) => page.url().startsWith(`${fixtureOrigin}/fixture`)).length;
            if (openPages >= count) break;
            await sleep(100);
          }
          const loadedPages = attached
            .contexts()
            .flatMap((context) => context.pages())
            .filter((page) => page.url().startsWith(`${fixtureOrigin}/fixture`)).length;
          if (loadedPages < count) throw new Error(`Expected ${count} fixture tabs, observed ${loadedPages}`);
          await sleep(3000);
          const beforeCpu = await browserMetrics(attached);
          const beforeServer = processMetrics(server.pid);
          await sleep(durationMs);
          const afterCpu = await browserMetrics(attached);
          const afterServer = processMetrics(server.pid);
          let browserWorkingSetBytes = null;
          if (process.platform === 'win32') {
            const session = await attached.newBrowserCDPSession();
            const { processInfo } = await session.send('SystemInfo.getProcessInfo');
            await session.detach();
            const ids = processInfo.map((p) => Number(p.id)).filter((id) => Number.isInteger(id) && id > 0);
            if (ids.length)
              browserWorkingSetBytes = Number(
                execFileSync(
                  'powershell.exe',
                  [
                    '-NoProfile',
                    '-Command',
                    '(Get-Process -Id ' +
                      ids.join(',') +
                      ' -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum',
                  ],
                  { windowsHide: true, encoding: 'utf8' },
                ).trim(),
              );
          }
          let apiMetrics = null;
          if (mode === 'api') {
            try {
              apiMetrics = JSON.parse((await request(`${serverOrigin}/api/metrics`)).data);
            } catch {}
          }
          console.log(
            JSON.stringify({
              mode,
              tabs: count,
              durationSeconds: durationMs / 1000,
              browser: {
                browserWorkingSetBytes,
                cpuSecondsDelta:
                  beforeCpu == null || afterCpu == null ? null : +(afterCpu - beforeCpu).toFixed(3),
                pages: attached.contexts().reduce((n, c) => n + c.pages().length, 0),
              },
              server: {
                pid: server.pid,
                cpuSecondsDelta: +(afterServer.cpuSeconds - beforeServer.cpuSeconds).toFixed(3),
                rssBytes: afterServer.rssBytes,
                apiMetrics,
              },
              note: 'Browser CPU is Chromium browser+renderer CDP CPU time; server CPU/RAM are the server process. Queue workload is the local fixture.',
            }),
          );
        } finally {
          stopSse?.();
          if (jobId)
            await request(`${serverOrigin}/api/jobs/${encodeURIComponent(jobId)}/close`, 'POST').catch(
              () => {},
            );
          if (server && !server.killed) {
            server.kill();
            await sleep(250);
          }
          const cleanupDeadline = Date.now() + 5000;
          while (Date.now() < cleanupDeadline) {
            const fixturePages = attached
              .contexts()
              .flatMap((context) => context.pages())
              .filter((page) => page.url().startsWith(`${fixtureOrigin}/fixture`));
            if (!fixturePages.length) break;
            await sleep(100);
          }
        }
      }
  } finally {
    if (attached) {
      const session = await attached.newBrowserCDPSession().catch(() => null);
      await session?.send('Browser.close').catch(() => {});
      await attached.close().catch(() => {});
    }
    if (chrome) {
      for (let attempt = 0; chrome.exitCode === null && attempt < 30; attempt++) await sleep(100);
    }
    if (chrome && chrome.exitCode === null) chrome.kill();
    fixture.kill();
    if (path.dirname(temp) !== os.tmpdir() || !path.basename(temp).startsWith('arirang-benchmark-'))
      throw Error('Unexpected temp directory');
    rmSync(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
}
main().catch((e) => {
  console.error(e.stack || e);
  process.exitCode = 1;
});
