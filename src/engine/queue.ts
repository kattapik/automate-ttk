import {
  chromium,
  type Browser,
  type BrowserContext,
  type Frame,
  type Page,
  type Response,
} from 'playwright';

export interface QueueOptions {
  url: string;
  tabs: number;
  cdp: string;
  pollMs?: number;
  isPaused?: () => boolean;
  onResume?: (fn: () => void) => () => void;
}

type Emit = (type: string, data: Record<string, unknown>) => void;

declare global {
  interface Window {
    queueMonitorChanged?: () => Promise<void>;
    queueMonitorObserver?: MutationObserver;
  }
}

const CHALLENGE_SELECTOR =
  '#buttonChallenge, .botdetect-button.btn, iframe[src*="captcha"], iframe[src*="turnstile"]';

function inspectPage(challengeSelector: string) {
  const body = document.body;
  if (!body) return null;
  const visible = (element: Element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.visibility === 'visible' && rect.width > 0 && rect.height > 0;
  };
  const hasVisible = (selector: string) => Array.from(document.querySelectorAll(selector)).some(visible);
  const value = (id: string) => document.getElementById(id)?.textContent?.trim() ?? '';

  return {
    url: location.href,
    title: document.title,
    classes: Array.from(body.classList),
    hasChallenge: hasVisible(challengeSelector),
    hasYes: hasVisible('#buttonConfirmRedirect'),
    hasStay: hasVisible('#buttonConfirmVisitorPresence'),
    isBusy: body.innerText?.includes('System is busy') ?? false,
    queueNum: value('MainPart_lbQueueNumber'),
    ahead: value('MainPart_lbUsersInLineAheadOfYou'),
    updated: value('MainPart_lbLastUpdateTimeText'),
    eventName: value('headertext'),
    queueId: value('hlLinkToQueueTicket2'),
    hasBookingForm: Boolean(document.querySelector('#rdId, #popup-avail')),
  };
}

function installObserver() {
  if (window.queueMonitorObserver || !document.body) return;
  let pending = false;
  window.queueMonitorObserver = new MutationObserver((records) => {
    if (pending) return;
    if (
      records.some(
        (record) => document.body?.contains(record.target) || record.target === document.documentElement,
      )
    ) {
      pending = true;
      setTimeout(() => {
        pending = false;
        if (window.queueMonitorObserver) void window.queueMonitorChanged?.().catch(() => {});
      }, 100);
    }
  });
  window.queueMonitorObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'disabled', 'src'],
  });
}

function removeObserver() {
  window.queueMonitorObserver?.disconnect();
  delete window.queueMonitorObserver;
}

