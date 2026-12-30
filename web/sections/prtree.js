// The file tree beside a draft's diff: folders and files, its filter, and the
// drawer it is on a narrow screen. It ends inside the window after a whole row.

import { el, prefs, arrange, keeper } from '../app/util.js';
import { sadNote } from '../app/shell.js';
import { createResizer } from '../app/resize.js';
import { rowsHeight } from '../app/rows.js';
import { ghIcon, iconButton, searchInput, counter } from '../app/gh.js';
import { lineCounts, countsBox } from './prdiff.js';

/** @typedef {import('./prdiff.js').DiffFile} DiffFile */
/** @typedef {import('./prfiles.js').Files} Files */
/** @typedef {{ name: string, dirs: Map<string, TreeNode>, files: DiffFile[] }} TreeNode */
/** @typedef {<T>(name: string, make: () => T) => T} Keep */
/** @typedef {{ v: Files, aside: HTMLElement, body: HTMLElement, filter: HTMLElement & { input: HTMLInputElement }, label: HTMLElement, backdrop: HTMLElement, list: HTMLElement, round: ReturnType<typeof keeper>, active: string }} Tree */

/** @type {Record<string, string[]>} */
const STATUS_ICON = {
  added: ['plus', 'is-add'],
  deleted: ['dash', 'is-del'],
  renamed: ['arrowRight', 'is-ren'],
  copied: ['arrowRight', 'is-ren'],
};

/**
 * The file tree ends inside the window, its list after a whole row. Until the
 * page is scrolled the tree stands lower and has less of the window.
 * @param {HTMLElement} body
 */
function endTreeAfterRow(body) {
  if (!body.clientWidth) return; // not shown: it is measured when it is
  const tree = /** @type {HTMLElement} */ (body.parentElement);
  const style = getComputedStyle(tree);
  let cap = window.innerHeight - body.getBoundingClientRect().top - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth);
  // (What the tree holds besides the list counts against its full height.)
  const full = parseFloat(style.maxHeight);
  if (full) cap = Math.min(cap, full - (tree.offsetHeight - body.offsetHeight));
  const height = rowsHeight(body, cap, body.querySelectorAll('.pr-tree-dir, .pr-tree-file'));
  if (body.style.maxHeight !== height) body.style.maxHeight = height;
}

let treesDue = 0;
/** Measures every file tree again, at the next frame. */
export function endTrees() {
  treesDue ||= requestAnimationFrame(() => {
    treesDue = 0;
    document.querySelectorAll('.pr-tree-body').forEach(endTreeAfterRow);
  });
}
window.addEventListener('resize', endTrees);
// A scroll of the page moves the tree; a scroll inside it changes nothing.
document.addEventListener(
  'scroll',
  (e) => {
    if (!(e.target instanceof Element && e.target.closest('.pr-tree'))) endTrees();
  },
  { capture: true, passive: true },
);

/**
 * Single-child directories are joined ("src/app") when drawn, as GitHub's tree does.
 * @param {DiffFile[]} files
 */
function treeOf(files) {
  /** @type {TreeNode} */
  const rootNode = { name: '', dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split('/');
    let cur = rootNode;
    for (const p of parts.slice(0, -1)) {
      if (!cur.dirs.has(p)) cur.dirs.set(p, { name: p, dirs: new Map(), files: [] });
      cur = /** @type {TreeNode} */ (cur.dirs.get(p));
    }
    cur.files.push(f);
  }
  return rootNode;
}

/**
 * @param {TreeNode} node
 * @returns {number}
 */
function countIn(node) {
  let c = node.files.length;
  for (const d of node.dirs.values()) c += countIn(d);
  return c;
}

function treeDir() {
  const li = el('li', { role: 'treeitem', 'aria-expanded': 'true' });
  const b = el('button.pr-tree-dir', { type: 'button' });
  const sub = el('ul', { role: 'group' });
  const open = (/** @type {boolean} */ on) => {
    li.setAttribute('aria-expanded', String(on));
    sub.hidden = !on;
  };
  b.addEventListener('click', () => open(/** @type {boolean} */ (sub.hidden)));
  li.append(b, sub);
  return { li, b, sub, open };
}

