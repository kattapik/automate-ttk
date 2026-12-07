import { randomUUID } from 'node:crypto';
import type { BrowserContext } from 'playwright';
import type { Job } from '../shared/jobs';
import { runQueue } from '../engine/queue';

type Emit = (type: string, data: any) => void;
export function createJob(url: string, tabs: number, cdp: string, send: Emit, run = runQueue) {
  const state: Job = {
    id: randomUUID(),
    status: 'running',
    url,
    tabs,
    rows: {},
    logs: [],
    createdAt: Date.now(),
  };
  const contexts = new Set<BrowserContext>();
  const abort = new AbortController();
  const resume = new Set<() => void>();
  let timer: NodeJS.Timeout | undefined;
  function publish() {
    clearTimeout(timer);
    timer = undefined;
    send('job', state);
  }
  const emit: Emit = (type, data) => {
    if (abort.signal.aborted) return;
    if (type === 'tab') state.rows[data.id] = { ...state.rows[data.id], ...data };
    if (type === 'log') {
      state.logs.push([data.ts, data.msg].filter(Boolean).join(' '));
      if (state.logs.length > 500) state.logs.shift();
    }
    if (type === 'alert') {
      publish();
      send('alert', { ...data, jobId: state.id });
    } else timer ??= setTimeout(publish, 100);
  };
  const opts = {
    url,
    tabs,
    cdp,
    pollMs: Math.max(1000, Number(process.env.POLL_MS) || 15000),
    isPaused: () => state.status === 'paused',
    onResume: (fn: () => void) => {
      resume.add(fn);
      return () => {
        resume.delete(fn);
      };
    },
  };
  const finished = Promise.resolve()
    .then(() => run(opts, abort.signal, emit, contexts))
    .then(() => {
      if (!abort.signal.aborted)
        state.status = Object.values(state.rows).every((row) => row.status === 'error') ? 'error' : 'done';
    })
    .catch((error) => {
      if (!abort.signal.aborted) {
        state.status = 'error';
        emit('log', { msg: String(error).split('\n')[0] });
      }
    })
    .finally(() => {
      resume.clear();
      publish();
    });
  let closing: Promise<void> | undefined;
  async function action(command: string) {
    if (command === 'pause' && state.status === 'running') state.status = 'paused';
    else if (command === 'resume' && state.status === 'paused') {
      state.status = 'running';
      for (const fn of resume) fn();
    } else if (command === 'stop' || command === 'close') {
      if (state.status === 'closed') return state;
      state.status = 'stopped';
      abort.abort();
      publish();
      if (command === 'close') {
        closing ??= finished
          .then(async () => {
            await Promise.all(
              [...contexts].map(async (ctx) => {
                await ctx.close();
                contexts.delete(ctx);
              }),
            );
            state.status = 'closed';
            publish();
          })
          .finally(() => {
            closing = undefined;
          });
        await closing;
      }
    } else throw new Error('Invalid job transition');
    publish();
    return state;
  }
  return { state, action, finished };
}