function parseUrl(input: string | null) {
  if (!input) return null;
  try {
    const url = new URL(input);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

function isQueueHost(url: URL) {
  return /^(?:wait|gatekeeper)\.thaiticketmajor\.com$/i.test(url.hostname);
}

const errorMessage = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0];
const timestamp = () => new Date().toLocaleTimeString('th-TH', { hour12: false });

function monitorPage({
  id,
  page,
  browser,
  queueUrl,
  opts,
  signal,
  emit,
}: {
  id: number;
  page: Page;
  browser: Browser;
  queueUrl: URL;
  opts: QueueOptions;
  signal: AbortSignal;
  emit: Emit;
}) {
  const expectedUrl = parseUrl(queueUrl.searchParams.get('t'));
  let status = 'opening';
  let previousData = '';
  let previousUrl = '';
  let observedQueue = false;
  let navigationStatus: number | undefined;
  let navigationResponseUrl: string | undefined;
  let nextActionAt = 0;
  let stopped = false;
  let reading = false;
  let readAgain = false;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let settle = () => {};
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });

  function finish() {
    if (stopped) return;
    stopped = true;
    clearInterval(fallback);
    clearTimeout(scheduled);
    signal.removeEventListener('abort', finish);
    page.off('close', closed);
    page.off('crash', failed);
    page.off('domcontentloaded', documentLoaded);
    page.off('response', onResponse);
    page.off('framenavigated', onNavigation);
    browser.off('disconnected', disconnected);
    unsubscribeResume?.();
    void page.evaluate(removeObserver).catch(() => {});
    settle();
  }

  function terminal(status: 'closed' | 'error', msg: string) {
    if (stopped) return;
    emit('tab', { id, status, ts: timestamp() });
    emit('log', { msg: `[#${id}] ${msg}`, ts: timestamp() });
    finish();
  }

  const closed = () => terminal('closed', 'Closed');
  const failed = () => terminal('error', 'Page crashed');
  const disconnected = () => terminal('error', 'CDP disconnected');

  const onNavigation = (frame: Frame) => {
    if (frame === page.mainFrame()) schedule();
  };

  function onResponse(response: Response) {
    const request = response.request();
    if (request.isNavigationRequest()) {
      try {
        if (request.frame() === page.mainFrame()) {
          navigationStatus = response.status();
          navigationResponseUrl = response.url();
        }
      } catch {
        // A request can arrive before its frame exists.
      }
    }
    const url = parseUrl(response.url());
    if (url?.pathname.includes('spa-api')) {
      const endpoint = url.pathname.split('/').slice(-2).join('/');
      emit('log', { msg: `[#${id}] API ${response.status()} ${endpoint}`, ts: timestamp() });
    }
  }

  function documentLoaded() {
    void page.evaluate(installObserver).catch(() => {});
    schedule();
  }

  function schedule() {
    if (stopped || opts.isPaused?.()) return;
    if (reading) {
      readAgain = true;
    } else if (!scheduled) {
      scheduled = setTimeout(() => {
        scheduled = undefined;
        void read();
      }, 100);
    }
  }

  async function read() {
    if (stopped || opts.isPaused?.()) return;
    reading = true;
    try {
      const state = await page.evaluate(inspectPage, CHALLENGE_SELECTOR);
      if (!state || stopped || opts.isPaused?.()) return;
      const url = parseUrl(state.url);
      if (!url) return;
      const inQueue =
        isQueueHost(url) || (url.origin === queueUrl.origin && url.pathname === queueUrl.pathname);
      const queueEvidence = Boolean(
        state.queueId || state.queueNum || state.classes.includes('queue') || state.hasYes,
      );
      observedQueue ||= inQueue && queueEvidence;
      const matchesExpected =
        expectedUrl &&
        !isQueueHost(expectedUrl) &&
        !inQueue &&
        expectedUrl.origin === url.origin &&
        expectedUrl.pathname === url.pathname;
      const ticketHost = /(?:^|\.)thaiticketmajor\.com$/i.test(url.hostname);
      const responseUrl = parseUrl(navigationResponseUrl ?? null);
      const passed =
        observedQueue &&
        ticketHost &&
        !isQueueHost(url) &&
        !queueEvidence &&
        responseUrl?.origin === url.origin &&
        responseUrl.pathname === url.pathname &&
        navigationStatus !== undefined &&
        navigationStatus >= 200 &&
        navigationStatus < 300 &&
        (matchesExpected || (ticketHost && state.hasBookingForm));

      let next = 'waiting';
      if (state.hasChallenge) next = 'challenge';
      else if (state.isBusy) next = 'blocked';
      else if (state.hasYes) next = 'yesplease';
      else if (state.hasStay) next = 'stillhere';
      else if (state.classes.includes('before') && state.classes.includes('prequeue') && state.queueId)
        next = 'prequeue';
      else if (state.classes.includes('queue') || state.queueNum) next = 'queued';
      else if (passed) next = 'passed';
      else if (url.hostname === 'gatekeeper.thaiticketmajor.com') next = 'gatekeeper';
      else if (!inQueue) next = 'redirected';

      const data = {
        id,
        status: next,
        queueNum: state.queueNum,
        ahead: state.ahead,
        updated: state.updated,
        title: state.title.slice(0, 60),
        url: state.url,
        eventName: state.eventName,
        queueId: state.queueId,
      };
      const serialized = JSON.stringify(data);
      if (serialized !== previousData) {
        emit('tab', { ...data, ts: timestamp() });
        previousData = serialized;
      }
      if (next !== status || state.url !== previousUrl) {
        const alert = {
          challenge: 'ต้องยืนยันด้วยตัวเอง',
          yesplease: 'ถึงคิวแล้ว!',
          stillhere: 'ต้องยืนยันว่ายังอยู่',
          passed: 'ผ่าน queue แล้ว!',
        };
        if (next === 'challenge' || next === 'yesplease' || next === 'stillhere' || next === 'passed') {
          emit('alert', { id, msg: `คิว #${id} ${alert[next]}`, url: state.url, ts: timestamp() });
        }
        emit('log', { msg: `[#${id}] ${next} | ${data.title}`, ts: timestamp() });
      }
      if (status !== next) nextActionAt = 0;
      status = next;
      previousUrl = state.url;
      if (next === 'passed') finish();
      if (
        isQueueHost(url) &&
        (next === 'yesplease' || next === 'stillhere') &&
        !opts.isPaused?.() &&
        Date.now() >= nextActionAt
      ) {
        nextActionAt = Date.now() + (next === 'stillhere' ? 10_000 : 5_000);
        const selector = next === 'yesplease' ? '#buttonConfirmRedirect' : '#buttonConfirmVisitorPresence';
        const challenge = await page.locator(CHALLENGE_SELECTOR).filter({ visible: true }).count();
        if (!challenge && !stopped && !opts.isPaused?.() && page.url() === state.url) {
          await page.locator(selector).click({ timeout: 750 });
          if (!stopped) emit('log', { msg: `[#${id}] Clicked ${selector.slice(1)}`, ts: timestamp() });
        }
      }
    } catch {
      if (page.isClosed()) closed();
    } finally {
      reading = false;
      if (readAgain) {
        readAgain = false;
        schedule();
      }
    }
  }

  const fallback = setInterval(schedule, opts.pollMs ?? 15_000);
  const unsubscribeResume = opts.onResume?.(() => {
    nextActionAt = 0;
    schedule();
  });
  page.on('close', closed);
  page.on('crash', failed);
  page.on('domcontentloaded', documentLoaded);
  page.on('response', onResponse);
  page.on('framenavigated', onNavigation);
  browser.on('disconnected', disconnected);
  signal.addEventListener('abort', finish, { once: true });
  if (signal.aborted) finish();
  const binding = page
    .exposeBinding('queueMonitorChanged', ({ frame }) => {
      if (frame === page.mainFrame()) schedule();
    })
    .catch(() => {});
  return { binding, done, terminal };
}

