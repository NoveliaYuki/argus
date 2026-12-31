// The page shell: the top bar (notices, the live indicator, Refresh), the left
// navigation rail with its sections, routing and the one-second ticker.
//
// Sections plug in with registerSection() (see docs/ARCHITECTURE.md,
// "Web interface"):
//
//   import { registerSection } from '../app/shell.js';
//   registerSection({
//     id: 'containers',            // route #/containers (sub-routes #/containers/...)
//     title: 'Containers',         // rail tooltip, ARIA label, header title
//     icon: icons.cube,            // SVG markup string (see icons.js)
//     order: 20,                   // position in the rail
//     group: 'agents',             // optional: sections of one group sit together in the rail,
//                                  // a thin line between groups (groups keep the order of their first section)
//     // The section's part of the one bar is ctx.header: header.set({ title,
//     // count, kind, back: { label, go }, controls: [nodes] }) changes it, and
//     // onRefresh(key, fn) (exported below) re-reads the section on Refresh.
//     create(ctx) {                // called once, the first time it is shown
//       ctx.body.append(...);
//       return { show(sub) {}, hide() {} };
//     }
//   });

import { store, on, onStream, start, fetchJSON, action, token, readResult, refreshRound, pressReads, askAgain } from './store.js';
import { el, now, unescaped } from './util.js';
import { icons } from './icons.js';
import { startTooltips, refresh as refreshTip } from './tooltip.js';
import { isProfessional, onLookChange } from './look.js';
import { setConfigDefault } from './appearance.js';
import { mountPreferences, defaultChanged } from './preferences.js';
import { onWork } from '../v3/work-store.js';
import { waiting } from '../v3/waiting.js';
import { barPart } from './page-head.js';
import { startLogo, updateLogo, redrawLogo, scheduleBoundary, syncTheme } from './logo.js';
import { liveState, renderFresh, unreadNow, unlinkedPage, sourceLabel } from './freshness.js';
import { whenClear } from './back.js';
import { restSad } from './sad-rest.js';

export { connectionDown } from './freshness.js';

/** @typedef {{ def: SectionDef, order: number, root: HTMLElement | null, ctx: SectionContext | null, view: SectionView | null, link: HTMLElement | null, badge: { count: number, stale: boolean } | null }} Entry */
/** @typedef {Entry & { root: HTMLElement, ctx: SectionContext, view: SectionView }} Mounted an entry that has been shown */
/** @type {Entry[]} */
const sections = [];
let current = /** @type {Mounted | null} */ (null);
/** @type {HTMLElement} */
let railEl, railList, mainEl, topEl;

// Ticker: one shared one-second timer, running only while the page is shown

const tickers = new Set();
let tickTimer = 0;

/** Runs fn once a second while the page is shown. Returns what stops it. */
export function onTick(/** @type {() => void} */ fn) {
  tickers.add(fn);
  return () => tickers.delete(fn);
}

function tick() {
  for (const fn of [...tickers]) {
    try {
      fn();
    } catch (err) {
      console.error(err);
    }
  }
}

function runTicker() {
  clearInterval(tickTimer);
  tickTimer = 0;
  if (!document.hidden) {
    tick();
    tickTimer = setInterval(tick, 1000);
  }
}

/** What every section receives in create(ctx).app. */
export const app = {
  store,
  on,
  onStream,
  onTick,
  now,
  fetchJSON,
  action,
  token,
  askAgain,
  /** Read as used: a page that started in Professional gets the engine on the change to Slimes. */
  get Mascots() {
    return window.Mascots;
  },
  icons,
  navigate,
  back,
  /** The address behind this one ('' when there is none). */
  from: () => (history.state && history.state.from) || '',
  /** Whether this address was reached by going back or forward. */
  returned: () => returned,
  emptyState,
  lostState,
  answerOf,
  saysLost,
  sadSlime,
  sadNote,
  setRailBadge,
  /** The parts of the program that are configured (app.features of the snapshot). */
  features: () => (store.snapshot && store.snapshot.app && store.snapshot.app.features) || {},
  /** The part of the address after the section's id. */
  route: () => parseRoute().sub,
};

/**
 * Adds a page to the rail; throws without an id and a create, or for an id that
 * is there already.
 *
 * @param {SectionDef} def
 */
export function registerSection(def) {
  if (!def || !def.id || typeof def.create !== 'function') {
    throw new Error('registerSection needs an id and a create(ctx) function');
  }
  if (sections.some((s) => s.def.id === def.id)) throw new Error('section ' + def.id + ' is registered twice');
  /** @type {Entry} */
  const entry = { def, order: def.order == null ? 100 : def.order, root: null, ctx: null, view: null, link: null, badge: null };
  sections.push(entry);
  sections.sort((a, b) => a.order - b.order);
  if (railList) renderRail();
  if (mainEl) route();
  return entry;
}

// Old addresses that now lead to another section (#/bots is #/agents).
const aliases = new Map();
/**
 * Makes an old address of the hash lead to a new one.
 *
 * @param {string} from
 * @param {string} to
 */
