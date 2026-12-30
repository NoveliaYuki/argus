// The shared components of the Containers and PR previews sections:
// GitHub's structure in the app's own look. The look is in
// app/gh.css; this file builds the elements. Everything here sets text as
// text, never as HTML (the icons are this file's own markup). Components
// return DOM nodes; nothing is global.

import { el, now, diffWords } from './util.js';
import { emptyState, sadNote } from './shell.js';

// Icons: 16 px, a 1.5 px outline with round caps, like app/icons.js.
const ico = (body, cls = '') =>
  '<svg class="icon' +
  (cls ? ' ' + cls : '') +
  '" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" ' +
  'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
  body +
  '</svg>';

/** The 16 px icons of these components, as the inside of their SVG. */
export const GH_ICONS = {
  check: '<path d="m3.5 8.5 3 3 6-6.5"/>',
  checkCircle: '<circle cx="8" cy="8" r="6.2"/><path d="m5.2 8.2 2 2 3.6-4"/>',
  xCircle: '<circle cx="8" cy="8" r="6.2"/><path d="m5.8 5.8 4.4 4.4M10.2 5.8l-4.4 4.4"/>',
  x: '<path d="m4 4 8 8M12 4l-8 8"/>',
  progress: '<circle cx="8" cy="8" r="6.2"/><path d="M8 4.4V8l2.4 1.6"/>',
  dotCircle: '<circle cx="8" cy="8" r="3.2" fill="currentColor" stroke="none"/>',
  squareOff: '<rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1.6"/>',
  stop: '<circle cx="8" cy="8" r="6.2"/><rect x="5.6" y="5.6" width="4.8" height="4.8" rx="1"/>',
  skip: '<circle cx="8" cy="8" r="6.2"/><path d="M5 11 11 5"/>',
  pauseCircle: '<circle cx="8" cy="8" r="6.2"/><path d="M6.4 5.8v4.4M9.6 5.8v4.4"/>',
  alert: '<path d="M8 2.2 14.2 13H1.8Z"/><path d="M8 6.4v3M8 11.2v.1"/>',
  info: '<circle cx="8" cy="8" r="6.2"/><path d="M8 7.2v3.6M8 5.2v.1"/>',
  chevronDown: '<path d="m4 6 4 4 4-4"/>',
  chevronLeft: '<path d="m10 4-4 4 4 4"/>',
  kebab:
    '<circle cx="3.5" cy="8" r=".9" fill="currentColor"/><circle cx="8" cy="8" r=".9" fill="currentColor"/><circle cx="12.5" cy="8" r=".9" fill="currentColor"/>',
  search: '<circle cx="7" cy="7" r="4.4"/><path d="m10.4 10.4 3.2 3.2"/>',
  copy: '<rect x="5.4" y="5.4" width="8" height="8" rx="1.6"/><path d="M10.6 5.4V4A1.6 1.6 0 0 0 9 2.4H4A1.6 1.6 0 0 0 2.4 4v5A1.6 1.6 0 0 0 4 10.6h1.4"/>',
  download: '<path d="M8 2.5v7.5M5 7.2 8 10l3-2.8M3 13h10"/>',
  branch:
    '<circle cx="4.5" cy="3.8" r="1.6"/><circle cx="4.5" cy="12.2" r="1.6"/><circle cx="11.5" cy="5.4" r="1.6"/><path d="M4.5 5.4v5.2M11.5 7v.4A2.4 2.4 0 0 1 9.1 9.8H6.9a2.4 2.4 0 0 0-2.4 2"/>',
  pullRequest:
    '<circle cx="4.5" cy="3.8" r="1.6"/><circle cx="4.5" cy="12.2" r="1.6"/><circle cx="11.5" cy="12.2" r="1.6"/><path d="M4.5 5.4v5.2M11.5 10.6V6.4A2 2 0 0 0 9.5 4.4H8M9.6 2.6 8 4.4l1.6 1.8"/>',
  pullRequestDraft:
    '<circle cx="4.5" cy="3.8" r="1.6"/><circle cx="4.5" cy="12.2" r="1.6"/><circle cx="11.5" cy="12.2" r="1.6"/><path d="M4.5 5.4v5.2M11.5 10.6V8.6M11.5 5.6v.1"/>',
  merge:
    '<circle cx="4.5" cy="3.8" r="1.6"/><circle cx="4.5" cy="12.2" r="1.6"/><circle cx="11.5" cy="8.4" r="1.6"/><path d="M4.5 5.4v5.2M4.5 5.4c0 2.2 2.4 3 5.4 3"/>',
  pullRequestClosed:
    '<circle cx="4.5" cy="3.8" r="1.6"/><circle cx="4.5" cy="12.2" r="1.6"/><circle cx="11.5" cy="12.2" r="1.6"/><path d="M4.5 5.4v5.2M11.5 10.6V6M9.8 3.4l3.4 3.4M13.2 3.4 9.8 6.8"/>',
  commit: '<circle cx="8" cy="8" r="2.6"/><path d="M1.5 8h3.9M10.6 8h3.9"/>',
  file: '<path d="M4 1.8h5l3 3v8.4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1Z"/><path d="M9 1.8v3h3"/>',
  folder: '<path d="M1.8 4.2a1 1 0 0 1 1-1h3.2l1.4 1.6h5.8a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1Z"/>',
  sidebar: '<rect x="2" y="2.8" width="12" height="10.4" rx="2"/><path d="M6 2.8v10.4"/>',
  eye: '<path d="M1.6 8S3.8 3.8 8 3.8 14.4 8 14.4 8 12.2 12.2 8 12.2 1.6 8 1.6 8Z"/><circle cx="8" cy="8" r="1.8"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  dash: '<path d="M3.5 8h9"/>',
  arrowRight: '<path d="M3 8h10M9 4l4 4-4 4"/>',
  arrowLeft: '<path d="M13 8H3M7 4 3 8l4 4"/>',
  tag: '<path d="M2 2.8v5l6.6 6.6a1 1 0 0 0 1.4 0l3.4-3.4a1 1 0 0 0 0-1.4L6.8 1.8h-4A.8.8 0 0 0 2 2.6Z"/><circle cx="5" cy="5" r=".9" fill="currentColor"/>',
  play: '<path d="M5 3.4v9.2L12.6 8Z"/>',
  sync: '<path d="M2.6 7a5.4 5.4 0 0 1 9.6-2.4L13.4 6M13.4 9a5.4 5.4 0 0 1-9.6 2.4L2.6 10M13.4 2.6V6H10M2.6 13.4V10H6"/>',
  history: '<path d="M2.4 8a5.6 5.6 0 1 0 1.8-4.1L2.4 5.6M2.4 2.6v3h3"/><path d="M8 5v3.2l2 1.2"/>',
  repo: '<path d="M3.5 2.2h8.2a1 1 0 0 1 1 1v8.6a1 1 0 0 1-1 1H4.5a1 1 0 0 0-1 1"/><path d="M3.5 13.8V3.2"/><path d="M5.8 2.2v4.4l1.6-1.1 1.6 1.1V2.2"/>',
  clock: '<circle cx="8" cy="8" r="6.2"/><path d="M8 4.6V8l2.2 1.4"/>',
  wrap: '<path d="M2.5 4h11M2.5 8h8.2a2.2 2.2 0 0 1 0 4.4H8.6M10.2 10.8l-1.6 1.6 1.6 1.6M2.5 12h3"/>',
  unfold: '<path d="m4.4 6 3.6-3.6L11.6 6M4.4 10 8 13.6 11.6 10"/>',
  fold: '<path d="m4.4 3.2 3.6 3.6 3.6-3.6M4.4 12.8 8 9.2l3.6 3.6"/>',
  split: '<rect x="2" y="2.8" width="12" height="10.4" rx="1.8"/><path d="M8 2.8v10.4"/>',
  unified: '<rect x="2" y="2.8" width="12" height="10.4" rx="1.8"/><path d="M4.8 6h6.4M4.8 10h6.4"/>',
  list: '<path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.1M2.5 8h.1M2.5 12h.1"/>',
  terminal: '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2"/><path d="m4.8 6.4 2 1.8-2 1.8M8.6 10.2h2.6"/>',
  code: '<path d="m5.4 4.4-3.4 3.6 3.4 3.6M10.6 4.4 14 8l-3.4 3.6"/>',
  comment: '<path d="M2.4 3.6a1 1 0 0 1 1-1h9.2a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H8L5 13.4v-2.6H3.4a1 1 0 0 1-1-1Z"/>',
  link: '<path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7l-.6.6M9.2 6.8a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l.6-.6"/>',
  sort: '<path d="M4.5 13V3M2.4 5.2 4.5 3l2.1 2.2M11.5 3v10M9.4 10.8l2.1 2.2 2.1-2.2"/>',
  filter: '<path d="M2 3.4h12L9.4 8.8v3.6L6.6 13.8V8.8Z"/>',
  pause: '<path d="M6 3.5v9M10 3.5v9"/>',
  stack: '<path d="M8 2 14 5.2 8 8.4 2 5.2Z"/><path d="m2 8 6 3.2L14 8M2 10.8l6 3.2 6-3.2"/>',
  cube: '<path d="M8 1.8 13.6 4.8v6.4L8 14.2 2.4 11.2V4.8Z"/><path d="m2.6 5 5.4 3 5.4-3M8 8v6"/>',
  project: '<rect x="2.2" y="2.4" width="11.6" height="11.2" rx="2"/><path d="M5.6 5.4v5.4M8.2 5.4v3.2M10.8 5.4v4.4"/>',
  gear: '<circle cx="8" cy="8" r="2"/><path d="M6.8 2h2.4l.3 1.6 1 .5 1.4-.9 1.7 1.7-.9 1.4.5 1 1.6.3v2.4l-1.6.3-.5 1 .9 1.4-1.7 1.7-1.4-.9-1 .5-.3 1.6H6.8l-.3-1.6-1-.5-1.4.9-1.7-1.7.9-1.4-.5-1L1.2 9.2V6.8l1.6-.3.5-1-.9-1.4 1.7-1.7 1.4.9 1-.5Z"/>',
};

