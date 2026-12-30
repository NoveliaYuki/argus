// Memory: the reader. A note shown whole: its front matter as chips, the
// owner's quote for a decision, the body rendered safely, the supersede
// chain, the linked notes and the tasks. The Markdown renderer builds DOM
// nodes with createElement and textContent only: no raw HTML ever reaches the
// page, and a link is only an https address or a route of this app.

import { addWording, fullWhen } from '../../app/util.js';
import { kindOf, CONFIDENCE, retired, authorMark, dateWords, agoWords, plural, RELATED_WORDS, h } from './common.js';

/**
 * What the reader is told about the page around a note; all of it may be left out for the Markdown alone.
 * @typedef {object} NoteContext
 * @property {(id: string) => (MemNote | null | undefined)} [node]
 * @property {(id: string) => void} [onNote]
 * @property {(task: string) => (string | null)} [taskHref]
 * @property {MemNote[]} [chain]
 * @property {{ to: string, type: string }[]} [links]
 * @property {string[]} [tasks]
 * @property {(task: string) => number} [taskCount]
 * @property {(task: string) => void} [onTaskNotes]
 * @property {() => void} [onClearFilters]
 * @property {boolean} [hiddenByFilters]
 */

const SAFE_HTTPS = /^https:\/\/[^\s<>"']+$/;
const SAFE_ROUTE = /^#\/[A-Za-z0-9/_.-]*$/;
const INLINE_SRC =
  /`([^`]+)`|\*\*([^*]+?)\*\*|(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])|\[([^\]]+)\]\(([^)\s]+)\)|\b([0-9]{8}-[a-z0-9-]+-[0-9a-f]{4})\b|\b(T-[0-9]+)\b/;

// Any other address (javascript:, data:, relative) is not a link: its label stays as text.
function linkOf(label, url, ctx) {
  if (SAFE_HTTPS.test(url))
    return h('a', 'mem-ext', { href: url, target: '_blank', rel: 'noopener noreferrer nofollow' }, inline(label, ctx));
  if (SAFE_ROUTE.test(url)) return h('a', null, { href: url }, inline(label, ctx));
  return label;
}

// The node for one match of INLINE_SRC.
function inlinePart(m, ctx) {
  const [, code, bold, italic, label, url, note, task] = m;
  if (code != null) return h('code', null, null, code);
  if (bold != null) return h('strong', null, null, inline(bold, ctx));
  if (italic != null) return h('em', null, null, inline(italic, ctx));
  if (label != null) return linkOf(label, url, ctx);
  return note != null ? noteLink(note, ctx) : taskLink(task, ctx);
}

/**
 * One line of Markdown as nodes, appended to `into` or to a new fragment.
 * @param {string} text
 * @param {NoteContext} [ctx]
 * @param {Node & ParentNode} [into]
 */
function inline(text, ctx, into) {
  const out = into || document.createDocumentFragment();
  let last = 0;
  // A regular expression of its own for each call: the bold and italic parts call inline() again.
  const re = new RegExp(INLINE_SRC.source, 'g');
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.append(text.slice(last, m.index));
    last = m.index + m[0].length;
    out.append(inlinePart(m, ctx));
  }
  if (last < text.length) out.append(text.slice(last));
  return out;
}

function noteLink(id, ctx) {
  const n = ctx && ctx.node && ctx.node(id);
  if (!n) return h('code', 'mem-id', null, id);
  // In a sentence the link runs on with the words; only its mark and first word keep together.
  const [first, ...rest] = String(n.title).split(' ');
  const a = h(
    'a',
    'mem-ref',
    { href: '#/memory/' + id, title: id + ' · ' + n.namespace },
    h('span', 'mem-ref-head', null, authorMark(n.owner, 10, retired(n)), first),
    rest.length ? ' ' + rest.join(' ') : null,
  );
  opensHere(a, ctx, id);
  return a;
}

// A plain click opens the note in this page; with a key held the browser does as it does with a link.
function opensHere(a, ctx, id) {
  a.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    ctx.onNote(id);
  });
}

// As opensHere, but also with a key held.
function alwaysOpensHere(a, ctx, id) {
  a.addEventListener('click', (e) => {
    e.preventDefault();
    ctx.onNote(id);
  });
}

/**
 * A task's id, linked where the app has a page for it.
 * @param {string} id
 * @param {NoteContext} [ctx]
 */
function taskLink(id, ctx) {
  const href = ctx && ctx.taskHref && ctx.taskHref(id);
  return href
    ? h('a', 'mem-task', { href, title: 'Open the task ' + id }, id)
    : h('span', 'mem-task is-plain', { title: 'The task ' + id }, id);
}

const rowCells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

const isBlank = (l) => /^\s*$/.test(l);
const startsBlock = (l) => /^(#{1,4}\s|```|>\s?|\s*[-*]\s+|\s*\d+\.\s+|\s*---+\s*$)/.test(l);
const ITEM = /^\s*([-*]|\d+\.)\s+/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

