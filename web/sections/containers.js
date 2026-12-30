// The Containers section: the local container runtimes' containers in
// dense one-line rows (state badge, name, project, short image, health,
// CPU and memory bars, uptime, ports, and the actions that fit), grouped
// by compose project when there are several (a header per project with
// "running/total", a health roll-up and Start all / Stop all / Restart
// all; groups collapse), a runtime switch when more than one runtime
// answers, a search box, filter chips (All, Running,
// Problems, Done, Stopped) and a sort control. Start / Stop / Restart
// (only what fits; Stop and Restart ask first; one action per container
// at a time) and, beside the list, a log viewer that follows live (filter
// with highlight, pause, copy, clear, jump to latest, the last 2000
// lines). Keyboard: "/" focuses the search box, the arrow keys move
// between rows and groups, Enter opens a log, Escape closes it.
//
// Data comes from the section's own event stream, open only while the
// section is shown (the server reads the runtimes only while someone
// watches): GET /api/containers/stream?runtime=<name> sends a
// "containers" view on every change; GET /api/containers/<id>/logs sends
// "lines" and finally "end". Actions are POST
// /api/containers/<id>/<start|stop|restart> through app.action(), which
// adds the per-run token. See docs/ARCHITECTURE.md.
//
// This file makes the page, follows the list stream, draws what was read and
// runs the actions. The parts are in containers-<part>.js: model (what is said
// of a container), row, group, list, bar, heads, log, logview and lines.

import { registerSection, onRefresh, lostState } from '../app/shell.js';
import { icons } from '../app/icons.js';
import { onRelease } from '../app/release.js';
import { el, prefs, parseRecord } from '../app/util.js';
import { GH_ICONS, blankslate, confirmDialog } from '../app/gh.js';
import { createStacks } from './stacks.js';
import { readResult, streamed } from '../app/store.js';
import { SORTS, rtQuery, isEnded, projectOf } from './containers-model.js';
import { updateRow, updateUptime } from './containers-row.js';
import { updateGroup } from './containers-group.js';
import { createList, fitList, renderList, filterRows, wireList } from './containers-list.js';
import { createBar } from './containers-bar.js';
import { createRuntimeMenu, createHeads, wireHeads, syncHeads, setSummary, renderRuntimes, wantedRuntime } from './containers-heads.js';
import { createLog, openLog, closeLog, followAgain, renderLogHead, wireLog } from './containers-log.js';

/** @typedef {import('./containers-model.js').Container} Container */
/** @typedef {import('./containers-model.js').View} View */

/**
 * What the parts of the page share: what was read, what was chosen, the
 * elements and the steps one part asks of another.
 * @typedef {object} Page
 * @property {AppContext} app
 * @property {HTMLElement} root
 * @property {SectionContext['header']} header
 * @property {boolean} shown
 * @property {View | null} view the last view from the server
 * @property {boolean} unanswered the stream broke before the first view came
 * @property {EventSource | null} es the list stream
 * @property {string} esRuntime the runtime the open stream asked for
 * @property {number} retryTimer
 * @property {number} retryDelay
 * @property {string} emptyKey what the empty state says now
 * @property {boolean} stacksAsked
 * @property {Map<string, any>} rows id -> row parts
 * @property {Map<string, any>} groups project ('' for none) -> group parts
 * @property {Map<string, string>} busy id -> verb while an action runs
 * @property {Map<string, string>} errors id -> message of the last failed action
 * @property {string} query the search box, lower case
 * @property {string} mode all, running, problems, done or stopped
 * @property {string} sortKey
 * @property {string} layout auto, group or flat
 * @property {Set<string>} collapsed
 * @property {boolean} grouped the list shows groups now
 * @property {boolean} multiProject more than one compose project: flat rows name theirs
 * @property {string} logId container shown in the log viewer
 * @property {string} reveal opened container whose row is still to be brought into view
 * @property {number} seat where that left the list; -1 once the user has scrolled it
 * @property {boolean} dialogOpen a confirmation is open
 * @property {number} dialogSeq
 * @property {any} openedMenu
 * @property {HTMLElement} status
 * @property {HTMLElement} emptyBox
 * @property {HTMLElement} split the list and the log side by side
 * @property {ReturnType<typeof createStacks>} stacks
 * @property {import('./containers-bar.js').Tools} tools
 * @property {import('./containers-heads.js').Heads} heads
 * @property {import('./containers-list.js').ListView} listing
 * @property {import('./containers-log.js').Log} log
 * @property {() => void} fit
 * @property {() => void} render
 * @property {() => void} applyFilter
 * @property {(c: Container, verb: string, from: HTMLElement) => void} ask
 * @property {(c: Container, verb: string) => Promise<void>} run
 * @property {(title: string, text: string, ok: string, onOk: () => void, from: HTMLElement) => void} openDialog
 * @property {(key: string) => void} chooseRuntime
 */