/**
 * The svg element of one of this file's icons, empty for a name it has not.
 *
 * @param {string} name
 * @returns {SVGSVGElement}
 */
export function ghIcon(name, cls = '') {
  const body = GH_ICONS[/** @type {keyof typeof GH_ICONS} */ (name)];
  const wrap = document.createElement('span');
  wrap.style.display = 'contents';
  wrap.innerHTML = ico(body || '', cls); // this file's own markup
  const svg = /** @type {SVGSVGElement} */ (wrap.firstChild);
  return svg;
}

/**
 * A page's header: its title, the line under it and its actions, each where given.
 *
 * @param {{ title?: string, sub?: string, actions?: unknown }} [parts]
 */
export function pageHead({ title, sub, actions } = {}) {
  return el(
    'header.gh-pagehead',
    null,
    title ? el('h2.gh-pagehead-title', { text: title }) : null,
    sub ? el('span.gh-pagehead-sub', { text: sub }) : null,
    actions ? el('div.gh-pagehead-actions', null, actions) : null,
  );
}

/** A bordered box, as GitHub's, around its children. */
export function box(/** @type {unknown[]} */ ...children) {
  return el('div.gh-box', null, ...children);
}

/**
 * A row of a box: left (status icon), main (title and meta), side.
 *
 * @param {{ status?: Node | null, title?: unknown, meta?: unknown, side?: unknown, tag?: string, attrs?: Record<string, unknown> }} [parts]
 */
