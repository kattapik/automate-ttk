require('./env');
const { chromium } = require('playwright');

const rawArgs = process.argv.slice(2);
const URL_ARG = rawArgs.find((a) => !a.startsWith('--'));
if (!URL_ARG) {
  console.error('Usage: node auto_book.js <url>');
  process.exit(1);
}
const ZONE_SPEC = rawArgs.find((a, i) => i > 0 && !a.startsWith('--')) || '';
const WATCH = rawArgs.includes('--watch');
const nameArgIndex = rawArgs.indexOf('--name');
const TICKET_NAME = nameArgIndex >= 0 ? (rawArgs[nameArgIndex + 1] || '').trim() : '';
const exceptArgIndex = rawArgs.indexOf('--except');
const EXCEPT_SPEC = exceptArgIndex >= 0 ? (rawArgs[exceptArgIndex + 1] || '').trim() : '';
const RETRY_MS = parseInt(process.env.RETRY_MS) || 120;
const SCAN_BATCH_SIZE = 16;
const SEATS_WANTED = parseInt(process.env.SEATS_WANTED) || 1;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function filterZones(allZones, spec) {
  if (!spec || !spec.trim()) return allZones;
  const byUpper = new Map(allZones.map((z) => [z.toUpperCase(), z]));
  const selected = [];
  const add = (z) => {
    if (z && !selected.includes(z)) selected.push(z);
  };

  for (const rawToken of spec.split(',')) {
    const token = rawToken.trim();
    if (!token) continue;

    if (token.includes(':')) {
      const [startRaw, endRaw] = token.split(':').map((s) => s.trim().toUpperCase());
      const start = allZones.findIndex((z) => z.toUpperCase() === startRaw);
      const end = allZones.findIndex((z) => z.toUpperCase() === endRaw);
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
  const except = spec
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  if (!except.length) return allZones;
  return allZones.filter((z) => !except.includes(z.toUpperCase()));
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
    } catch (e) {
      // Fallback to normal tab.
    }
  }
  return ctx.newPage();
}