// Each block reader takes the lines from i: {node, next} when a block of its kind starts there, else null.
function fence(lines, i) {
  const m = /^```\s*([A-Za-z0-9_-]*)\s*$/.exec(lines[i]);
  if (!m) return null;
  const buf = [];
  i++;
  while (i < lines.length && !/^```\s*$/.test(lines[i])) buf.push(lines[i++]);
  const node = h('pre', 'mem-code', m[1] ? { 'data-lang': m[1] } : null, h('code', null, null, buf.join('\n')));
  return { node, next: i + 1 };
}

function heading(lines, i, ctx) {
  const m = /^(#{1,4})\s+(.*)$/.exec(lines[i]);
  if (!m) return null;
  const level = Math.min(6, m[1].length + 2); // # is h3: the note's own title is the page's h2
  return { node: h('h' + level, 'mem-h', null, inline(m[2], ctx)), next: i + 1 };
}

function rule(lines, i) {
  return /^\s*---+\s*$/.test(lines[i]) ? { node: h('hr'), next: i + 1 } : null;
}

function quote(lines, i, ctx) {
  if (!/^>\s?/.test(lines[i])) return null;
  const buf = [];
  while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
  return { node: h('blockquote', null, null, inline(buf.join(' '), ctx)), next: i };
}

function tableOf(head, body, ctx) {
  const th = head.map((c) => h('th', null, { scope: 'col' }, inline(c, ctx)));
  const tr = (r) =>
    h(
      'tr',
      null,
      null,
      head.map((_, ci) => h('td', null, null, inline(r[ci] || '', ctx))),
    );
  return h('table', 'mem-md-table', null, h('thead', null, null, h('tr', null, null, th)), h('tbody', null, null, body.map(tr)));
}

function table(lines, i, ctx) {
  if (!/\|/.test(lines[i]) || i + 1 >= lines.length || !TABLE_RULE.test(lines[i + 1])) return null;
  const head = rowCells(lines[i]);
  i += 2;
  const body = [];
  while (i < lines.length && /\|/.test(lines[i]) && !isBlank(lines[i])) body.push(rowCells(lines[i++]));
  return { node: h('div', 'mem-md-scroll', null, tableOf(head, body, ctx)), next: i };
}

function list(lines, i, ctx) {
  if (!ITEM.test(lines[i])) return null;
  const node = h(/^\s*\d+\./.test(lines[i]) ? 'ol' : 'ul');
  while (i < lines.length && ITEM.test(lines[i])) {
    const li = h('li', null, null, inline(lines[i++].replace(ITEM, ''), ctx));
    // A continuation line indented under the item belongs to it.
    while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !ITEM.test(lines[i])) {
      li.append(' ');
      inline(lines[i++].trim(), ctx, li);
    }
    node.append(li);
  }
  return { node, next: i };
}

// The first line is taken whatever it starts with: no other reader did.
function paragraph(lines, i, ctx) {
  const buf = [];
  while (i < lines.length && !isBlank(lines[i]) && (buf.length === 0 || !startsBlock(lines[i]))) buf.push(lines[i++].trim());
  return { node: h('p', null, null, inline(buf.join(' '), ctx)), next: i };
}

const BLOCKS = [fence, heading, rule, quote, table, list, paragraph];

/**
 * A note's body as nodes. Markup in it stays text.
 * @param {unknown} src
 * @param {NoteContext} [ctx]
 */