export function boxRow({ status, title, meta, side, tag = 'div', attrs = {} } = {}) {
  const row = el(tag + '.gh-box-row', attrs);
  if (status) row.append(status);
  const main = el('div.gh-row-main');
  if (title) main.append(el('div.gh-row-title.gh-trunc', null, title));
  if (meta) main.append(el('div.gh-row-meta.gh-trunc', null, meta));
  row.append(main);
  if (side) row.append(el('div.gh-row-side', null, side));
  return row;
}

/** The row of filters above a list. */
export function filterBar(/** @type {unknown[]} */ ...children) {
  return el('div.gh-filterbar', null, ...children);
}

/** @typedef {{ text?: string, icon?: string, kind?: string, small?: boolean, caret?: boolean, count?: number | string | null, onClick?: (e: MouseEvent) => void, tip?: string, label?: string, pressed?: boolean, disabled?: boolean }} ButtonOptions */

// What the button looks like and says.
function fillButton(/** @type {HTMLButtonElement} */ b, /** @type {ButtonOptions} */ o) {
  if (o.kind) b.classList.add('gh-btn-' + o.kind);
  if (o.small) b.classList.add('gh-btn-sm');
  if (o.icon) b.append(ghIcon(o.icon));
  if (o.text) b.append(el('span', { text: o.text }));
  if (o.count != null) b.append(counter(o.count));
  if (o.caret) b.append(ghIcon('chevronDown', 'gh-caret'));
}

/**
 * A button of kind 'primary', 'danger', 'invisible' or none.
 * @param {ButtonOptions} [o]
 */
export function button(o = {}) {
  const b = /** @type {HTMLButtonElement} */ (el('button.gh-btn', { type: 'button' }));
  fillButton(b, o);
  if (o.tip) b.setAttribute('data-tip', o.tip);
  if (o.label) b.setAttribute('aria-label', o.label);
  if (o.pressed != null) b.setAttribute('aria-pressed', String(!!o.pressed));
  if (o.disabled) b.disabled = true;
  if (o.onClick) b.addEventListener('click', o.onClick);
  return b;
}

/**
 * A square button with an icon alone; its label is the aria-label and the tooltip.
 *
 * @param {string} icon
 * @param {string} label
 * @param {ButtonOptions} [o]
 */
export function iconButton(icon, label, o = {}) {
  const b = button(Object.assign({ icon, label, tip: label }, o));
  b.classList.add('gh-btn-icon');
  return b;
}

/**
 * The round number beside a tab or a title.
 *
 * @param {number | string} n
 * @param {{ danger?: boolean }} [o]
 */
export function counter(n, o = {}) {
  return el('span.gh-counter' + (o.danger ? '.is-danger' : ''), { text: String(n) });
}

/**
 * A small label, with a colour ('green', 'blue', 'gold', 'red', 'violet' or 'grey'), a dot, an icon and a tooltip where asked.
 *
 * @param {string} text
 * @param {{ color?: string, dot?: boolean, icon?: string, tip?: string }} [o]
 */
