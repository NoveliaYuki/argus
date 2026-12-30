// The Files changed view of a diff: its toolbar, the file boxes (prfile.js)
// and the file tree beside them (prtree.js).

import { sadNote } from '../app/shell.js';
import { el, prefs, arrange, keeper, plural } from '../app/util.js';
import { selectMenu, segmented, button, iconButton, diffstat } from '../app/gh.js';
import { fileBox, leftIn, countViewed } from './prfile.js';
import { fitHeads, watchHeads } from './prfit.js';
import { createTree, drawTree, setTree, jumpTo, addTreeResizer } from './prtree.js';

/** @typedef {import('./prdiff.js').Diff} Diff */
/** @typedef {import('./prfile.js').FileEntry} FileEntry */
/** @typedef {{ view: HTMLElement, show(next: Diff): void, finder(): void, openTree(): boolean }} FilesView */
/**
 * What a shown view keeps.
 * @typedef {object} Files
 * @property {Diff} diff
 * @property {HTMLElement} out
 * @property {MediaQueryList} narrow
 * @property {{ split: boolean, noWs: boolean, tree: boolean, drawer: boolean }} st
 * @property {string} viewedKey what the "Viewed" marks are remembered under
 * @property {Record<string, string>} viewedStore
 * @property {FileEntry[]} entries
 * @property {HTMLElement} list
 * @property {HTMLElement} rule in the list, to see its width change (prfit.js)
 * @property {ReturnType<typeof keeper>} round
 * @property {HTMLElement} bar
 * @property {HTMLElement} treeBtn
 * @property {HTMLElement} summary
 * @property {HTMLElement} viewedCount
 * @property {ReturnType<typeof selectMenu>} finder
 * @property {import('./prtree.js').Tree} tree
 */

const NARROW = '(max-width: 800px)';

/**
 * The "Viewed" marks kept under the key.
 * @param {string} key
 */
