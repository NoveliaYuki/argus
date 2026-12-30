// One file's box in a draft's Files changed view: its head with the "Viewed"
// mark, the notes that stand for a diff without lines, and its table, built
// when the file is first opened.

import { el, prefs } from '../app/util.js';
import { ghIcon, iconButton, label, diffstat } from '../app/gh.js';
import { unifiedTable, splitTable, countsBox } from './prdiff.js';
import { copyText } from '../app/clipboard.js';

/** @typedef {import('./prdiff.js').DiffFile} DiffFile */
/** @typedef {import('./prfiles.js').Files} Files */
/** @typedef {{ f: DiffFile, box: HTMLElement, large: boolean, viewedBox: HTMLInputElement, caret: HTMLElement, forSize?: boolean, largeNote?: HTMLElement, setOpen(open: boolean): void, isOpen(): boolean, rebuild(): void }} FileEntry */

// A file with more diff lines than this is collapsed until it is opened.
const LARGE_FILE_LINES = 400;

const sigOf = (/** @type {DiffFile} */ f) => f.additions + '/' + f.deletions + '/' + f.hunks.length;

/** @param {DiffFile} f */
function fileLabels(f) {
  const out = [];
  // [kind, words, colour, the icon that stands for the words where there is no room]
  if (f.status === 'added') out.push(['new', 'New file', 'green', 'plus']);
  else if (f.status === 'deleted') out.push(['deleted', 'Deleted', 'red', 'dash']);
  else if (f.status === 'renamed') out.push(['renamed', 'Renamed', 'blue', 'arrowRight']);
  else if (f.status === 'copied') out.push(['renamed', 'Copied', 'blue', 'copy']);
  if (f.binary) out.push(['binary', 'Binary', 'grey', 'file']);
  if (f.mode) out.push(['mode', 'Mode ' + f.mode, 'grey', 'terminal']);
  return out;
}

/**
 * @param {string} text
 * @param {string} labelText
 */
function copyIconButton(text, labelText) {
  const b = iconButton('copy', labelText, { small: true, kind: 'invisible' });
  b.classList.add('pr-copy-path');
  let timer = 0;
  b.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const ok = await copyText(text);
    b.dataset.copied = ok ? 'yes' : 'no';
    b.setAttribute('data-tip', ok ? 'Copied' : 'Copy not possible here');
    clearTimeout(timer);
    timer = setTimeout(() => {
      delete b.dataset.copied;
      b.setAttribute('data-tip', labelText);
    }, 1600);
  });
  return b;
}

/**
 * A path in two parts: the folders give way first, so that a long one is cut in
 * its middle. The text is whole, for the reader who copies it.
 * @param {string} path
 * @param {string} [cls]
 */
function pathParts(path, cls) {
  const cut = Math.max(0, path.lastIndexOf('/'));
  const dir = el('span.pr-dir', { text: path.slice(0, cut) });
  // One no wider than what is left of a cut one is never cut: it takes its own width.
  if (cut <= 5) dir.classList.add('is-short');
  const one = el('span.pr-path-one', null, dir, el('span.pr-base', { text: path.slice(cut) }));
  if (cls) one.classList.add(cls);
  return one;
}

/**
 * The parts of a path are boxes of their own, and a copy would break the line
 * between two, wherever the selection starts and ends: while it is read, the
 * paths are plain lines of text.
 */
document.addEventListener('copy', (e) => {
  const sel = document.getSelection();
  if (!e.clipboardData || !sel || sel.isCollapsed) return;
  if (![...document.querySelectorAll('.pr-path')].some((p) => sel.containsNode(p, true))) return;
  document.documentElement.classList.add('pr-copying');
  const text = String(sel);
  document.documentElement.classList.remove('pr-copying');
  e.clipboardData.setData('text/plain', text);
  e.preventDefault();
});

/**
 * The head of a file's box, and the box of its "Viewed" mark.
 * @param {DiffFile} f
 * @param {HTMLElement} caret
 */