/**
 * @param {Tree} t
 * @param {string} path
 */
function treeFile(t, path) {
  const b = el('button.pr-tree-file', { type: 'button', 'data-path': path });
  b.addEventListener('click', () => jumpTo(t, path));
  return { li: el('li', { role: 'treeitem' }, b), b };
}

/**
 * The entry of a file, brought up to date.
 * @param {Tree} t
 * @param {DiffFile} f
 * @param {number} depth
 * @param {Keep} keep
 */
function fileEntry(t, f, depth, keep) {
  const [ic, cls] = STATUS_ICON[f.status] || ['dot', 'is-mod'];
  const { li, b } = keep(f.path, () => treeFile(t, f.path));
  b.style.setProperty('--depth', String(depth));
  const { word, add, del } = lineCounts(f);
  b.title = f.path + '  ' + (word || add + ' ' + del);
  b.classList.toggle('is-active', f.path === t.active);
  b.replaceChildren(
    el('span.pr-tree-status.' + cls, null, ic === 'dot' ? el('span.pr-tree-dot') : ghIcon(ic)),
    el('span.pr-tree-name.gh-trunc', { text: f.path.split('/').pop() }),
    countsBox('span.pr-tree-counts', f),
  );
  return li;
}

/**
 * The entries of a folder (at: its path); each keeps its element by its path.
 * @param {{ t: Tree, keep: Keep, unfold: boolean | undefined }} round
 * @param {TreeNode} node
 * @param {string} at
 * @param {number} depth
 * @returns {Node[]}
 */
function drawNode(round, node, at, depth) {
  const { t, keep, unfold } = round;
  /** @type {Node[]} */
  const out = [];
  const dirs = [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (let d of dirs) {
    let name = d.name;
    while (d.files.length === 0 && d.dirs.size === 1) {
      const only = [...d.dirs.values()][0];
      name += '/' + only.name;
      d = only;
    }
    const e = keep(at + name + '/', treeDir);
    e.b.style.setProperty('--depth', String(depth));
    e.b.replaceChildren(
      ghIcon('chevronDown', 'pr-tree-chev'),
      ghIcon('folder'),
      el('span.pr-tree-name.gh-trunc', { text: name, title: name }),
      counter(countIn(d)),
    );
    if (unfold) e.open(true);
    arrange(e.sub, drawNode(round, d, at + name + '/', depth + 1));
    out.push(e.li);
  }
  for (const f of node.files.sort((a, b) => a.path.localeCompare(b.path))) out.push(fileEntry(t, f, depth, keep));
  return out;
}

/**
 * Draws the tree of the files the filter leaves. unfold: every folder is
 * opened, to show what the filter found.
 * @param {Tree} t
 * @param {boolean} [unfold]
 */
export function drawTree(t, unfold) {
  const all = t.v.diff.files;
  const q = t.filter.input.value.trim().toLowerCase();
  const shownFiles = q ? all.filter((f) => f.path.toLowerCase().includes(q)) : all;
  arrange(
    t.list,
    t.round((/** @type {Keep} */ keep) => drawNode({ t, keep, unfold }, treeOf(shownFiles), '', 0)),
  );
  arrange(t.body, [shownFiles.length ? t.list : sadNote(el('p.gh-menu-empty', { text: 'No file matches' }), 22)]);
}

/** @param {Tree} t */
function syncInert(t) {
  t.aside.inert = t.v.narrow.matches && !t.v.st.drawer;
}

/**
 * Shows or hides the tree; on a narrow screen it is a drawer.
 * @param {Tree} t
 * @param {boolean} open
 */
export function setTree(t, open) {
  const { st, out, narrow, treeBtn } = t.v;
  if (narrow.matches) {
    st.drawer = open;
    out.classList.toggle('is-drawer-open', open);
    t.backdrop.hidden = !open;
    treeBtn.setAttribute('aria-pressed', String(open));
    syncInert(t);
    if (open) t.filter.input.focus({ preventScroll: true });
    else if (document.activeElement && t.aside.contains(document.activeElement)) treeBtn.focus({ preventScroll: true });
  } else {
    st.tree = open;
    prefs.set('prTreeOpen', open);
    out.classList.toggle('is-tree-off', !open);
    treeBtn.setAttribute('aria-pressed', String(open));
  }
}

/**
 * Scrolls to a file, opened, and marks it in the tree.
 * @param {Tree} t
 * @param {string} path
 */
export function jumpTo(t, path) {
  const e = t.v.entries.find((x) => x.f.path === path);
  if (!e) return;
  if (!e.large && !e.isOpen() && !e.viewedBox.checked) e.setOpen(true);
  if (e.viewedBox.checked && !e.isOpen()) e.setOpen(true);
  e.box.scrollIntoView({ block: 'start' });
  t.active = path;
  for (const b of t.body.querySelectorAll('.pr-tree-file')) b.classList.toggle('is-active', b.dataset.path === path);
  if (t.v.narrow.matches) setTree(t, false);
  e.caret.focus({ preventScroll: true });
}

/** @param {Tree} t */
function wireTree(t) {
  const { st, out, narrow, treeBtn } = t.v;
  treeBtn.addEventListener('click', () => setTree(t, narrow.matches ? !st.drawer : !st.tree));
  t.aside.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && narrow.matches && st.drawer) {
      e.preventDefault();
      setTree(t, false);
    }
  });
  narrow.addEventListener('change', () => {
    st.drawer = false;
    out.classList.remove('is-drawer-open');
    t.backdrop.hidden = true;
    out.classList.toggle('is-tree-off', !st.tree);
    treeBtn.setAttribute('aria-pressed', String(narrow.matches ? false : st.tree));
    syncInert(t);
  });
  out.classList.toggle('is-tree-off', !narrow.matches && !st.tree);
  treeBtn.setAttribute('aria-pressed', String(narrow.matches ? false : st.tree));
  syncInert(t);
}