export function renderMarkdown(src, ctx) {
  const root = h('div', 'mem-md');
  const lines = String(src || '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  let i = 0;
  while (i < lines.length) {
    if (isBlank(lines[i])) {
      i++;
      continue;
    }
    let block = /** @type {{ node: Node, next: number } | null} */ (null);
    for (const read of BLOCKS) if ((block = read(lines, i, ctx))) break;
    const { node, next } = /** @type {{ node: Node, next: number }} */ (block); // a paragraph at the least
    root.append(node);
    i = next;
  }
  return root;
}

const statusWords = (s) => {
  const w = String(s || 'active');
  return w[0].toUpperCase() + w.slice(1);
};

// When it was saved, on this computer's clock; the day is left out when it is the note's own date.
function savedWords(s, date) {
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return String(s);
  const two = (n) => String(n).padStart(2, '0');
  const day = d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()),
    time = two(d.getHours()) + ':' + two(d.getMinutes());
  return day === String(date || '').slice(0, 10) ? time : fullWhen(d.getTime());
}

function chip(label, value, title, cls) {
  return h(
    'li',
    'mem-chip' + (cls ? ' ' + cls : ''),
    title ? { title } : null,
    h('span', 'mem-chip-k', null, label),
    h('span', 'mem-chip-v', null, value),
  );
}

function dayChip(date) {
  const n = chip('Date', dateWords(date), agoWords(date));
  Object.assign(n.dataset, { words: 'day', since: '0', day: date || '' });
  return n;
}

function loadingCard(id, node) {
  return h(
    'div',
    'mem-reader-loading',
    { role: 'status' },
    h('h2', null, null, node ? node.title : 'Loading the note…'),
    h('p', 'mem-muted', null, node ? 'Loading…' : id),
    h('div', 'mem-skel'),
    h('div', 'mem-skel'),
    h('div', 'mem-skel short'),
  );
}

function errorCard(message, retry) {
  const b = retry ? h('button', 'mem-btn', { type: 'button' }, 'Try again') : null;
  if (b) b.addEventListener('click', retry);
  return h(
    'div',
    'mem-reader-error',
    { role: 'alert' },
    h('h2', null, null, 'This note could not be read'),
    message ? h('p', null, null, message) : null,
    b,
  );
}

// A note that does not exist is no failure: said calmly, as of a task.
function goneCard() {
  return h('div', 'mem-reader-error is-gone', { role: 'status' }, h('h2', null, null, 'This note was not found'));
}

function copyButton(text) {
  const b = h('button', 'mem-link-btn', { type: 'button', title: 'Copy the id' }, 'Copy id');
  const copied = () => {
    b.textContent = 'Copied';
    setTimeout(() => {
      b.textContent = 'Copy id';
    }, 1400);
  };
  b.addEventListener('click', () => {
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(copied, () => {});
  });
  return b;
}

function headOf(note) {
  const kind = kindOf(note.kind) || { label: note.kind || 'unknown' };
  return h(
    'header',
    'mem-r-head',
    null,
    h('div', 'mem-r-kind', null, h('span', null, null, kind.label), h('span', 'mem-r-ns', null, note.namespace || note.scope)),
    h('h2', 'mem-r-title', null, note.title),
    h('div', 'mem-r-idrow', null, h('code', 'mem-id', null, note.id), copyButton(note.id)),
  );
}

function filteredBanner(c) {
  const b = h('button', 'mem-link-btn', { type: 'button' }, 'Clear the filters');
  b.addEventListener('click', () => c.onClearFilters && c.onClearFilters());
  return h('p', 'mem-banner is-info', { role: 'status' }, 'Hidden by the filters ', b);
}

function replacedBanner(note, c) {
  const nn = c.node(note.superseded_by);
  const a = h('a', 'mem-ref', { href: '#/memory/' + note.superseded_by }, nn ? nn.title : note.superseded_by);
  alwaysOpensHere(a, c, note.superseded_by);
  return h('p', 'mem-banner is-warn', { role: 'status' }, 'Superseded by ', a);
}

// What stands over the note; `gone` says that a banner has told that it is no longer in force, which is
// then the only place that says so.
function bannersOf(note, c) {
  const banners = c.hiddenByFilters ? [filteredBanner(c)] : [];
  const replaced = note.status === 'superseded' && !!note.superseded_by;
  const expired = note.status === 'expired';
  if (replaced) banners.push(replacedBanner(note, c));
  else if (expired)
    banners.push(h('p', 'mem-banner is-warn', { role: 'status' }, 'Expired' + (note.expires ? ' on ' + dateWords(note.expires) : '')));
  return { banners, replaced, expired };
}

