// The "PR previews" section: pull-request drafts the bots prepared for the
// owner to read before a public pull request is opened (read only), laid
// out as GitHub's pull-request pages in the app's own look.
//
// Routes: #/pr-previews (the list), #/pr-previews/<id> (a draft, the
// Conversation tab: our Description), #/pr-previews/<id>/files (its Files
// changed tab), #/pr-previews/<id>/commits (its Commits tab) and
// #/pr-previews/<id>/commits/<sha> (one commit); a base and compare picked
// for the draft follow as "?base=...&compare=..." (prcompare.js).
//
// The parts: what is read (prdata.js), the list (prlist.js), a draft's page
// (prdraft.js) with its description (prdesc.js) and Files changed view
// (prfiles.js, prfile.js, prtree.js, prdiff.js), the reader's place
// (prplace.js) and the small pieces they share (prparts.js).
//
// With no drafts folder configured the server lists its built-in sample
// draft (listing.sample), which is shown with a note on how to set the
// folder up.
//
// Data: GET /api/prdrafts/stream (Server-Sent Events, "drafts" with the
// list) while the section is shown and the page is visible, and
// GET /api/prdrafts/draft/<id> for one draft (fetched again when the
// draft's version in the list changes). See docs/ARCHITECTURE.md.
//
// The description arrives as HTML from the server's own safe renderer, in
// two versions: the GitHub rendering (bodyGithub, shown by prrender.js,
// always) and plain (bodyHtml, only the automatic fallback); either is parsed in an inert document
// and copied element by element through an allowlist before it reaches the
// page. Titles, branch names and diff text are always set as text.
//
// The states of a draft map onto GitHub's pull-request states and the pill
// shows GitHub's word, our own word being the pill's tooltip, so that the
// state is said once: ready = Draft (grey), opened = Opened (purple: it became
// a real pull request; nothing says whether that one was merged), discarded =
// Closed (red). An approved draft's pill says our word, Approved (green), as its
// tooltip does. The list's tabs say where a draft stands: All,
// Waiting (ready and approved), On GitHub (opened), Closed (discarded); a draft that cannot be read counts under All only.

import { registerSection, onRefresh } from '../app/shell.js';
import { icons } from '../app/icons.js';
import { openThing } from '../app/store.js';
import { el, plural } from '../app/util.js';
import { createMisses } from '../app/misses.js';
import { theme as currentTheme, onThemeChange } from '../app/appearance.js';
import { branch, ageText } from './prparts.js';
import { createList, renderList, listSignature, isOpenDraft } from './prlist.js';
import { createStream, summaryFor, fetchDraft } from './prdata.js';
import { renderDraft, filesView } from './prdraft.js';
import { createPlace } from './prplace.js';
import { endTrees } from './prtree.js';
import { createCompare, parseQuery, queryString } from './prcompare.js';
import { createWorktrees, REPO_ROUTE, parseRepoQuery, repoQueryString } from './prworktrees.js';

// What the server answers (internal/prdrafts).
/** @typedef {import('./prdiff.js').Diff} Diff */
/** @typedef {{ id: string, readable: boolean, problem?: string, title: string, repo: string, base: string, head: string, commit: string, state: string, created: string | null, updated: string | null, prUrl?: string, changed?: string, version: string }} Draft */
/** @typedef {{ configured?: boolean, available?: boolean, sample?: boolean, problem?: string, missing?: boolean, drafts: Draft[], repos?: string[], more?: number, author?: string, authorAvatar?: boolean }} Listing */
/** @typedef {{ draft: Draft, diff?: Diff | null, bodyHtml?: string, bodyGithub?: string, author?: string, authorAvatar?: boolean }} DraftReply */

/** @typedef {{ asked?: string, data?: DraftReply, error?: string, again?: boolean, stale?: boolean, unread?: boolean, unanswered?: boolean, missed?: boolean, answer?: import('../app/shell.js').Failure | null }} Detail */
/** @typedef {{ id: string, tab: string, sha: string, query: { base: string, compare: string } }} Route */
/**
 * What the section keeps, shared by its parts.
 * @typedef {object} Page
 * @property {any} app
 * @property {HTMLElement} root
 * @property {SectionContext['header']} header
 * @property {HTMLElement} body the scroller
 * @property {HTMLElement} view
 * @property {Listing | null} listing the last Listing from the stream
 * @property {boolean} unanswered the stream broke before the first list came
 * @property {boolean} shown
 * @property {Route} route
 * @property {Map<string, Detail>} details id -> { version, data } or { error }
 * @property {string} loading id + version being fetched
 * @property {string} drawn what the open draft view shows now
 * @property {string} focusTab a tab to focus after the next drawing (arrow keys)
 * @property {boolean} focusDraft a draft was opened from the list: focus its title once drawn
 * @property {{ id: string, said: boolean } | null} away the draft the list does not have
 * @property {import('./prfiles.js').FilesView | null} files the Files changed view shown now
 * @property {import('./prdesc.js').Description} desc
 * @property {ReturnType<typeof createCompare>} compare
 * @property {ReturnType<typeof createWorktrees>} worktrees
 * @property {import('./prlist.js').List} list
 * @property {ReturnType<typeof createMisses>} misses
 * @property {import('./prdata.js').Stream} stream
 * @property {import('./prplace.js').Place} place
 * @property {() => void} render
 * @property {(...nodes: Node[]) => void} replaceView
 * @property {() => string} currentKey
 * @property {(title?: string | null) => void} paintBar
 * @property {() => boolean} focusIsHere
 * @property {() => boolean} byPointer
 */