/**
 * The tree of a Files changed view, not yet drawn.
 * @param {Files} v
 * @returns {Tree}
 */
export function createTree(v) {
  const aside = el('aside.pr-tree', { id: 'pr-tree', 'aria-label': 'Changed files' });
  const filter = /** @type {Tree['filter']} */ (
    searchInput({ placeholder: 'Filter changed files', label: 'Filter changed files', onInput: () => drawTree(t, true) })
  );
  filter.input.setAttribute('data-pr-filter', '');
  const body = el('div.pr-tree-body');
  const close = iconButton('x', 'Close the file tree', { small: true, kind: 'invisible', onClick: () => setTree(t, false) });
  close.classList.add('pr-tree-close');
  const label = el('span.gh-section-label');
  aside.append(el('div.pr-tree-head', null, label, close), filter, body);
  const backdrop = el('div.pr-tree-backdrop', { hidden: true });
  backdrop.addEventListener('click', () => setTree(t, false));
  const list = el('ul', { role: 'tree', 'aria-label': 'Changed files' });
  /** @type {Tree} */
  const t = { v, aside, body, filter, label, backdrop, list, round: keeper(), active: '' };
  // Measured again when another width, a folder or the filter changes it.
  if (typeof ResizeObserver === 'function') {
    const sized = new ResizeObserver(endTrees);
    sized.observe(body);
    sized.observe(list);
  }
  wireTree(t);
  return t;
}

/**
 * The tree's right edge widens and narrows it. The diff beside it (and the 16px
 * between) keeps 600px, else the tree may have its usual width.
 * @param {HTMLElement} layout
 * @param {Tree} t
 */
export function addTreeResizer(layout, t) {
  const room = () => {
    const both = layout.getBoundingClientRect().width - 16;
    return { room: both, rest: 600, own: Math.min(290, both) };
  };
  t.aside.append(
    createResizer({
      main: layout,
      panel: t.aside,
      side: 'left',
      key: 'prTreeW',
      name: 'file tree',
      min: 200,
      max: 560,
      prop: '--pr-tw',
      cls: 'has-tw',
      handle: '.pr-tree-resize',
      room,
      follow: true,
    }).root,
  );
}
