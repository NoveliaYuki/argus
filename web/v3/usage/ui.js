// Small building blocks of the v3 Usage and System pages (the "ops" pages):
// cards, tables, number and time formats, one floating tooltip for the
// hand-made SVG charts, a chart that redraws itself when its box changes
// width, and the drawing of a page of cards.
//
// Numbers are never rounded in a tooltip or a table: the exact figure is
// written with thousands separators ("12,345,678"); only the compact form in
// a label ("12.3 M") is rounded.

import { el, svgEl, now, MONTHS, WEEKDAYS } from '../../app/util.js';
import { sadSlime, sadNote, lostState, saysLost } from '../../app/shell.js';
import { swapCards } from '../data.js';

export { el, now };

/**
 * svg('rect', {x: 1}, children...) builds an SVG element (class goes in attrs).
 * @param {string} tag
 * @param {Record<string, string | number>} [attrs]
 * @param {...unknown} children
 */
export function svg(tag, attrs, ...children) {
  const node = svgEl(tag, attrs);
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

/**
 * A number as it is, with thousands separators; "–" where there is none.
 * @param {unknown} n
 */
export const fmtExact = (n) => (typeof n === 'number' && isFinite(n) ? Math.round(n).toLocaleString('en-GB') : '–');

/**
 * 319,800,000 -> "319.8 M"; 12,400 -> "12.4 k"; 812 -> "812".
 * @param {unknown} n
 */
export function fmtTokens(n) {
  if (typeof n !== 'number' || !isFinite(n)) return '–';
  const a = Math.abs(n);
  const f = (v) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)).replace(/\.0+$|(\.\d*[1-9])0+$/, '$1');
  if (a >= 1e9) return f(n / 1e9) + ' B';
  if (a >= 1e6) return f(n / 1e6) + ' M';
  if (a >= 1e3) return f(n / 1e3) + ' k';
  return String(Math.round(n));
}

/**
 * A share in words.
 * @param {unknown} x a percentage
 * @param {number} [digits]
 * @returns {string} "12 %", or "–" where there is no number
 */
export const fmtPct = (x, digits = 0) => (typeof x === 'number' && isFinite(x) ? x.toFixed(digits) + ' %' : '–');

/**
 * "2026-12-20" -> "Sun 20 Dec" (the day is a UTC date; no local time zone shift).
 * @param {string} iso
 * @param {boolean} [short] without the weekday
 */
export function dayLabel(iso, short) {
  const d = new Date(iso + 'T12:00:00Z');
  if (isNaN(d.getTime())) return String(iso);
  const day = d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()];
  return short ? day : WEEKDAYS[d.getUTCDay()] + ' ' + day;
}

/**
 * "2026-12-07" -> "7".
 * @param {string} iso
 */
export const dayNum = (iso) => String(Number(String(iso).slice(8, 10)));

/**
 * 191 s -> "3 min", 11105 -> "3 h 5 min", 273600 -> "3 d 4 h".
 * @param {number} sec
 */
export function span(sec) {
  sec = Math.max(0, Math.floor(sec));
  if (sec < 10) return 'a few seconds';
  if (sec < 60) return sec + ' s';
  const m = Math.floor(sec / 60);
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60);
  if (h < 48) return h + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
  const d = Math.floor(h / 24);
  return d + ' d' + (h % 24 ? ' ' + (h % 24) + ' h' : '');
}

/**
 * 191 -> "3:11", 11105 -> "3:05:05" (a countdown).
 * @param {number} sec
 */
export function clockSpan(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600),
    m = Math.floor((sec % 3600) / 60),
    s = sec % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h ? h + ':' + two(m) + ':' + two(s) : m + ':' + two(s);
}

/**
 * A round top for an axis, its step and its ticks.
 * @param {number} max the highest value drawn
 * @param {number} [count] the most steps
 */
export function niceScale(max, count = 4) {
  if (!(max > 0)) return { max: 1, step: 0.25, ticks: [0, 0.25, 0.5, 0.75, 1] };
  const raw = max / count;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / pow;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pow;
  const top = Math.ceil(max / step - 1e-9) * step;
  const ticks = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { max: top, step, ticks };
}

// With no title (and nothing else for it) a card has no head.
function cardHead({ title, heading, sub, actions }) {
  if (!(title || heading || sub || actions)) return null;
  return el(
    'header.v3o-card-head',
    null,
    heading ? el('h2.v3o-card-title', null, heading) : el('h2.v3o-card-title', { text: title }),
    sub ? el('span.v3o-card-sub', { text: sub }) : null,
    actions ? el('div.v3o-card-actions', null, actions) : null,
  );
}

