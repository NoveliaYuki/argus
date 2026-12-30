// The list of drafts: its filter bar with the project chips, its rows, and
// what stands in its place when there is none.

import { el, prefs, lightVariant, arrange, keeper, plural, ms } from '../app/util.js';
import {
  ghIcon,
  pageHead,
  box,
  boxRow,
  filterBar,
  searchInput,
  selectMenu,
  segmented,
  iconButton,
  counter,
  blankslate,
} from '../app/gh.js';
import { STATE_WORDS, STATE_KIND, badge, branch, timeOf, age, authorOf } from './prparts.js';

/** @typedef {import('./prpreviews.js').Draft} Draft */
/** @typedef {import('./prpreviews.js').Listing} Listing */
/** @typedef {{ key: string, text: string, color: string, n: number, all?: boolean }} Group */
/** @typedef {{ groups: Group[], of: Map<string, string>, shown: boolean, project?: string }} Projects */
/** @typedef {import('./prpreviews.js').Page} FullPage */
/**
 * What the list takes from the page.
 * @typedef {object} Page
 * @property {any} app
 * @property {FullPage} page
 * @property {SectionContext['header']} header
 * @property {HTMLElement} view
 * @property {HTMLElement} body
 * @property {() => Listing | null} listing the last list from the stream
 * @property {() => boolean} unanswered the stream broke before the first list
 * @property {() => void} readAnew
 * @property {(...nodes: Node[]) => void} replaceView
 * @property {() => boolean} focusIsHere
 * @property {() => boolean} byPointer
 * @property {ReturnType<typeof import('./prworktrees.js').createWorktrees>} worktrees
 */
/**
 * @typedef {object} List
 * @property {Page} c
 * @property {{ q: string, group: string, sort: string, project: string }} state
 * @property {Ui | null} ui the pieces of the list drawn now
 * @property {number} top where the list was scrolled when a draft was opened
 * @property {string} opened the draft to focus after "All drafts"
 */
/**
 * The pieces of a drawn list.
 * @typedef {object} Ui
 * @property {List} L
 * @property {HTMLElement} page
 * @property {HTMLElement & { input: HTMLInputElement }} search
 * @property {HTMLElement & { set(id: string): void }} seg
 * @property {HTMLElement} chips
 * @property {ReturnType<typeof selectMenu>} moreMenu
 * @property {ReturnType<typeof selectMenu>} projMenu
 * @property {ReturnType<typeof selectMenu>} stateMenu
 * @property {ReturnType<typeof selectMenu>} sort
 * @property {HTMLElement} bar
 * @property {Projects} pg
 * @property {{ b: HTMLElement, g: { key: string, text: string, n: number } }[]} chipNodes
 * @property {HTMLElement} list
 * @property {HTMLElement} more
 * @property {HTMLElement} wtSlot
 * @property {ReturnType<typeof keeper>} round
 */

const OTHER = '\u0000other';

/** @type {{ id: string, text: string, test: (d: Draft) => boolean }[]} */
const GROUPS = [
  { id: 'all', text: 'All', test: () => true },
  { id: 'open', text: 'Waiting', test: (d) => isOpenDraft(d) },
  { id: 'opened', text: 'On GitHub', test: (d) => d.readable && d.state === 'opened' },
  { id: 'closed', text: 'Closed', test: (d) => d.readable && d.state === 'discarded' },
];
const SORTS = [
  { value: 'newest', text: 'Newest' },
  { value: 'oldest', text: 'Oldest' },
  { value: 'title', text: 'Title' },
];

/** Whether a draft is ready or approved. */
export const isOpenDraft = (/** @type {Draft} */ d) => d.readable && (d.state === 'ready' || d.state === 'approved');

const lower = (/** @type {string} */ r) => String(r).toLowerCase();

/**
 * The chips of a project: one per repository when it holds two or more (a
 * repository named by two projects belongs to the later one), else one for the
 * whole project.
 * @param {any} t
 * @param {Map<string, any>} byRepo
 * @param {Map<string, string>} chipOfRepo filled with the repositories' chips
 */
function chipsOfProject(t, byRepo, chipOfRepo) {
  /** @type {string[]} */
  const own = [];
  for (const r of t.repos || []) if (byRepo.get(lower(r)) === t && !own.some((o) => lower(o) === lower(r))) own.push(r);
  if (own.length < 2) return [{ key: t.key, text: t.label || t.key }];
  const list = own.map((r) => ({ key: t.key + ':' + lower(r), text: String(r).split('/').pop() || String(r) }));
  list.forEach((c, i) => chipOfRepo.set(lower(own[i]), c.key));
  return list;
}