export function registerAlias(from, to) {
  aliases.set(from, to);
  if (mainEl) route();
}

function parseRoute() {
  const h = unescaped((location.hash || '').replace(/^#\/?/, ''));
  const [id, ...rest] = h.split('/');
  return { id, sub: rest.join('/') };
}

// Each history entry keeps the address behind it, so that Back can walk the
// history where that is the page it names, and the mouse's back does the same.
let returned = false; // the page now shown was reached by back or forward
let going = false; // a step back is on its way
let pending = ''; // the address navigate() went to, its hashchange not yet here

// The opened page an address belongs to ('' for a section's own page). A
// section with page(sub) says which of its addresses are one page.
function pageOf(/** @type {string} */ hash) {
  const [id, ...rest] = String(hash).replace(/^#\/?/, '').split('/');
  const sub = rest.join('/');
  if (!sub) return '';
  const s = sections.find((x) => x.def.id === id);
  return id + '/' + (s && s.def.page ? s.def.page(sub) : sub);
}

/**
 * Goes to the page or view a path names, as a click on its link would.
 *
 * @param {string} path
 * @returns {void}
 */
export function navigate(path) {
  const target = '#/' + String(path).replace(/^[#/]+/, '');
  if (location.hash === target) return route();
  if (whenClear(() => navigate(path))) return;
  // Another view of the page that is open takes its place in the history.
  if (pageOf(target) && pageOf(target) === pageOf(location.hash)) {
    history.replaceState(history.state, '', target);
    returned = false;
    return route();
  }
  const from = location.hash;
  location.hash = target;
  // The same address written another way (a space as %20): nothing moved.
  if (location.hash === from) return;
  // Noted at once, not on hashchange: what opens with the move (a note's
  // reader on a phone) has back.js write on this entry before that comes.
  history.replaceState({ from }, '');
  pending = location.hash;
}

/** Back to `target`, never adding to the history. */
function back(/** @type {string} */ target) {
  if (going || whenClear(() => back(target))) return;
  if (history.state && history.state.from === target) {
    going = true;
    history.back();
    return;
  }
  history.replaceState({ from: '' }, '', target);
  returned = true;
  route();
}

function onHashChange(/** @type {HashChangeEvent} */ e) {
  const noted = pending !== '' && location.hash === pending;
  if (new URL(e.newURL).hash === pending) pending = '';
  const known = !!(history.state && history.state.from !== undefined);
  returned = known && !noted;
  if (!known) history.replaceState({ from: new URL(e.oldURL).hash }, '');
  route();
}

const withModifier = (/** @type {MouseEvent} */ e) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;

// The address a plain click on a link of the pages is about to follow, or null.
function followedLink(/** @type {MouseEvent} */ e) {
  if (e.defaultPrevented || e.button !== 0 || withModifier(e)) return null;
  const target = /** @type {Element} */ (e.target);
  const a = target.closest && target.closest('a[href^="#/"]');
  // The attribute: a link in a drawing has an object for its target property.
  if (!a || a.getAttribute('target')) return null;
  return /** @type {string} */ (a.getAttribute('href'));
}

// A link to another view of the open page replaces it, as navigate does.
function onPageLink(/** @type {MouseEvent} */ e) {
  const href = followedLink(e);
  if (href === null) return;
  // A link followed while the rail, a sheet or a menu is open (back.js).
  if (href !== location.hash && whenClear(() => navigate(href))) return e.preventDefault();
  if (!pageOf(href) || pageOf(href) !== pageOf(location.hash)) return;
  e.preventDefault();
  navigate(href);
}

// Back on an opened page: the event argus:back, and Escape where the page
// did not use the key itself. A page with a way back of its own that is not in
// the bar (Memory with a note open) gives it as back().
function goBack() {
  const go = current && ((current.ctx && current.ctx.header.back()) || (current.view.back && current.view.back()));
  if (go) go();
  return !!go;
}

// Refresh: the server is asked to read its sources again, then the page and
// what is open on it read again (status.js holds the rounds and what failed).
/** @typedef {[string, () => unknown]} Refresher */
/** @type {Set<Refresher>} */
const refreshers = new Set();
let refreshing = false;

/**
 * Has fn called by every refresh, until the returned function is called.
 * What fn reads is said under key.
 *
 * @param {string} key
 * @param {() => unknown} fn
 */
export function onRefresh(key, fn) {
  const entry = /** @type {Refresher} */ ([key, fn]);
  refreshers.add(entry);
  return () => refreshers.delete(entry);
}

// Where the page says it could not read each of the server's sources.
/** @type {Record<string, string>} */
const SERVER_KEYS = {
  work: 'agents/work',
  pipeline: 'agents/pipeline',
  drafts: 'pr-previews/list',
  memory: 'memory/graph',
  usage: 'usage/data',
  expenses: 'expenses/data',
  system: 'system/data',
  containers: 'containers/list',
};

async function askServer(/** @type {(answer: Answer) => void} */ answered) {
  const a = await action('/api/refresh');
  answered(a);
  return /** @type {{ name: string, ok?: boolean, error?: string }[]} */ ((a && a.sources) || []).map((x) => ({
    key: SERVER_KEYS[x.name] || 'all/' + x.name,
    reason: x.ok ? '' : x.name + ': ' + (x.error || 'not read'),
  }));
}

// What no page reads itself counts as read when the program's reading moves on.
let readingAt = '';
function noteReadingAt() {
  const at = (store.state && store.state.updatedAt) || '';
  if (at === readingAt) return;
  readingAt = at;
  for (const key of ['all/server', 'all/bots', 'all/board', 'all/suites']) readResult(key, '');
}

/** @typedef {Parameters<ReturnType<typeof pressReads>>[0]} Answer what the server answers a press of Refresh */
// The mark of a press is a half turn of the icon at least (it looks the same
// afterwards): answers can all be in before one frame is drawn.
const TURN_MS = 400;
let press = 0,
  markedAt = 0,
  pressedAt = 0;

function refreshAll() {
  const mine = press + 1;
  let answered = /** @type {(answer?: Answer) => void} */ (() => {});
  const ask = () => {
    answered = pressReads();
    return askServer(answered).finally(answered);
  };
  // A round that ran out of time ends without an answer: nothing stays held.
  const started = refreshRound({
    ask,
    sources: [...refreshers],
    end: () => {
      answered();
      unmark(mine);
    },
  });
  if (!started) return;
  press = mine;
  pressedAt = performance.now();
  if (!refreshing) markedAt = pressedAt;
  refreshing = true;
  updateLive();
}

// The round is over: the mark goes once its answers have been drawn (pages
// draw in the next frame) and on a whole half turn. A hidden page draws no
// frames and nobody sees the mark there.
function unmark(/** @type {number} */ mine) {
  const clear = () => {
    if (mine !== press) return; // a newer press has its own mark
    refreshing = false;
    updateLive();
  };
  if (document.hidden) return clear();
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const now = performance.now();
      const until = markedAt + TURN_MS * Math.ceil(Math.max(now - markedAt, pressedAt + TURN_MS - markedAt) / TURN_MS);
      setTimeout(clear, until - now);
    }),
  );
}

const shownId = () => (current ? current.def.id : '');

function paintRefresh() {
  const btn = /** @type {HTMLElement} */ (document.getElementById('tb-refresh'));
  const failed = !refreshing && unreadNow(shownId()).length > 0 && !unlinkedPage(shownId());
  const label = failed ? 'Refresh, not everything could be read' : 'Refresh';
  btn.setAttribute('aria-busy', String(refreshing));
  if (btn.dataset.failed !== String(failed)) btn.dataset.failed = String(failed);
  if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
}

function ensureMounted(/** @type {Entry} */ entry) {
  if (entry.root) return;
  const { def } = entry;
  const root = el('section.section', { id: 'section-' + def.id, 'aria-label': def.title || def.id, hidden: true });
  const header = barPart(def);
  /** @type {HTMLElement} */ (document.getElementById('tb-page')).append(header.root);
  const body = el('div.section-body');
  root.append(body);
  mainEl.append(root);
  entry.root = root;
  entry.ctx = { id: def.id, root, header, body, app };
  try {
    entry.view = def.create(entry.ctx) || /** @type {SectionView} */ ({});
  } catch (err) {
    console.error(err);
    entry.view = {};
    body.append(emptyState({ title: 'This section could not start', text: String((err && err.message) || err) }));
  }
}

// An old address: the hash is rewritten in place (no extra history entry).
function dealias(/** @type {string} */ id, /** @type {string} */ sub) {
  if (!aliases.has(id) || !sections.some((s) => s.def.id === aliases.get(id))) return id;
  const to = /** @type {string} */ (aliases.get(id));
  history.replaceState(history.state, '', '#/' + to + (sub ? '/' + sub : ''));
  return to;
}

function hideSection(/** @type {Mounted} */ entry) {
  entry.root.hidden = true;
  entry.ctx.header.root.hidden = true;
  entry.root.classList.remove('is-current');
  if (entry.view.hide) safe(() => entry.view.hide?.());
}

function markRail(/** @type {Entry} */ entry) {
  for (const s of sections) {
    if (s.link) {
      if (s === entry) s.link.setAttribute('aria-current', 'page');
      else s.link.removeAttribute('aria-current');
    }
  }
}

function showSection(/** @type {Mounted} */ entry) {
  entry.root.hidden = false;
  entry.ctx.header.root.hidden = false;
  entry.root.classList.add('is-current');
  document.body.dataset.section = entry.def.id;
  setSkin(entry.def.skin || 'professional');
  markRail(entry);
}

function route() {
  if (!sections.length) return;
  const at = parseRoute();
  const id = dealias(at.id, at.sub);
  // Unknown or not (yet) registered: show the first section but keep the
  // address, so a section registered later still takes it.
  const entry = sections.find((s) => s.def.id === id) || sections[0];
  if (current && current !== entry) hideSection(current);
  ensureMounted(entry);
  const changed = current !== entry;
  const shown = (current = /** @type {Mounted} */ (entry));
  showSection(shown);
  if (shown.view.show) safe(() => shown.view.show?.(entry.def.id === id ? at.sub : '', changed));
  if (!changed) return;
  if (isPhone()) setRail(false);
  if (liveDot) updateLive();
}

/**
 * The skin of the page: "professional" (the neutral product mark), "slimes" (the slime logo, on the Agents
 * page in Slimes mode) or "library" (the slimes catalogue). Not named data-skin: the diagram's rules hang on
 * that, and a change of it above the diagram would have every card and slime styled again.
 */
export function setSkin(/** @type {string} */ skin) {
  if (document.body.dataset.pageSkin === skin) return;
  document.body.dataset.pageSkin = skin;
  if (topEl) {
    updateLive();
    paintSource();
  }
}

function safe(/** @type {() => void} */ fn) {
  try {
    fn();
  } catch (err) {
    console.error(err);
  }
}

function renderRail() {
  railList.textContent = '';
  let lastGroup = /** @type {string | null} */ (null);
  for (const s of sections) {
    if (s.def.rail === false) continue; // a page that is not in the rail (reached by its address)
    const group = s.def.group || '';
    if (lastGroup !== null && group !== lastGroup) {
      railList.append(el('li.rail-sep', { role: 'separator' }));
    }
    lastGroup = group;
    const title = s.def.title || s.def.id;
    const link = el('a.rail-link', { href: '#/' + s.def.id, 'aria-label': title, 'data-tip': title });
    link.innerHTML = s.def.icon || icons.tree;
    // The words beside the icon show on a phone (the open rail is wider there).
    link.append(el('span.rail-label', { text: title, 'aria-hidden': 'true' }));
    s.link = link;
    paintBadge(s);
    railList.append(el('li', null, link));
  }
  if (current && current.link) current.link.setAttribute('aria-current', 'page');
  updateToggleBadge();
}

/**
 * A numbered dot on a section's rail icon (the Agents icon shows how many
 * questions wait for the owner, from every page). n null or 0 takes it off;
 * opts.stale marks a last known number (drawn hollow, said in the label).
 *
 * @param {string} id
 * @param {number | null} n
 * @param {{ stale?: boolean }} [opts]
 */
function setRailBadge(id, n, opts = {}) {
  const entry = sections.find((s) => s.def.id === id);
  if (!entry) return;
  const count = /** @type {number} */ (n) > 0 ? Math.floor(/** @type {number} */ (n)) : 0;
  const stale = !!opts.stale;
  const b = entry.badge;
  if (b ? b.count === count && b.stale === stale : !count) return;
  entry.badge = count ? { count, stale } : null;
  paintBadge(entry);
  updateToggleBadge();
}

function badgeWords(/** @type {Entry} */ entry) {
  const b = entry.badge;
  if (!b) return '';
  return b.count + (b.stale ? ' (last known)' : '') + ' waiting for you';
}

function paintBadge(/** @type {Entry} */ entry) {
  const link = entry.link;
  if (!link) return;
  const title = entry.def.title || entry.def.id;
  link.querySelector('.rail-dot')?.remove();
  const b = entry.badge;
  if (b) {
    link.append(
      el('span.rail-dot', { text: b.count > 99 ? '99+' : String(b.count), class: b.stale ? 'is-stale' : '', 'aria-hidden': 'true' }),
    );
  }
  link.setAttribute('aria-label', b ? title + ', ' + badgeWords(entry) : title);
}

// The same number on the button that opens the rail, so a phone (where the
// rail is closed after every move) still shows it.
function updateToggleBadge() {
  const btn = document.getElementById('rail-toggle');
  if (!btn) return;
  const total = sections.reduce((n, s) => n + (s.badge ? s.badge.count : 0), 0);
  const stale = total > 0 && sections.every((s) => !s.badge || s.badge.stale);
  btn.querySelector('.rail-dot')?.remove();
  if (total)
    btn.append(el('span.rail-dot', { text: total > 99 ? '99+' : String(total), class: stale ? 'is-stale' : '', 'aria-hidden': 'true' }));
  const base = btn.dataset.baseLabel || btn.getAttribute('aria-label') || '';
  btn.dataset.baseLabel = base;
  btn.setAttribute('aria-label', total ? base + ', ' + total + ' waiting for you' : base);
}

const phoneQuery = window.matchMedia('(max-width: 600px)');
const isPhone = () => phoneQuery.matches;

function setRail(/** @type {boolean} */ wanted) {
  const open = !isPhone() || wanted;
  document.body.classList.toggle('rail-closed', !open);
  document.body.classList.toggle('rail-open', open);
  railEl.inert = !open;
  const btn = /** @type {HTMLElement} */ (document.getElementById('rail-toggle'));
  btn.setAttribute('aria-expanded', String(open));
  const words = open ? 'Collapse navigation' : 'Expand navigation';
  btn.setAttribute('aria-label', words);
  btn.dataset.baseLabel = words;
  btn.dataset.tip = words;
  refreshTip(btn);
  updateToggleBadge();
  // On a phone the open rail floats over the page with a dimmed backdrop.
  const backdrop = /** @type {HTMLElement} */ (document.getElementById('rail-backdrop'));
  backdrop.hidden = !(open && isPhone());
}

// Arrow keys move through the rail (Up/Down, also Left/Right, Home, End).
function onRailKey(/** @type {KeyboardEvent} */ e) {
  const links = [...railEl.querySelectorAll('.rail-link')];
  const i = links.indexOf(/** @type {HTMLElement} */ (document.activeElement));
  if (i < 0) return;
  let j;
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') j = (i + 1) % links.length;
  else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') j = (i - 1 + links.length) % links.length;
  else if (e.key === 'Home') j = 0;
  else if (e.key === 'End') j = links.length - 1;
  else return;
  e.preventDefault();
  links[j].focus();
}

// Empty states (sad mascot, title, text), for every section

/** @typedef {{ item: string, size: number, seed: string, painted?: boolean }} Sad */
/** @param {Sad} args */
function buildSad({ item, size, seed, painted }) {
  if (isProfessional()) {
    const span = el('span.empty-slime.is-icon', { 'aria-hidden': 'true' });
    span.innerHTML = icons.tree;
    const px = Math.min(size, 40) + 'px';
    /** @type {HTMLElement} */ (span.firstElementChild).style.cssText = 'width:' + px + ';height:' + px;
    return span;
  }
  const m = /** @type {Mascots} */ (window.Mascots).create({
    item,
    mood: 'waiting',
    size,
    seed: 'empty-' + seed,
    label: '',
    keepsFace: true,
  });
  m.setAttribute('aria-hidden', 'true');
  m.classList.add('empty-slime');
  // On the slimes' canvas its movements cost a fraction of what the drawing's own do. The small
  // ones stay drawings (each canvas holds a context of its own) and rest (sad-rest.js).
  if (painted) window.MascotGL?.tend(m, { returns: true });
  else restSad(m);
  return m;
}

// WeakRef of a node -> its arguments, to draw it again (in place) when the look
// changes, also one a page keeps off the document. A discarded one is not held.
/** @type {Map<WeakRef<HTMLElement>, Sad>} */
const sadMarks = new Map();
const sadGone = new FinalizationRegistry((ref) => sadMarks.delete(ref));
/**
 * @param {HTMLElement} node
 * @param {Sad} args
 */
function keepSad(node, args) {
  const ref = new WeakRef(node);
  sadMarks.set(ref, args);
  sadGone.register(node, ref);
  return node;
}

onLookChange(() => {
  for (const [ref, args] of [...sadMarks]) {
    const node = ref.deref();
    if (node) {
      if (node.classList.contains('mascot')) {
        window.MascotGL?.forget(node);
        /** @type {Mascots} */ (window.Mascots).destroy(node);
      }
      if (!node.parentNode) continue;
      const next = buildSad(args);
      node.replaceWith(next);
      // The engine holds a slime it makes until a pointer move finds it off the
      // page: let go of one made there at once.
      if (!next.isConnected && next.classList.contains('mascot')) /** @type {Mascots} */ (window.Mascots).destroy(next);
      keepSad(next, args);
    }
    sadMarks.delete(ref);
  }
});

/**
 * The one sad slime every empty state draws, whatever the page: the 'waiting'
 * mood is the sad face. It hops under the pointer and answers a click with the
 * jump and the hearts like every other slime, and keeps the sad face. `size` is in px (the pages' small cards and
 * inline notes pass a smaller one). Under the Professional look no slime is
 * drawn: the same place holds a plain icon, and a look change redraws it.
 *
 * @param {Partial<Sad>} [parts]
 */
export function sadSlime({ item = 'sprig', size = 112, seed = 'empty', painted = false } = {}) {
  const args = { item, size, seed, painted };
  return keepSad(buildSad(args), args);
}

/**
 * A small sad slime in front of a short "nothing here" line (a card, a list or
 * a timeline with nothing in it). Returns the same node.
 *
 * @param {HTMLElement} node
 * @param {number} [size]
 */
export function sadNote(node, size = 28) {
  node.classList.add('sad-note');
  node.prepend(sadSlime({ size, seed: /** @type {string} */ (node.textContent) }));
  return node;
}

/**
 * An empty state: the sad slime, a title and a text, the same on every page.
 *
 * @param {{ title?: string, text?: string, item?: string }} [parts]
 */
export function emptyState({ title, text, item = 'sprig' } = {}) {
  // Painted on the canvas, the one large slime of a page; the small ones in lines of text keep
  // their drawings, for each canvas is a context and a page holds only so many.
  const holder = el('div.empty-mark', { 'aria-hidden': 'true' }, sadSlime({ item, seed: title || '', painted: true }));
  return el(
    'div.empty',
    { role: 'status' },
    holder,
    title ? el('h2.empty-title', { text: title }) : null,
    text ? el('p.empty-text', { text }) : null,
  );
}

/** @typedef {{ title: string, reason: string }} Failure an error that was answered: what it means and why */

// Nothing answered: no reply at all (what read it says so with `lost`), or a gateway's status without the monitor's own
// words. A fault of the page's own code is neither.
const noReply = (/** @type {any} */ err, /** @type {string} */ words) => err?.lost || (!words && err?.status >= 502 && err?.status <= 504);

/**
 * What a reading that failed was answered with: null when nothing answered (no
 * reply at all, or a gateway's status without the monitor's own words), else a
 * true title and the reason in one line, with no status code.
 *
 * @param {any} err as fetchJSON and the Memory page's reader throw it
 * @param {string} title what could not be read
 * @returns {Failure | null}
 */
export function answerOf(err, title) {
  const words = String(err?.body?.error || '');
  if (noReply(err, words)) return null;
  const reason = words
    .split('\n')[0]
    .replace(/ with (code|status) \d+|exit status \d+:? */g, '')
    .replace(/^the /, 'The ')
    .trim();
  const late = err?.status === 504 || /did not answer within|timed out/.test(reason);
  return { title: late ? 'The agent system did not answer' : title, reason };
}

/**
 * What every page shows when its first reading failed, with a way to read again:
 * that the monitor did not answer or, with an answer, what it was.
 *
 * @param {(e: Event) => unknown} retry called with the button's press
 * @param {Failure | null} [answer] as answerOf() gives it
 */
export function lostState(retry, answer = null) {
  const node = emptyState({ title: answer ? answer.title : 'The monitor did not answer', text: answer?.reason });
  node.classList.add('is-lost');
  node.dataset.said = JSON.stringify(answer);
  const line = /** @type {HTMLElement | null} */ (node.querySelector('.empty-text'));
  if (line) line.title = line.textContent || '';
  const again = el('button.gh-btn', { type: 'button', text: 'Try again' });
  again.addEventListener('click', retry);
  node.append(el('div.gh-blankslate-actions', null, again));
  return node;
}

/**
 * Whether what stands in `box` already says this, so that it is not drawn anew.
 *
 * @param {Element} box
 * @param {Failure | null} [answer]
 */
export function saysLost(box, answer = null) {
  return /** @type {HTMLElement | null} */ (box.querySelector(':scope > .is-lost'))?.dataset.said === JSON.stringify(answer);
}

/** @type {HTMLElement} */
let liveDot, liveText, noticeBox, banner, workEl;

// The status's text, painted from what freshness.js says.
const SLOW_TICK = 10000; // after a minute the age is written every 10 s
let liveWrittenAt = 0;
// Where the work feed comes from, beside it; set once the bar is there.
let paintSource = () => {};

/**
 * An age of a minute or more is rewritten every 10 s only.
 *
 * @param {HTMLElement} box
 * @param {import('./freshness.js').LiveState} state
 * @param {boolean | undefined} fromTick
 */
function steadyText(box, { mode, text, words }, fromTick) {
  const slow =
    fromTick === true && words && !words.stalled && !words.off && words.last && now() - words.last >= 60000 && box.dataset.mode === mode;
  if (slow && now() - liveWrittenAt < SLOW_TICK && /^(Live · |Updated )\d/.test(/** @type {string} */ (liveText.textContent)))
    return /** @type {string} */ (liveText.textContent);
  liveWrittenAt = now();
  return text;
}

/**
 * On a phone the status is inside the menu: its button carries the warning.
 *
 * @param {string} mode
 * @param {string} text
 */
function warnOnMore(mode, text) {
  const more = /** @type {HTMLElement} */ (document.getElementById('tb-more'));
  const warn = mode === 'stale' || mode === 'down';
  const marked = warn ? mode : '';
  if ((more.dataset.mode || '') === marked) return;
  more.dataset.mode = marked;
  more.setAttribute('aria-label', warn ? 'More controls, ' + text : 'More controls');
}

/** @param {boolean} [fromTick] */
function updateLive(fromTick) {
  paintRefresh();
  const state = liveState(shownId());
  const { mode, words } = state;
  const box = /** @type {HTMLElement} */ (liveDot.parentElement);
  const text = steadyText(box, state, fromTick);
  if (box.dataset.mode !== mode) box.dataset.mode = mode;
  if (liveText.textContent !== text) liveText.textContent = text;
  // The data chip follows the connection in the same step, not on the next tick.
  paintSource();
  if (words) renderFresh(words, sadNote);
  const label = words && words.why ? text + '. ' + words.why : text;
  if (box.getAttribute('aria-label') !== label) box.setAttribute('aria-label', label);
  warnOnMore(mode, text);
  /** @type {HTMLElement} */ (document.getElementById('fresh-pop')).hidden = !words;
}

function shortLabel(/** @type {string} */ text) {
  const m = /^([^:.]{2,24})[:.]/.exec(text || '');
  return m ? m[1] : 'Notice';
}

function updateNotices() {
  const list = (store.state && store.state.notices) || [];
  noticeBox.textContent = '';
  banner.textContent = '';
  /** @type {NonNullable<PageState['notices']>} */
  const warns = [];
  for (const n of list) {
    // A delayed source is shown by the one status button (Live / Delayed) and its popover.
    if (n.id === 'delayed') continue;
    // The source label beside the freshness says "Demo data"; the notice would say it twice.
    if (n.id === 'demo') continue;
    if (n.level === 'warn') warns.push(n);
    else noticeBox.append(el('span.notice-chip', { title: n.text, text: shortLabel(n.text) }));
  }
  for (const n of warns) banner.append(el('p.banner-line', { text: n.text }));
  banner.hidden = !warns.length;
}

// The configuration's default appearance (app.ui.theme): it applies while
// this browser has made no choice of its own in Preferences.
function syncAppearance() {
  const ui = store.snapshot && store.snapshot.app && store.snapshot.app.ui;
  if (!ui || !ui.theme) return;
  setConfigDefault(ui.theme);
  defaultChanged();
}

const REFRESH_ICON =
  '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8M4 3.5V8h4.5M4 13a8 8 0 0 0 14.3 4.9L20 16M20 20.5V16h-4.5"/></svg>';

let needed = 0;

/**
 * What waits for the owner is said on the rail from every page's first draw. A
 * number whose reading failed, or that no reading says any more, is the last
 * known one.
 */
export function showNeeds() {
  const said = waiting();
  if (said) needed = said.list.length;
  setRailBadge('agents', needed, { stale: !said || said.old });
}

function buildTopBar() {
  topEl = /** @type {HTMLElement} */ (document.getElementById('topbar'));
  const toggle = /** @type {HTMLElement} */ (document.getElementById('rail-toggle'));
  toggle.innerHTML = icons.sidebar;
  toggle.addEventListener('click', () => setRail(document.body.classList.contains('rail-closed')));

  startLogo();

  liveDot = /** @type {HTMLElement} */ (document.getElementById('live-dot'));
  liveText = /** @type {HTMLElement} */ (document.getElementById('live-text'));
  noticeBox = /** @type {HTMLElement} */ (document.getElementById('notices'));
  workEl = /** @type {HTMLElement} */ (document.getElementById('work-chip'));
  // Where the work feed comes from (live, demo, not connected), kept right
  // every second so its age counts.
  paintSource = () => {
    // "Not connected" is the status's own word, never a chip beside it.
    const c = sourceLabel();
    workEl.hidden = !c || c.kind === 'off';
    if (workEl.hidden) return;
    const chip = /** @type {NonNullable<typeof c>} */ (c);
    if (workEl.textContent !== chip.text) workEl.textContent = /** @type {string} */ (chip.text);
    if (workEl.dataset.kind !== chip.kind) workEl.dataset.kind = chip.kind;
    if (workEl.title !== chip.title) workEl.title = /** @type {string} */ (chip.title);
  };
  onWork(() => updateLive()); // paints the chip too: the status's words follow the work feed at once
  onWork(showNeeds);
  onTick(paintSource);
  onTick(showNeeds); // a reading grows old with no news of it
  banner = /** @type {HTMLElement} */ (document.getElementById('banner'));
  buildOverflow();
}

// Narrow bar: the "..." button opens the controls as a menu (the same
// buttons, so each keeps its own behaviour); Escape or a click outside closes
// it.
function buildOverflow() {
  const more = /** @type {HTMLElement} */ (document.getElementById('tb-more'));
  const box = /** @type {HTMLElement} */ (document.getElementById('tb-controls'));
  more.innerHTML = icons.more;
  const set = (/** @type {boolean} */ on, /** @type {boolean} */ refocus = false) => {
    box.classList.toggle('open', on);
    more.setAttribute('aria-expanded', String(on));
    if (!on && refocus) more.focus();
  };
  more.addEventListener('click', () => set(!box.classList.contains('open')));
  document.addEventListener(
    'pointerdown',
    (e) => {
      const target = /** @type {Element} */ (e.target);
      if (box.classList.contains('open') && !(target.closest && target.closest('#tb-controls, #tb-more'))) set(false);
    },
    true,
  );
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !box.classList.contains('open')) return;
    e.preventDefault(); // the menu used the key: the page under it stays
    set(false, true);
  });
  window.addEventListener('resize', () => {
    if (!more.offsetParent && box.classList.contains('open')) set(false);
  });
  bindFreshPopover(box);
}

