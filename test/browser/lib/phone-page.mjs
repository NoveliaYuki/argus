// A phone's page for the checks of the pages and of back (mobile-pages.mjs,
// mobile-back.mjs): its size with touch, opening an address, pressing and
// going back by a finger, waiting until the page is at rest, and the 44 px
// rule for what a finger has to hit.

import { sleep } from './harness.mjs';

// Counts the requests still out, so that rest() waits for what they bring.
const PENDING = `(() => { const real = window.fetch.bind(window); window.__pending = 0; window.fetch = (...a) => { window.__pending++; return real(...a).finally(() => window.__pending--); }; })();`;

// Resolves when the page is at rest: for 120 ms no request out, no step in the
// history, nothing added, shown or hidden and no animation with an end running.
const REST = `new Promise((done) => {
  const start = performance.now();
  let since = start, was = '';
  const seen = () => { since = performance.now(); };
  const mo = new MutationObserver(seen);
  mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'open', 'data-sheet'] });
  addEventListener('popstate', seen);
  const tick = () => {
    const is = location.hash + history.length + JSON.stringify(history.state);
    if (is !== was || window.__pending > 0 || document.getAnimations().some((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().endTime !== Infinity)) seen();
    was = is;
    const now = performance.now();
    if (now - since >= 120 || now - start >= 3000) { mo.disconnect(); removeEventListener('popstate', seen); done(true); } else setTimeout(tick, 20);
  };
  tick();
})`;

// Every control a finger has to hit, on what is shown now. A check box counts
// with its label, a row's title with its row. Left out: the diagram (its own
// work), links inside running text, and the drag handles.
const SMALL = `(() => {
  const out = [];
  for (const el of document.querySelectorAll('button, a[href], input, select, textarea, summary, [role="button"], [role="tab"], [role="radio"], [role="option"], [role="menuitem"]')) {
    if (el.closest('.ag-cv, .ag-controls, .markdown-body p, .markdown-body li, .markdown-body td, .md, .mem-md, .skip-link, .brand, [inert], [hidden], [role="separator"], .mem-c3-canvas')) continue;
    if (el.disabled || el.matches('[role="separator"], .gh-copy, .anchor') || !el.getClientRects().length) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility !== 'visible' || Number(cs.opacity) === 0 && !el.matches('input')) continue;
    let t = el;
    if (el.matches('input[type="checkbox"], input[type="radio"]')) t = el.closest('label') || el;
    else if (el.matches('.ctr-name, .pr-row-link')) t = el.closest('.ctr-row, .gh-box-row');
    const r = t.getBoundingClientRect();
    if (r.right <= 0 || r.left >= innerWidth || r.width < 2) continue;
    if (r.width < 43.5 || r.height < 43.5) out.push(el.tagName.toLowerCase() + '.' + String(el.className).split(' ').join('.') + ' "' + (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24) + '" ' + Math.round(r.width) + 'x' + Math.round(r.height));
  }
  return [...new Set(out)].slice(0, 12);
})()`;

/**
 * Drives the pages as a phone does: a finger, the device's size and the back
 * button.
 * @param {import('./harness.mjs').Harness} h with its browser started
 * @param {string} base where an address opens by default
 */
export async function phonePage(h, base) {
  const E = (x) => h.evaluate(x);
  await h.page('Page.addScriptToEvaluateOnNewDocument', { source: PENDING });
  const rest = () => E(REST);
  // Waits until the async test holds, at most ms; says whether it did.
  const till = async (test, ms = 5000) => {
    for (const end = Date.now() + ms; ; await sleep(50)) {
      if (await test()) return true;
      if (Date.now() >= end) return false;
    }
  };
  const device = async (w, hgt, touch = true) => {
    await h.page('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 1 });
    await h.page('Emulation.setDeviceMetricsOverride', { width: w, height: hgt, deviceScaleFactor: 1, mobile: touch });
  };
  const open = async (hash, at = base) => {
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url: at + hash });
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.section.is-current .section-body > *')`,
      20000,
    );
    await rest();
    // Chrome keeps 50 entries at most: without this history.length stops growing.
    await h.page('Page.resetNavigationHistory');
  };
  const touch = (type, x, y) => h.page('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const at = (sel) =>
    E(
      `(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n) return null; n.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = n.getBoundingClientRect(); return r.width ? [r.left + r.width / 2, r.top + r.height / 2] : null; })()`,
    );
  const press = async (sel, ms = 0, where = null) => {
    const p = where || (await at(sel));
    if (!p) throw new Error('nothing to touch at ' + sel);
    await touch('touchStart', ...p);
    if (ms) await sleep(ms);
    await touch('touchEnd', ...p);
    await rest();
  };
  // The system's back, to where the page has taken it.
  const back = async () => {
    await E(
      `new Promise((done) => { const t = setTimeout(done, 3000); addEventListener('popstate', () => { clearTimeout(t); done(); }, { once: true }); history.back(); })`,
    );
    await rest();
  };
  const hash = () => E('location.hash');
  const sheet = () => E(`(document.querySelector('.mem-main') || { dataset: {} }).dataset.sheet || ''`);

  const targets = async (name) => {
    const bad = await E(SMALL);
    h.check(`touch: every control is at least 44 px: ${name}`, bad.length === 0, bad.join('; '));
  };

  return { device, open, touch, at, press, back, rest, till, hash, sheet, targets };
}