/**
 * A panel of the page. cols: the grid columns of 12 it spans on a wide screen.
 * @param {{ id?: string, title?: string, heading?: Node | null, sub?: string | null, cols?: number,
 *   actions?: Node | null, children?: (Node | null | false)[], className?: string }} parts
 */
export function card({ id, title, heading, sub, cols = 12, actions, children = [], className = '' }) {
  return el(
    'section.v3o-card' + (className ? '.' + className : ''),
    { id, 'data-cols': cols, 'aria-label': title },
    cardHead({ title, heading, sub, actions }),
    .../** @type {(Node | null | false)[]} */ ([]).concat(children),
  );
}

/** @typedef {{ label: string, num?: boolean, cls?: string, title?: string | null }} Column */

/**
 * A table with a caption (hidden, for screen readers) and numeric columns on the
 * right. A cell of a row is a string or a node.
 * @param {string} caption
 * @param {Column[]} cols
 * @param {unknown[][]} rows
 * @param {{ rowAttrs?: (row: any[]) => Record<string, unknown>, foot?: unknown[], attrs?: Record<string, unknown>, tall?: boolean }} [opts]
 */
export function table(caption, cols, rows, opts = {}) {
  const head = el(
    'tr',
    null,
    ...cols.map((c) => el('th', { scope: 'col', class: (c.num ? 'num ' : '') + (c.cls || ''), title: c.title || null }, c.label)),
  );
  const body = rows.map((r) =>
    el(
      'tr',
      opts.rowAttrs ? opts.rowAttrs(r) : null,
      ...r.map((cell, i) => el('td', { class: (cols[i].num ? 'num ' : '') + (cols[i].cls || ''), 'data-label': cols[i].label }, cell)),
    ),
  );
  const foot = opts.foot
    ? el(
        'tfoot',
        null,
        el('tr', null, ...opts.foot.map((cell, i) => el('td', { class: cols[i].num ? 'num' : '', 'data-label': cols[i].label }, cell))),
      )
    : null;
  const t = el(
    'table.v3o-table',
    opts.attrs || null,
    el('caption.v3o-sr', { text: caption }),
    el('thead', null, head),
    el('tbody', null, ...body),
    foot,
  );
  return el('div.v3o-table-wrap' + (opts.tall ? '.tall' : ''), null, t);
}

/**
 * A short line said in a card.
 * @param {string} text
 * @param {string} [kind] its class
 */
export function note(text, kind) {
  return el('p.v3o-note' + (kind ? '.' + kind : ''), { text });
}

/**
 * A note that says there is nothing to list, with the sad slime in front.
 * @param {string} text
 */
export function noneNote(text) {
  return sadNote(note(text), 24);
}

/**
 * A state in a word, with a mark that helps to see it.
 * @param {string} kind ok, warn, bad, violet, accent or muted
 * @param {string} text
 * @param {string | null} [title]
 */
export function chip(kind, text, title) {
  const marks = { ok: '✓', bad: '!', warn: '◷', violet: '?', accent: '•', muted: '–' };
  return el(
    'span.v3o-chip.' + kind,
    { title: title || null },
    el('span.v3o-mark', { 'aria-hidden': 'true', text: marks[kind] || '•' }),
    text,
  );
}

/**
 * What stands in a card that has nothing: the sad slime and why.
 * @param {string} title
 * @param {string} [text]
 */
export function emptyBlock(title, text) {
  return el(
    'div.v3o-empty',
    { role: 'status' },
    sadSlime({ size: 56, seed: title }),
    el('div.v3o-empty-body', null, el('p.v3o-empty-title', { text: title }), text ? el('p.v3o-empty-text', { text }) : null),
  );
}

let tipNode = /** @type {HTMLElement | null} */ (null);

function tipEl() {
  if (!tipNode) {
    tipNode = el('div.v3o-tip', { role: 'tooltip', hidden: true });
    document.body.append(tipNode);
  }
  return tipNode;
}

/** Puts the charts' tooltip away. */
function hideTip() {
  if (tipNode) tipNode.hidden = true;
}

function placeTip(x, y) {
  const t = tipEl();
  const r = t.getBoundingClientRect();
  let left = x + 14,
    top = y + 16;
  if (left + r.width > window.innerWidth - 8) left = x - r.width - 14;
  if (top + r.height > window.innerHeight - 8) top = y - r.height - 12;
  t.style.left = Math.max(8, left) + 'px';
  t.style.top = Math.max(8, top) + 'px';
}

function writeTip(text) {
  const t = tipEl();
  t.textContent = '';
  const lines = String(text).split('\n');
  lines.forEach((l, i) => t.append(el(i === 0 ? 'div.v3o-tip-title' : 'div.v3o-tip-line', { text: l })));
  t.hidden = false;
}