const CONFIRM = {
  stop: {
    title: (n) => 'Stop ' + n + '?',
    text: '',
    button: 'Stop',
  },
  restart: {
    title: (n) => 'Restart ' + n + '?',
    text: '',
    button: 'Restart',
  },
};

if (!document.querySelector('link[data-section="containers"]')) {
  document.head.append(el('link', { rel: 'stylesheet', href: 'sections/containers.css', 'data-section': 'containers' }));
}

// Icons the shared set lacks (the shared icon table is only read here, never edited).
Object.assign(GH_ICONS, {
  ctrArrowDown: '<path d="M8 2.8v9.6M4 8.6l4 4 4-4"/>',
  ctrTrash: '<path d="M2.8 4.2h10.4M6.2 4.2V2.8h3.6v1.4M4 4.2l.6 8.6h6.8l.6-8.6"/>',
  ctrClock: '<circle cx="8" cy="8" r="6.2"/><path d="M8 4.6V8l2.2 1.4"/>',
  ctrHeart: '<path d="M8 13.2S2.6 10 2.6 6.2A2.8 2.8 0 0 1 8 5.2a2.8 2.8 0 0 1 5.4 1C13.4 10 8 13.2 8 13.2Z"/>',
});

/**
 * Whether the settings have the section on.
 *
 * @param {Page} page
 * @returns {boolean}
 */
const on = (page) => !!(/** @type {{ containers?: boolean }} */ (page.app.features()).containers);

/** What is chosen in this browser, and nothing read yet. */
function choices() {
  const sort = prefs.get('containers.sort', 'name');
  return {
    query: '',
    mode: 'all',
    sortKey: SORTS.some((s) => s.key === sort) ? sort : 'name',
    layout: prefs.get('containers.layout', 'auto'),
    collapsed: new Set(/** @type {string[]} */ ([]).concat(prefs.get('containers.collapsed', [])).filter((x) => typeof x === 'string')),
    grouped: false,
    multiProject: false,
    logId: '',
    reveal: '',
    seat: -1,
    dialogOpen: false,
    dialogSeq: 0,
    openedMenu: null,
  };
}

/**
 * The page before its parts are made.
 *
 * @returns {Page}
 */
function newPage({ app, header, root }) {
  const page = /** @type {Page} */ ({
    app,
    root,
    header,
    shown: false,
    view: null,
    unanswered: false,
    es: null,
    esRuntime: '',
    retryTimer: 0,
    retryDelay: 1000,
    emptyKey: '',
    stacksAsked: false,
    rows: new Map(),
    groups: new Map(),
    busy: new Map(),
    errors: new Map(),
    ...choices(),
    status: el('p.ctr-wait', { role: 'status', text: '' }),
    emptyBox: el('div.ctr-empty'),
  });
  page.fit = () => fitList(page);
  page.render = () => render(page);
  page.applyFilter = () => {
    filterRows(page);
    fitList(page);
  };
  page.ask = (c, verb, from) => ask(page, c, verb, from);
  page.run = (c, verb) => run(page, c, verb);
  page.openDialog = (title, text, ok, onOk, from) => openDialog(page, { title, text, ok, onOk, from });
  page.chooseRuntime = (key) => chooseRuntime(page, key);
  return page;
}