function fileHead(f, caret) {
  const moved = f.status === 'renamed' || f.status === 'copied';
  const name = el('span.pr-path', { title: moved ? (f.oldPath || '') + ' → ' + f.path : f.path });
  if (moved) name.append(pathParts(f.oldPath || '', 'pr-oldpath'), el('span.pr-path-to', { text: ' → ' }));
  name.append(pathParts(f.path));
  const head = el('header.pr-file-head.gh-box-header', null, caret, name, copyIconButton(f.path, 'Copy the path'));
  for (const [kind, text, color, icon] of fileLabels(f)) {
    const l = label(text, { color, icon });
    l.classList.add('pr-file-status');
    /** @type {HTMLElement} */ (l.lastElementChild).classList.add('pr-kind-word');
    l.dataset.kind = kind;
    l.title = text;
    head.append(l);
  }
  head.append(el('span.gh-spacer'), countsBox('span.pr-file-counts', f), diffstat(f.additions, f.deletions));
  const viewedBox = /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox', 'aria-label': 'Viewed: ' + f.path }));
  head.append(el('label.pr-viewed', null, viewedBox, el('span', { text: 'Viewed' })));
  return { head, viewedBox };
}

/**
 * Why no lines of a file are shown, or "" when some are.
 * @param {DiffFile} f
 */
function noteText(f) {
  if (f.binary) return 'Binary file not shown.';
  if (f.hunks.length) return '';
  if (f.mode) return 'File mode changed: ' + f.mode + '.';
  if (f.status === 'renamed') return 'File renamed without changes.';
  return f.status === 'added' ? 'Empty file added.' : f.status === 'deleted' ? 'Empty file deleted.' : 'No changes shown.';
}

/**
 * The body of a file's box, without its table.
 * @param {DiffFile} f
 */
function fileContent(f) {
  const content = el('div.pr-file-body');
  const text = noteText(f);
  if (f.secret) content.append(el('p.pr-file-note.pr-file-secret', { text: 'Not shown: the file’s name looks like it holds secrets.' }));
  else if (text) content.append(el('p.pr-file-note', { text }));
  if (f.truncated) content.append(el('p.pr-file-note', { text: 'More lines of this file are not shown.' }));
  return content;
}

/**
 * Lets an entry be opened, closed and built anew.
 * @param {Files} v
 * @param {FileEntry} entry
 * @param {HTMLElement} content
 */
function openable(v, entry, content) {
  const { f, box: boxEl, caret } = entry;
  /** @type {HTMLElement | null} */
  let holder = null;
  let builtKey = '';
  const useSplit = () => v.st.split && !v.narrow.matches;
  const build = () => {
    if (!f.hunks.length) return;
    builtKey = useSplit() + '|' + v.st.noWs;
    const t = useSplit() ? splitTable(f, v.st.noWs) : unifiedTable(f, v.st.noWs);
    if (holder) holder.replaceChildren(t);
    else {
      holder = el('div.pr-diff-holder', null, t);
      content.prepend(holder);
    }
  };
  entry.setOpen = (open) => {
    if (open && !holder) build();
    caret.setAttribute('aria-expanded', String(open));
    caret.setAttribute('aria-label', (open ? 'Hide ' : 'Show ') + f.path);
    content.hidden = !open;
    boxEl.classList.toggle('is-collapsed', !open);
    if (entry.largeNote) entry.largeNote.hidden = open;
    entry.forSize = false;
  };
  entry.isOpen = () => !content.hidden;
  entry.rebuild = () => {
    if (holder && builtKey !== useSplit() + '|' + v.st.noWs) build();
  };
}

/**
 * The note that stands for a large diff until it is asked for.
 * @param {FileEntry} entry
 * @param {HTMLElement} content
 * @param {number} lineCount
 */
function addLargeNote(entry, content, lineCount) {
  const show = el('button.pr-load.gh-btn.gh-btn-sm', { type: 'button', text: 'Show the diff' });
  entry.largeNote = el(
    'div.pr-file-large',
    null,
    el('span', { text: 'Large diff: ' + lineCount.toLocaleString('en') + ' lines are collapsed.' }),
    show,
  );
  show.addEventListener('click', () => {
    entry.setOpen(true);
    const sc = /** @type {HTMLElement | null} */ (content.querySelector('.pr-diff-scroll'));
    if (sc) sc.focus({ preventScroll: true });
  });
  entry.box.append(entry.largeNote);
}

