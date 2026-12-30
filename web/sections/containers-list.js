// The list of the Containers page: its rows and groups placed in order, the
// filter and search applied to them, the list's end after a whole row, the
// opened container's row kept in view, and the keys that move through it.

import { el } from '../app/util.js';
import { box, button, blankslate } from '../app/gh.js';
import { rowsHeight } from '../app/rows.js';
import { inMode, sorterOf, projectOf } from './containers-model.js';
import { makeRow, updateRow, fitLinks } from './containers-row.js';
import { makeGroup, updateGroup } from './containers-group.js';
import { showOrder, showTabs } from './containers-bar.js';

/** @typedef {import('./containers.js').Page} Page */
/** @typedef {import('./containers-model.js').Container} Container */
/**
 * The list's elements, and what it last said when nothing matched.
 * @typedef {{ list: HTMLElement, noMatch: HTMLElement, showAll: HTMLElement, colHeads: HTMLElement,
 *   wrap: HTMLElement, side: HTMLElement, noMatchKey: string }} ListView
 */

/**
 * Makes the list under the filter bar.
 * @param {HTMLElement} bar the filter bar over the list
 * @returns {ListView}
 */
export function createList(bar) {
  const list = el('ul.ctr-list', { 'aria-label': 'Containers' });
  const showAll = button({ text: 'Show all containers' });
  showAll.classList.add('ctr-showall');
  const noMatch = el('div.ctr-nomatch', { role: 'status', hidden: true });
  // The heads of the two number columns; every cell says its own word to a screen reader.
  const colHeads = el(
    'div.ctr-cols',
    { 'aria-hidden': 'true' },
    el('span.ctr-col-cpu', { text: 'CPU' }),
    el('span.ctr-col-mem', { text: 'Memory' }),
  );
  const wrap = el('div.ctr-scroll', null, colHeads, list, noMatch);
  // The rows' width is asked of this wrapper, which does not scroll: an engine may make a query
  // container the containing block of the rows' fixed menus, and a scrolled one would clip them.
  const listBox = box(bar, el('div.ctr-rows', null, wrap));
  listBox.classList.add('ctr-box');
  const side = el('div.ctr-side', null, listBox);
  return { list, noMatch, showAll, colHeads, wrap, side, noMatchKey: '' };
}

/** The list ends after a whole row, not through one (app/rows.js). */
function endList({ wrap, list }) {
  // The room of the list is the height it takes when nothing ends it early:
  // over a log its column is only as high as the list, and the log has the rest.
  wrap.style.maxHeight = '';
  wrap.style.maxHeight = rowsHeight(wrap, wrap.getBoundingClientRect().height, list.children);
}

/**
 * The rows' width is asked of the wrapper around the list (containers.css),
 * which is a bar wider than the rows where a scroll bar takes room. The wrapper
 * gets that much padding, which its queries leave out, and the list reaches
 * over it. The bar is measured without both, at the list's full room, so one
 * width gives one layout. (Set on each element: app/resize.js says at "also"
 * why not by a property they inherit.)
 */
function leaveOutBar({ wrap }) {
  const rows = /** @type {HTMLElement} */ (wrap.parentElement);
  wrap.style.maxHeight = wrap.style.marginRight = rows.style.paddingRight = '';
  const bar = wrap.offsetWidth - wrap.clientWidth;
  if (!bar) return;
  rows.style.paddingRight = bar + 'px';
  wrap.style.marginRight = -bar + 'px';
}

/**
 * The one way the list is fitted, before the frame is drawn: first the width
 * its scroll bar takes, then the links of the rows, which decide how high a row
 * is, then the end of the list, and last the opened container's row, which is
 * brought into view in it. Called by whatever changes the rows, and when the
 * room changes.
 * @param {Page} page
 */
export function fitList(page) {
  const view = page.listing;
  if (!view.side.clientWidth) return; // not shown: it is fitted when it is
  const at = view.wrap.scrollTop;
  leaveOutBar(view);
  fitLinks(page.rows);
  endList(view);
  // (Rows with all of their links, or a list without its end, may have moved it.)
  if (view.wrap.scrollTop !== at) view.wrap.scrollTop = at;
  revealRow(page);
}

