require('./env');
const http = require('http');
const { spawn } = require('child_process');
const { readFileSync } = require('fs');
const { join } = require('path');
const { chromium } = require('playwright');

const PORT = parseInt(process.env.PORT) || 3456;
const SCRIPT = join(__dirname, 'auto_book.js');
const HTML = readFileSync(join(__dirname, 'ui.html'), 'utf8');
const QUEUE_CDP = process.env.CDP_URL || 'http://127.0.0.1:9222';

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
    const except = url.searchParams.get('except') || '';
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
    if (except) args.push('--except', except);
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
    const requestedTabs = parseInt(url.searchParams.get('tabs')) || 3;
    const numTabs = Math.max(1, Math.min(requestedTabs, 20));
    const queueUrl = url.searchParams.get('url') || process.env.QUEUE_URL || 'https://wait.thaiticketmajor.com/view?c=ticketmasterasia&e=th163869793e1b29961e&ver=v3-php-3.7.5&cver=-1&man=unspecified&t=https%3A%2F%2Fgatekeeper.thaiticketmajor.com%2Finflow%2Fv2%2F%3Fqid%3Dth163869793e1b29961e';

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

        const readQueueState = async (page) => page.evaluate(() => {
          const b = document.body;
          if (!b) return null;
          const txt = b.innerText || '';
          const isVisible = (el) => {
            if (!el || el.disabled) return false;
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          };
          const challenge = document.querySelector('#buttonChallenge, .botdetect-button.btn');
          const yes = document.getElementById('buttonConfirmRedirect');
          const stay = document.getElementById('buttonConfirmVisitorPresence');
          const queueId = document.getElementById('hlLinkToQueueTicket2')?.innerText?.trim() || '';
          return {
            url: location.href, cls: b.className, title: document.title,
            hasChallenge: isVisible(challenge),
            hasYes: isVisible(yes),
            hasStay: isVisible(stay),
            isBusy: txt.includes('System is busy'),
            qNum: document.getElementById('MainPart_lbQueueNumber')?.innerText || '',
            ahead: document.getElementById('MainPart_lbUsersInLineAheadOfYou')?.innerText || '',
            updated: document.getElementById('MainPart_lbLastUpdateTimeText')?.innerText || '',
            eventName: document.getElementById('headertext')?.innerText?.trim() || '',
            queueId,
          };
        });

        const getQueueStatus = (st) => {
          const classes = new Set((st.cls || '').split(/\s+/).filter(Boolean));
          if (st.isBusy) return 'blocked';
          if (st.hasChallenge) return 'challenge';
          if (st.hasYes) return 'yesplease';
          if (st.hasStay) return 'stillhere';
          if (classes.has('before') && classes.has('prequeue') && st.queueId) return 'prequeue';
          if (classes.has('queue')) return 'queued';
          if (!st.url.includes('wait.thaiticketmajor') && !st.url.includes('gatekeeper')) return 'redirected';
          return 'waiting';
        };

        const clickQueueAction = async (page, action) => {
          if (action === 'buttonChallenge') {
            const locator = page.locator('#buttonChallenge, .botdetect-button.btn').first();
            await locator.click({ timeout: 4000 });
            return action;
          }
          return page.evaluate((id) => {
            const btn = document.getElementById(id);
            if (!btn || btn.disabled) return '';
            const style = window.getComputedStyle(btn);
            const rect = btn.getBoundingClientRect();
            if (style.display === 'none' || style.visibility === 'hidden' || rect.width <= 0 || rect.height <= 0) return '';
            const vm = window.queueViewModel;
            if (id === 'buttonConfirmRedirect' && vm && typeof vm.setActiveClient === 'function') vm.setActiveClient();
            else if (id === 'buttonConfirmVisitorPresence' && vm && typeof vm.confirmVisitorPresence === 'function') vm.confirmVisitorPresence();
            else btn.click();
            return id;
          }, action);
        };

        const openPromises = [];
        for (let i = 0; i < numTabs; i++) {
          if (cancelled) break;
          openPromises.push((async (id) => {
            try {
              const ctx = await browser.newContext();
              const page = await ctx.newPage();
              const tab = { id, ctx, page, status: 'opening', queueNum: '', ahead: '', updated: '', url: '' };
              tabs.push(tab);

              page.on('response', resp => {
                if (resp.url().includes('spa-api')) {
                  const ep = resp.url().split('?')[0].split('/').slice(-2).join('/');
                  send({ msg: `[#${tab.id}] API ${resp.status()} ${ep}`, ts: ts() }, 'log');
                }
              });

              await page.goto(queueUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
              send({ msg: `[#${tab.id}] Queue page opened`, ts: ts() }, 'log');
              send({ id: tab.id, status: 'opened', ts: ts() }, 'tab');

              await new Promise(r => setTimeout(r, 2500));
              let openedStatus = '';
              for (let retry = 0; retry < 8; retry++) {
                const st = await readQueueState(page).catch(() => null);
                if (!st) break;
                openedStatus = getQueueStatus(st);
                if (openedStatus === 'prequeue') {
                  send({ msg: `[#${tab.id}] Joined waiting room | Queue ID ${st.queueId}`, ts: ts() }, 'log');
                  break;
                }
                const action = openedStatus === 'challenge' ? 'buttonChallenge'
                  : openedStatus === 'yesplease' ? 'buttonConfirmRedirect'
                  : openedStatus === 'stillhere' ? 'buttonConfirmVisitorPresence' : '';
                if (action) {
                  send({ msg: `[#${tab.id}] Found ${action}, clicking...`, ts: ts() }, 'log');
                  const clicked = await clickQueueAction(page, action).catch(() => '');
                  if (clicked) {
                    tab._lastAction = action;
                    send({ msg: `[#${tab.id}] Clicked: ${clicked}`, ts: ts() }, 'log');
                    break;
                  }
                }
                await new Promise(r => setTimeout(r, 1500));
              }
              send({ id: tab.id, status: openedStatus || 'opened', ts: ts() }, 'tab');
            } catch (e) {
              send({ msg: `[#${id}] Open fail: ${e.message.split('\n')[0]}`, ts: ts() }, 'log');
            }
          })(i + 1));
        }
        await Promise.all(openPromises);

        send({ msg: `All tabs opened, polling...`, ts: ts() }, 'log');

        while (!cancelled) {
          await Promise.all(tabs.map(async (tab) => {
            try {
              const st = await readQueueState(tab.page);
              if (!st) return;

              const ns = getQueueStatus(st);

              if (ns !== tab.status) {
                tab.status = ns;
                const icons = { blocked:'', challenge:'JOIN', prequeue:'WAITROOM', yesplease:'READY', stillhere:'KEEP', queued:'QUEUED', redirected:'!REDIRECT!' };
                send({ msg: `[#${tab.id}] ${icons[ns]||ns} | ${st.title.substring(0,50)}`, ts: ts() }, 'log');
              }

              const prev = tab._lastAction;
              const now = Date.now();
              let neededAction = '';
              if (ns === 'challenge') neededAction = 'buttonChallenge';
              else if (ns === 'yesplease') neededAction = 'buttonConfirmRedirect';
              else if (ns === 'stillhere') neededAction = 'buttonConfirmVisitorPresence';
              const retryMs = neededAction === 'buttonConfirmVisitorPresence' ? 10000 : 5000;
              const shouldClick = neededAction && (prev !== neededAction || !tab._lastActionAt || now - tab._lastActionAt > retryMs);
              if (shouldClick) {
                const action = await clickQueueAction(tab.page, neededAction).catch(() => '');
                if (action) {
                  tab._lastAction = neededAction;
                  tab._lastActionAt = now;
                  send({ msg: `[#${tab.id}] Clicked: ${action}`, ts: ts() }, 'log');
                  if (neededAction === 'buttonConfirmRedirect') {
                    send({ id: tab.id, msg: `คิว #${tab.id} ถึงคิวแล้ว!`, url: st.url, ts: ts() }, 'alert');
                    tab.page.bringToFront().catch(() => {});
                  }
                }
              }
              if (ns === 'redirected' && ns !== tab._prevStatus) {
                send({ id: tab.id, msg: `คิว #${tab.id} ผ่าน queue แล้ว! URL: ${st.url}`, url: st.url, ts: ts() }, 'alert');
                tab.page.bringToFront().catch(() => {});
              }
              tab._prevStatus = ns;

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
            } catch (e) {
              if (tab.status !== 'closed') {
                tab.status = 'closed';
                send({ id: tab.id, status: 'closed', ts: ts() }, 'tab');
                send({ msg: `[#${tab.id}] Closed`, ts: ts() }, 'log');
              }
            }
          }));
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

  if (url.pathname === '/check-avail' && req.method === 'GET') {
    const zonesUrl = url.searchParams.get('url') || '';
    if (!zonesUrl) { res.writeHead(400); res.end('Missing url'); return; }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache',
      'Connection': 'keep-alive', 'Access-Control-Allow-Origin': '*'
    });
    res.flushHeaders();

    const send = (data, event) => {
      if (res.writableEnded) return;
      if (event) res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };
    const ts = () => new Date().toLocaleTimeString('th-TH', { hour12: false });

    (async () => {
      let ctx = null;
      try {
        send({ msg: `Connecting CDP...`, ts: ts() }, 'log');
        const browser = await chromium.connectOverCDP(QUEUE_CDP);
        ctx = await browser.newContext();
        const page = await ctx.newPage();
        send({ msg: `Opening zones page...`, ts: ts() }, 'log');

        await page.goto(zonesUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
        await new Promise(r => setTimeout(r, 2000));

        const roundOpts = await page.evaluate(() => {
          const sel = document.getElementById('rdId');
          if (!sel) return [];
          return [...sel.options].map(o => ({ value: o.value, label: o.text.trim() })).filter(o => o.value);
        });
        send({ msg: `Found ${roundOpts.length} rounds`, ts: ts() }, 'log');

        const allResults = [];
        for (const rd of roundOpts) {
          await page.selectOption('#rdId', rd.value);
          await new Promise(r => setTimeout(r, 2000));
          await page.click('#popup-avail', { timeout: 5000 }).catch(() => {});
          await new Promise(r => setTimeout(r, 800));

          const zones = await page.evaluate(() => {
            const rows = [...document.querySelectorAll('#popup-event-zone table tr')];
            return rows.slice(1).map(tr => {
              const tds = tr.querySelectorAll('td');
              if (tds.length < 2) return null;
              return { zone: tds[0].innerText?.trim(), seats: parseInt(tds[1].innerText) || 0 };
            }).filter(Boolean);
          });

          const avail = zones.filter(z => z.seats > 0);
          const total = avail.reduce((s, z) => s + z.seats, 0);
          allResults.push({ round: rd.label, value: rd.value, zones, avail, total });
          send({
            round: rd.label, value: rd.value,
            avail: avail.slice(0, 40), total,
            msg: `${rd.label}: ${avail.length} zones with seats, ${total} seats total`
          }, 'round');
        }

        send({ results: allResults, ts: ts() }, 'done');
      } catch (e) {
        send({ msg: `Error: ${e.message.split('\n')[0]}`, ts: ts() }, 'log');
      } finally {
        await ctx?.close().catch(() => {});
        if (!res.writableEnded) res.end();
      }
    })();
    return;
  }

  res.writeHead(404); res.end();
});

server.listen(PORT, () => {
  console.log(`→ Open http://localhost:${PORT} in your browser`);
});