export function label(text, o = {}) {
  const l = el('span.gh-label', { title: o.tip || null });
  if (o.color) l.classList.add('is-' + o.color);
  if (o.dot) l.classList.add('gh-label-dot');
  if (o.icon) l.append(ghIcon(o.icon));
  l.append(el('span.gh-trunc', { text }));
  return l;
}

const PILLS = {
  draft: ['pullRequestDraft', 'Draft'],
  open: ['pullRequest', 'Approved'],
  opened: ['pullRequest', 'Opened'],
  closed: ['pullRequestClosed', 'Closed'],
};
/**
 * The pill of a state, with its own words where given.
 *
 * @param {string} kind 'draft', 'open', 'opened' or 'closed'
 * @param {string} [text]
 */
export function statePill(kind, text) {
  const [icon, word] = PILLS[/** @type {keyof typeof PILLS} */ (kind)] || PILLS.draft;
  return el('span.gh-pill.is-' + kind, null, ghIcon(icon), text || word);
}

/** A branch's name as a pill, whole on hover. */
export function branchPill(/** @type {string} */ name) {
  return el('span.gh-branch', { text: name, title: name });
}

const STATUS = {
  success: ['checkCircle', 'Running'],
  pending: ['progress', 'Starting'],
  failure: ['xCircle', 'Failed'],
  done: ['check', 'Done'],
  paused: ['pauseCircle', 'Paused'],
  stopped: ['stop', 'Stopped'],
  running: ['dotCircle', 'Running'],
  off: ['squareOff', 'Stopped'],
};
/**
 * The status sign: 'success', 'pending', 'failure', 'done', 'paused', 'stopped',
 * 'running' or 'off'.
 *
 * @param {string} kind
 * @param {{ title?: string, spin?: boolean }} [o]
 */
export function statusIcon(kind, o = {}) {
  const [icon, word] = STATUS[/** @type {keyof typeof STATUS} */ (kind)] || STATUS.stopped;
  const n = el('span.gh-status.is-' + kind + (o.spin ? '.is-spin' : ''), {
    role: 'img',
    'aria-label': o.title || word,
    'data-tip': o.title || word,
  });
  n.append(ghIcon(icon));
  return n;
}

/** @typedef {{ id: string, text?: string, icon?: string, count?: number | string | null, href?: string, danger?: boolean, tip?: string }} Choice */
/**
 * The underline navigation; with an href the tabs are links.
 *
 * @param {Choice[]} items
 * @param {string} current
 * @param {{ links?: boolean, label?: string, onSelect?: (id: string, e: Event) => void }} [o]
 */
export function tabs(items, current, o = {}) {
  const nav = /** @type {HTMLElement & { set(cur: string): void }} */ (
    el('div.gh-tabs', { role: o.links ? null : 'tablist', 'aria-label': o.label || null })
  );
  const render = (/** @type {string} */ cur) => {
    nav.replaceChildren();
    for (const it of items) {
      const t = el(it.href ? 'a.gh-tab' : 'button.gh-tab', { href: it.href || null, type: it.href ? null : 'button', 'data-tab': it.id });
      if (!it.href) {
        t.setAttribute('role', 'tab');
        t.setAttribute('aria-selected', String(it.id === cur));
        t.tabIndex = it.id === cur ? 0 : -1;
      } else if (it.id === cur) t.setAttribute('aria-current', 'page');
      if (it.icon) t.append(ghIcon(it.icon));
      // Its name's bold width is held (gh.css), so that no tab moves when chosen.
      t.append(el('span.gh-tab-name', { text: it.text, 'data-name': it.text }));
      if (it.count != null) t.append(counter(it.count));
      t.addEventListener('click', (e) => {
        if (o.onSelect) {
          if (!it.href) e.preventDefault();
          o.onSelect(it.id, e);
        }
      });
      nav.append(t);
    }
  };
  render(current);
  nav.set = render;
  nav.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const all = /** @type {HTMLElement[]} */ ([...nav.children]);
    const i = all.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    if (i < 0) return;
    const next = all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
    next.focus();
    e.preventDefault();
  });
  return nav;
}

/**
 * Chips with counters inside a Box header ("All 6", "Running 5").
 *
 * @param {Choice[]} items
 * @param {string} current
 * @param {(id: string) => void} onSelect
 * @param {string} [labelText]
 */
export function stateTabs(items, current, onSelect, labelText) {
  const wrap = /** @type {HTMLElement & { set(cur: string, its?: Choice[]): void }} */ (
    el('div.gh-states', { role: 'group', 'aria-label': labelText || 'State' })
  );
  const render = (/** @type {string} */ cur, its = items) => {
    wrap.replaceChildren();
    for (const it of its) {
      const b = el('button.gh-state', { type: 'button', 'aria-pressed': String(it.id === cur), 'data-state': it.id });
      if (it.icon) b.append(ghIcon(it.icon));
      b.append(el('span', { text: it.text }));
      if (it.count != null) b.append(counter(it.count, { danger: it.danger && Number(it.count) > 0 }));
      b.addEventListener('click', () => onSelect(it.id));
      wrap.append(b);
    }
  };
  render(current);
  wrap.set = render;
  return wrap;
}

