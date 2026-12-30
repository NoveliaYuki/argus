// Pull down to refresh, for the installed app and any touch screen: an
// installed app has no reload button and the browser's own pull-down gesture
// is switched off there (app/mobile.css, overscroll-behavior). Drag the top
// of a tab down past 72 px and let go: the data is read again at once
// (the Agents feed on that page, the work feed elsewhere) and a small pill
// says so. Nothing else is touched: the page's data also refreshes by itself
// and every tab has a Refresh button as well.
//
// Only a touch that starts while the tab is scrolled to the top, outside a
// text field or a box that scrolls sideways, counts; a horizontal swipe or a
// scroll upwards cancels it.

import { refresh as refreshWork } from '../v3/work-store.js';
import { refresh as refreshAgents } from '../v3/data.js';

const THRESHOLD = 72;
const MAX_PULL = 140;
const MIN_BUSY_MS = 600;

let pill = /** @type {HTMLElement | null} */ (null);
let startY = 0;
let startX = 0;
let pulling = false;
let armed = false;
let busy = false;
let dy = 0;

function ensurePill() {
  if (pill) return pill;
  pill = document.createElement('div');
  pill.className = 'ptr';
  pill.setAttribute('role', 'status');
  pill.setAttribute('aria-live', 'polite');
  pill.dataset.state = 'idle';
  pill.innerHTML = '<span class="ptr-dot" aria-hidden="true"></span><span class="ptr-text"></span>';
  document.body.append(pill);
  return pill;
}

/**
 * @param {string} state
 * @param {string} text
 * @param {number} offset
 */
function show(state, text, offset) {
  const p = ensurePill();
  p.dataset.state = state;
  /** @type {HTMLElement} */ (p.querySelector('.ptr-text')).textContent = text;
  p.style.transform = 'translate(-50%, ' + (offset - 48) + 'px)';
}

// Whether this box is scrolled down, or scrolls sideways, and so keeps the touch.
function keepsTouch(/** @type {Element} */ n) {
  const o = getComputedStyle(n);
  if ((o.overflowY === 'auto' || o.overflowY === 'scroll') && n.scrollTop > 0) return true;
  return (o.overflowX === 'auto' || o.overflowX === 'scroll') && n.scrollWidth > n.clientWidth;
}

function scroller(/** @type {Element} */ target) {
  const body = target.closest && target.closest('.section.is-current .section-body, .section-body');
  if (!body) return null;
  // Anything between the touch and the tab may keep the touch.
  for (let n = /** @type {Element | null} */ (target); n && n !== body; n = n.parentElement) {
    if (keepsTouch(n)) return null;
  }
  return body.scrollTop <= 0 ? body : null;
}

function onStart(/** @type {TouchEvent} */ e) {
  // A second finger ends a pull: its release will not hide the pill.
  if (pulling) show('idle', '', 0);
  armed = false;
  pulling = false;
  if (busy || e.touches.length !== 1) return;
  const t = /** @type {Element} */ (e.target);
  if (!t.closest || t.closest('input, textarea, select, [contenteditable], .rail, .topbar, dialog, [role="dialog"], .mem-main')) return;
  if (document.body.classList.contains('rail-open')) return;
  if (!scroller(t)) return;
  startY = e.touches[0].clientY;
  startX = e.touches[0].clientX;
  armed = true;
}

function onMove(/** @type {TouchEvent} */ e) {
  if (!armed || busy) return;
  const y = e.touches[0].clientY - startY;
  const x = e.touches[0].clientX - startX;
  if (!pulling) {
    if (y < -6 || Math.abs(x) > Math.abs(y) + 4) {
      armed = false;
      return;
    }
    if (y < 10) return;
    pulling = true;
  }
  dy = Math.min(MAX_PULL, y * 0.55);
  show(y >= THRESHOLD ? 'ready' : 'pull', y >= THRESHOLD ? 'Release to refresh' : 'Pull to refresh', Math.min(dy, 56));
}

/**
 * @param {TouchEvent} e
 * @param {boolean} cancelled
 */
function release(e, cancelled) {
  const wasPulling = pulling;
  const y = e && e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientY - startY : 0;
  armed = false;
  pulling = false;
  if (!wasPulling) return;
  if (cancelled || y < THRESHOLD) {
    show('idle', '', 0);
    return;
  }
  run();
}

/** Reads the data again. The tab's own reader is the one asked. */
export function pullRefresh() {
  return run();
}

function run() {
  if (busy) return Promise.resolve();
  busy = true;
  show('busy', 'Refreshing', 20);
  const started = Date.now();
  const reader = /** @type {() => Promise<unknown>} */ (document.body.dataset.section === 'agents' ? refreshAgents : refreshWork);
  return Promise.resolve()
    .then(reader)
    .catch(() => {})
    .then(() => new Promise((r) => setTimeout(r, Math.max(0, MIN_BUSY_MS - (Date.now() - started)))))
    .then(() => {
      busy = false;
      show('idle', '', 0);
      document.dispatchEvent(new CustomEvent('am:refreshed'));
    });
}

document.addEventListener('touchstart', onStart, { passive: true });
document.addEventListener('touchmove', onMove, { passive: true });
document.addEventListener('touchend', (e) => release(e, false), { passive: true });
document.addEventListener('touchcancel', (e) => release(e, true), { passive: true });
