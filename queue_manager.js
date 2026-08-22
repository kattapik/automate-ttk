require('./env');
const { chromium } = require('playwright');

const CDP_URL = process.env.CDP_URL || 'http://127.0.0.1:9222';
const QUEUE_URL = process.env.QUEUE_URL || 'https://wait.thaiticketmajor.com/view?c=ticketmasterasia&e=th163869793e1b29961e&ver=v3-php-3.7.5&cver=-1&man=unspecified&t=https%3A%2F%2Fgatekeeper.thaiticketmajor.com%2Finflow%2Fv2%2F%3Fqid%3Dth163869793e1b29961e';
const NUM_TABS = parseInt(process.argv[2]) || parseInt(process.env.NUM_TABS) || 5;
const POLL_MS = parseInt(process.env.POLL_MS) || 2000;

const tabs = [];
let running = true;

function ts() {
    return new Date().toLocaleTimeString('th-TH', { hour12: false });
}

function beep() { process.stdout.write('\x07'); }

async function vmClick(page, method) {
    await page.evaluate((m) => {
        if (window.queueViewModel && typeof window.queueViewModel[m] === 'function') {
            window.queueViewModel[m]();
        }
    }, method);
}

async function autoClick(tab, selector, label, vmMethod) {
    try {
        const el = await tab.page.$(selector);
        if (!el) return false;
        const text = await el.innerText();
        console.log(`[${ts()}] [#${tab.id}] Clicking "${label}": "${text.trim()}"`);

        await el.dispatchEvent('click');
        await new Promise(r => setTimeout(r, 300));

        if (vmMethod) await vmClick(tab.page, vmMethod);
        await new Promise(r => setTimeout(r, 1500));
        return true;
    } catch (e) { /* ignore */ }
    return false;
}

async function openTabs(browser) {
    for (let i = 0; i < NUM_TABS; i++) {
        try {
            const ctx = await browser.newContext();
            const page = await ctx.newPage();
            page.on('response', resp => {
                if (resp.url().includes('spa-api')) {
                    const ep = resp.url().split('?')[0].split('/').slice(-2).join('/') || resp.url().split('?')[0];
                    console.log(`[${ts()}] [#${i+1}] API ${resp.status()} ${ep}`);
                }
            });
            tabs.push({ id: i + 1, ctx, page, status: 'connecting', queueId: null });
            await page.goto(QUEUE_URL, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        } catch (e) {
            console.log(`[${ts()}] [#${i+1}] Open fail: ${e.message.split('\n')[0]}`);
        }
        await new Promise(r => setTimeout(r, 800));
    }
}

async function pollTabs() {
    while (running) {
        for (const tab of tabs) {
            try {
                const state = await tab.page.evaluate(() => {
                    const b = document.body;
                    if (!b) return null;
                    const txt = b.innerText || '';
                    return {
                        url: location.href,
                        cls: b.className,
                        title: document.title,
                        text50: txt.substring(0, 80),
                        hasYesPlease: !!document.getElementById('buttonConfirmRedirect'),
                        hasStillHere: !!document.getElementById('buttonConfirmVisitorPresence'),
                        isBusy: txt.includes('System is busy'),
                        queueNum: document.getElementById('MainPart_lbQueueNumber')?.innerText || '',
                        ahead: document.getElementById('MainPart_lbUsersInLineAheadOfYou')?.innerText || '',
                        updated: document.getElementById('MainPart_lbLastUpdateTimeText')?.innerText || '',
                    };
                });

                if (!state) continue;

                const prev = tab.status;
                let next = 'waiting';

                if (state.isBusy) next = 'blocked';
                else if (state.url.includes('wait.thaiticketmajor') && state.hasYesPlease) next = 'yesplease';
                else if (state.url.includes('wait.thaiticketmajor') && state.hasStillHere) next = 'stillhere';
                else if (state.cls.includes('queue')) next = 'queued';
                else if (state.cls.includes('before')) next = 'prequeue';
                else if (!state.url.includes('wait.thaiticketmajor') && !state.url.includes('gatekeeper')) next = 'redirected';
                else if (state.url.includes('gatekeeper')) next = 'gatekeeper';

                tab.status = next;
                tab.last = state;

                if (next !== prev) {
                    beep();
                    const icons = { blocked:'', yesplease:' READY', stillhere:' KEEP', queued:' QUEUED', redirected:'!REDIRECT!', gatekeeper:'GATE' };
                    console.log(`[${ts()}] [#${tab.id}] ${icons[next]||next} | ${state.title.substring(0,50)}`);

                    if (next === 'redirected') {
                        console.log(`[${ts()}] [#${tab.id}] >>> REDIRECT: ${state.url}`);
                        console.log(`[${ts()}] [#${tab.id}] >>> USE: node auto_book.js "${state.url}"`);
                    }
                }

                if (next === 'yesplease') {
                    await autoClick(tab, '#buttonConfirmRedirect', 'Yes, please', 'setActiveClient');
                    continue;
                }
                if (next === 'stillhere') {
                    await autoClick(tab, '#buttonConfirmVisitorPresence', "I'm here", 'confirmVisitorPresence');
                    continue;
                }

                if (state.queueNum && state.updated) {
                    console.log(`[${ts()}] [#${tab.id}] #${state.queueNum} Ahead:${state.ahead||'?'} ${state.updated}`);
                }
            } catch (e) {
                if (tab.status !== 'closed') {
                    tab.status = 'closed';
                    console.log(`[${ts()}] [#${tab.id}] Closed: ${e.message.split('\n')[0]}`);
                }
            }
        }
        await new Promise(r => setTimeout(r, POLL_MS));
    }
}

process.on('SIGINT', async () => {
    running = false;
    console.log(`\n[${ts()}] Closing...`);
    for (const t of tabs) {
        await t.ctx.close().catch(() => {});
    }
    process.exit(0);
});

(async () => {
    console.log(`[${ts()}] CDP connect...`);
    const browser = await chromium.connectOverCDP(CDP_URL);
    console.log(`[${ts()}] Opening ${NUM_TABS} queue tabs (clean contexts)...`);
    await openTabs(browser);
    console.log(`[${ts()}] Polling every ${POLL_MS/1000}s. Ctrl+C to stop.`);
    await pollTabs();
})().catch(e => { console.error(e); process.exit(1); });