/** @param {HTMLElement | null} t */
function inField(t) {
  return !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable));
}

/**
 * How the last input came (keyboard or pointer): focus is moved by script
 * only after the keyboard, so a click never leaves a focus ring behind, and
 * the state line is outlined only once a key was pressed.
 */
function followInput() {
  const PLAIN = new Set(['Shift', 'Control', 'Alt', 'Meta']);
  document.addEventListener(
    'keydown',
    (e) => {
      if (!PLAIN.has(e.key)) document.documentElement.dataset.prInput = 'key';
    },
    true,
  );
  document.addEventListener(
    'pointerdown',
    () => {
      document.documentElement.dataset.prInput = 'pointer';
    },
    true,
  );
}

const byPointer = () => document.documentElement.dataset.prInput === 'pointer';

/**
 * The colours follow the page's appearance (Preferences): the diagrams
 * of a shown description are drawn again in the new scheme.
 * @param {Page} P
 */
function followTheme(P) {
  P.desc = { app: P.app, listing: () => P.listing, theme: currentTheme(), mounted: null };
  onThemeChange((t) => {
    P.desc.theme = t;
    if (P.desc.mounted) P.desc.mounted.setScheme(t);
  });
}

/** @param {Page} P */
function currentKey({ route }) {
  if (!route.id) return 'list';
  if (route.id === REPO_ROUTE) return REPO_ROUTE + '/' + route.tab + (route.sha ? '/' + route.sha : '') + repoQueryString(parseRepoQuery());
  return route.id + '/' + route.tab + (route.sha ? '/' + route.sha : '') + queryString(route.query);
}

/**
 * Focus is in the section or nowhere in particular (after a click).
 * @param {Page} P
 */
function focusIsHere({ root, header }) {
  const a = document.activeElement;
  return !a || a === document.body || root.contains(a) || header.root.contains(a) || a.contains(root);
}

/**
 * @param {Page} P
 * @param {string | null} [title]
 */
function paintBar(P, title) {
  if (P.route.id === REPO_ROUTE) {
    P.header.set({ title: title || 'Repository', kind: 'Worktree', back: { label: 'PR previews', go: () => P.app.back('#/pr-previews') } });
    return;
  }
  P.header.set(
    P.route.id
      ? { title: title || 'Draft', kind: 'Pull request', back: { label: 'PR previews', go: () => P.app.back('#/pr-previews') } }
      : { title: 'PR previews', kind: '', back: null },
  );
}

/** @param {Page} P */
function updateHeader({ route, listing, header }) {
  // The count is the list's: a draft's bar names that draft only.
  const n = !route.id && listing && listing.available ? listing.drafts.length : null;
  // With no draft at all the page says so; the bar does not say it again.
  if (!n || /** @type {Listing} */ (listing).sample) {
    header.extra.textContent = listing && listing.sample ? 'Built-in sample' : '';
    header.extra.removeAttribute('title');
    return;
  }
  // What needs attention (open = ready or approved), the total in the tooltip.
  const open = /** @type {Listing} */ (listing).drafts.filter(isOpenDraft).length;
  header.extra.textContent = open ? open + ' waiting' : 'No drafts waiting';
  header.extra.title = plural(n, 'draft', 'drafts') + ' in all';
}

/** @param {Page} P */
function render(P) {
  updateHeader(P);
  // Nothing is drawn anew under a button that is down.
  if (P.place.pointerDown && P.view.dataset.view === currentKey(P)) {
    P.place.waiting = true;
    return;
  }
  if (P.route.id === REPO_ROUTE) {
    P.drawn = '';
    P.worktrees.renderPage(P);
  } else if (P.route.id) {
    renderDraft(P);
  } else {
    P.drawn = '';
    renderList(P.list);
  }
}

/**
 * @param {Page} P
 * @param {Node[]} nodes
 */