export function readViewed(key) {
  const v = prefs.get(key, {});
  // (A list would drop the marks when it is kept again.)
  return /** @type {Record<string, string>} */ (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
}

/** @param {Files} v */
function rebuildAll(v) {
  v.entries.forEach((e) => e.rebuild());
}

/**
 * The buttons that change what every file shows.
 * @param {Files} v
 */
function diffTools(v) {
  const { st } = v;
  const seg = segmented(
    [
      { id: 'unified', text: 'Unified', icon: 'unified' },
      { id: 'split', text: 'Split', icon: 'split' },
    ],
    st.split ? 'split' : 'unified',
    (/** @type {string} */ id) => {
      st.split = id === 'split';
      prefs.set('prDiffSplit', st.split);
      rebuildAll(v);
    },
    'Diff layout',
  );
  const wsBtn = button({
    text: 'Hide whitespace',
    icon: 'eye',
    small: true,
    pressed: false,
    onClick: () => {
      st.noWs = !st.noWs;
      wsBtn.setAttribute('aria-pressed', String(st.noWs));
      rebuildAll(v);
    },
  });
  wsBtn.classList.add('pr-ws');
  const expandBtn = iconButton('unfold', 'Expand all files', {
    small: true,
    onClick: () => v.entries.forEach((e) => !e.large && e.setOpen(true)),
  });
  const collapseBtn = iconButton('fold', 'Collapse all files', { small: true, onClick: () => v.entries.forEach((e) => e.setOpen(false)) });
  return [seg, wsBtn, expandBtn, collapseBtn];
}

/** @param {Files} v */
function toolbar(v) {
  v.treeBtn = iconButton('sidebar', 'File tree', { small: true, pressed: v.st.tree });
  v.treeBtn.setAttribute('aria-controls', 'pr-tree');
  v.summary = el('div.pr-files-summary');
  v.viewedCount = el('span.pr-viewed-count.gh-muted');
  const switches = diffTools(v);
  v.finder = selectMenu({
    button: { text: 'Jump to file', icon: 'search', small: true, caret: false, label: 'Jump to a file' },
    title: 'Jump to a file',
    filter: true,
    filterPlaceholder: 'Filter files',
    align: 'right',
    emptyText: 'No file matches',
    onSelect: (/** @type {string} */ path) => jumpTo(v.tree, path),
  });
  v.finder.button.classList.add('pr-finder');
  // The tools stay together: where the bar is too narrow they take the next line as one.
  const tools = el('div.pr-files-tools', null, v.viewedCount, v.finder.root, ...switches);
  const bar = el('div.pr-files-bar.gh-sticky', null, v.treeBtn, v.summary, tools);
  v.bar = bar;
  // A file's head and the tree stick under the toolbar, which wraps when narrow.
  if (typeof ResizeObserver === 'function')
    new ResizeObserver(() => {
      if (bar.offsetHeight) v.out.style.setProperty('--pr-bar', bar.offsetHeight + 'px');
    }).observe(bar);
}

/** @param {Files} v */
function drawFiles(v) {
  const before = v.entries;
  /** @type {[(e: FileEntry) => void, FileEntry][]} */
  const after = [];
  v.entries = v.round((/** @type {import('./prtree.js').Keep} */ keep) =>
    v.diff.files.map((f) =>
      keep(JSON.stringify(f), () => {
        const was = before.find((e) => e.f.path === f.path);
        const entry = fileBox(v, f, was);
        if (was) after.push([leftIn(was), entry]);
        return entry;
      }),
    ),
  );
  arrange(v.list, [v.rule, ...v.entries.map((e) => e.box)]);
  fitHeads(v.list);
  for (const [put, entry] of after) put(entry);
  countViewed(v);
}

/**
 * That not all of a diff is shown, or null.
 * @param {Diff} diff
 */
function cutNote(diff) {
  if (!diff.truncated) return null;
  return el('p.pr-truncated', {
    role: 'note',
    text:
      'This diff is too large to show completely: ' +
      (diff.moreFiles ? plural(diff.moreFiles, 'more file is', 'more files are') + ' and some lines are' : 'some lines are') +
      ' not shown. The counts above cover the whole diff.',
  });
}

/**
 * Shows a diff in the view: a file whose diff did not change keeps its box, a
 * folder or file of the tree its entry.
 * @param {Files} v
 * @param {Diff} diff
 * @param {HTMLElement} layout the tree and the files
 */
function showDiff(v, diff, layout) {
  v.diff = diff;
  const n = diff.files.length + (diff.moreFiles || 0);
  v.summary.replaceChildren(
    el('strong', { text: plural(n, 'file', 'files') + ' changed' }),
    ', ',
    el('span.pr-add', { text: '+' + diff.additions }),
    ' ',
    el('span.pr-del', { text: '−' + diff.deletions }),
    diffstat(diff.additions, diff.deletions),
  );
  v.finder.setItems(diff.files.map((f) => ({ value: f.path, text: f.path })));
  v.tree.label.textContent = 'Files (' + diff.files.length + ')';
  v.treeBtn.hidden = !diff.files.length;
  drawFiles(v);
  drawTree(v.tree);
  arrange(v.out, [
    v.bar,
    cutNote(diff),
    ...(diff.files.length ? [layout, v.tree.backdrop] : [sadNote(el('p.pr-none', { text: 'The diff is empty.' }), 26)]),
  ]);
}

/**
 * Opens the tree on its filter; false when there is no file.
 * @param {Files} v
 */
function openTree(v) {
  if (!v.diff.files.length) return false;
  if (v.narrow.matches) {
    setTree(v.tree, true);
    return true;
  }
  if (!v.st.tree) setTree(v.tree, true);
  v.tree.filter.input.focus();
  return true;
}

/**
 * The view of a diff. scope: what the "Viewed" marks are remembered under (the
 * draft's id).
 * @param {Diff} diff
 * @param {string} scope
 * @returns {FilesView}
 */
export function createFilesView(diff, scope) {
  const out = el('div.pr-files');
  const narrow = /** @type {MediaQueryList} */ (window.matchMedia ? window.matchMedia(NARROW) : { matches: false, addEventListener() {} });
  const st = {
    split: prefs.get('prDiffSplit', false) === true,
    noWs: false,
    tree: prefs.get('prTreeOpen', true) !== false,
    drawer: false,
  };
  const viewedKey = 'prViewed.' + scope;
  // (The controls are set by toolbar, the tree below.)
  const v = /** @type {Files} */ (
    /** @type {unknown} */ ({ diff, out, narrow, st, viewedKey, viewedStore: readViewed(viewedKey), entries: [] })
  );
  toolbar(v);
  narrow.addEventListener('change', () => rebuildAll(v));
  v.list = el('div.pr-files-list');
  v.rule = watchHeads(v.list);
  v.round = keeper();
  v.tree = createTree(v);
  const layout = el('div.pr-files-layout', null, v.tree.aside, v.list);
  addTreeResizer(layout, v.tree);
  showDiff(v, diff, layout);
  return {
    view: out,
    show: (next) => showDiff(v, next, layout),
    finder() {
      if (v.diff.files.length) v.finder.open();
    },
    openTree: () => openTree(v),
  };
}