/**
 * The Unified/Split kind of toggle.
 *
 * @param {Choice[]} items
 * @param {string} value
 * @param {(id: string) => void} onChange
 * @param {string} [labelText]
 */
export function segmented(items, value, onChange, labelText) {
  const wrap = /** @type {HTMLElement & { set(v: string): void }} */ (
    el('div.gh-seg', { role: 'radiogroup', 'aria-label': labelText || null })
  );
  const render = (/** @type {string} */ v) => {
    wrap.replaceChildren();
    for (const it of items) {
      const b = el('button.gh-btn.gh-btn-sm', { type: 'button', role: 'radio', 'aria-checked': String(it.id === v), 'data-seg': it.id });
      if (it.icon) b.append(ghIcon(it.icon));
      if (it.text) b.append(el('span', { text: it.text }));
      if (it.tip) b.setAttribute('data-tip', it.tip);
      if (!it.text) b.setAttribute('aria-label', it.tip || it.id);
      b.addEventListener('click', () => {
        render(it.id);
        onChange(it.id);
      });
      wrap.append(b);
    }
  };
  render(value);
  wrap.set = render;
  return wrap;
}

/**
 * A filter field with the search icon; `.input` on what it returns is the field itself.
 * @param {{ placeholder?: string, label?: string, value?: string, onInput?: (value: string) => void }} [o]
 */
export function searchInput(o = {}) {
  const input = /** @type {HTMLInputElement} */ (
    el('input.gh-input', {
      type: 'search',
      placeholder: o.placeholder || '',
      'aria-label': o.label || o.placeholder || 'Filter',
      autocomplete: 'off',
      spellcheck: 'false',
      value: o.value || null,
    })
  );
  if (o.value) input.value = o.value;
  if (o.onInput) input.addEventListener('input', () => /** @type {(value: string) => void} */ (o.onInput)(input.value));
  const wrap = /** @type {HTMLElement & { input: HTMLInputElement }} */ (el('div.gh-search', null, ghIcon('search'), input));
  wrap.input = input;
  return wrap;
}

let menuSeq = 0;
/** @type {{ root: HTMLElement, close(): void } | null} */
let openMenu = null;
document.addEventListener(
  'pointerdown',
  (e) => {
    if (openMenu && !openMenu.root.contains(/** @type {Node | null} */ (e.target))) openMenu.close();
  },
  true,
);

/** @typedef {{ value?: string, text?: string, detail?: string, icon?: string, group?: string, disabled?: boolean, danger?: boolean, sep?: boolean }} MenuItem */
/** @typedef {HTMLLIElement & { _item: MenuItem }} MenuRow */
/** @typedef {{ button?: Node | ButtonOptions, title?: string, items?: MenuItem[], value?: string, filter?: boolean, filterPlaceholder?: string, plain?: boolean, align?: string, up?: boolean, emptyText?: string, footer?: string, onSelect?: (value: string, item: MenuItem) => void, onOpen?: (menu: { setItems(items: MenuItem[], how?: { byReader?: boolean }): void, isOpen(): boolean }) => void }} MenuOptions */
/** @typedef {{ o: MenuOptions, id: string, root: HTMLElement, btn: HTMLButtonElement, pop: HTMLElement, list: HTMLElement, filterInput: HTMLInputElement | null, items: MenuItem[], itemsSig: string, value: string | undefined, active: number, shown: MenuRow[] }} Menu one menu's parts and what it shows now */