/**
 * How many files are marked "Viewed", as the toolbar says it.
 * @param {Files} v
 */
export function countViewed(v) {
  const n = v.entries.filter((e) => e.viewedBox.checked).length;
  v.viewedCount.textContent = v.entries.length ? n + ' / ' + v.entries.length + ' viewed' : '';
}

/**
 * The "Viewed" mark: what it was, and what a change of it does.
 * @param {Files} v
 * @param {FileEntry} entry
 * @param {() => void} keepHead
 */
function watchViewed(v, entry, keepHead) {
  const { f, box: boxEl, large, viewedBox } = entry;
  const markViewed = (/** @type {boolean} */ on) => {
    if (on) v.viewedStore[f.path] = sigOf(f);
    else delete v.viewedStore[f.path];
    prefs.set(v.viewedKey, v.viewedStore);
    boxEl.classList.toggle('is-viewed', on);
    countViewed(v);
  };
  viewedBox.checked = v.viewedStore[f.path] === sigOf(f);
  boxEl.classList.toggle('is-viewed', viewedBox.checked);
  viewedBox.addEventListener('change', () => {
    markViewed(viewedBox.checked);
    entry.setOpen(!viewedBox.checked && !large);
    entry.forSize = large && !viewedBox.checked;
    if (viewedBox.checked) keepHead();
  });
}

/**
 * The entry of a file. was: the entry of the same file before it changed. It is
 * opened or closed as that one, unless its Viewed mark no longer holds: then it
 * is shown anew.
 * @param {Files} v
 * @param {DiffFile} f
 * @param {FileEntry} [was]
 * @returns {FileEntry}
 */
export function fileBox(v, f, was) {
  const lineCount = f.hunks.reduce((c, h) => c + h.lines.length, 0);
  const large = lineCount > LARGE_FILE_LINES;
  const boxEl = el('section.pr-file.gh-box', { 'aria-label': f.path, 'data-status': f.status });
  const caret = el('button.pr-caret', { type: 'button', 'aria-expanded': 'true', 'aria-label': 'Hide ' + f.path }, ghIcon('chevronDown'));
  const { head, viewedBox } = fileHead(f, caret);
  const content = fileContent(f);
  boxEl.append(head, content);
  // The rest of an entry is set below, before anything reads it.
  const entry = /** @type {FileEntry} */ ({ f, box: boxEl, large, viewedBox, caret });
  openable(v, entry, content);
  if (large) addLargeNote(entry, content, lineCount);
  /** Closed from its head while its top is scrolled away, the file stays in view. */
  const keepHead = () => {
    if (boxEl.getBoundingClientRect().top < v.bar.getBoundingClientRect().bottom) boxEl.scrollIntoView({ block: 'start' });
  };
  watchViewed(v, entry, keepHead);
  // A very large file stays collapsed (and unbuilt) until it is opened.
  // Closed only for that (forSize), it is not held closed once smaller.
  const carried = was && !was.forSize && (viewedBox.checked || !was.viewedBox.checked);
  entry.setOpen(carried ? was.isOpen() : !large && !viewedBox.checked);
  entry.forSize = !carried && large && !viewedBox.checked;
  caret.addEventListener('click', () => {
    const open = caret.getAttribute('aria-expanded') !== 'true';
    entry.setOpen(open);
    if (!open) keepHead();
  });
  return entry;
}

/**
 * What the reader left in the box of a file that is built anew (the keyboard,
 * the sideways scroll), as a function that puts it in the new one.
 * @param {FileEntry} was
 * @returns {(e: FileEntry) => void}
 */
export function leftIn(was) {
  const controls = (/** @type {FileEntry} */ e) => [...e.box.querySelectorAll('button, input, [tabindex]')];
  const name = (/** @type {Element} */ n) => n.getAttribute('aria-label');
  const left = controls(was)
    .map((n) => ({ name: name(n), x: n.scrollLeft, focus: n === document.activeElement }))
    .filter((l) => l.x || l.focus);
  return (e) => {
    for (const l of left) {
      const n = controls(e).find((c) => name(c) === l.name);
      if (n) n.scrollLeft = l.x;
      if (l.focus) (n || e.caret).focus({ preventScroll: true });
    }
  };
}