/**
 * Which chip each draft is under, and how many each has.
 * @param {Draft[]} drafts
 * @param {Map<string, any>} byRepo
 * @param {Map<string, string>} chipOfRepo
 */
function countDrafts(drafts, byRepo, chipOfRepo) {
  const count = new Map();
  let other = 0;
  const of = new Map();
  for (const d of drafts) {
    const repo = lower(d.repo || '');
    const t = byRepo.get(repo);
    const key = t ? chipOfRepo.get(repo) || t.key : '';
    of.set(d.id, key || OTHER);
    if (key) count.set(key, (count.get(key) || 0) + 1);
    else other++;
  }
  return { count, other, of };
}

/**
 * The chips to show: those with a draft, those marked prPreviews, and "Other".
 * @param {any[]} teams
 * @param {Map<any, { key: string, text: string }[]>} chipsOf
 * @param {{ count: Map<string, number>, other: number }} counted
 */
function groupsOf(teams, chipsOf, { count, other }) {
  /** @type {Group[]} */
  const groups = [];
  for (const t of teams) {
    for (const c of /** @type {{ key: string, text: string }[]} */ (chipsOf.get(t))) {
      const n = count.get(c.key) || 0;
      if (n || t.prPreviews) groups.push({ key: c.key, text: c.text, color: t.color || '', n });
    }
  }
  if (other) groups.push({ key: OTHER, text: 'Other', color: '', n: other });
  return groups;
}

/** @param {any} app */
function projectTeams(app) {
  const snap = app.store && app.store.snapshot;
  return /** @type {any[]} */ ((snap && snap.teams) || []).filter((t) => t.project);
}

/**
 * A draft belongs to the project (a team of the tree) whose
 * repositories name its repo; a draft matching none goes under "Other". Only
 * projects that have a draft get a chip, in the tree's order, and those marked
 * prPreviews (all their chips) with no draft.
 * @param {any} app
 * @param {Listing | null} listing
 * @returns {Projects}
 */
export function projectGroups(app, listing) {
  const teams = projectTeams(app);
  const byRepo = new Map();
  for (const t of teams) for (const r of t.repos || []) byRepo.set(lower(r), t);
  const chipOfRepo = new Map();
  const chipsOf = new Map(teams.map((t) => [t, chipsOfProject(t, byRepo, chipOfRepo)]));
  const counted = countDrafts((listing && listing.drafts) || [], byRepo, chipOfRepo);
  const groups = groupsOf(teams, chipsOf, counted);
  return { groups, of: counted.of, shown: groups.length >= 2 };
}

/**
 * @param {Ui} U
 * @param {string} id
 */
function setGroup(U, id) {
  U.L.state.group = id;
  prefs.set('prGroup', id);
  update(U);
}

/**
 * @param {Ui} U
 * @param {string} key
 */
function setProject(U, key) {
  U.L.state.project = key;
  prefs.set('prProject', key);
  update(U);
}

/**
 * @param {Ui} U
 * @param {Group} g
 */
function chip(U, g) {
  const b = el('button.gh-state.pr-chip', { type: 'button', 'aria-pressed': String(U.pg.project === g.key), 'data-project': g.key });
  if (g.color) {
    const dot = el('span.pr-pdot');
    dot.style.setProperty('--pc', g.color);
    dot.style.setProperty('--pc-light', lightVariant(g.color));
    b.append(dot);
  }
  b.append(el('span.gh-trunc', { text: g.text }));
  if (g.n) b.append(counter(g.n));
  b.addEventListener('click', () => setProject(U, g.key));
  return b;
}

/** @param {Ui} U */
function drawChips(U) {
  U.chips.replaceChildren();
  U.chipNodes = [];
  if (!U.pg.shown) {
    fit(U);
    return;
  }
  const all = { key: '', text: 'All projects', n: /** @type {Listing} */ (U.L.c.listing()).drafts.length, all: true, color: '' };
  for (const g of [all, ...U.pg.groups]) {
    const b = chip(U, g);
    U.chips.append(b);
    U.chipNodes.push({ b, g });
  }
  fit(U);
}

/**
 * Chips that do not fit fold into a "+n" menu, never wrapping.
 * @param {Ui} U
 */