// The live button pins its freshness popover (it also shows on hover and focus).
function bindFreshPopover(/** @type {HTMLElement} */ box) {
  const live = /** @type {HTMLElement} */ (box.querySelector('.live'));
  const liveBox = /** @type {HTMLElement} */ (live.parentElement);
  live.addEventListener('click', () => liveBox.classList.toggle('pinned'));
  // Closed by Escape, it stays closed under a pointer or a focus that is still
  // there, until the button is asked again.
  const asked = () => liveBox.classList.remove('shut');
  live.addEventListener('click', asked);
  // A window found again gives its button the focus once more: nobody asked.
  let left = false;
  window.addEventListener('blur', () => {
    left = document.activeElement === live;
  });
  live.addEventListener('focus', () => {
    if (!left) asked();
    left = false;
  });
  liveBox.addEventListener('pointerenter', asked);
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (liveBox.classList.contains('pinned') && !liveBox.contains(/** @type {Node | null} */ (e.target)))
        liveBox.classList.remove('pinned');
    },
    true,
  );
  // Escape anywhere closes the shown popover (pinned, or held open by the
  // pointer or the keyboard focus) and nothing else. In the capture phase, so
  // that no dialog, menu or page acts on the key first; a shown tooltip still
  // comes before it, and a popover in the closed menu takes none.
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !live.getClientRects().length) return;
      const pop = /** @type {HTMLElement} */ (document.getElementById('fresh-pop'));
      const held = !liveBox.classList.contains('shut') && !pop.hidden && (liveBox.matches(':hover') || live.matches(':focus-visible'));
      if (!liveBox.classList.contains('pinned') && !held) return;
      e.preventDefault();
      e.stopPropagation();
      liveBox.classList.remove('pinned');
      liveBox.classList.add('shut');
    },
    true,
  );
}