function replaceView(P, nodes) {
  const { view, body, list } = P;
  P.place.release();
  // Keep the scroll position when the same view is drawn again.
  const top = body.scrollTop;
  const key = currentKey(P);
  if (view.dataset.view === 'list' && key !== 'list') list.top = top;
  const back = view.dataset.view !== 'list' && key === 'list';
  const same = view.dataset.view === key;
  view.textContent = '';
  view.append(...nodes);
  view.dataset.view = key;
  if (same) body.scrollTop = top;
  else body.scrollTop = back ? list.top : 0;
  const heading = view.querySelector('.pr-title');
  paintBar(P, heading && heading.textContent);
}

/**
 * The bar's Refresh scans the drafts folder again, then reads the open draft
 * and its clone (git with fixed arguments, never a fetch).
 * @param {Page} P
 */
async function refresh(P) {
  await P.app.action('/api/prdrafts/refresh', { method: 'POST' });
  P.worktrees.stale();
  const id = P.route.id;
  if (!id || id === REPO_ROUTE) {
    if (P.shown) render(P);
    return;
  }
  P.compare.stale(id);
  if (P.shown) render(P);
  await fetchDraft(P, id, (summaryFor(P, id) || /** @type {Partial<Draft>} */ ({})).version || '');
}

/**
 * The list's chips follow the projects; ages tick once a second while shown.
 * @param {Page} P
 */
function followApp(P) {
  let teamsSig = '';
  P.app.on('snapshot', () => {
    if (!P.shown) return;
    const s = listSignature(P.list);
    if (s === null || s === teamsSig) return;
    teamsSig = s;
    render(P);
  });
  P.app.onTick(() => {
    if (!P.shown) return;
    for (const node of P.view.querySelectorAll('[data-age]')) {
      const txt = ageText(Number(node.dataset.age));
      if (node.textContent !== txt) node.textContent = txt;
    }
  });
}

// Keyboard: "/" filter, j and k move, "t" file finder

/**
 * The rows j and k move over.
 * @param {Route} route
 */
function rowsOf(route) {
  if (!route.id) return '.pr-row-link';
  if (route.tab === 'files') return '.pr-file .pr-caret';
  return route.tab === 'commits' && !route.sha ? '.pr-commit-row .pr-commit-title' : '';
}

/**
 * @param {HTMLElement} view
 * @param {string} selector
 * @param {number} step
 */
function moveBy(view, selector, step) {
  const items = [...view.querySelectorAll(selector)].filter((n) => n.offsetParent !== null);
  if (!items.length) return;
  let i = items.findIndex((n) => n === document.activeElement || n.contains(document.activeElement));
  i = i < 0 ? (step > 0 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, i + step));
  items[i].focus({ preventScroll: true });
  items[i].scrollIntoView({ block: 'nearest' });
}

/**
 * @param {Page} P
 * @param {KeyboardEvent} e
 */
function slashKey(P, e) {
  const f = /** @type {HTMLInputElement | null} */ (P.view.querySelector('input[data-pr-filter]'));
  if (f && f.offsetParent !== null) {
    e.preventDefault();
    f.focus();
    f.select();
  } else if (P.files && P.files.openTree()) {
    e.preventDefault();
  }
}

/**
 * @param {Page} P
 * @param {KeyboardEvent} e
 */
function stepKey(P, e) {
  const rows = rowsOf(P.route);
  if (!rows) return;
  e.preventDefault();
  moveBy(P.view, rows, e.key === 'j' ? 1 : -1);
}

/**
 * @param {Page} P
 * @param {KeyboardEvent} e
 */
function finderKey(P, e) {
  if (!P.route.id || P.route.tab === 'description' || !P.files) return;
  e.preventDefault();
  P.files.finder();
}

const modified = (/** @type {KeyboardEvent} */ e) => e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey;

/**
 * Whether the key is a field's, a dialog's or a menu's.
 * @param {KeyboardEvent} e
 */
function takenElsewhere(e) {
  const t = /** @type {HTMLElement} */ (e.target);
  return inField(t) || !!document.querySelector('dialog[open]') || !!(t.closest && t.closest('.gh-menu-pop'));
}

/**
 * @param {Page} P
 * @param {KeyboardEvent} e
 */
function onKey(P, e) {
  if (!P.shown || modified(e) || takenElsewhere(e)) return;
  if (e.key === '/') slashKey(P, e);
  else if (e.key === 'j' || e.key === 'k') stepKey(P, e);
  else if (e.key === 't') finderKey(P, e);
}

/**
 * The route that the address names.
 *
 * @param {string} sub the address after the section's own
 * @returns {Route}
 */