// Where the note comes from.
function originChips(note) {
  const conf = CONFIDENCE.find((x) => x.key === note.confidence);
  const owner = note.owner || 'unknown';
  return [
    chip('Confidence', conf ? conf.label : note.confidence || 'unknown', null, 'c-' + note.confidence),
    chip('Owner', [authorMark(owner, 11, retired(note)), owner]),
    dayChip(note.date),
    note.saved_at ? chip('Saved', savedWords(note.saved_at, note.date)) : null,
    note.source ? chip('Source', note.source) : null,
  ];
}

const replacementChip = (note, c) => chip('Replaced by', (c.node(note.superseded_by) || {}).title || note.superseded_by);

// How long the note holds; what a banner has told is not said again.
function lifeChips(note, c, { replaced, expired }) {
  return [
    replaced || expired ? null : chip('Status', statusWords(note.status), null, 's-' + note.status),
    note.superseded_by && !replaced ? replacementChip(note, c) : null,
    note.review_date ? chip('Review', dateWords(note.review_date)) : null,
    note.expires && !expired ? chip('Expires', dateWords(note.expires)) : null,
    note.topic ? chip('Topic', note.topic) : null,
  ];
}

function quoteOf(note) {
  return note.quote
    ? h('figure', 'mem-quote', null, h('blockquote', null, null, note.quote), h('figcaption', null, null, "The owner's words"))
    : null;
}

// The front matter and the Markdown source, as the Raw button shows them.
function rawText(n) {
  const f = (k, v) => (v == null || v === '' ? k + ': null' : k + ': ' + v);
  return [
    '---',
    f('id', n.id),
    f('title', n.title),
    f('kind', n.kind),
    f('confidence', n.confidence),
    f('owner', n.owner),
    f('date', n.date),
    f('source', n.source),
    n.quote ? 'quote: "' + n.quote + '"' : 'quote: null',
    f('scope', n.scope),
    f('status', n.status),
    f('superseded_by', n.superseded_by),
    f('review_date', n.review_date),
    n.expires ? f('expires', n.expires) : null,
    '---',
    n.body,
  ]
    .filter((x) => x != null)
    .join('\n');
}

function bodyOf(note, c, raw, onRaw) {
  const rawBtn = h('button', 'mem-link-btn', { type: 'button', 'aria-pressed': String(raw) }, raw ? 'Rendered' : 'Raw');
  rawBtn.addEventListener('click', onRaw);
  return h(
    'section',
    'mem-r-body',
    { 'aria-label': 'The note' },
    h('div', 'mem-r-bodyhead', null, h('h3', null, null, 'Note'), rawBtn),
    raw ? h('pre', 'mem-code mem-raw', null, rawText(note)) : renderMarkdown(note.body, c),
  );
}

function chainItem(it, note, c) {
  const cur = it.id === note.id;
  const a = h(
    cur ? 'span' : 'a',
    'mem-chain-item' + (cur ? ' is-current' : ''),
    cur ? { 'aria-current': 'true' } : { href: '#/memory/' + it.id },
    h('span', 'mem-chain-date', null, dateWords(it.date)),
    h('span', 'mem-chain-title', null, it.title),
    h('span', 'mem-chain-status', null, cur ? 'this note' : statusWords(it.status)),
  );
  if (!cur) alwaysOpensHere(a, c, it.id);
  return h('li', 's-' + it.status, null, a);
}

// The supersede chain, oldest first.
function chainOf(note, c) {
  if (!c.chain || c.chain.length <= 1) return null;
  const ol = h(
    'ol',
    'mem-chain',
    null,
    c.chain.map((it) => chainItem(it, note, c)),
  );
  return h('section', 'mem-r-sec', { 'aria-label': 'Supersede chain' }, h('h3', null, null, 'Supersede chain'), ol);
}

// The linked notes under their kind of link, leaving out those listed in the chain.
function linkGroups(c, listed) {
  const groups = new Map();
  for (const l of c.links || []) {
    const n = c.node(l.to);
    if (!n || listed.has(n.id)) continue;
    if (!groups.has(l.type)) groups.set(l.type, []);
    groups.get(l.type).push(n);
  }
  return groups;
}

function relatedItem(n, c) {
  const a = h(
    'a',
    'mem-link',
    { href: '#/memory/' + n.id, title: n.excerpt || '' },
    authorMark(n.owner, 12, retired(n)),
    h('span', 'mem-link-title', null, n.title),
    h('span', 'mem-link-meta', null, n.namespace + ' · ' + dateWords(n.date)),
  );
  opensHere(a, c, n.id);
  return h('li', retired(n) ? 'is-old' : null, null, a);
}