/**
 * The opened container's row comes into its list's view: beside or above the
 * log the list is short. It stays there when the list is fitted again, until
 * the user scrolls the list. Only the list scrolls.
 */
function revealRow(page) {
  const { wrap, colHeads } = page.listing;
  const r = page.rows.get(page.reveal || (page.seat >= 0 ? page.logId : ''));
  if (!r || r.li.hidden || !wrap.clientHeight) return;
  page.reveal = '';
  const row = r.li.getBoundingClientRect();
  const frame = wrap.getBoundingClientRect();
  const top = frame.top + colHeads.offsetHeight; // the heads stay over the rows
  if (row.top < top) wrap.scrollTop -= top - row.top;
  else if (row.bottom > frame.bottom) wrap.scrollTop += row.bottom - frame.bottom;
  page.seat = wrap.scrollTop;
}

function rowFor(page, c) {
  let r = page.rows.get(c.id);
  if (!r) {
    r = makeRow(page, c);
    page.rows.set(c.id, r);
  }
  r.c = c;
  return r;
}

function dropGoneRows(page, cs) {
  const ids = new Set(cs.map((c) => c.id));
  for (const [id, r] of page.rows) {
    if (!ids.has(id)) {
      r.li.remove();
      page.rows.delete(id);
    }
  }
}

/** Grouping as the data and the choice say, and how dense the rows are. */
function lookOfList(page, cs) {
  const projects = new Set(cs.map(projectOf));
  const projectCount = [...projects].filter(Boolean).length;
  page.grouped = projectCount >= 2 && page.layout !== 'flat';
  page.multiProject = projectCount >= 2;
  showOrder(page, projectCount);
  const { list } = page.listing;
  list.classList.toggle('is-grouped', page.grouped);
  // Past a dozen containers the list is a long one: its rows go one-line, so it stays short, where
  // they are wide enough for the name and its line side by side (containers.css); else they stay two.
  list.classList.toggle('is-compact', cs.length > 12);
}

function groupOf(page, key, name) {
  let g = page.groups.get(key);
  if (!g) {
    g = makeGroup(page, key, name);
    page.groups.set(key, g);
  }
  return g;
}

/** Each project's header and then its rows, the containers without a project last. */
function groupedOrder(page, sorted, usedGroups) {
  const byProject = new Map();
  for (const c of sorted) {
    const k = projectOf(c);
    if (!byProject.has(k)) byProject.set(k, []);
    byProject.get(k).push(c);
  }
  const nameOf = (k) => byProject.get(k)[0].project || '';
  const keys = [...byProject.keys()].sort(
    (a, b) => Number(a === '') - Number(b === '') || nameOf(a).localeCompare(nameOf(b)) || a.localeCompare(b),
  );
  /** @type {HTMLElement[]} */
  const order = [];
  for (const k of keys) {
    const g = groupOf(page, k, nameOf(k));
    g.members = byProject.get(k);
    usedGroups.add(k);
    order.push(g.li);
    for (const c of g.members) order.push(rowFor(page, c).li);
  }
  return order;
}

/**
 * Puts the nodes in the order wanted, moving only what must move.
 * @returns {(HTMLElement & { disabled?: boolean })[]} what lost the keyboard focus by being moved
 */
function place(list, order) {
  /** @type {HTMLElement | null} */
  let prev = null;
  const moved = [];
  for (const node of order) {
    const want = prev ? prev.nextSibling : list.firstChild;
    if (want !== node) {
      // Moving a node takes the keyboard focus out of it: put it back.
      const had = node.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement) : null;
      list.insertBefore(node, want);
      if (had && had.isConnected && document.activeElement !== had) moved.push(had);
    }
    prev = node;
  }
  return moved;
}