/**
 * Any element under root with data-chart-tip="Title\nline\nline" shows it on
 * pointer hover and on keyboard focus (elements are made focusable by the
 * chart). Not data-tip: the page's own tooltip would answer that too.
 * @param {HTMLElement} root
 */
export function attachTip(root) {
  root.addEventListener('pointermove', (e) => {
    const hit = /** @type {HTMLElement} */ (e.target);
    const n = hit.closest && hit.closest('[data-chart-tip]');
    if (!n || !root.contains(n)) return hideTip();
    writeTip(n.getAttribute('data-chart-tip'));
    placeTip(e.clientX, e.clientY);
  });
  root.addEventListener('pointerleave', hideTip);
  root.addEventListener('focusin', (e) => {
    const hit = /** @type {HTMLElement} */ (e.target);
    const n = hit.closest && hit.closest('[data-chart-tip]');
    if (!n) return;
    writeTip(n.getAttribute('data-chart-tip'));
    const r = n.getBoundingClientRect();
    placeTip(r.left + r.width / 2, r.top);
  });
  root.addEventListener('focusout', hideTip);
}

/**
 * The charts of a page of cards: add() draws one in its box, stop() ends their
 * redrawing, swap() puts a new drawing of the cards in place of the shown one.
 * @typedef {{ list: (ReturnType<typeof fit> & { host: HTMLElement })[],
 *   add: (host: HTMLElement, paint: (width: number) => Node) => void, stop: () => void,
 *   swap: (shown: Element | null, grid: Element, finish?: () => void) => void }} PageCharts
 */

/**
 * draw(width) returns a node; it is drawn into host and again when the host's
 * width changes (text stays crisp at any window size).
 * @param {HTMLElement} host
 * @param {(width: number) => Node} draw
 */
export function fit(host, draw) {
  let last = 0;
  let node = /** @type {ChildNode | null} */ (null);
  const width = () => Math.floor(host.clientWidth);
  const paint = (w = width()) => {
    if (w < 40 || w === last) return;
    last = w;
    const next = /** @type {ChildNode} */ (draw(w));
    if (node) node.replaceWith(next);
    else host.append(next);
    node = next;
  };
  const ro = new ResizeObserver(() => requestAnimationFrame(() => paint()));
  ro.observe(host);
  paint();
  // Who redraws several reads every width first, so the page is laid out once.
  return {
    width,
    redraw(w) {
      last = 0;
      paint(w);
    },
    stop() {
      ro.disconnect();
    },
  };
}

const DAY_MS = 86400000;
const monthOf = (d) => MONTHS[d.getUTCMonth()];

/**
 * A week from its start and its (exclusive) end: "14 – 20 Dec", "30 Nov – 6
 * Dec". Where the year is not that of `today`, it is said.
 * @param {string} start
 * @param {string} end
 * @param {number} [today]
 */
export function weekSpan(start, end, today = now()) {
  const a = new Date(start),
    b = new Date(Date.parse(end) - 1);
  if (isNaN(a.getTime()) || isNaN(b.getTime())) return String(start).slice(0, 10);
  const from = a.getUTCDate() + (a.getUTCMonth() === b.getUTCMonth() ? '' : ' ' + monthOf(a));
  const year = b.getUTCFullYear() === new Date(today).getUTCFullYear() ? '' : ' ' + b.getUTCFullYear();
  return from + ' – ' + b.getUTCDate() + ' ' + monthOf(b) + year;
}

/**
 * A saved week's start and (exclusive) end. Where a time of it is missing, the
 * key (its first day) and seven days stand in.
 * @param {{ week: string, week_start?: string | null, week_end?: string | null }} w
 * @returns {[string, string]}
 */
export function savedBounds(w) {
  const start = w.week_start || w.week + 'T00:00:00Z';
  return [start, w.week_end || new Date(Date.parse(start) + 7 * DAY_MS || 0).toISOString()];
}
/**
 * The dates of a saved week, as weekSpan says them.
 * @param {Parameters<typeof savedBounds>[0]} w
 */
export const savedSpan = (w) => weekSpan(...savedBounds(w));

/**
 * The UTC days a week touches (its end is exclusive).
 * @param {string} start
 * @param {string} end
 */