function routeOf(sub) {
  const parts = String(sub || '')
    .split('?')[0]
    .split('/')
    .filter(Boolean);
  const tab = parts[1] === 'files' || parts[1] === 'commits' ? parts[1] : 'description';
  return {
    id: parts[0] || '',
    tab,
    sha: tab === 'commits' && /^[0-9a-f]{7,64}$/.test(parts[2] || '') ? parts[2] : '',
    query: parseQuery(),
  };
}

/**
 * Another draft is opened: what could not be had of it is asked again.
 * @param {Page} P
 * @param {string} id
 */
function openDraft(P, id) {
  P.compare.forget(id);
  const had = P.details.get(id);
  if (had && had.again) {
    had.stale = true;
    had.unread = false;
  }
}

/**
 * @param {Page} P
 * @param {string} sub
 */
function show(P, sub) {
  P.shown = true;
  const was = P.route.id;
  P.route = routeOf(sub);
  const { id } = P.route;
  if (was && !id) P.list.opened = was;
  // A first miss of a draft that is left counts no more.
  if (was !== id) P.misses.forget('draft/' + was);
  P.focusDraft = !was && !!id;
  if (id === REPO_ROUTE) {
    P.worktrees.syncRoute(P.route);
  } else {
    P.worktrees.resetKey();
    if (id && id !== was) openDraft(P, id);
  }
  // What could not be read of a draft that is left is not this page's.
  const draftId = id === REPO_ROUTE ? '' : id;
  openThing('pr-previews/draft', draftId);
  openThing('pr-previews/source', draftId);
  openThing('pr-previews/compare', draftId);
  P.stream.connect();
  render(P);
}

/**
 * The page's state, and what its parts call of it.
 * @param {SectionContext} ctx
 */
function newPage({ app, root, header, body }) {
  // (The parts are set by create.)
  const P = /** @type {Page} */ (
    /** @type {unknown} */ ({ app, root, header, body, view: el('div.pr-view'), listing: null, unanswered: false, shown: false })
  );
  P.route = { id: '', tab: 'description', sha: '', query: { base: '', compare: '' } };
  P.details = new Map();
  Object.assign(P, { loading: '', drawn: '', focusTab: '', focusDraft: false, away: null, files: null });
  P.render = () => render(P);
  P.replaceView = (...nodes) => replaceView(P, nodes);
  P.currentKey = () => currentKey(P);
  P.paintBar = (title) => paintBar(P, title);
  P.focusIsHere = () => focusIsHere(P);
  P.byPointer = byPointer;
  return P;
}

/**
 * Base and compare pickers (prcompare.js) and the Commits tab (prcommits.js).
 * @param {Page} P
 */
function comparer(P) {
  return createCompare({
    app: P.app,
    filesView: (diff, scope) => filesView(P, diff, scope),
    branch,
    rerender: () => {
      if (P.shown && P.route.id) render(P);
    },
    go: (path) => P.app.navigate('pr-previews/' + path),
  });
}

/**
 * The list of drafts (prlist.js).
 * @param {Page} P
 */
function draftList(P) {
  return createList({
    app: P.app,
    page: P,
    header: P.header,
    view: P.view,
    body: P.body,
    listing: () => P.listing,
    unanswered: () => P.unanswered,
    readAnew: () => P.stream.readAnew(),
    replaceView: P.replaceView,
    focusIsHere: P.focusIsHere,
    byPointer,
    worktrees: P.worktrees,
  });
}

/** @param {SectionContext} ctx */
function create(ctx) {
  ctx.root.classList.add('pr-section');
  const P = newPage(ctx);
  followTheme(P);
  followInput();
  P.body.append(P.view);
  // What comes in above a file tree moves it: the tree is measured again.
  if (typeof ResizeObserver === 'function') new ResizeObserver(endTrees).observe(P.view);
  P.compare = comparer(P);
  P.worktrees = createWorktrees({
    app: P.app,
    filesView: (diff, scope) => filesView(P, diff, scope),
    rerender: () => {
      if (P.shown) render(P);
    },
    go: (path) => P.app.navigate(path ? 'pr-previews/' + path : 'pr-previews'),
  });
  onRefresh('pr-previews/list', () => refresh(P));
  P.list = draftList(P);
  P.misses = createMisses(() => P.app.store.connected);
  P.stream = createStream(P);
  followApp(P);
  document.addEventListener('keydown', (e) => onKey(P, e));
  P.place = createPlace(P.view, P.body, () => {
    if (P.shown) render(P);
  });
  return {
    show: (/** @type {string} */ sub) => show(P, sub),
    hide() {
      P.shown = false;
      P.misses.clear();
      P.stream.disconnect();
    },
  };
}

registerSection({
  id: 'pr-previews',
  title: 'PR previews',
  icon: icons.pullRequest,
  order: 60,
  page: (/** @type {string} */ sub) => sub.split(/[/?]/)[0], // a draft's tabs and picks are one page
  create,
});