function fit(U) {
  const { chips, moreMenu, chipNodes, pg } = U;
  moreMenu.root.hidden = true;
  for (const c of chipNodes) c.b.hidden = false;
  if (!pg.shown || chips.offsetParent === null) return;
  let hiddenN = 0;
  const budget = () => chips.scrollWidth > chips.clientWidth + 0.5;
  moreMenu.root.hidden = false;
  /** @type {ChildNode} */ (moreMenu.button.firstChild).textContent = '+' + chipNodes.length;
  // Start without the button; add it only when something is folded.
  moreMenu.root.hidden = true;
  if (!budget()) return;
  moreMenu.root.hidden = false;
  for (let i = chipNodes.length - 1; i >= 0 && budget(); i--) {
    chipNodes[i].b.hidden = true;
    hiddenN++;
    /** @type {ChildNode} */ (moreMenu.button.firstChild).textContent = '+' + hiddenN;
  }
  sayFolded(U, hiddenN);
}

/**
 * What the "+n" menu holds.
 * @param {Ui} U
 * @param {number} hiddenN
 */
function sayFolded(U, hiddenN) {
  const { moreMenu, pg } = U;
  const folded = U.chipNodes.filter((c) => c.b.hidden).map((c) => c.g);
  const picked = folded.some((g) => g.key === pg.project);
  moreMenu.setItems(folded.map((g) => ({ value: g.key, text: g.text + (g.n ? ' (' + g.n + ')' : '') })));
  moreMenu.setValue(picked ? /** @type {string} */ (pg.project) : '\u0001');
  moreMenu.button.setAttribute('aria-label', hiddenN + ' more ' + (hiddenN === 1 ? 'project' : 'projects'));
  moreMenu.button.classList.toggle('is-on', picked);
  moreMenu.root.hidden = hiddenN === 0;
  moreMenu.root.dataset.folded = folded.map((g) => g.key).join(' ');
}

/**
 * Whether the search box's words leave a draft in the list.
 *
 * @param {Draft} d
 * @param {string} q in lower case
 */
function matches(d, q) {
  return [d.id, d.title, d.repo, d.head, d.base].some((v) =>
    String(v || '')
      .toLowerCase()
      .includes(q),
  );
}

/**
 * @param {Draft[]} drafts
 * @param {string} how
 */
function sorted(drafts, how) {
  if (how === 'oldest') return [...drafts].sort((a, b) => timeOf(a) - timeOf(b));
  if (how === 'title') return [...drafts].sort((a, b) => String(a.title || a.id).localeCompare(String(b.title || b.id)));
  return drafts;
}

/**
 * The drafts the filters leave, in the order asked for.
 * @param {Ui} U
 */
function visible(U) {
  const { state, c } = U.L;
  const g = GROUPS.find((x) => x.id === state.group) || GROUPS[0];
  const q = state.q.trim().toLowerCase();
  const { pg } = U;
  let out = /** @type {Listing} */ (c.listing()).drafts.filter((d) => g.test(d) && (!pg.project || pg.of.get(d.id) === pg.project));
  if (q) out = out.filter((d) => matches(d, q));
  return sorted(out, state.sort);
}

/**
 * The bar's filters, as they are now.
 * @param {Ui} U
 */
function syncFilters(U) {
  const { state, c } = U.L;
  const pg = (U.pg = projectGroups(c.app, c.listing()));
  // The choice is kept as made; it applies only while its project has drafts.
  pg.project = pg.shown && pg.groups.some((g) => g.key === state.project) ? state.project : '';
  U.bar.classList.toggle('has-projects', pg.shown);
  if (!GROUPS.some((g) => g.id === state.group)) state.group = 'all';
  U.seg.set(state.group);
  U.stateMenu.setValue(state.group);
  U.projMenu.setItems([
    { value: '', text: 'All projects' },
    ...pg.groups.map((g) => ({ value: g.key, text: g.n ? g.text + ' (' + g.n + ')' : g.text })),
  ]);
  U.projMenu.setValue(pg.project);
}

/**
 * The rows, or that there are none. A row that says the same stays the element
 * it was, with what is selected in it.
 * @param {Ui} U
 */
function drawRows(U) {
  const rows = visible(U);
  const drawnRows = U.round((keep) => rows.map((d) => keep(JSON.stringify([d, authorOf(d)]), () => listRow(d))));
  const none = () => el('li.pr-empty', null, blankslate({ title: U.L.state.q ? 'No drafts match' : 'Nothing here' }));
  arrange(U.list, rows.length ? drawnRows : [none()]);
}