export async function runQueue(
  opts: QueueOptions,
  signal: AbortSignal,
  emit: Emit,
  contexts: Set<BrowserContext>,
): Promise<void> {
  if (signal.aborted) return;
  const queueUrl = new URL(opts.url);
  emit('log', { msg: 'Connecting CDP...', ts: timestamp() });
  const browser = await chromium.connectOverCDP(opts.cdp, { timeout: 10_000 });
  if (signal.aborted) {
    await browser.close();
    return;
  }
  emit('log', { msg: `Connected. Opening ${opts.tabs} tabs...`, ts: timestamp() });

  const monitors: Promise<void>[] = [];
  const ownContexts = new Set<BrowserContext>();
  let finished = false;
  function releaseConnection() {
    if (finished && ownContexts.size === 0) void browser.close().catch(() => {});
  }
  let nextId = 1;
  let cancelOpening = () => {};
  const openingAborted = new Promise<void>((resolve) => {
    cancelOpening = resolve;
  });
  signal.addEventListener('abort', cancelOpening, { once: true });
  async function openPages() {
    while (!signal.aborted && browser.isConnected() && nextId <= opts.tabs) {
      const id = nextId++;
      let context: BrowserContext | undefined;
      let page: Page | undefined;
      emit('tab', { id, status: 'opening', ts: timestamp() });
      try {
        const openedContext = await browser.newContext();
        context = openedContext;
        ownContexts.add(context);
        contexts.add(context);
        context.once('close', () => {
          ownContexts.delete(openedContext);
          contexts.delete(openedContext);
          releaseConnection();
        });
        if (signal.aborted) {
          await context.close();
          return;
        }
        page = await context.newPage();
        if (signal.aborted) return;
        const monitor = monitorPage({ id, page, browser, queueUrl, opts, signal, emit });
        monitors.push(monitor.done);
        await Promise.race([monitor.binding, openingAborted]);
        if (signal.aborted) return;
        try {
          await Promise.race([
            page.goto(opts.url, { waitUntil: 'domcontentloaded', timeout: 20_000 }),
            openingAborted,
          ]);
        } catch (error) {
          if (!signal.aborted && !page.isClosed() && !parseUrl(page.url())) {
            monitor.terminal('error', `Open failed: ${errorMessage(error)}`);
          }
        }
      } catch (error) {
        if (context && !page) await context.close().catch(() => {});
        if (!signal.aborted) {
          emit('tab', { id, status: 'error', ts: timestamp() });
          emit('log', { msg: `[#${id}] Open failed: ${errorMessage(error)}`, ts: timestamp() });
        }
      }
    }
  }

  try {
    await Promise.all([openPages(), openPages()]);
    await Promise.all(monitors);
    if (!browser.isConnected() && !signal.aborted) {
      throw new Error('CDP disconnected while monitoring queue tabs');
    }
  } finally {
    signal.removeEventListener('abort', cancelOpening);
    finished = true;
    releaseConnection();
  }
}