function relatedSection(c, chain) {
  const groups = linkGroups(c, new Set(chain ? c.chain.map((n) => n.id) : []));
  if (!groups.size) return null;
  const section = h('section', 'mem-r-sec', { 'aria-label': 'Related notes' }, h('h3', null, null, 'Related notes'));
  for (const key of Object.keys(RELATED_WORDS)) {
    const found = groups.get(key);
    if (!found) continue;
    const newest = found.sort((a, b) => (a.date < b.date ? 1 : -1));
    const ul = h(
      'ul',
      'mem-links',
      null,
      newest.map((n) => relatedItem(n, c)),
    );
    section.append(h('h4', 'mem-link-type', null, RELATED_WORDS[key]), ul);
  }
  return section;
}

function taskItem(task, c) {
  const count = c.taskCount ? c.taskCount(task) : 0;
  const li = h('li', null, null, taskLink(task, c));
  if (!count) return li;
  const b = h('button', 'mem-link-btn', { type: 'button' }, 'show its ' + plural(count, 'note'));
  b.addEventListener('click', () => c.onTaskNotes(task));
  li.append(' ', b);
  return li;
}

function tasksOf(c) {
  if (!c.tasks || !c.tasks.length) return null;
  const ul = h(
    'ul',
    'mem-taskrow',
    null,
    c.tasks.map((t) => taskItem(t, c)),
  );
  return h('section', 'mem-r-sec', { 'aria-label': 'Tasks' }, h('h3', null, null, 'Tasks'), ul);
}

// Everything the reader shows of a note, from the top down.
function partsOf(note, c, raw, onRaw) {
  const { banners, replaced, expired } = bannersOf(note, c);
  const head = headOf(note);
  const chips = h('ul', 'mem-chips', { 'aria-label': 'Front matter' }, originChips(note), lifeChips(note, c, { replaced, expired }));
  const figure = quoteOf(note);
  const body = bodyOf(note, c, raw, onRaw);
  const chain = chainOf(note, c);
  return [head, ...banners, chips, figure, body, chain, relatedSection(c, chain), tasksOf(c)].filter(Boolean);
}

// The same note shown again: a part that says what it said stays in the page (never moved), so a
// text selected in it and the scroll place are kept; only the parts that changed are replaced.
function patch(root, parts) {
  const old = [...root.children];
  const next = parts.map((part) => {
    const i = old.findIndex((o) => o && o.isEqualNode(part));
    if (i < 0) return part;
    const same = old[i];
    old[i] = null;
    return same;
  });
  for (const o of old) if (o) o.remove();
  let at = root.firstChild;
  for (const n of next) {
    if (n === at) at = at.nextSibling;
    else root.insertBefore(n, at);
  }
}

/** The reader pane: empty, loading, refused or a note. */
export function createReader() {
  const root = h('aside', 'mem-reader', { 'aria-label': 'The note', tabindex: '-1' });
  let raw = false;
  let last = /** @type {{ note: MemNoteFull, c: NoteContext } | null} */ (null); // what showNote was given
  let lastId = null;

  // The date's hover text says how long ago it was, also after midnight.
  addWording('day', (_, node) => {
    node.title = agoWords(/** @type {string} */ (node.dataset.day));
    return node.textContent;
  });

  // With no note open the reader holds the newest notes, nothing else: what the bar and the Filters panel
  // count is not counted again here.
  function showEmpty(extra) {
    last = null;
    lastId = null;
    root.replaceChildren(h('div', 'mem-reader-empty', null, extra || null));
  }

  function showLoading(id, node) {
    last = null;
    lastId = null;
    root.replaceChildren(loadingCard(id, node));
  }

  function showError(message, retry) {
    last = null;
    root.replaceChildren(errorCard(message, retry));
  }

  function showGone() {
    last = null;
    root.replaceChildren(goneCard());
  }

  function showNote(note, c) {
    const parts = partsOf(note, c, raw, () => {
      raw = !raw;
      const shown = /** @type {NonNullable<typeof last>} */ (last);
      showNote(shown.note, shown.c);
    });
    last = { note, c };
    if (lastId === note.id) patch(root, parts);
    else {
      root.replaceChildren(...parts);
      root.scrollTop = 0;
    }
    lastId = note.id;
  }

  // Whether it says that a note could not be read, or that there is none.
  const failed = () => !!root.querySelector('.mem-reader-error');

  return { root, showEmpty, showLoading, showError, showGone, showNote, failed, current: () => last };
}