function openStream(page) {
  clearTimeout(page.retryTimer);
  page.retryTimer = 0;
  if (page.es || !page.shown || document.hidden || !on(page)) return;
  page.esRuntime = wantedRuntime();
  const source = new EventSource('/api/containers/stream' + rtQuery(page.esRuntime));
  page.es = source;
  // A new connection: a log that broke off gets its tries again.
  source.addEventListener('open', () => {
    page.log.tries = 0;
  });
  source.addEventListener('containers', (e) => {
    if (source === page.es) takeView(page, e.data);
  });
  source.onerror = () => {
    if (source === page.es) streamBroke(page, source);
  };
}

/**
 * Takes what the list's stream brought and draws it.
 *
 * @param {Page} page
 * @param {string} data the event's body
 */
export function takeView(page, data) {
  page.retryDelay = 1000;
  const view = parseRecord(data);
  if (!view) return;
  page.view = view;
  streamed('containers/list', true);
  page.unanswered = false;
  render(page);
  page.stacks.sync();
  followAgain(page.log);
}

/** The list's stream broke: what is shown ages from now, and it is asked again. */
export function streamBroke(page, source) {
  streamed('containers/list', false);
  readResult('containers/list', 'The list of containers could not be read.');
  if (!page.view && !page.unanswered) {
    page.unanswered = true;
    render(page);
  }
  if (source.readyState === EventSource.CLOSED) {
    page.es = null;
    page.retryTimer = setTimeout(() => openStream(page), page.retryDelay);
    page.retryDelay = Math.min(page.retryDelay * 2, 30000);
  }
}

/** Ends the list's stream and what would open it again. */
export function closeStream(page) {
  streamed('containers/list', false);
  clearTimeout(page.retryTimer);
  page.retryTimer = 0;
  if (page.es) page.es.close();
  page.es = null;
}

/** The runtime switch: remembered in the browser; the stream is opened anew for the chosen runtime. */
function chooseRuntime(page, key) {
  if (page.view && page.view.runtimeKey === key && wantedRuntime() === key) return;
  prefs.set('containers.runtime', key);
  if (page.logId) page.app.navigate('containers');
  closeStream(page);
  openStream(page);
  renderRuntimes(page);
}

function showEmpty(page, key, opts) {
  page.split.hidden = true;
  syncHeads(page);
  page.status.hidden = true;
  page.emptyBox.hidden = false;
  if (page.emptyKey === key) return;
  page.emptyKey = key;
  page.emptyBox.textContent = '';
  page.emptyBox.append(opts.node ? opts.node() : blankslate(opts));
}

function readAnew(page) {
  closeStream(page);
  page.unanswered = false;
  if (!page.app.store.snapshot) page.app.askAgain();
  render(page);
  openStream(page);
}

/** Before there is a list: the word for what is waited for or, with a reading that failed, that the monitor did not answer. */
function renderWaiting(page, /** @type {string} */ word, /** @type {boolean} */ lost) {
  if (lost) {
    showEmpty(page, 'lost', { node: () => lostState(() => readAnew(page)) });
    return;
  }
  page.emptyKey = '';
  page.status.hidden = false;
  page.status.textContent = word;
  page.emptyBox.hidden = true;
  page.split.hidden = true;
  syncHeads(page);
}

function renderOff(page) {
  closeLog(page.log);
  setSummary(page);
  syncHeads(page);
  showEmpty(page, 'off', { title: 'The containers section is switched off' });
}

/** No runtime answers. The state only: the server's advice text tells what to do, so it is not shown. */
function renderDown(page) {
  const a = /** @type {NonNullable<View['advice']>} */ (page.view.advice || {});
  setSummary(page);
  syncHeads(page);
  showEmpty(page, 'down:' + a.title, { title: a.title || 'No container runtime is running' });
  renderLogHead(page.log);
}

function renderContainers(page, cs) {
  page.status.hidden = true;
  page.emptyBox.hidden = true;
  page.emptyKey = '';
  page.split.hidden = false;
  // The list has its width before the opened row is brought into view in it.
  autoSplit(page);
  syncHeads(page);
  renderList(page, cs);
  filterRows(page);
  renderLogHead(page.log);
  fitList(page);
}

