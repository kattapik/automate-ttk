const http = require('http');
const { spawn } = require('child_process');
const { readFileSync } = require('fs');
const { join } = require('path');
const { chromium } = require('playwright');

const PORT = 3456;
const SCRIPT = join(__dirname, 'auto_book.js');
const HTML = readFileSync(join(__dirname, 'ui.html'), 'utf8');
const QUEUE_CDP = 'http://127.0.0.1:9222';

let runningJob = null;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === '/' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HTML);
    return;
  }

  if (url.pathname === '/book' && req.method === 'GET') {
    const targetUrl = url.searchParams.get('url');
    const zones = url.searchParams.get('zones') || '';
    const ticketName = url.searchParams.get('name') || '';
    const watch = url.searchParams.get('watch') === '1';
    if (!targetUrl) { res.writeHead(400); res.end('Missing url param'); return; }

    if (runningJob) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('event: error\ndata: {"message":"มีงานอื่นกำลังทำงานอยู่ โหลดหน้าใหม่ก่อน"}\n\n');
      res.end();
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache',
      'Connection': 'keep-alive', 'Access-Control-Allow-Origin': '*'
    });
    res.flushHeaders();

    const args = [SCRIPT, targetUrl];
    if (zones) args.push(zones);
    if (ticketName) args.push('--name', ticketName);
    if (watch) args.push('--watch');
    const child = spawn('node', args, { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'] });
    runningJob = child;

    const send = (text, type) => {
      if (res.writableEnded) return;
      if (type) res.write(`event: ${type}\n`);
      res.write(`data: ${JSON.stringify(text)}\n\n`);
    };

    const buffer = (stream, prefix) => {
      let leftover = '';
      stream.on('data', chunk => {
        const lines = (leftover + chunk.toString()).split('\n');
        leftover = lines.pop();
        for (const l of lines) if (l.trim()) send(prefix + l.trim());
      });
      stream.on('end', () => { if (leftover.trim()) send(prefix + leftover.trim()); });
    };

    buffer(child.stdout, '');
    buffer(child.stderr, '✗ ');

    child.on('close', code => { send({ code }, 'done'); res.end(); runningJob = null; });
    req.on('close', () => { if (runningJob) { runningJob.kill('SIGTERM'); runningJob = null; } });
    return;
  }

  if (url.pathname === '/queue' && req.method === 'GET') {
    const numTabs = parseInt(url.searchParams.get('tabs')) || 3;
    const queueUrl = url.searchParams.get('url') || 'https://wait.thaiticketmajor.com/view?c=ticketmasterasia&e=th163869793e1b29961e&ver=v3-php-3.7.5&cver=-1&man=unspecified&t=https%3A%2F%2Fgatekeeper.thaiticketmajor.com%2Finflow%2Fv2%2F%3Fqid%3Dth163869793e1b29961e';

    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache',
      'Connection': 'keep-alive', 'Access-Control-Allow-Origin': '*'
    });
    res.flushHeaders();

    const send = (data, event) => {
      if (res.writableEnded) return;
      if (event) res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(typeof data === 'string' ? data : data)}\n\n`);
    };
    const ts = () => new Date().toLocaleTimeString('th-TH', { hour12: false });

    let tabs = [];
    let cancelled = false;

    (async () => {
      try {
        send({ msg: `Connecting CDP...`, ts: ts() }, 'log');
        const browser = await chromium.connectOverCDP(QUEUE_CDP);
        send({ msg: `Connected. Opening ${numTabs} tabs...`, ts: ts() }, 'log');

        for (let i = 0; i < numTabs; i++) {
          if (cancelled) break;
          try {
            const ctx = await browser.newContext();
            const page = await ctx.newPage();
            const tab = { id: i + 1, ctx, page, status: 'opening', queueNum: '', ahead: '', updated: '', url: '' };
            tabs.push(tab);

            page.on('response', resp => {
              if (resp.url().includes('spa-api')) {
                const ep = resp.url().split('?')[0].split('/').slice(-2).join('/');
                send({ msg: `[#${tab.id}] API ${resp.status()} ${ep}`, ts: ts() }, 'log');
              }
            });

            page.goto(queueUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
            send({ msg: `[#${tab.id}] Queue page opened`, ts: ts() }, 'log');
            send({ id: tab.id, status: 'opened', ts: ts() }, 'tab');
          } catch (e) {
            send({ msg: `[#${i+1}] Open fail: ${e.message.split('\n')[0]}`, ts: ts() }, 'log');
          }
          await new Promise(r => setTimeout(r, 800));
        }

        send({ msg: `All tabs opened, polling...`, ts: ts() }, 'log');

        while (!cancelled) {
          for (const tab of tabs) {
            try {
              const st = await tab.page.evaluate(() => {
                const b = document.body;
                if (!b) return null;
                const txt = b.innerText || '';
                return {
                  url: location.href, cls: b.className, title: document.title,
                  hasYes: !!document.getElementById('buttonConfirmRedirect'),
                  hasStay: !!document.getElementById('buttonConfirmVisitorPresence'),
                  isBusy: txt.includes('System is busy'),
                  qNum: document.getElementById('MainPart_lbQueueNumber')?.innerText || '',
                  ahead: document.getElementById('MainPart_lbUsersInLineAheadOfYou')?.innerText || '',
                  updated: document.getElementById('MainPart_lbLastUpdateTimeText')?.innerText || '',
                  eventName: document.getElementById('headertext')?.innerText?.trim() || '',
                  queueId: document.getElementById('hlLinkToQueueTicket2')?.innerText?.trim() || '',
                };
              });
              if (!st) continue;

              let ns = 'waiting';
              if (st.isBusy) ns = 'blocked';
              else if (st.hasYes) ns = 'yesplease';
              else if (st.hasStay) ns = 'stillhere';
              else if (st.cls.includes('queue')) ns = 'queued';
              else if (!st.url.includes('wait.thaiticketmajor') && !st.url.includes('gatekeeper')) ns = 'redirected';

              if (ns !== tab.status) {
                tab.status = ns;
                const icons = { blocked:'', yesplease:'READY', stillhere:'KEEP', queued:'QUEUED', redirected:'!REDIRECT!' };
                send({ msg: `[#${tab.id}] ${icons[ns]||ns} | ${st.title.substring(0,50)}`, ts: ts() }, 'log');
                if (ns === 'redirected') send({ msg: `[#${tab.id}] >>> ${st.url}`, ts: ts() }, 'log');
              }

              tab.queueNum = st.qNum;
              tab.ahead = st.ahead;
              tab.updated = st.updated;
              tab.url = st.url;
              send({
                id: tab.id, status: ns,
                queueNum: st.qNum, ahead: st.ahead, updated: st.updated,
                title: st.title.substring(0, 60), url: st.url.substring(0, 120),
                eventName: st.eventName, queueId: st.queueId, ts: ts()
              }, 'tab');

              if (ns === 'yesplease') {
                await (async () => {
                  try {
                    await tab.page.evaluate(() => {
                      const vm = window.queueViewModel;
                      if (vm && typeof vm.setActiveClient === 'function') vm.setActiveClient();
                      document.getElementById('buttonConfirmRedirect')?.click();
                    });
                  } catch (e) {}
                })();
                send({ msg: `[#${tab.id}] Clicked Yes, please`, ts: ts() }, 'log');
              }
              if (ns === 'stillhere') {
                await (async () => {
                  try {
                    await tab.page.evaluate(() => {
                      const vm = window.queueViewModel;
                      if (vm && typeof vm.confirmVisitorPresence === 'function') vm.confirmVisitorPresence();
                      document.getElementById('buttonConfirmVisitorPresence')?.click();
                    });
                  } catch (e) {}
                })();
                send({ msg: `[#${tab.id}] Clicked Still here`, ts: ts() }, 'log');
              }
            } catch (e) {
              if (tab.status !== 'closed') {
                tab.status = 'closed';
                send({ id: tab.id, status: 'closed', ts: ts() }, 'tab');
                send({ msg: `[#${tab.id}] Closed`, ts: ts() }, 'log');
              }
            }
          }
          await new Promise(r => setTimeout(r, 2000));
        }
      } catch (e) {
        send({ msg: `Error: ${e.message.split('\n')[0]}`, ts: ts() }, 'log');
      } finally {
        for (const t of tabs) await t.ctx?.close().catch(() => {});
        send({}, 'done');
        if (!res.writableEnded) res.end();
      }
    })();

    req.on('close', () => {
      cancelled = true;
      for (const t of tabs) t.ctx?.close().catch(() => {});
    });
    return;
  }

  res.writeHead(404); res.end();
});

server.listen(PORT, () => {
  console.log(`→ Open http://localhost:${PORT} in your browser`);
});
