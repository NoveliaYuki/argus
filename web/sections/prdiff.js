// The diff of a draft as tables: the rows of a hunk with the words that
// changed marked and whitespace-only changes folded, drawn unified or split.

import { el } from '../app/util.js';

// What the server answers (internal/prdrafts).
/** @typedef {{ kind: string, old: number, new: number, text: string }} DiffLine */
/** @typedef {{ header: string, lines: DiffLine[] }} Hunk */
/** @typedef {{ path: string, oldPath?: string, status: string, binary?: boolean, mode?: string, secret?: boolean, truncated?: boolean, additions: number, deletions: number, hunks: Hunk[] }} DiffFile */
/** @typedef {{ files: DiffFile[], additions: number, deletions: number, truncated?: boolean, moreFiles?: number }} Diff */

/** @typedef {DiffLine & { mark?: number[] | null }} Row */

/**
 * The counts of a file's changed lines, or the words that stand for them where a
 * diff has no lines to count: { word } or { add, del }.
 * @param {DiffFile} f
 */
export function lineCounts(f) {
  const word = f.binary ? 'binary' : f.mode && !f.additions && !f.deletions ? 'mode changed' : '';
  return word ? { word, add: '', del: '' } : { word, add: '+' + f.additions, del: '−' + f.deletions };
}

/**
 * The same as an element of the given tag and class.
 * @param {string} tag
 * @param {DiffFile} f
 */
export function countsBox(tag, f) {
  const { word, add, del } = lineCounts(f);
  if (word) return el(tag, null, el('span.pr-nolines', { text: word }));
  return el(tag, null, el('span.pr-add', { text: add }), el('span.pr-del', { text: del }));
}

/** @param {DiffLine} l */
function rowKind(l) {
  return l.kind === '+' ? 'add' : l.kind === '-' ? 'del' : l.kind === '\\' ? 'note' : 'ctx';
}

const squash = (/** @type {string} */ s) => s.replace(/\s+/g, '');

/**
 * The part of two lines that differs: [start, endA, endB] or null.
 * @param {string} a
 * @param {string} b
 */
function wordMark(a, b) {
  if (a === b || a.length > 2000 || b.length > 2000) return null;
  let p = 0;
  const max = Math.min(a.length, b.length);
  while (p < max && a[p] === b[p]) p++;
  let s = 0;
  while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  if (p === 0 && s === 0) return null; // nothing shared: the whole line is the change
  return [p, a.length - s, b.length - s];
}

/**
 * The lines of one kind that begin at i.
 * @param {DiffLine[]} lines
 * @param {number} i
 * @param {string} kind
 */
function runOf(lines, i, kind) {
  const run = [];
  while (i < lines.length && rowKind(lines[i]) === kind) run.push(lines[i++]);
  return run;
}

/**
 * @param {DiffLine[]} dels
 * @param {DiffLine[]} adds
 */
function onlySpaceDiffers(dels, adds) {
  return !!dels.length && dels.length === adds.length && dels.every((d, j) => squash(d.text) === squash(adds[j].text));
}

/**
 * The words that differ between the n-th removed and the n-th added line.
 * @param {Row[]} block the removed lines' rows, then the added ones'
 * @param {DiffLine[]} dels
 * @param {DiffLine[]} adds
 */
function markPairs(block, dels, adds) {
  const pairs = Math.min(dels.length, adds.length);
  if (pairs > 200) return;
  for (let j = 0; j < pairs; j++) {
    const m = wordMark(dels[j].text, adds[j].text);
    if (!m) continue;
    block[j].mark = [m[0], m[1]];
    block[dels.length + j].mark = [m[0], m[2]];
  }
}

/**
 * The rows of removed lines and the added lines after them.
 * @param {DiffLine[]} dels
 * @param {DiffLine[]} adds
 * @param {boolean} noWs
 * @returns {Row[]}
 */
function changeRows(dels, adds, noWs) {
  if (noWs && onlySpaceDiffers(dels, adds)) return adds.map((a, j) => ({ kind: 'ctx', old: dels[j].old, new: a.new, text: a.text }));
  /** @type {Row[]} */
  const block = [];
  for (const d of dels) block.push({ kind: 'del', old: d.old, new: 0, text: d.text, mark: null });
  for (const a of adds) block.push({ kind: 'add', old: 0, new: a.new, text: a.text, mark: null });
  markPairs(block, dels, adds);
  return block;
}

/**
 * Rows of a hunk: {kind, old, new, text, mark}. noWs turns a block of
 * removed and added lines that differ only in whitespace into context.
 * @param {Hunk} h
 * @param {boolean} noWs
 */
function hunkRows(h, noWs) {
  /** @type {Row[]} */
  const rows = [];
  const lines = h.lines;
  for (let i = 0; i < lines.length;) {
    const k = rowKind(lines[i]);
    if (k !== 'del' && k !== 'add') {
      rows.push({ kind: k, old: lines[i].old, new: lines[i].new, text: lines[i].text });
      i++;
      continue;
    }
    const dels = runOf(lines, i, 'del');
    const adds = runOf(lines, i + dels.length, 'add');
    i += dels.length + adds.length;
    rows.push(...changeRows(dels, adds, noWs));
  }
  return rows;
}