// The rail: closed on a phone, where a tap beside it or Escape closes it again.
function setUpRail() {
  setRail(false);
  phoneQuery.addEventListener('change', () => setRail(false));
  // A tap on the dimmed backdrop beside the open rail on a phone closes it.
  /** @type {HTMLElement} */ (document.getElementById('rail-backdrop')).addEventListener('click', () => setRail(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isPhone() && document.body.classList.contains('rail-open')) {
      e.preventDefault();
      setRail(false);
    }
  });
}

// "Skip to the content" moves the focus and nothing else: followed as a link, its
// address would be taken for a page of its own and the first page shown.
function bindSkip() {
  /** @type {HTMLElement} */ (document.querySelector('.skip-link')).addEventListener('click', (e) => {
    e.preventDefault();
    mainEl.focus();
  });
}

function bindBack() {
  window.addEventListener('argus:back', () => {
    if (!document.querySelector('dialog[open]')) goBack();
  });
  // On the window, so that a page's own Escape (on the document) comes first.
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(/** @type {Element} */ (e.target).tagName)) return;
    if (goBack()) e.preventDefault();
  });
}

function bindRefresh() {
  /** @type {HTMLElement} */ (document.getElementById('tb-refresh')).innerHTML = REFRESH_ICON;
  /** @type {HTMLElement} */ (document.getElementById('tb-refresh')).addEventListener('click', refreshAll);
  window.addEventListener('argus:refresh', refreshAll);
}

