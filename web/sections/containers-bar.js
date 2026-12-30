// The filter bar over the Containers list: the search box, the filter chips and
// the Group and Sort menus, and what they say of the list.

import { el, prefs } from '../app/util.js';
import { filterBar, searchInput, stateTabs, selectMenu } from '../app/gh.js';
import { FILTERS, SORTS, inMode, isProblem } from './containers-model.js';
import { placeMenu, setText } from './containers-row.js';

/** @typedef {import('./containers.js').Page} Page */
/**
 * @typedef {{ bar: HTMLElement, search: HTMLInputElement, filterGroup: HTMLElement,
 *   sortMenu: ReturnType<typeof selectMenu>, sortWord: Element,
 *   layoutMenu: ReturnType<typeof selectMenu>, layoutWord: Element }} Tools
 */

function searchBox(page) {
  const field = /** @type {HTMLElement & { input: HTMLInputElement }} */ (
    searchInput({
      placeholder: 'Filter containers by name or image',
      label: 'Filter containers by name or image',
      onInput: () => {
        page.query = field.input.value.trim().toLowerCase();
        page.applyFilter();
      },
    })
  );
  const search = field.input;
  search.classList.add('ctr-search-input');
  search.setAttribute('aria-keyshortcuts', '/');
  field.title = 'Filter containers';
  return { field, search };
}

function filterChips(page) {
  const group = stateTabs(
    FILTERS.map((f) => ({ id: f.key, text: f.label, count: 0 })),
    page.mode,
    (k) => {
      page.mode = k;
      page.applyFilter();
    },
    'Show containers',
  );
  group.classList.add('ctr-filter');
  for (const b of /** @type {HTMLCollectionOf<HTMLElement>} */ (group.children))
    b.title = /** @type {typeof FILTERS[number]} */ (FILTERS.find((f) => f.key === b.dataset.state)).tip;
  return group;
}

function sortChoice(page) {
  const menu = selectMenu({
    button: { icon: 'sort', text: 'Sort', caret: true, small: true, tip: 'Sort containers' },
    title: 'Sort by',
    value: page.sortKey,
    align: 'right',
    items: SORTS.map((s) => ({ value: s.key, text: s.label })),
    onSelect: (k) => {
      page.sortKey = SORTS.some((s) => s.key === k) ? k : 'name';
      prefs.set('containers.sort', page.sortKey);
      page.render();
    },
    onOpen: (m) => placeMenu(page, m),
  });
  menu.root.classList.add('ctr-sort');
  return menu;
}

function layoutChoice(page) {
  const menu = selectMenu({
    button: { icon: 'list', text: 'Group', caret: true, small: true, tip: 'Group' },
    title: 'Group by',
    value: 'group',
    align: 'right',
    items: [
      { value: 'group', text: 'Project' },
      { value: 'flat', text: 'No grouping' },
    ],
    onSelect: (k) => {
      page.layout = k;
      prefs.set('containers.layout', k);
      page.render();
    },
    onOpen: (m) => placeMenu(page, m),
  });
  menu.root.classList.add('ctr-layout');
  menu.root.hidden = true;
  return menu;
}

/**
 * Makes the filter bar and its menus.
 * @param {Page} page
 * @returns {Tools}
 */
export function createBar(page) {
  const { field, search } = searchBox(page);
  const filterGroup = filterChips(page);
  const sortMenu = sortChoice(page);
  const sortWord = /** @type {Element} */ (sortMenu.button.querySelector('span'));
  const layoutMenu = layoutChoice(page);
  const layoutWord = /** @type {Element} */ (layoutMenu.button.querySelector('span'));
  const bar = filterBar(field, filterGroup, el('div.gh-grow.ctr-toolbar-end', null, layoutMenu.root, sortMenu.root));
  bar.classList.add('ctr-toolbar');
  return { bar, search, filterGroup, sortMenu, sortWord, layoutMenu, layoutWord };
}

/**
 * The Group and Sort menus say how the list stands.
 * @param {Page} page
 * @param {number} projectCount with fewer than two there is nothing to group
 */
export function showOrder(page, projectCount) {
  const { layoutMenu, layoutWord, sortMenu, sortWord } = page.tools;
  layoutMenu.root.hidden = projectCount < 2;
  layoutMenu.setValue(page.grouped ? 'group' : 'flat');
  setText(layoutWord, 'Group: ' + (page.grouped ? 'Project' : 'None'));
  sortMenu.setValue(page.sortKey);
  setText(sortWord, 'Sort: ' + /** @type {typeof SORTS[number]} */ (SORTS.find((x) => x.key === page.sortKey)).label);
}

/**
 * The state tabs and their counters change in place (a live update keeps the focus).
 * @param {Page} page
 * @param {import('./containers-model.js').Container[]} cs
 */
export function showTabs(page, cs) {
  for (const b of /** @type {HTMLCollectionOf<HTMLElement>} */ (page.tools.filterGroup.children)) {
    const k = /** @type {string} */ (b.dataset.state);
    const n = cs.filter((c) => inMode(c, k)).length;
    const ct = /** @type {HTMLElement} */ (b.querySelector('.gh-counter'));
    setText(ct, String(n));
    ct.hidden = n === 0;
    b.classList.toggle('is-zero', n === 0);
    b.setAttribute('aria-pressed', String(k === page.mode));
    if (k === 'problems') ct.classList.toggle('is-danger', cs.some(isProblem) && k !== page.mode);
  }
}