/** @param {Ui} U */
function update(U) {
  const { list, more } = U;
  const keep =
    document.activeElement && list.contains(document.activeElement)
      ? /** @type {HTMLElement} */ (document.activeElement.closest('.pr-row')).dataset.id
      : '';
  syncFilters(U);
  drawChips(U);
  layoutMode(U, window.matchMedia('(max-width: 599px)'));
  const listing = /** @type {Listing} */ (U.L.c.listing());
  const bar = listing.repos && listing.repos.length ? U.L.c.worktrees.bar() : null;
  U.wtSlot.replaceChildren(...(bar ? [bar] : []));
  U.wtSlot.hidden = !bar;
  drawRows(U);
  const left = /** @type {Listing} */ (U.L.c.listing()).more;
  more.hidden = !left;
  more.textContent = left ? plural(left, 'more folder is', 'more folders are') + ' not shown.' : '';
  U.sort.setValue(U.L.state.sort);
  if (!keep) return;
  const link = [...list.querySelectorAll('.pr-row')].find((r) => r.dataset.id === keep);
  if (link) /** @type {HTMLElement} */ (link.querySelector('a.pr-row-link')).focus({ preventScroll: true });
}

/**
 * @param {Ui} U
 * @param {MediaQueryList} mq
 */
function layoutMode(U, mq) {
  U.bar.classList.toggle('is-compact', mq.matches);
  fit(U);
}

/**
 * The menus of the bar.
 * @param {Ui} U
 */
function listMenus(U) {
  const { state } = U.L;
  U.moreMenu = selectMenu({
    button: { text: '+0', label: 'More projects', caret: false },
    plain: true,
    title: 'Projects',
    align: 'right',
    items: [],
    onSelect: (v) => setProject(U, v),
  });
  U.moreMenu.root.classList.add('pr-chipmore');
  U.moreMenu.button.classList.add('gh-btn-sm');
  U.projMenu = selectMenu({
    button: { text: 'Project', icon: 'repo', caret: true, label: 'Filter by project' },
    title: 'Project',
    items: [],
    value: '',
    onSelect: (v) => setProject(U, v),
  });
  U.stateMenu = selectMenu({
    button: { text: 'State', caret: true, label: 'Filter by state' },
    title: 'State',
    items: GROUPS.map((g) => ({ value: g.id, text: g.text })),
    value: state.group,
    onSelect: (v) => setGroup(U, v),
  });
  for (const m of [U.projMenu, U.stateMenu]) m.root.classList.add('pr-menu2');
  U.projMenu.root.dataset.menu = 'project';
  U.stateMenu.root.dataset.menu = 'state';
  U.sort = selectMenu({
    button: iconButton('sort', 'Sort the drafts', { small: false }),
    title: 'Sort by',
    align: 'right',
    items: SORTS,
    value: state.sort,
    onSelect: (v) => {
      state.sort = v;
      update(U);
    },
  });
  U.sort.root.classList.add('pr-sort');
  U.sort.button.setAttribute('aria-label', 'Sort the drafts');
  U.sort.button.setAttribute('data-tip', 'Sort');
}

/** @param {Ui} U */
function listBar(U) {
  const { state } = U.L;
  U.search = /** @type {Ui['search']} */ (
    searchInput({
      placeholder: 'Search drafts',
      label: 'Search drafts',
      value: state.q,
      onInput: (/** @type {string} */ v) => {
        state.q = v;
        update(U);
      },
    })
  );
  U.search.input.setAttribute('data-pr-filter', '');
  U.search.classList.add('pr-search');
  U.seg = /** @type {Ui['seg']} */ (
    segmented(
      GROUPS.map((g) => ({ id: g.id, text: g.text })),
      state.group,
      (/** @type {string} */ id) => setGroup(U, id),
      'Show drafts',
    )
  );
  U.seg.classList.add('pr-seg');
  U.chips = el('div.pr-chips', { role: 'group', 'aria-label': 'Project' });
  listMenus(U);
  U.bar = filterBar(U.search, U.chips, U.moreMenu.root, U.projMenu.root, U.seg, U.stateMenu.root, U.sort.root);
  U.bar.classList.add('pr-bar');
}

/**
 * Lays the bar out again when its width changes; the search field grows while
 * it has the focus.
 * @param {Ui} U
 */
function watchBar(U) {
  const mq = window.matchMedia('(max-width: 599px)');
  mq.addEventListener('change', () => layoutMode(U, mq));
  if (typeof ResizeObserver === 'function')
    new ResizeObserver(() => {
      if (!mq.matches) fit(U);
    }).observe(U.bar);
  U.search.input.addEventListener('focus', () => {
    U.search.classList.add('is-focus');
    fit(U);
  });
  U.search.input.addEventListener('blur', () => {
    U.search.classList.remove('is-focus');
    fit(U);
  });
}