function bindHistory() {
  window.addEventListener('hashchange', onHashChange);
  window.addEventListener('popstate', () => {
    going = false;
  });
  document.addEventListener('click', onPageLink);
}

// Everything in the bar, from what the store holds now.
function refreshTop() {
  syncTheme();
  syncAppearance();
  updateLogo();
  updateLive();
  updateNotices();
  paintSource();
}

// What keeps the bar right from here on.
function followStore() {
  // A new version of the theme pack (the program names the one in use):
  // fetched once; every slime is drawn anew with it, the logo and the tab's
  // icon too.
  document.addEventListener('mascotstheme', redrawLogo);
  on('snapshot', () => {
    refreshTop();
    scheduleBoundary(); // the weather place's time zone may have changed
  });
  on('state', refreshTop);
  on('heartbeat', () => {
    noteReadingAt();
    updateLive();
  });
  on('state', noteReadingAt);
  on('activity', () => updateLive());
  on('connection', () => {
    updateLogo();
    updateLive();
  });
  on('updating', () => updateLive());
  on('read', () => updateLive());
  onTick(() => {
    updateLive(true);
    updateLogo();
  });
  document.addEventListener('visibilitychange', () => {
    runTicker();
    if (!document.hidden) {
      updateLogo();
      scheduleBoundary();
    }
  });
  window.addEventListener('pageshow', () => {
    updateLogo();
    scheduleBoundary();
  });
}

/** Builds the bar and the rail, opens the section of the address and connects the stream. */
export function startShell() {
  railEl = /** @type {HTMLElement} */ (document.getElementById('rail'));
  railList = /** @type {HTMLElement} */ (document.getElementById('rail-list'));
  mainEl = /** @type {HTMLElement} */ (document.getElementById('main'));
  startTooltips(); // first: a shown tooltip takes Escape before the bar's popover
  buildTopBar();
  setUpRail();
  bindSkip();
  bindBack();
  bindRefresh();
  // The gear at the rail's foot opens Preferences (the appearance).
  mountPreferences(railEl);
  railEl.addEventListener('keydown', onRailKey);

  // Sections queued by classic scripts before the shell started.
  for (const def of window.AgentMonitorSections || []) registerSection(def);
  renderRail();
  bindHistory();
  route();
  followStore();

  refreshTop();
  scheduleBoundary();
  runTicker();
  start();
}

// Classic scripts can register sections too: window.AgentMonitor.registerSection(def).
window.AgentMonitor = Object.assign(window.AgentMonitor || {}, { registerSection, app, icons });