export function weekDays(start, end) {
  const out = [];
  let t = Date.parse(String(start).slice(0, 10) + 'T00:00:00Z');
  const last = Date.parse(end) - 1;
  for (; t <= last && out.length < 8; t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

const STATE_WORDS = { unavailable: 'not available', refused: 'access refused', unreadable: 'unreadable answer', unknown: 'not known' };
/**
 * The one line that says why a report's answer is not there.
 * @param {string} what
 * @param {ReportAnswer} answer
 */
export function stateNote(what, answer) {
  const none = /no record/i.test(answer.error || '') ? 'no record' : null;
  const p = note(what + ': ' + (none || STATE_WORDS[answer.state] || 'not known'), 'v3o-state');
  p.dataset.state = answer.state;
  if (answer.error) p.title = answer.error;
  return p;
}

// A card set that changed takes the focused button of the week control with it.
function keepWeekFocus(root, paint) {
  const act = root.contains(document.activeElement) && /** @type {HTMLElement} */ (document.activeElement).dataset.weekAct;
  paint();
  if (!act || root.contains(document.activeElement)) return;
  const b = root.querySelector('[data-week-act="' + act + '"]:not(:disabled)') || root.querySelector('[data-week-act="list"]');
  if (b) b.focus({ preventScroll: true });
}

/**
 * Draws a page of cards: the first time at once, later with the next frame,
 * once, however many answers came for it; a page that is not shown draws when
 * it is.
 * @param {{ ctx: SectionContext, root: HTMLElement, waiting: () => boolean, paint: () => void }} page
 *   waiting(): the chosen week is still being read, so nothing is drawn.
 * @returns {{ draw: () => void, redraw: () => void, catchUp: () => void }} catchUp(): draws what
 *   was left while the page was hidden.
 */
export function pageDrawing({ ctx, root, waiting, paint }) {
  let due = 0;
  let stale = false;
  function draw() {
    cancelAnimationFrame(due);
    due = 0;
    // Left since the frame was asked for: drawn when it is shown.
    stale = ctx.root.hidden && root.dataset.state === 'ready';
    if (stale || waiting()) return;
    delete root.dataset.busy;
    keepWeekFocus(root, paint);
  }
  function redraw() {
    if (root.dataset.state !== 'ready') return draw(); // the first drawing is at once
    if (ctx.root.hidden) stale = true;
    else if (!due) due = requestAnimationFrame(draw);
  }
  function catchUp() {
    if (stale) draw();
  }
  return { draw, redraw, catchUp };
}

/**
 * The charts of a page of cards (see fit).
 * @returns {PageCharts}
 */
export function pageCharts() {
  /** @type {PageCharts} */
  const charts = {
    list: [],
    add: (host, paint) => charts.list.push({ host, ...fit(host, paint) }),
    stop() {
      for (const f of charts.list.splice(0)) f.stop();
    },
    swap(shown, grid, finish) {
      charts.list = swapCards(shown, grid, charts.list, finish);
    },
  };
  return charts;
}

/**
 * A chart's box in a card, drawn by paint(width).
 * @param {PageCharts} charts
 * @param {string} id
 * @param {(width: number) => Node} paint
 */
export function chartBox(charts, id, paint) {
  const host = el('div.v3u-chart', { id });
  charts.add(host, paint);
  return host;
}

/**
 * A page that already shows its cards keeps those that read the same.
 * @param {HTMLElement} root
 * @param {unknown} holds whether what is read now can stand in the cards shown
 * @param {PageCharts} charts
 * @returns {Element | null} the grid that stays, or null: the page is cleared to be drawn anew
 */
export function keptGrid(root, holds, charts) {
  const stands = !!holds && root.dataset.state === 'ready' && !root.querySelector(':scope > .v3o-note');
  const shown = stands ? root.querySelector(':scope > .v3o-grid') : null;
  if (shown) return shown;
  charts.stop();
  root.textContent = '';
  return null;
}

/**
 * Whether the page already says why it has no numbers: what says it is left to
 * stand, for drawn anew Try again would lose the keyboard.
 * @param {HTMLElement} root
 * @param {{ data: unknown, loadError: string, answer: import('../../app/shell.js').Failure | null }} view
 */
export function saidWhy(root, { data, loadError, answer }) {
  return !data && !!loadError && saysLost(root, answer);
}

/**
 * What a page shows before its first numbers: that it reads, or why it has none.
 * @param {HTMLElement} root
 * @param {{ error: string, answer: import('../../app/shell.js').Failure | null, reading: string, retry: () => void }} words
 */
export function showWaiting(root, { error, answer, reading, retry }) {
  root.dataset.state = error ? 'error' : 'loading';
  root.append(error ? lostState(retry, answer) : el('div.v3o-loading', { text: reading }));
}

/**
 * A card whose numbers nobody knows: said so, never 0.
 * @param {string} id
 * @param {string} title
 * @param {number} cols
 */
export function unknownCard(id, title, cols) {
  return card({ id, title, cols, children: [note('Not known', 'v3o-state')] });
}