function render(page) {
  if (!page.app.store.snapshot) {
    setSummary(page);
    renderWaiting(page, 'Connecting…', page.app.store.unheard);
    return;
  }
  if (!on(page)) {
    renderOff(page);
    return;
  }
  const view = page.view;
  if (!view) {
    renderWaiting(page, 'Looking for a container runtime…', page.unanswered);
    return;
  }
  renderRuntimes(page);
  if (view.status !== 'ok') {
    renderDown(page);
    return;
  }
  const cs = view.containers || [];
  setSummary(page);
  if (!cs.length) {
    showEmpty(page, 'none:' + view.runtime, { title: 'No containers yet' });
    renderLogHead(page.log);
    return;
  }
  renderContainers(page, cs);
}

function ask(page, c, verb, from) {
  if (page.busy.has(c.id)) return;
  if (verb === 'start') {
    run(page, c, verb);
    return;
  }
  const conf = CONFIRM[verb];
  openDialog(page, { title: conf.title(c.name), text: conf.text, ok: conf.button, onOk: () => run(page, c, verb), from });
}

/** The row, the groups and the list's fit, after an action began or ended. */
function redrawActed(page, id) {
  const r = page.rows.get(id);
  if (r) updateRow(page, r);
  for (const g of page.groups.values()) updateGroup(page, g);
  fitList(page);
}

async function run(page, c, verb) {
  if (page.busy.has(c.id)) return; // one action per container at a time
  page.busy.set(c.id, verb);
  page.errors.delete(c.id);
  redrawActed(page, c.id);
  try {
    const url = '/api/containers/' + encodeURIComponent(c.id) + '/' + verb + rtQuery(page.view && page.view.runtimeKey);
    await page.app.action(url, { method: 'POST' });
  } catch (err) {
    page.errors.set(c.id, (err && err.message) || 'That did not work.');
  } finally {
    page.busy.delete(c.id);
    redrawActed(page, c.id);
  }
}

/** A confirmation in the shared dialog; the page's own keys wait while it is open. */
async function openDialog(page, { title, text, ok, onOk, from }) {
  closeDialog();
  const mine = ++page.dialogSeq;
  page.dialogOpen = true;
  const go = await confirmDialog({ title, text, confirm: ok, danger: true });
  if (mine === page.dialogSeq) page.dialogOpen = false;
  if (from && from.isConnected) from.focus();
  if (go) onOk();
}

function closeDialog() {
  for (const d of document.querySelectorAll('dialog.gh-dialog')) d.dispatchEvent(new Event('cancel', { cancelable: true }));
}

// The drag handle between the list and the log: the list
// takes 20% to 40% of the view, 28% by default, remembered.

const SPLIT_MIN = 20,
  SPLIT_MAX = 40,
  SPLIT_DEFAULT = 28;
// Without a saved width the list keeps the 400 px it always had when that lies
// within 20% to 40% of the view, else 28%.
const TODAY_PX = 400;

const clampSplit = (n) => Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, Math.round(Number(n) || SPLIT_DEFAULT)));

/** @typedef {{ split: HTMLElement, handle: HTMLElement, pct: number, auto: boolean }} Width */

/** @param {Width} width */
function autoWidth(width) {
  const w = width.split.getBoundingClientRect().width;
  const px = w > 0 && (TODAY_PX / w) * 100 >= SPLIT_MIN && (TODAY_PX / w) * 100 <= SPLIT_MAX;
  width.pct = px ? Math.round((TODAY_PX / w) * 100) : SPLIT_DEFAULT;
  width.split.style.setProperty('--ctr-left', px ? TODAY_PX + 'px' : SPLIT_DEFAULT + '%');
  width.handle.setAttribute('aria-valuenow', String(width.pct));
}

function remember(pct) {
  try {
    prefs.set('containers.split', pct);
  } catch {
    /* storage refused */
  }
}

/**
 * @param {Width} width
 * @param {number} n
 * @param {boolean} save
 */
function setWidth(width, n, save) {
  width.auto = false;
  width.pct = clampSplit(n);
  width.split.style.setProperty('--ctr-left', width.pct + '%');
  width.handle.setAttribute('aria-valuenow', String(width.pct));
  if (save) remember(width.pct);
}

/**
 * Takes the list's width saved in this browser, where there is one.
 *
 * @param {Width} width
 */