/** @param {List} L */
function buildList(L) {
  const page = el('div.gh-page.pr-list-page');
  const head = pageHead({ title: 'Pull request drafts' });
  L.c.header.set({ controls: head });
  // (The bar's pieces are set by listBar, the rows' below.)
  const U = /** @type {Ui} */ (/** @type {unknown} */ ({ L, page, pg: { groups: [], of: new Map(), shown: false }, chipNodes: [] }));
  listBar(U);
  watchBar(U);
  U.list = el('ul.pr-list', {
    'aria-label': /** @type {Listing} */ (L.c.listing()).sample
      ? 'Pull-request drafts: the built-in sample'
      : 'Pull-request drafts, newest first',
  });
  U.more = el('p.pr-more.gh-box-footer');
  U.round = keeper();
  const bx = box(U.bar, U.list, U.more);
  bx.classList.add('pr-listbox');
  U.wtSlot = el('div.pr-wt-slot');
  page.append(U.wtSlot, bx);
  return U;
}

/**
 * The dot before a row's last part is not shown when that part goes to the next
 * line: a line does not end on it. (It keeps its room, so nothing wraps anew.)
 * @param {Element | null} meta
 * @param {HTMLElement} dot
 * @param {HTMLElement} part
 */
function dropHangingDot(meta, dot, part) {
  if (typeof ResizeObserver !== 'function') return;
  new ResizeObserver(() => {
    const wrapped = part.offsetTop + part.offsetHeight / 2 > dot.offsetTop + dot.offsetHeight;
    dot.style.visibility = wrapped ? 'hidden' : '';
  }).observe(/** @type {Element} */ (meta));
}

/**
 * What a row says of a draft's ages, whatever its state: it was drafted when it
 * was made, and updated if it changed since, as its page says. Where no time of
 * its making is known, only the last change is said.
 * @param {Draft} d
 * @returns {{ verb: string, t: number, since: number }}
 */
function agesOf(d) {
  const created = ms(d.created);
  if (!(created > 0)) return { verb: 'updated', t: timeOf(d), since: NaN };
  const updated = ms(d.updated);
  return { verb: 'drafted', t: created, since: updated > created ? updated : NaN };
}

/**
 * The row of a draft that cannot be read.
 * @param {Draft} d
 */
function badRow(d) {
  const { verb, t } = agesOf(d);
  const dot = el('span.pr-meta-dot', { text: '·' });
  const when = el('span.pr-when', null, verb + ' ', age(t), isNaN(t) ? '' : ' ago');
  const row = boxRow({
    tag: 'li',
    attrs: { 'data-id': d.id },
    status: el('span.pr-state-ico', { 'data-kind': 'bad' }, ghIcon('alert')),
    title: el('code.pr-folder', { text: d.id }),
    meta: [el('span.pr-problem', { text: 'Cannot be shown: ' + (d.problem || 'unreadable') }), '\u00a0', dot, ' ', when],
    side: badge(''),
  });
  row.classList.add('pr-row', 'pr-row-bad');
  dropHangingDot(row.querySelector('.gh-row-meta'), dot, when);
  return row;
}

/** @param {Draft} d */
function listRow(d) {
  if (!d.readable) return badRow(d);
  const { verb, t, since } = agesOf(d);
  const link = el('a.pr-row-link', { href: '#/pr-previews/' + encodeURIComponent(d.id) }, el('span.pr-row-title', { text: d.title }));
  const kind = STATE_KIND[/** @type {keyof typeof STATE_KIND} */ (d.state)];
  const dot = el('span.pr-meta-dot', { text: '·' });
  const branches = el('span.pr-branches', null, branch(d.head), ghIcon('arrowRight', 'pr-to'), branch(d.base));
  const sinceDot = el('span.pr-meta-dot', { text: '·' });
  const changed = isNaN(since) ? null : el('span.pr-when.pr-since', null, 'updated ', age(since), ' ago');
  const row = boxRow({
    tag: 'li',
    attrs: { 'data-id': d.id, 'data-state': d.state },
    status: el(
      'span.pr-state-ico',
      { 'data-kind': kind, title: STATE_WORDS[d.state] || '' },
      ghIcon({ draft: 'pullRequestDraft', open: 'pullRequest', opened: 'pullRequest', closed: 'pullRequestClosed' }[kind]),
    ),
    title: [link],
    meta: [
      el('span.pr-repo', { text: d.repo }),
      '\u00a0· ' + verb + ' ',
      age(t),
      ' ago by ',
      authorOf(d),
      ...(changed ? ['\u00a0', sinceDot, ' ', changed] : []),
      '\u00a0',
      dot,
      ' ',
      branches,
    ],
    side: [badge(d.state)],
  });
  row.classList.add('pr-row');
  // The meta line shows the full text; the title may wrap under the status icon.
  /** @type {HTMLElement} */ (row.querySelector('.gh-row-title')).classList.remove('gh-trunc');
  dropHangingDot(row.querySelector('.gh-row-meta'), dot, branches);
  if (changed) dropHangingDot(row.querySelector('.gh-row-meta'), sinceDot, changed);
  return row;
}