/**
 * Places rows (and group headers) in the order wanted, moving only what must
 * move, so focus and scrolling survive the updates.
 * @param {Page} page
 * @param {Container[]} cs
 */
export function renderList(page, cs) {
  dropGoneRows(page, cs);
  lookOfList(page, cs);
  const sorted = cs.slice().sort(sorterOf(page.sortKey));
  const usedGroups = new Set();
  const order = page.grouped ? groupedOrder(page, sorted, usedGroups) : sorted.map((c) => rowFor(page, c).li);
  for (const [k, g] of page.groups) {
    if (!usedGroups.has(k)) {
      g.li.remove();
      page.groups.delete(k);
    }
  }
  const moved = place(page.listing.list, order);
  for (const r of page.rows.values()) updateRow(page, r);
  for (const g of page.groups.values()) updateGroup(page, g);
  for (const node of moved) if (!node.hidden && !node.disabled) node.focus({ preventScroll: true });
}

function matches(page, c) {
  if (!inMode(c, page.mode)) return false;
  const query = page.query;
  if (!query) return true;
  return (
    String(c.name).toLowerCase().includes(query) ||
    String(c.image).toLowerCase().includes(query) ||
    (!!c.project && String(c.project).toLowerCase().includes(query))
  );
}

/**
 * Shows the rows that match and counts them, in all and in each project.
 *
 * @returns {{ matched: number, groupMatches: Map<string, number> }}
 */
function showRows(page) {
  let matched = 0;
  const groupMatches = new Map();
  for (const r of page.rows.values()) {
    const ok = matches(page, r.c);
    const key = projectOf(r.c);
    if (ok) {
      matched++;
      groupMatches.set(key, (groupMatches.get(key) || 0) + 1);
    }
    const show = ok && !(page.grouped && page.collapsed.has(key));
    if (r.li.hidden === show) r.li.hidden = !show;
  }
  return { matched, groupMatches };
}

const KINDS = {
  running: 'running containers',
  problems: 'containers with problems',
  done: 'finished containers',
  stopped: 'stopped containers',
};

/** Says that nothing matches, built anew only for other words. */
function sayNoMatch(page) {
  const view = page.listing;
  const what = KINDS[page.mode] || 'containers';
  const title = page.query ? 'No ' + what + ' match “' + page.tools.search.value.trim() + '”.' : 'No ' + what + ' right now.';
  if (view.noMatchKey === title) return;
  view.noMatchKey = title;
  view.noMatch.replaceChildren(blankslate({ title, actions: [view.showAll] }));
}

/**
 * Shows the rows and groups that match the filter and the search.
 * @param {Page} page
 */
export function filterRows(page) {
  const cs = (page.view && page.view.containers) || [];
  const { matched, groupMatches } = showRows(page);
  // A group with no match is hidden; a collapsed one shows its header.
  for (const g of page.groups.values()) {
    const n = groupMatches.get(g.key) || 0;
    if (g.li.hidden === n > 0) g.li.hidden = n === 0;
    g.li.dataset.matches = String(n);
  }
  showTabs(page, cs);
  const { list, noMatch } = page.listing;
  list.hidden = matched === 0;
  noMatch.hidden = matched !== 0 || !cs.length;
  if (!noMatch.hidden) sayNoMatch(page);
}

/** The rows' names and the groups' headers, as they show now. */
function navItems(page) {
  return [...page.listing.list.querySelectorAll('.ctr-group-toggle, .ctr-name')].filter((b) => {
    const li = b.closest('li');
    return li && !li.hidden && b.getClientRects().length > 0;
  });
}

/** The whole row is scrolled into sight, below the column heads that stay over the list. */
function focusItem(page, node) {
  const { wrap, colHeads } = page.listing;
  node.focus({ preventScroll: true });
  wrap.style.scrollPaddingTop = colHeads.offsetHeight + 'px';
  node.closest('li').scrollIntoView({ block: 'nearest' });
}

/**
 * Where the arrow keys and Home and End lead; null is up and out of the list.
 *
 * @returns {number | null}
 */