export function restoreWidth(width) {
  try {
    const saved = prefs.get('containers.split', null);
    if (typeof saved === 'number') {
      width.pct = clampSplit(saved);
      width.auto = false;
    }
  } catch {
    /* storage refused */
  }
  if (width.auto) autoWidth(width);
  else setWidth(width, width.pct, false);
}

/** @param {Width} width */
function wireHandle(width) {
  const { handle, split } = width;
  const endDrag = () => {
    if (handle.classList.contains('is-drag')) {
      handle.classList.remove('is-drag');
      setWidth(width, width.pct, true);
    }
  };
  handle.addEventListener('pointerdown', (e) => {
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('is-drag');
    onRelease(handle, e, endDrag);
  });
  handle.addEventListener('mousedown', (e) => e.preventDefault());
  handle.addEventListener('pointermove', (e) => {
    if (!handle.classList.contains('is-drag')) return;
    const r = split.getBoundingClientRect();
    if (r.width > 0) setWidth(width, ((e.clientX - r.left - 8) / r.width) * 100, false);
  });
  handle.addEventListener('dblclick', () => {
    width.auto = true;
    remember(null);
    autoWidth(width);
  });
  handle.addEventListener('keydown', (e) => {
    const to = { ArrowLeft: width.pct - 2, ArrowRight: width.pct + 2, Home: SPLIT_MIN, End: SPLIT_MAX }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setWidth(width, to, true);
  });
}

/** @type {WeakMap<Page, Width>} */
const widths = new WeakMap();

/**
 * Fits the list's width to a view that changed, unless the width was chosen.
 *
 * @param {Page} page
 */
function autoSplit(page) {
  const width = /** @type {Width} */ (widths.get(page));
  if (width.auto) autoWidth(width);
}

/** The list and the log side by side, with the handle between them. */
function createSplit(page) {
  const handle = el('div.ctr-handle', {
    role: 'separator',
    'aria-orientation': 'vertical',
    tabindex: '0',
    'aria-label': 'Resize the list and the log',
    'aria-valuemin': String(SPLIT_MIN),
    'aria-valuemax': String(SPLIT_MAX),
    title: 'Resize',
  });
  const split = el('div.ctr-split', { hidden: true }, page.listing.side, page.log.ui.logSide, handle);
  page.split = split;
  const width = { split, handle, pct: SPLIT_DEFAULT, auto: true };
  widths.set(page, width);
  restoreWidth(width);
  watchSize(page);
  wireHandle(width);
}

/**
 * Neither the view nor the filter bar changes size by the fitting, so it is
 * done at once, in the frame that brings the new size. Rows that changed by
 * themselves (another text size) are fitted in the next one: the log below may
 * not change size any more in this one.
 */
function watchSize(page) {
  if (typeof ResizeObserver !== 'function') return;
  const { list } = page.listing;
  const sized = new ResizeObserver((seen) => {
    if (seen.every((s) => s.target === list)) {
      requestAnimationFrame(page.fit);
      return;
    }
    if (seen.some((s) => s.target === page.split)) autoSplit(page);
    fitList(page);
  });
  for (const node of [page.split, page.tools.bar, list]) sized.observe(node);
}

function stacksOf(page) {
  return createStacks({
    app: page.app,
    mount: page.root,
    containersOf: (project) => {
      const view = page.view;
      if (!view || view.status !== 'ok') return null;
      const of = (view.containers || []).filter((c) => projectOf(c) === project);
      // With several runtimes, one that shows none of them may not be theirs.
      if (!of.length && (view.runtimes || []).length > 1) return null;
      return { any: of.length > 0, running: of.some((c) => !isEnded(c)), stopped: of.some(isEnded) };
    },
    onChange: () => {
      for (const g of page.groups.values()) updateGroup(page, g);
      for (const r of page.rows.values()) updateRow(page, r);
      fitList(page);
    },
  });
}

function readStacks(page) {
  if (!on(page)) return undefined;
  page.stacksAsked = true;
  return page.stacks.refresh();
}

/**
 * Refresh reads the runtimes again; when they were checked is in the bar's one
 * status, which also says so when they no longer are. Switched off in the
 * settings, nothing is asked: there is nothing that could fail.
 */