/**
 * The text of a code cell, the marked words wrapped for the highlight.
 * @param {HTMLElement} td
 * @param {string} text
 * @param {number[] | null | undefined} mark
 */
function codeText(td, text, mark) {
  if (!mark || mark[0] >= mark[1]) {
    td.append(document.createTextNode(text));
    return;
  }
  td.append(
    document.createTextNode(text.slice(0, mark[0])),
    el('span.pr-word', { text: text.slice(mark[0], mark[1]) }),
    document.createTextNode(text.slice(mark[1])),
  );
}

const SIGN = { add: '+', del: '−', ctx: ' ' };

/**
 * One table with both sides' line numbers.
 * @param {DiffFile} f
 * @param {boolean} noWs
 * @returns {HTMLElement}
 */
export function unifiedTable(f, noWs) {
  const tb = el('tbody');
  for (const h of f.hunks) {
    tb.append(el('tr.pr-hunk', null, el('td.pr-hunk-text', { colspan: '3', text: h.header })));
    for (const r of hunkRows(h, noWs)) {
      const code = el('td.pr-code');
      if (r.kind === 'note') code.append(el('span.pr-note-line', { text: r.text }));
      else {
        code.append(el('span.pr-sign', { text: SIGN[/** @type {keyof typeof SIGN} */ (r.kind)], 'aria-hidden': 'true' }));
        codeText(code, r.text, r.mark);
      }
      tb.append(
        el(
          'tr',
          { class: 'pr-line pr-l-' + r.kind },
          el('td.pr-num', { text: r.old ? String(r.old) : '' }),
          el('td.pr-num', { text: r.new ? String(r.new) : '' }),
          code,
        ),
      );
    }
  }
  // Focusable, so the arrow keys scroll long lines sideways.
  return el('div.pr-diff-scroll', { tabindex: '0', role: 'region', 'aria-label': 'Diff of ' + f.path }, el('table.pr-diff', null, tb));
}

/**
 * The two sides next to each other: two tables in two scrollers (no wrapping, so
 * their rows stay level); each side scrolls sideways on its own.
 *
 * @param {DiffFile} f
 * @param {boolean} noWs
 * @returns {HTMLElement}
 */
export function splitTable(f, noWs) {
  const L = el('tbody');
  const R = el('tbody');
  const cell = (/** @type {Row | undefined} */ r, /** @type {'old' | 'new'} */ side) => {
    if (!r) return [el('td.pr-num.pr-c-empty'), el('td.pr-code.pr-c-empty')];
    const code = el('td.pr-code.pr-c-' + r.kind);
    codeText(code, r.text, r.mark);
    const n = side === 'old' ? r.old : r.new;
    return [el('td.pr-num.pr-c-' + r.kind, { text: n ? String(n) : '' }), code];
  };
  const row = (/** @type {string} */ cls, /** @type {Node[]} */ cells) => el('tr.pr-line' + cls, null, ...cells);
  for (const h of f.hunks) {
    L.append(el('tr.pr-hunk', null, el('td.pr-hunk-text', { colspan: '2', text: h.header })));
    R.append(el('tr.pr-hunk', null, el('td.pr-hunk-text', { colspan: '2', text: '\u00a0' })));
    const rows = hunkRows(h, noWs);
    for (let i = 0; i < rows.length;) {
      const r = rows[i];
      if (r.kind === 'note') {
        L.append(row('.pr-l-note', [el('td.pr-code', { colspan: '2' }, el('span.pr-note-line', { text: r.text }))]));
        R.append(row('.pr-l-note', [el('td.pr-code', { colspan: '2', text: '\u00a0' })]));
        i++;
      } else if (r.kind === 'ctx') {
        L.append(row('.pr-l-ctx', cell(r, 'old')));
        R.append(row('.pr-l-ctx', cell(r, 'new')));
        i++;
      } else {
        const dels = [];
        const adds = [];
        while (i < rows.length && rows[i].kind === 'del') dels.push(rows[i++]);
        while (i < rows.length && rows[i].kind === 'add') adds.push(rows[i++]);
        const n = Math.max(dels.length, adds.length);
        for (let j = 0; j < n; j++) {
          L.append(row('.pr-l-chg', cell(dels[j], 'old')));
          R.append(row('.pr-l-chg', cell(adds[j], 'new')));
        }
      }
    }
  }
  const side = (/** @type {Node} */ tb, /** @type {string} */ name) =>
    el(
      'div.pr-diff-scroll',
      { tabindex: '0', role: 'region', 'aria-label': 'Diff of ' + f.path + ' (' + name + ')' },
      el('table.pr-diff.is-split', null, tb),
    );
  return el('div.pr-split', null, side(L, 'before'), side(R, 'after'));
}