function arrowTo(key, at, length) {
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  if (key === 'ArrowDown') return at < 0 ? 0 : Math.min(length - 1, at + 1);
  return at <= 0 ? null : at - 1;
}

function onListKey(page, e) {
  if (e.altKey || e.ctrlKey || e.metaKey || /** @type {Element} */ (e.target).closest('.gh-menu')) return;
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const items = navItems(page);
  if (!items.length) return;
  const li = /** @type {Element} */ (e.target).closest('li');
  const at = items.findIndex((b) => b === e.target || b.closest('li') === li);
  const next = arrowTo(e.key, at, items.length);
  e.preventDefault();
  // Up from the first row: back to the search box.
  if (next === null) page.tools.search.focus();
  else focusItem(page, items[next]);
}

const TYPING = 'input, textarea, select, dialog, .stk-panel, .gh-menu, [contenteditable]:not([contenteditable="false"])';

const hasModifier = (e) => e.ctrlKey || e.metaKey || e.altKey;

/** Whether "/", "j" and "k" are for the list now. */
function isListKey(page, e) {
  if (!page.shown || page.dialogOpen || e.defaultPrevented || hasModifier(e)) return false;
  if (!['/', 'j', 'k'].includes(e.key)) return false;
  const t = e.target;
  return !(t && t.closest && t.closest(TYPING)) && !page.split.hidden;
}

/** Keys of the whole page while the section shows: "/" focuses the filter, "j" and "k" move between the rows. Not while typing somewhere, nor while a question or a menu is open. */
function onPageKey(page, e) {
  if (!isListKey(page, e)) return;
  e.preventDefault();
  const search = page.tools.search;
  if (e.key === '/') {
    search.focus();
    search.select();
    return;
  }
  const items = navItems(page);
  if (!items.length) return;
  const t = e.target;
  const at = items.findIndex((b) => b === t || b.closest('li') === (t.closest && t.closest('li')));
  const next = e.key === 'j' ? (at < 0 ? 0 : Math.min(items.length - 1, at + 1)) : at < 0 ? items.length - 1 : Math.max(0, at - 1);
  focusItem(page, items[next]);
}

function clearSearch(page) {
  page.tools.search.value = '';
  page.query = '';
}

function onSearchKey(page, e) {
  if (e.key === 'Escape' && page.tools.search.value) {
    // The first Escape clears the box; the next one closes the log.
    e.preventDefault();
    clearSearch(page);
    page.applyFilter();
  } else if (e.key === 'ArrowDown' && !e.altKey) {
    // Down from the search box into the list.
    const items = navItems(page);
    if (items.length) {
      e.preventDefault();
      focusItem(page, items[0]);
    }
  }
}

/** A scroll of the list by the user ends its holding of the opened row, and closes an open menu. */
function watchScroll(page) {
  const { wrap } = page.listing;
  let scrolledTo = 0;
  wrap.addEventListener(
    'scroll',
    () => {
      const top = wrap.scrollTop;
      if (top === scrolledTo) return; // measured (fitList), not moved
      scrolledTo = top;
      // (A list the browser moved, because rows above changed, is fitted before
      // this comes: what stands elsewhere now was scrolled by the user.)
      if (Math.abs(top - page.seat) > 1) page.seat = -1;
      if (page.openedMenu && page.openedMenu.isOpen()) page.openedMenu.close();
    },
    { passive: true },
  );
}

/**
 * The scroll, search and key events of the list.
 * @param {Page} page
 */
export function wireList(page) {
  const { list, showAll } = page.listing;
  const search = page.tools.search;
  watchScroll(page);
  search.addEventListener('keydown', (e) => onSearchKey(page, e));
  showAll.addEventListener('click', () => {
    clearSearch(page);
    page.mode = 'all';
    page.applyFilter();
    search.focus();
  });
  list.addEventListener('keydown', (e) => onListKey(page, e));
  document.addEventListener('keydown', (e) => onPageKey(page, e));
}