async function fillRegistrationName(page, fullName) {
  if (!fullName) return false;
  await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});

  const exact = await page.evaluate((name) => {
    const fullNameInput =
      document.getElementById('txt_fullname_0') || document.querySelector('input[name="txt_fullname[]"]');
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
    const isVisible = (el) => {
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null;
    };
    const fieldText = (el) => {
      const esc = (v) => (window.CSS?.escape ? CSS.escape(v) : String(v).replace(/"/g, '\\"'));
      const label = el.id ? document.querySelector(`label[for="${esc(el.id)}"]`) : null;
      const wrap = el.closest('label,.form-group,.row,.col,.input-group,li,div');
      return [
        el.id,
        el.name,
        el.placeholder,
        el.getAttribute('aria-label'),
        label?.textContent,
        wrap?.textContent,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
    };

    const inputs = Array.from(document.querySelectorAll('input,textarea')).filter((el) => {
      const type = (el.type || '').toLowerCase();
      return (
        isVisible(el) &&
        !el.disabled &&
        !el.readOnly &&
        !['hidden', 'radio', 'checkbox', 'button', 'submit', 'file', 'tel', 'number'].includes(type)
      );
    });

    const candidates = inputs
      .map((el) => ({ el, text: fieldText(el) }))
      .filter((x) =>
        /name|fullname|first|last|surname|attendee|holder|visitor|customer|ชื่อ|นามสกุล|ผู้เข้าชม|ผู้ถือบัตร/.test(
          x.text,
        ),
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
      const firstField = candidates.find(
        (x) => /first|given|ชื่อ/.test(x.text) && !/last|surname|นามสกุล/.test(x.text),
      );
      const lastField = candidates.find((x) => /last|surname|family|นามสกุล/.test(x.text));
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

  console.log(`→ Filled name: ${result.filled.map((f) => f.name || f.id || 'field').join(', ')}`);

  const clicked = await page.evaluate(() => {
    const isVisible = (el) => {
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null;
    };
    const controls = Array.from(
      document.querySelectorAll('button,input[type="button"],input[type="submit"],a'),
    );
    const target = controls.find((el) => {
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

const startUrl = new URL(URL_ARG);
function isPayment(raw) {
  const url = new URL(raw);
  const localFixture = startUrl.hostname === '127.0.0.1' && url.origin === startUrl.origin;
  return (
    (localFixture || url.origin === 'https://booking.thaiticketmajor.com') &&
    /\/paymentall\.php\/?$/i.test(url.pathname)
  );
}
const rejectedSeat =
  /กรุณาเลือกจำนวนบัตรใหม่|please select (?:the )?number of seat(?:s|\(s\))?|ที่นั่ง.{0,70}(?:ถูกจอง|ไม่ว่าง)|seat.{0,60}(?:already (?:taken|booked|reserved)|no longer available)/i;
class RetryBooking extends Error {}
function retry(reason) {
  throw new RetryBooking(reason);
}

async function main() {
  const browser = await chromium
    .connectOverCDP(process.env.CDP_URL || 'http://127.0.0.1:9222', { timeout: 10000 })
    .catch(() => {
      console.error('✗ Edge CDP not available. Start Edge with --remote-debugging-port=9222');
      process.exit(1);
    });
  const ctx = browser.contexts()[0];
  const page = await createWindowPage(browser, ctx);
  let rejection = '';
  let submitted = false;
  page.setDefaultTimeout(6000);
  page.on('dialog', async (dialog) => {
    console.log(`✗ Dialog: ${dialog.message()}`);
    if (rejectedSeat.test(dialog.message())) rejection = dialog.message();
    await dialog.dismiss().catch(() => {});
  });

  const initialZone = (() => {
    try {
      const p = new URL(URL_ARG).hash.split('#');
      return p.length > 1 ? p[p.length - 1] : null;
    } catch (e) {
      return null;
    }
  })();
  const initialRound = (() => {
    try {
      return new URL(URL_ARG).searchParams.get('rdId');
    } catch (e) {
      return null;
    }
  })();

  console.log('→ Opening...');
  let failures = 0;
  let uncertainSubmits = 0;
  while (!page.isClosed()) {
    if (isPayment(page.url())) {
      console.log('✓ ถึงหน้าชำระเงิน');
      return;
    }
    submitted = false;
    rejection = '';
    try {
      await page.goto(URL_ARG, { waitUntil: 'domcontentloaded', timeout: 8000 });

      let targetSeatId = null;
      let hops = 10;
      while (hops-- > 0) {
        const url = page.url();
        if (isPayment(url)) {
          console.log('✓ ถึงหน้าชำระเงิน');
          return;
        }
        if (rejection) retry(rejection);
        const body = await page.textContent('body', { timeout: 5000 });

        if (
          new URL(url).origin !== startUrl.origin &&
          !/^https:\/\/(?:www|booking)\.thaiticketmajor\.com$/.test(new URL(url).origin)
        )
          throw Error('กรุณาตรวจสอบหน้าที่เปิดในเบราว์เซอร์');
        if (url.includes('signin') || body.includes('Please sign in')) {
          console.log('✗ NOT_LOGGED_IN');
          return;
        }
        if (body.includes('ปิดจำหน่าย')) {
          console.log('✗ CLOSE_SALE');
          return;
        }

        if (url.includes('verify_condition')) {
          console.log('→ T&C...');
          await page.waitForSelector('#rdagree', { timeout: 3000 }).catch(() => {});
          await page.evaluate(() => {
            const c = document.getElementById('rdagree');
            if (c) c.checked = true;
            document.getElementById('btn_verify')?.click();
          });
          await page.waitForURL('**/zones.php**', { timeout: 6000 }).catch(() => {});
          continue;
        }

        if (url.includes('zones.php')) {
          await page.waitForFunction(
            () => !!document.frm?.k?.value && document.querySelectorAll('area').length > 0,
            undefined,
            { timeout: 5000 },
          );
          const pd = await page.evaluate(() => {
            const base = location.origin + location.pathname.replace(/\/[^/]+$/, '/');
            const k = document.frm?.k?.value || '';
            const sel = document.getElementById('rdId');
            const rounds = sel?.options
              ? Array.from(sel.options)
                  .filter((o) => o.value)
                  .map((o) => o.value)
              : [];
            const zones = [
              ...new Set(
                Array.from(document.querySelectorAll('area'))
                  .map((a) => (a.getAttribute('href') || a.href || '').split('#').pop())
                  .filter(Boolean),
              ),
            ];
            return { k, base, rounds, zones };
          });
          if (!pd.k) {
            retry('หน้าโซนยังไม่พร้อม');
          }
          if (!pd.rounds.length || !pd.zones.length) {
            retry('โหลดรอบหรือผังโซนไม่สำเร็จ');
          }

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
            zoneList = [initialZone, ...zoneList.filter((z) => z !== initialZone)];

          let found = null;
          let attempt = 0;
          let scanOffset = 0;
          while (!found) {
            attempt++;
            const scanZones =
              WATCH && zoneList.length > SCAN_BATCH_SIZE
                ? Array.from(
                    { length: SCAN_BATCH_SIZE },
                    (_, i) => zoneList[(scanOffset + i) % zoneList.length],
                  )
                : zoneList;
            const from = scanOffset + 1;
            const rawTo = scanOffset + scanZones.length;
            const rangeLabel =
              rawTo <= zoneList.length
                ? `${from}-${rawTo}/${zoneList.length}`
                : `${from}-${zoneList.length}+1-${rawTo - zoneList.length}/${zoneList.length}`;
            console.log(
              WATCH && zoneList.length > SCAN_BATCH_SIZE
                ? `→ Scan #${attempt}: ${rangeLabel} (${scanZones.length} parallel)`
                : `→ Scan #${attempt}: ${scanZones.length} parallel`,
            );
            const started = Date.now();

            found = await page.evaluate(
              async ({ base, k, zones, round, batchSize }) => {
                async function check(zone) {
                  try {
                    const r = await fetch(
                      `${base}fixed.php?k=${k}&zone=${zone}&round=${round}&_=${Date.now()}`,
                      { cache: 'no-store', signal: AbortSignal.timeout(6000) },
                    );
                    const html = await r.text();
                    const doc = new DOMParser().parseFromString(html, 'text/html');
                    const first = doc.querySelector('.seatuncheck');
                    if (first) {
                      const count = doc.querySelectorAll('.seatuncheck').length;
                      return { zone, seats: count, seatId: first.id || '' };
                    }
                  } catch (e) {
                    throw new Error('scan failed');
                  }
                  throw new Error('no seats');
                }

                for (let i = 0; i < zones.length; i += batchSize) {
                  try {
                    return await Promise.any(zones.slice(i, i + batchSize).map(check));
                  } catch (e) {
                    if (e.errors?.every((err) => err.message === 'scan failed')) return { failed: true };
                  }
                }
                return null;
              },
              { base: pd.base, k: pd.k, zones: scanZones, round, batchSize: SCAN_BATCH_SIZE },
            );

            if (found?.failed) retry('โหลดผังที่นั่งไม่สำเร็จ');
            if (page.url() !== url || rejection) retry(rejection || 'เว็บเปลี่ยนหน้าระหว่างค้นหา');
            if (found) break;
            if (WATCH && zoneList.length > SCAN_BATCH_SIZE)
              scanOffset = (scanOffset + SCAN_BATCH_SIZE) % zoneList.length;
            const ms = Date.now() - started;
            console.log(`  ยังไม่เจอ (${ms}ms)${WATCH ? ' - retrying' : ''}`);
            if (!WATCH) {
              console.log('✗ No seats in selected zones');
              return;
            }
            await sleep(RETRY_MS);
          }

          console.log(`→ ${found.zone} (${found.seats} seats)`);
          targetSeatId = found.seatId || null;

          await page.evaluate(
            ({ base, k, zone, round }) => {
              location.href = `${base}fixed.php?k=${k}&zone=${zone}&round=${round}`;
            },
            { base: pd.base, k: pd.k, zone: found.zone, round },
          );
          await page.waitForURL('**/fixed.php**', { waitUntil: 'domcontentloaded', timeout: 6000 });
          continue;
        }

        if (url.includes('fixed.php')) {
          await page.locator('.seatuncheck[id]').first().waitFor({ state: 'attached', timeout: 4000 });
          const seats = await page
            .locator('.seatuncheck[id]')
            .evaluateAll(
              (nodes, preferred) =>
                nodes.map((n) => n.id).sort((a, b) => Number(b === preferred) - Number(a === preferred)),
              targetSeatId,
            );
          if (seats.length < SEATS_WANTED) retry('จำนวนที่นั่งว่างไม่พอแล้ว');
          for (const [index, id] of seats.slice(0, SEATS_WANTED).entries()) {
            if (rejection) retry(rejection);
            const clicked = await page.evaluate((id) => {
              const seat = document.getElementById(id);
              const cell = seat?.matches('.seatuncheck') && seat.closest('td');
              if (!cell) return false;
              cell.click();
              return true;
            }, id);
            if (!clicked) retry('ที่นั่งที่เลือกไม่ว่างแล้ว');
            await page.waitForFunction(
              (n) => document.querySelectorAll('input[name="chkSeats[]"]').length === n,
              index + 1,
              { timeout: 2500 },
            );
          }
          if (rejection) retry(rejection);
          const values = await page
            .locator('input[name="chkSeats[]"]')
            .evaluateAll((nodes) => nodes.map((n) => n.value.trim()).filter(Boolean));
          if (new Set(values).size !== SEATS_WANTED || page.url() !== url) retry('ยืนยันจำนวนบัตรไม่ได้');
          await page.locator('#booknow:visible, #bookmnow:visible').first().waitFor({ timeout: 4000 });
          submitted = true;
          await page.evaluate(() => {
            const btn = document.getElementById('booknow') || document.getElementById('bookmnow');
            if (!btn) return;
            if (window.jQuery) window.jQuery(btn).trigger('click');
            else btn.click();
          });
          const deadline = Date.now() + 8000;
          while (Date.now() < deadline) {
            if (isPayment(page.url())) {
              console.log('✓ ถึงหน้าชำระเงิน');
              return;
            }
            if (rejection) retry(rejection);
            const here = new URL(page.url());
            if (/\/enroll\.php$/i.test(here.pathname)) break;
            if (here.origin !== startUrl.origin || /signin|login|captcha/i.test(here.pathname))
              throw Error('กรุณาตรวจสอบการเข้าสู่ระบบหรือการยืนยันตัวตนในแท็บจอง');
            const notice = await page
              .locator(
                '[role=alert]:visible, [role=dialog]:visible, #popup_alert:visible, .swal2-popup:visible',
              )
              .allTextContents();
            rejection = notice.find((text) => rejectedSeat.test(text)) || '';
            if (rejection) retry(rejection);
            await sleep(150);
          }
          if (!/\/enroll\.php$/i.test(new URL(page.url()).pathname)) retry('ยังไม่ถึงหน้าชำระเงินหลังส่งจอง');
          continue;
        }
        if (/\/enroll\.php$/i.test(new URL(url).pathname)) {
          if (!TICKET_NAME || !(await fillRegistrationName(page, TICKET_NAME)))
            throw Error('กรุณาลงทะเบียนผู้ถือบัตรในแท็บจอง');
          await page.waitForURL(isPayment, { timeout: 8000, waitUntil: 'commit' });
          console.log('✓ ถึงหน้าชำระเงิน');
          return;
        }
        if (/^(?:\/|.*\/(?:home|index)(?:\.php|\.html)?\/?|\/concert\/.*)$/i.test(new URL(url).pathname))
          retry('เว็บกลับหน้าแรก');
        throw Error('กรุณาตรวจสอบหน้าจองในเบราว์เซอร์');
      }
      retry('ขั้นตอนจองวนซ้ำ');
    } catch (error) {
      if (isPayment(page.url())) {
        console.log('✓ ถึงหน้าชำระเงิน');
        return;
      }
      const transient =
        rejection ||
        error instanceof RetryBooking ||
        error.name === 'TimeoutError' ||
        /execution context was destroyed|navigation|net::ERR_(?:TIMED_OUT|CONNECTION_RESET)/i.test(
          error.message,
        );
      if (!WATCH || !transient || page.isClosed()) throw error;
      if (submitted && !rejection && ++uncertainSubmits >= 3)
        throw Error('ส่งจองแล้วแต่ยืนยันผลไม่ได้ 3 ครั้ง กรุณาตรวจรายการในเบราว์เซอร์ก่อนเริ่มใหม่');
      failures++;
      const delay = failures % 3 === 0 ? 15000 : 1000;
      console.log(
        'Retry: ' + (rejection || error.message.split('\n')[0]) + ' • เริ่มค้นใหม่ใน ' + delay / 1000 + ' วินาที',
      );
      await sleep(delay);
    }
  }
  throw Error('แท็บจองถูกปิด');
}
main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('✗ ' + e.message);
    process.exit(1);
  });
