'use strict';

// Local-only stand-in for the third-party queue website. The application API
// and browser automation engine are always exercised for real by benchmark.cjs.
const http = require('node:http');
const { URL } = require('node:url');

const host = '127.0.0.1';
const port = Number(process.env.FIXTURE_PORT || process.argv[2] || 3467);
let previousCpu = process.cpuUsage();
let previousAt = process.hrtime.bigint();

function send(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(data));
}

const server = http.createServer((req, res) => {
  if (!req.socket.remoteAddress || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
    return send(res, 403, { error: 'localhost only' });
  }
  const url = new URL(req.url, `http://${host}:${port}`);
  if (url.pathname === '/health') return send(res, 200, { ok: true });
  if (url.pathname === '/metrics') {
    const now = process.hrtime.bigint();
    const cpu = process.cpuUsage(previousCpu);
    const elapsed = Number(now - previousAt) / 1e9;
    previousCpu = process.cpuUsage(); previousAt = now;
    return send(res, 200, {
      pid: process.pid, rssBytes: process.memoryUsage().rss,
      heapUsedBytes: process.memoryUsage().heapUsed,
      cpuPercentSinceSample: elapsed ? ((cpu.user + cpu.system) / 1e6 / elapsed) * 100 : 0,
      activeJobs: 0
    });
  }
  if (url.pathname === '/fixture') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Local Queue Fixture</title></head>
      <body class="queue"><main><h1 id="headertext">Local queue fixture</h1>
      <p>Queue number: <span id="MainPart_lbQueueNumber">A0001</span></p>
      <p>Users ahead: <span id="MainPart_lbUsersInLineAheadOfYou">1200</span></p>
      <p>Last update: <span id="MainPart_lbLastUpdateTimeText"></span></p>
      <span id="hlLinkToQueueTicket2">local-fixture-queue-id</span></main>
      <script>
        let ahead=1200;
        function update(){ ahead=Math.max(0,ahead-3); document.getElementById('MainPart_lbUsersInLineAheadOfYou').textContent=String(ahead); document.getElementById('MainPart_lbLastUpdateTimeText').textContent=new Date().toLocaleTimeString(); }
        update(); setInterval(update,3000); window.fixtureReady=true;
      </script></body></html>`);
  }
  return send(res, 404, { error: 'not found' });
});

server.listen(port, host, () => console.log(JSON.stringify({ ready: true, host, port, pid: process.pid })));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