/**
 * Back from a draft: focus returns to its row.
 * @param {List} L
 */
function focusLastOpened(L) {
  if (!L.opened) return;
  const id = L.opened;
  L.opened = '';
  if (!L.c.focusIsHere() || L.c.byPointer()) return;
  const row = [...L.c.view.querySelectorAll('.pr-row')].find((r) => r.dataset.id === id);
  const link = row && row.querySelector('a.pr-row-link');
  if (link) link.focus({ preventScroll: false });
}

/**
 * What the page says in place of the list, or null when there are drafts to
 * show. A folder that is not there yet holds no drafts.
 * @param {Listing} listing
 */
function noListTitle(listing) {
  if (!listing.configured && !listing.sample) return 'No drafts folder';
  // The server's sentence says which case it is; one sentence, not two.
  if (!listing.available && !listing.sample && !listing.missing)
    return String(listing.problem || 'The drafts folder cannot be read').replace(/\.$/, '');
  return listing.drafts.length ? null : 'No drafts yet';
}

/**
 * @param {List} L
 */
function drawNoListing(L) {
  const { c } = L;
  // One that already says the monitor did not answer stays as it is.
  if (c.unanswered() && c.view.querySelector(':scope > .is-lost')) return;
  c.replaceView(c.unanswered() ? c.app.lostState(c.readAnew) : el('p.pr-loading', { role: 'status', text: 'Loading drafts…' }));
}

/**
 * @param {Listing | null} listing
 */
const showsWorktrees = (listing) => !!(listing && !listing.drafts.length && listing.repos && listing.repos.length);

/**
 * Draws the inline worktree browser or the empty/loading placeholder when no drafts are shown.
 * @param {List} L
 * @param {Listing | null} listing
 */
function drawWithoutDrafts(L, listing) {
  const { c } = L;
  if (showsWorktrees(listing)) {
    L.ui = null;
    c.worktrees.renderInline(c.page);
    return true;
  }
  const title = listing ? noListTitle(listing) : null;
  if (!listing || title !== null) {
    L.ui = null;
    if (!listing) drawNoListing(L);
    else c.replaceView(c.app.emptyState({ title }));
    return true;
  }
  return false;
}

/**
 * Draws the list, or brings the drawn one up to date.
 * @param {List} L
 */
export function renderList(L) {
  const { c } = L;
  const listing = c.listing();
  if (drawWithoutDrafts(L, listing)) return;
  if (L.ui && c.view.dataset.view === 'list' && c.view.contains(L.ui.page)) {
    update(L.ui);
    return;
  }
  const back = !!c.view.dataset.view && c.view.dataset.view !== 'list';
  L.ui = buildList(L);
  c.replaceView(L.ui.page);
  update(L.ui);
  if (back) c.body.scrollTop = L.top; // the rows are in only now
  focusLastOpened(L);
}

/**
 * What of the projects the list shows, to tell a change of it; null when no
 * list is shown.
 * @param {List} L
 */
export function listSignature(L) {
  if (!L.ui || !L.c.view.contains(L.ui.page)) return null;
  const teams = /** @type {any[]} */ ((L.c.app.store && L.c.app.store.snapshot && L.c.app.store.snapshot.teams) || []);
  return JSON.stringify(teams.map((t) => [t.key, t.label, t.color, t.repos]));
}

/**
 * The list as the section starts, with the filters as last chosen.
 * @param {Page} c
 * @returns {List}
 */
export function createList(c) {
  const state = { q: '', group: String(prefs.get('prGroup', 'all')), sort: 'newest', project: String(prefs.get('prProject', '')) };
  return { c, state, ui: null, top: 0, opened: '' };
}