function menuButton(/** @type {MenuOptions} */ o, /** @type {string} */ id) {
  const btn =
    o.button instanceof Node ? /** @type {HTMLButtonElement} */ (o.button) : button(Object.assign({ caret: true }, o.button || {}));
  btn.setAttribute('aria-haspopup', o.plain ? 'menu' : 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-controls', id);
  return btn;
}

function menuFilter(/** @type {MenuOptions} */ o) {
  return /** @type {HTMLInputElement} */ (
    el('input.gh-input', {
      type: 'text',
      placeholder: o.filterPlaceholder || 'Filter',
      'aria-label': o.filterPlaceholder || 'Filter',
      autocomplete: 'off',
      spellcheck: 'false',
    })
  );
}

/**
 * The part that opens: title, filter field, list and foot.
 * @param {MenuOptions} o
 * @param {{ id: string, list: HTMLElement, filterInput: HTMLInputElement | null, close: () => void }} parts
 */
function menuPop(o, { id, list, filterInput, close }) {
  const pop = el('div.gh-menu-pop' + (o.plain ? '.gh-menu-plain' : ''), { id, hidden: true });
  if (o.title) pop.append(el('div.gh-menu-title', null, el('span', { text: o.title }), iconButtonSmallClose(close)));
  if (filterInput) pop.append(el('div.gh-menu-filter', null, filterInput));
  pop.append(list);
  if (o.footer) pop.append(el('div.gh-menu-foot', { text: o.footer }));
  return pop;
}

const matches = (/** @type {MenuItem} */ it, /** @type {string} */ q) =>
  (it.text + ' ' + (it.detail || '') + ' ' + (it.value || '')).toLowerCase().includes(q);

function menuRow(/** @type {Menu} */ menu, /** @type {MenuItem} */ it) {
  const { plain } = menu.o;
  const checked = !plain && it.value === menu.value;
  const li = /** @type {MenuRow} */ (
    el('li.gh-menu-item' + (it.danger ? '.is-danger' : ''), {
      role: plain ? 'menuitem' : 'option',
      'aria-selected': plain ? null : String(checked),
      'aria-disabled': it.disabled ? 'true' : null,
      'data-value': String(it.value),
    })
  );
  li.append(ghIcon('check', 'gh-menu-check'));
  if (it.icon) li.append(ghIcon(it.icon));
  li.append(el('span.gh-menu-label', { text: it.text, title: it.text }));
  if (it.detail) li.append(el('span.gh-menu-detail', { text: it.detail }));
  li.addEventListener('click', () => chooseItem(menu, it));
  li.addEventListener('pointermove', () => setActive(menu, menu.shown.indexOf(li), false));
  li._item = it;
  return li;
}

/**
 * @param {Menu} menu
 * @param {number} i
 */
function setActive(menu, i, scroll = true) {
  menu.shown.forEach((li, k) => li.classList.toggle('is-active', k === i));
  menu.active = i;
  const cur = menu.shown[i];
  if (scroll && cur) cur.scrollIntoView({ block: 'nearest' });
  (menu.filterInput || menu.list).setAttribute('aria-activedescendant', cur ? (cur.id = cur.id || menu.id + '-o' + i) : '');
}

// The highlight stays where it was, else goes to the checked row, else to the first.
function restoreActive(/** @type {Menu} */ menu) {
  const { shown } = menu;
  let at = Math.min(menu.active, shown.length - 1);
  if (at < 0 && shown.length)
    at = Math.max(
      0,
      shown.findIndex((li) => li.getAttribute('aria-selected') === 'true'),
    );
  setActive(menu, at, false);
}

function renderMenu(/** @type {Menu} */ menu) {
  const { o, list, filterInput } = menu;
  const q = filterInput ? filterInput.value.trim().toLowerCase() : '';
  list.replaceChildren();
  menu.shown = [];
  let group = /** @type {string | null} */ (null);
  for (const it of menu.items) {
    if (it.sep) {
      list.append(el('li.gh-menu-sep', { role: 'separator' }));
      continue;
    }
    if (q && !matches(it, q)) continue;
    if (it.group && it.group !== group) {
      group = it.group;
      list.append(el('li.gh-menu-group', { role: 'presentation', text: group }));
    }
    const li = menuRow(menu, it);
    menu.shown.push(li);
    list.append(li);
  }
  if (!menu.shown.length)
    list.append(sadNote(el('li.gh-menu-empty', { role: 'presentation', text: o.emptyText || 'Nothing matches' }), 22));
  restoreActive(menu);
}

/**
 * After new items: the highlight goes back on what it was on, else on the
 * nearest of the rows that were shown (were, at) that is still there.
 *
 * @param {Menu} menu
 * @param {MenuItem[]} were
 * @param {number} at
 */
function keepOn(menu, were, at) {
  for (let d = 0; d < were.length; d++) {
    for (const it of [were[at + d], were[at - d]]) {
      // (The disabled row without a value only says that there is more.)
      const k =
        it && !(it.disabled && !it.value) ? menu.shown.findIndex((li) => li._item.value === it.value && li._item.group === it.group) : -1;
      if (k >= 0) return setActive(menu, k);
    }
  }
}

function closeMenu(/** @type {Menu} */ menu) {
  if (menu.pop.hidden) return;
  menu.pop.hidden = true;
  menu.btn.setAttribute('aria-expanded', 'false');
  if (openMenu && openMenu.root === menu.root) openMenu = null;
}

function chooseItem(/** @type {Menu} */ menu, /** @type {MenuItem} */ it) {
  if (it.disabled) return;
  if (!menu.o.plain) menu.value = it.value;
  closeMenu(menu);
  menu.btn.focus();
  if (menu.o.onSelect) menu.o.onSelect(/** @type {string} */ (it.value), it);
}

// Where a key takes the highlight, or null. Home and End are the filter field's where there is one.
function keyTarget(/** @type {Menu} */ menu, /** @type {string} */ key) {
  if (key === 'ArrowDown') return Math.min(menu.shown.length - 1, menu.active + 1);
  if (key === 'ArrowUp') return Math.max(0, menu.active - 1);
  if (menu.filterInput) return null;
  if (key === 'Home') return 0;
  return key === 'End' ? menu.shown.length - 1 : null;
}

function onMenuKey(/** @type {Menu} */ menu, /** @type {KeyboardEvent} */ e) {
  if (e.key === 'Tab') return closeMenu(menu);
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeMenu(menu);
    menu.btn.focus();
  } else if (e.key === 'Enter' || (e.key === ' ' && !menu.filterInput)) {
    e.preventDefault();
    if (menu.shown[menu.active]) chooseItem(menu, menu.shown[menu.active]._item);
  } else {
    const to = keyTarget(menu, e.key);
    if (to === null) return;
    e.preventDefault();
    setActive(menu, to);
  }
}