function wireRefresh(page) {
  onRefresh('containers/list', () => (on(page) ? page.app.action('/api/containers/refresh', { method: 'POST' }) : undefined));
  onRefresh('containers/stacks', () => readStacks(page));
}

/** Every stream goes. */
function closeStreams(page) {
  closeStream(page);
  closeLog(page.log, true);
}

/** The streams of a page that shows again, its log from where it was. */
function openStreams(page) {
  openStream(page);
  if (page.logId && !page.log.ended) openLog(page.log, page.logId, true);
}

function wireLeaving(page) {
  document.addEventListener('visibilitychange', () => {
    // A hidden tab holds no stream: several tabs stay under the browser's limit of connections.
    if (document.hidden) closeStreams(page);
    else if (page.shown) openStreams(page);
  });
  // Leaving the page (reload, close, the back/forward cache): every stream
  // goes at once, so the next page's first request is not queued behind
  // them; a page restored from the cache opens them again.
  window.addEventListener('pagehide', () => closeStreams(page));
  window.addEventListener('pageshow', (e) => {
    if (!e.persisted || document.hidden || !page.shown) return;
    openStreams(page);
  });
}

function wireApp(page) {
  const app = page.app;
  app.on('unheard', () => {
    if (page.shown) render(page);
  });
  app.on('snapshot', () => {
    if (!page.shown) return;
    if (on(page)) {
      openStream(page);
      if (!page.stacksAsked) readStacks(page);
    } else closeStream(page);
    render(page);
  });
  app.onTick(() => {
    if (!page.shown) return;
    let wider = false;
    for (const r of page.rows.values()) wider = updateUptime(app, r) || wider;
    if (wider) fitList(page);
  });
}

/** Which input was used last: a focus ring shows after the keyboard only (a menu that gives the focus back after a click shows none). */
function trackInput(root) {
  document.addEventListener(
    'pointerdown',
    () => {
      root.dataset.input = 'pointer';
    },
    true,
  );
  document.addEventListener(
    'keydown',
    () => {
      root.dataset.input = 'key';
    },
    true,
  );
}

/** A test hook for the browser checks. */
function addHook(page) {
  /** @type {HTMLElement & { __containers?: object }} */ (page.root).__containers = {
    get view() {
      return page.view;
    },
    get streamOpen() {
      return !!page.es;
    },
    get logOpen() {
      return !!page.log.es;
    },
    get logModel() {
      const { drawn, lines, paused, stick } = page.log.buf;
      return { lines: drawn, held: lines.length - drawn, paused, stick };
    },
    stacks: page.stacks,
    inject(v) {
      page.view = v;
      render(page);
    },
  };
}

/** The page's parts, in the body and the bar. */
function build(page, body) {
  const runtimeMenu = createRuntimeMenu(page);
  page.tools = createBar(page);
  page.stacks = stacksOf(page);
  page.heads = createHeads(page, runtimeMenu);
  wireHeads(page);
  wireRefresh(page);
  page.listing = createList(page.tools.bar);
  page.log = createLog(page);
  createSplit(page);
  body.append(el('div.ctr-content.gh-page', null, page.status, page.emptyBox, page.split));
}

function showPage(page, sub) {
  page.shown = true;
  readStacks(page);
  openStream(page);
  render(page);
  const id = /^[0-9a-f]{12}$/.test(sub || '') && !(page.app.store.snapshot && !on(page)) ? sub : '';
  if (id) openLog(page.log, id);
  else if (page.logId) closeLog(page.log);
}

function hidePage(page) {
  page.shown = false;
  page.stacks.close();
  closeDialog();
  closeLog(page.log);
  closeStream(page);
}

registerSection({
  id: 'containers',
  title: 'Containers',
  icon: icons.cube,
  order: 50,
  page: () => 'log', // one log after another takes the same place in the history
  create(/** @type {SectionContext} */ ctx) {
    ctx.root.classList.add('section-containers');
    const page = newPage(ctx);
    build(page, ctx.body);
    wireList(page);
    wireLog(page.log);
    trackInput(page.root);
    wireApp(page);
    wireLeaving(page);
    addHook(page);
    return {
      show: (sub) => showPage(page, sub),
      hide: () => hidePage(page),
    };
  },
});
