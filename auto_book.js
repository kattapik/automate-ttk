require('./env');
const { chromium } = require('playwright');

const rawArgs = process.argv.slice(2);
const URL_ARG = rawArgs.find(a => !a.startsWith('--'));
if (!URL_ARG) { console.error('Usage: node auto_book.js <url>'); process.exit(1); }
const ZONE_SPEC = rawArgs.find((a, i) => i > 0 && !a.startsWith('--')) || '';
const WATCH = rawArgs.includes('--watch');
const nameArgIndex = rawArgs.indexOf('--name');
const TICKET_NAME = nameArgIndex >= 0 ? (rawArgs[nameArgIndex + 1] || '').trim() : '';
const exceptArgIndex = rawArgs.indexOf('--except');
const EXCEPT_SPEC = exceptArgIndex >= 0 ? (rawArgs[exceptArgIndex + 1] || '').trim() : '';
const RETRY_MS = parseInt(process.env.RETRY_MS) || 120;
const SCAN_BATCH_SIZE = 16;
const SEATS_WANTED = parseInt(process.env.SEATS_WANTED) || 1;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const cssId = id => '#' + String(id).replace(/([ #;?%&,.+*~\':"!^$[\]()=>|/@])/g, '\\$1');

function filterZones(allZones, spec) {
  if (!spec || !spec.trim()) return allZones;
  const byUpper = new Map(allZones.map(z => [z.toUpperCase(), z]));
  const selected = [];
  const add = z => { if (z && !selected.includes(z)) selected.push(z); };

  for (const rawToken of spec.split(',')) {
    const token = rawToken.trim();
    if (!token) continue;

    if (token.includes(':')) {
      const [startRaw, endRaw] = token.split(':').map(s => s.trim().toUpperCase());
      const start = allZones.findIndex(z => z.toUpperCase() === startRaw);
      const end = allZones.findIndex(z => z.toUpperCase() === endRaw);
      if (start >= 0 && end >= 0) {
        const [from, to] = start <= end ? [start, end] : [end, start];
        allZones.slice(from, to + 1).forEach(add);
      }
      continue;
    }

    add(byUpper.get(token.toUpperCase()));
  }

  return selected;
}

function exceptZones(allZones, spec) {
  if (!spec || !spec.trim()) return allZones;
  const except = spec.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
  if (!except.length) return allZones;
  return allZones.filter(z => !except.includes(z.toUpperCase()));
}

async function createWindowPage(browser, ctx) {
  if (typeof browser.newBrowserCDPSession === 'function') {
    try {
      const waitForPage = ctx.waitForEvent('page', { timeout: 3000 }).catch(() => null);
      const session = await browser.newBrowserCDPSession();
      await session.send('Target.createTarget', {
        url: 'about:blank',
        newWindow: true,
        width: 980,
        height: 860,
      });
      const page = await waitForPage;
      if (page) return page;
    } catch(e) {
      // Fallback to normal tab.
    }
  }
  return ctx.newPage();
}

async function fillRegistrationName(page, fullName) {
  if (!fullName) return false;
  await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});

  const exact = await page.evaluate((name) => {
    const fullNameInput = document.getElementById('txt_fullname_0') || document.querySelector('input[name="txt_fullname[]"]');
    if (!fullNameInput) return { ok: false };

    fullNameInput.focus();
    fullNameInput.value = name;
    fullNameInput.dispatchEvent(new Event('input', { bubbles: true }));
    fullNameInput.dispatchEvent(new Event('change', { bubbles: true }));

    return {
      ok: true,
      id: fullNameInput.id || '',
      name: fullNameInput.name || '',
      value: fullNameInput.value || '',
      hasRegButton: !!document.getElementById('btn_regnow'),
    };
  }, fullName);

  if (exact.ok) {
    console.log(`→ Filled registration name: ${exact.id || exact.name}`);
    const clicked = await page.evaluate(() => {
      const btn = document.getElementById('btn_regnow');
      if (!btn) return false;
      if (window.jQuery) window.jQuery(btn).trigger('click');
      else btn.click();
      return true;
    });
    if (clicked) {
      console.log('→ Clicked registration save: #btn_regnow');
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      await page.waitForURL('**/paymentall.php**', { timeout: 5000 }).catch(() => {});
      return true;
    }
  }

  const result = await page.evaluate((name) => {
    const isVisible = el => {
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null;
    };
    const fieldText = el => {
      const esc = v => window.CSS?.escape ? CSS.escape(v) : String(v).replace(/"/g, '\\"');
      const label = el.id ? document.querySelector(`label[for="${esc(el.id)}"]`) : null;
      const wrap = el.closest('label,.form-group,.row,.col,.input-group,li,div');
      return [
        el.id, el.name, el.placeholder, el.getAttribute('aria-label'),
        label?.textContent, wrap?.textContent,
      ].filter(Boolean).join(' ').toLowerCase();
    };

    const inputs = Array.from(document.querySelectorAll('input,textarea')).filter(el => {
      const type = (el.type || '').toLowerCase();
      return isVisible(el) && !el.disabled && !el.readOnly &&
        !['hidden', 'radio', 'checkbox', 'button', 'submit', 'file', 'tel', 'number'].includes(type);
    });

    const candidates = inputs.map(el => ({ el, text: fieldText(el) })).filter(x =>
      /name|fullname|first|last|surname|attendee|holder|visitor|customer|ชื่อ|นามสกุล|ผู้เข้าชม|ผู้ถือบัตร/.test(x.text)
    );

    const filled = [];
    const parts = name.split(/\s+/).filter(Boolean);
    const first = parts[0] || name;
    const last = parts.slice(1).join(' ');

    function set(el, value) {
      if (!el || !value) return;
      el.focus();
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      filled.push({ id: el.id || '', name: el.name || '', value });
    }

    if (candidates.length === 1) {
      set(candidates[0].el, name);
    } else if (candidates.length > 1) {
      const firstField = candidates.find(x => /first|given|ชื่อ/.test(x.text) && !/last|surname|นามสกุล/.test(x.text));
      const lastField = candidates.find(x => /last|surname|family|นามสกุล/.test(x.text));
      if (firstField) set(firstField.el, first);
      if (lastField) set(lastField.el, last || first);
      if (!filled.length) set(candidates[0].el, name);
    }

    return { filled, candidateCount: candidates.length };
  }, fullName);

  if (!result.filled.length) {
    console.log(`✗ Registration name field not found (${result.candidateCount} candidates)`);
    return false;
  }

  console.log(`→ Filled name: ${result.filled.map(f => f.name || f.id || 'field').join(', ')}`);

  const clicked = await page.evaluate(() => {
    const isVisible = el => {
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null;
    };
    const controls = Array.from(document.querySelectorAll('button,input[type="button"],input[type="submit"],a'));
    const target = controls.find(el => {
      if (!isVisible(el)) return false;
      const text = (el.textContent || el.value || '').trim().toLowerCase();
      return /บันทึก|save|continue|next|ต่อไป|ยืนยัน|confirm/.test(text);
    });
    if (!target) return '';
    target.click();
    return (target.textContent || target.value || '').trim();
  });

  if (clicked) {
    console.log(`→ Clicked registration button: ${clicked}`);
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  } else {
    console.log('✗ Registration save button not found');
  }

  return true;
}

async function main() {
  const browser = await chromium.connectOverCDP(process.env.CDP_URL || 'http://127.0.0.1:9222', { timeout: 10000 }).catch(() => {
    console.error('✗ Edge CDP not available. Start Edge with --remote-debugging-port=9222'); process.exit(1);
  });
  const ctx = browser.contexts()[0];
  const page = await createWindowPage(browser, ctx);
  page.on('dialog', async dialog => {
    console.log(`✗ Dialog: ${dialog.message()}`);
    await dialog.dismiss().catch(() => {});
  });

  const initialZone = (() => { try { const p = new URL(URL_ARG).hash.split('#'); return p.length > 1 ? p[p.length - 1] : null; } catch(e) { return null; } })();
  const initialRound = (() => { try { return new URL(URL_ARG).searchParams.get('rdId'); } catch(e) { return null; } })();

  console.log('→ Opening...');
  await page.goto(URL_ARG, { waitUntil: 'commit', timeout: 15000 }).catch(() => {});

  let targetSeatId = null;
  let hops = 10;
  while (hops-- > 0) {
    const url = page.url();
    const body = await page.textContent('body').catch(() => '');

    if (url.includes('signin') || body.includes('Please sign in')) { console.log('✗ NOT_LOGGED_IN'); return; }
    if (body.includes('ปิดจำหน่าย') || url.includes('/concert/')) { console.log('✗ CLOSE_SALE'); return; }

    if (url.includes('verify_condition')) {
      console.log('→ T&C...');
      await page.waitForSelector('#rdagree', { timeout: 3000 }).catch(() => {});
      await page.evaluate(() => { const c = document.getElementById('rdagree'); if (c) c.checked = true; document.getElementById('btn_verify')?.click(); });
      await page.waitForURL('**/zones.php**', { timeout: 6000 }).catch(() => {});
      continue;
    }

    if (url.includes('zones.php')) {
      await page.waitForFunction(() => !!document.frm?.k?.value && document.querySelectorAll('area').length > 0, { timeout: 5000 }).catch(() => {});
      const pd = await page.evaluate(() => {
        const base = location.origin + location.pathname.replace(/\/[^/]+$/, '/');
        const k = document.frm?.k?.value || '';
        const sel = document.getElementById('rdId');
        const rounds = sel?.options ? Array.from(sel.options).filter(o => o.value).map(o => o.value) : [];
        const zones = [...new Set(Array.from(document.querySelectorAll('area')).map(a =>
          (a.getAttribute('href') || a.href || '').split('#').pop()).filter(Boolean))];
        return { k, base, rounds, zones };
      });
      if (!pd.k) { console.log('✗ No session'); return; }
      if (!pd.rounds.length || !pd.zones.length) { console.log('✗ No rounds/zones'); return; }

      const round = initialRound && pd.rounds.includes(initialRound) ? initialRound : pd.rounds[0];
      let zoneList = filterZones(pd.zones, ZONE_SPEC);
      if (ZONE_SPEC) console.log(`  Zone filter: ${zoneList.length}/${pd.zones.length}`);
      if (!zoneList.length) {
        console.log('  Zone filter matched nothing - using all zones');
        zoneList = pd.zones;
      }
      const beforeExcept = zoneList.length;
      zoneList = exceptZones(zoneList, EXCEPT_SPEC);
      if (EXCEPT_SPEC && zoneList.length !== beforeExcept)
        console.log(`  Excluded ${beforeExcept - zoneList.length} zones`);
      if (initialZone && zoneList.includes(initialZone))
        zoneList = [initialZone, ...zoneList.filter(z => z !== initialZone)];

      let found = null;
      let attempt = 0;
      let scanOffset = 0;
      while (!found) {
        attempt++;
        const scanZones = WATCH && zoneList.length > SCAN_BATCH_SIZE
          ? Array.from({ length: SCAN_BATCH_SIZE }, (_, i) => zoneList[(scanOffset + i) % zoneList.length])
          : zoneList;
        const from = scanOffset + 1;
        const rawTo = scanOffset + scanZones.length;
        const rangeLabel = rawTo <= zoneList.length
          ? `${from}-${rawTo}/${zoneList.length}`
          : `${from}-${zoneList.length}+1-${rawTo - zoneList.length}/${zoneList.length}`;
        console.log(WATCH && zoneList.length > SCAN_BATCH_SIZE
          ? `→ Scan #${attempt}: ${rangeLabel} (${scanZones.length} parallel)`
          : `→ Scan #${attempt}: ${scanZones.length} parallel`);
        const started = Date.now();

        found = await page.evaluate(async ({ base, k, zones, round, batchSize }) => {
          async function check(zone) {
            try {
              const r = await fetch(`${base}fixed.php?k=${k}&zone=${zone}&round=${round}&_=${Date.now()}`, { cache: 'no-store' });
              const html = await r.text();
              const doc = new DOMParser().parseFromString(html, 'text/html');
              const first = doc.querySelector('.seatuncheck');
              if (first) {
                const count = doc.querySelectorAll('.seatuncheck').length;
                return { zone, seats: count, seatId: first.id || '' };
              }
            } catch(e) {
              // Ignore failed checks.
            }
            throw new Error('no seats');
          }

          for (let i = 0; i < zones.length; i += batchSize) {
            try { return await Promise.any(zones.slice(i, i + batchSize).map(check)); }
            catch(e) { /* Try next batch. */ }
          }
          return null;
        }, { base: pd.base, k: pd.k, zones: scanZones, round, batchSize: SCAN_BATCH_SIZE });

        if (found) break;
        if (WATCH && zoneList.length > SCAN_BATCH_SIZE) scanOffset = (scanOffset + SCAN_BATCH_SIZE) % zoneList.length;
        const ms = Date.now() - started;
        console.log(`  ยังไม่เจอ (${ms}ms)${WATCH ? ' - retrying' : ''}`);
        if (!WATCH) { console.log('✗ No seats in selected zones'); return; }
        await sleep(RETRY_MS);
      }

      console.log(`→ ${found.zone} (${found.seats} seats)`);
      targetSeatId = found.seatId || null;

      await page.evaluate(({ base, k, zone, round }) => {
        location.href = `${base}fixed.php?k=${k}&zone=${zone}&round=${round}`;
      }, { base: pd.base, k: pd.k, zone: found.zone, round });
      try { await page.waitForURL('**/fixed.php**', { timeout: 15000 }); } catch {}
      continue;
    }

    if (url.includes('fixed.php')) {
      if (targetSeatId) await page.waitForSelector(cssId(targetSeatId), { timeout: 3000 }).catch(() => {});
      else await page.waitForSelector('.seatuncheck', { timeout: 3000 }).catch(() => {});

      const seats = await page.evaluate(id => {
        const preferred = id ? document.getElementById(id) : null;
        const source = preferred ? [preferred] : Array.from(document.querySelectorAll('.seatuncheck'));
        return source.map(e => ({ id: e.id, title: e.closest('td')?.getAttribute('title') || '' }));
      }, targetSeatId);
      if (!seats.length) { console.log('✗ No seats here'); return; }

      for (let i = 0; i < Math.min(SEATS_WANTED, seats.length); i++) {
        await page.evaluate(id => { document.getElementById(id)?.closest('td')?.click(); }, seats[i].id);
        await page.waitForFunction(count => document.querySelectorAll('input[name="chkSeats[]"]').length >= count, i + 1, { timeout: 2000 }).catch(() => {});
      }

      const chk = await page.evaluate(() => {
        const els = document.querySelectorAll('input[name="chkSeats[]"]');
        return { count: els.length, values: Array.from(els).map(i => i.value) };
      });
      if (!chk.count) { console.log('✗ Selection failed'); return; }
      console.log(`  ${chk.values.join(', ')}`);

      await page.evaluate(() => {
        const btn = document.getElementById('booknow') || document.getElementById('bookmnow');
        if (!btn) return;
        if (window.jQuery) window.jQuery(btn).trigger('click');
        else btn.click();
      });
      await page.waitForURL('**/enroll.php**', { timeout: 5000 }).catch(() => {});
      if (page.url().includes('enroll.php') && TICKET_NAME) {
        await fillRegistrationName(page, TICKET_NAME);
      }
      console.log('✓ ' + page.url().substring(0, 80));
      break;
    }

    if (url.includes('enroll.php')) {
      if (TICKET_NAME) await fillRegistrationName(page, TICKET_NAME);
      console.log('✓ Checkout!');
      break;
    }
    console.log('? ' + url.substring(0, 80));
    break;
  }
}

main()
  .then(() => process.exit(0))
  .catch(e => {
    console.error('✗ ' + e.message);
    process.exit(1);
  });