/**
 * The same items again (a live reading says them each time) leave the drawn ones
 * alone: one drawn anew between the press and the release loses the click.
 * byReader: the items answer an opening or a keystroke, so the highlight is
 * where the menu puts it.
 *
 * @param {Menu} menu
 * @param {MenuItem[]} next
 * @param {boolean | undefined} byReader
 */
function setMenuItems(menu, next, byReader) {
  const sig = JSON.stringify(next);
  if (sig === menu.itemsSig) return;
  menu.itemsSig = sig;
  const were = menu.shown.map((li) => li._item);
  const at = menu.active;
  menu.items = next;
  if (menu.pop.hidden) return;
  renderMenu(menu);
  if (!byReader) keepOn(menu, were, at);
}

/** What a caller holds of a menu. */
function menuHandle(/** @type {Menu} */ menu) {
  const { root, btn, pop, list, filterInput, o } = menu;
  const api = {
    root,
    button: btn,
    list,
    filterInput,
    open() {
      if (openMenu && openMenu !== api) openMenu.close();
      pop.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      openMenu = api;
      if (filterInput) filterInput.value = '';
      renderMenu(menu);
      (filterInput || list).tabIndex = filterInput ? 0 : -1;
      if (filterInput) filterInput.focus();
      else list.focus();
      if (o.onOpen) o.onOpen(api);
    },
    close: () => closeMenu(menu),
    isOpen: () => !pop.hidden,
    setItems(/** @type {MenuItem[]} */ next, /** @type {{ byReader?: boolean }} */ { byReader } = {}) {
      setMenuItems(menu, next, byReader);
    },
    // The value it has already leaves the drawn rows alone, as the same items do.
    setValue(/** @type {string} */ v) {
      if (v === menu.value) return;
      menu.value = v;
      if (!pop.hidden) renderMenu(menu);
    },
    getValue: () => menu.value,
    refresh: () => renderMenu(menu),
  };
  return api;
}

function bindMenu(/** @type {Menu} */ menu, /** @type {ReturnType<typeof menuHandle>} */ api) {
  const { btn, pop, filterInput } = menu;
  btn.addEventListener('click', () => (pop.hidden ? api.open() : api.close()));
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && pop.hidden) {
      e.preventDefault();
      api.open();
    }
  });
  pop.addEventListener('keydown', (e) => onMenuKey(menu, e));
  if (filterInput)
    filterInput.addEventListener('input', () => {
      menu.active = 0;
      renderMenu(menu);
    });
}

/**
 * A button that opens a list, with a filter field where asked, checked items and
 * the keyboard; `plain` makes it the "..." menu of actions.
 * @param {MenuOptions} [o]
 */
export function selectMenu(o = {}) {
  const id = 'gh-menu-' + ++menuSeq;
  const root = el('div.gh-menu' + (o.align === 'right' ? '.is-right' : '') + (o.up ? '.is-up' : ''));
  const btn = menuButton(o, id);
  const list = el('ul.gh-menu-list', { role: o.plain ? 'menu' : 'listbox', 'aria-label': o.title || null });
  const filterInput = o.filter ? menuFilter(o) : null;
  const pop = menuPop(o, { id, list, filterInput, close: () => closeMenu(menu) });
  root.append(btn, pop);
  const items = o.items || [];
  /** @type {Menu} */
  const menu = {
    o,
    id,
    root,
    btn,
    pop,
    list,
    filterInput,
    items,
    itemsSig: JSON.stringify(items),
    value: o.value,
    active: -1,
    shown: [],
  };
  const api = menuHandle(menu);
  bindMenu(menu, api);
  list.tabIndex = -1;
  renderMenu(menu);
  return api;
}

function iconButtonSmallClose(/** @type {() => void} */ fn) {
  return iconButton('x', 'Close', { small: true, kind: 'invisible', onClick: fn });
}

/**
 * A banner with the icon of its kind; an error is announced at once (role alert).
 * @param {{ kind?: 'info' | 'warn' | 'error' | 'success', text?: string, children?: unknown, actions?: unknown }} [o]
 */
