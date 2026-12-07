require('./env');

const { runQueue } = require('./dist/server/engine/queue.js');

const cdp = process.env.CDP_URL || 'http://127.0.0.1:9222';
const url = process.env.QUEUE_URL || 'https://wait.thaiticketmajor.com/view?c=ticketmasterasia&e=th163869793e1b29961e&ver=v3-php-3.7.5&cver=-1&man=unspecified&t=https%3A%2F%2Fgatekeeper.thaiticketmajor.com%2Finflow%2Fv2%2F%3Fqid%3Dth163869793e1b29961e';
const requestedTabs = Number.parseInt(process.argv[2] || process.env.NUM_TABS, 10) || 5;
const tabs = Math.max(1, Math.min(requestedTabs, 20));
const pollMs = Math.max(250, Number.parseInt(process.env.POLL_MS, 10) || 2000);
const controller = new AbortController();
const contexts = new Set();

function stop() {
  controller.abort();
}

function emit(type, data) {
  if (type === 'alert') {
    process.stdout.write('\x07');
    console.log(`[${data.ts}] [#${data.id}] ${data.msg} ${data.url}`);
  } else if (type === 'log') {
    console.log(`[${data.ts}] ${data.msg}`);
  } else if (type === 'tab' && data.queueNum && data.updated) {
    console.log(`[${data.ts}] [#${data.id}] #${data.queueNum} Ahead:${data.ahead || '?'} ${data.updated}`);
  }
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
runQueue({ cdp, url, tabs, pollMs }, controller.signal, emit, contexts).then(
  () => process.exit(0),
  error => {
    console.error(error.message);
    process.exit(1);
  },
);