export function flash(o = {}) {
  const icon = { info: 'info', warn: 'alert', error: 'xCircle', success: 'checkCircle' }[o.kind || 'info'];
  const f = el('div.gh-flash' + (o.kind && o.kind !== 'info' ? '.is-' + o.kind : ''), { role: o.kind === 'error' ? 'alert' : 'status' });
  f.append(ghIcon(icon));
  f.append(el('div.gh-flash-text', o.text != null ? { text: o.text } : null, o.children || null));
  if (o.actions) f.append(el('div.gh-flash-actions', null, o.actions));
  return f;
}

/**
 * The app's empty state (a slime) in a Box.
 *
 * @param {{ title?: string, text?: string, item?: string, actions?: unknown }} [o]
 */
export function blankslate(o = {}) {
  const n = el('div.gh-blankslate', null, emptyState({ title: o.title, text: o.text, item: o.item }));
  if (o.actions) /** @type {HTMLElement} */ (n.querySelector('.empty')).append(el('div.gh-blankslate-actions', null, o.actions));
  return n;
}

/**
 * Initials on a token colour chosen from the name.
 *
 * @param {{ name?: string, size?: number }} [o]
 */
export function avatar(o = {}) {
  const name = String(o.name || '?');
  let h = 0;
  for (const ch of name) h = (h * 31 + /** @type {number} */ (ch.codePointAt(0))) >>> 0;
  const words = name.split(/[\s._-]+/).filter(Boolean);
  const initials = ((words[0] || '?')[0] + (words.length > 1 ? words[1][0] : '')).toUpperCase();
  const a = el('span.gh-avatar.is-c' + (1 + (h % 6)), { text: initials, 'aria-hidden': 'true', title: name });
  if (o.size) {
    a.style.width = a.style.height = o.size + 'px';
  }
  return a;
}

/**
 * Asks in a modal <dialog>; resolves true or false.
 *
 * @param {{ title?: string, text?: string, confirm?: string, danger?: boolean, cancel?: string }} [o]
 */
export function confirmDialog(o = {}) {
  return new Promise((/** @type {(yes: boolean) => void} */ resolve) => {
    const d = /** @type {HTMLDialogElement} */ (
      el('dialog.gh-dialog', { 'aria-labelledby': 'gh-dlg-title', 'aria-describedby': 'gh-dlg-text' })
    );
    const done = (/** @type {boolean} */ v) => {
      d.close();
      d.remove();
      resolve(v);
    };
    const ok = button({ text: o.confirm || 'Confirm', kind: o.danger ? 'danger' : 'primary', onClick: () => done(true) });
    ok.setAttribute('data-dialog-ok', '');
    const cancel = button({ text: o.cancel || 'Cancel', onClick: () => done(false) });
    cancel.setAttribute('data-dialog-cancel', '');
    d.append(
      el(
        'div.gh-dialog-head',
        null,
        el('h2.gh-dialog-title', { id: 'gh-dlg-title', text: o.title || 'Are you sure?' }),
        iconButtonSmallClose(() => done(false)),
      ),
      el('div.gh-dialog-body', { id: 'gh-dlg-text', text: o.text || '' }),
      el('div.gh-dialog-actions', null, cancel, ok),
    );
    d.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(false);
    });
    d.addEventListener('click', (e) => {
      if (e.target === d) done(false);
    });
    document.body.append(d);
    d.showModal();
    (o.danger ? cancel : ok).focus();
  });
}

/**
 * How long ago an instant was, in words: "just now", "5 days ago".
 *
 * @param {number} t
 */
export function relative(t) {
  const d = Math.max(0, now() - t) / 1000;
  if (d < 45) return 'just now';
  const units = [
    ['minute', 60],
    ['hour', 3600],
    ['day', 86400],
    ['week', 604800],
    ['month', 2592000],
    ['year', 31536000],
  ];
  let best = ['minute', 60];
  for (const u of units) if (d >= /** @type {number} */ (u[1])) best = u;
  const n = Math.max(1, Math.floor(d / /** @type {number} */ (best[1])));
  return n + ' ' + best[0] + (n === 1 ? '' : 's') + ' ago';
}

// The squares of five that a part of the change takes: at least one where there is any.
const squares = (/** @type {number} */ part, /** @type {number} */ total) => (total ? Math.round((part / total) * 5) : 0) || (part ? 1 : 0);

/**
 * Five squares, green for additions and red for deletions, as GitHub's.
 *
 * @param {number} add
 * @param {number} del
 */
export function diffstat(add, del) {
  const total = add + del;
  const wrap = el('span.gh-diffstat', { role: 'img', 'aria-label': diffWords(add, del) });
  let a = squares(add, total);
  let d = squares(del, total);
  while (a + d > 5) {
    if (a > d) a--;
    else d--;
  }
  for (let i = 0; i < 5; i++) wrap.append(el('i' + (i < a ? '.is-add' : i < a + d ? '.is-del' : '')));
  return wrap;
}
