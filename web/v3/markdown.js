// A safe Markdown renderer for the documents: it builds DOM nodes from an
// allowlist of elements and sets every piece of text with textContent, so
// there is no way for the source to inject markup. Raw HTML in the source
// is shown as plain text; images are not loaded (their alt text is shown);
// a link is made only to an app route ("#/...") or to https, anything else
// (javascript:, data:, http:, file:, relative paths) stays plain text.
//
// Supported: headings, paragraphs, bold, italic, strikethrough, inline code,
// fenced code blocks, block quotes, bullet / numbered / task lists (nested
// by indent), tables, horizontal rules, links, and task / job ids written in
// the text (T-12, J-31), which become links to their documents.

const TAGS = Object.freeze([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'hr',
  'strong',
  'em',
  'del',
  'a',
  'span',
  'div',
  'button',
  'input',
]);

function mk(tag, cls) {
  if (!TAGS.includes(tag)) throw new Error('element not allowed: ' + tag);
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  return n;
}
const txt = (s) => document.createTextNode(s);

// The one place a link is decided.
function safeHref(url) {
  url = String(url || '').trim();
  // The task files may link as #/task/T-1 or #/job/J-1: those are the Agents page's documents.
  url = url.replace(/^#\/(?:pipeline\/)?(task|job)\/([TJ]-\d+)$/, '#/agents/$1/$2');
  if (/^#\/[A-Za-z0-9_\-./%:@~+,=]*$/.test(url)) return { href: url, external: false };
  if (/^https:\/\/[^\s<>"'`\\]+$/i.test(url)) {
    try {
      const u = new URL(url);
      if (u.protocol === 'https:' && !u.username && !u.password) return { href: u.href, external: true };
    } catch {
      /* not a URL */
    }
  }
  return null;
}

function link(label, url) {
  const ok = safeHref(url);
  if (!ok) {
    const s = mk('span', 'md-nolink');
    s.append(...label);
    s.title = 'This link is not shown as a link (only app routes and https are allowed).';
    return s;
  }
  const a = mk('a', ok.external ? 'md-ext' : 'md-int');
  a.setAttribute('href', ok.href);
  if (ok.external) {
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  }
  a.append(...label);
  return a;
}

const INLINE = new RegExp(
  [
    '(`+)([\\s\\S]*?[^`])\\1(?!`)', // 1,2 code
    '\\*\\*([^\\n]+?)\\*\\*', // 3 bold
    '__([^\\n]+?)__', // 4 bold
    '~~([^\\n]+?)~~', // 5 strike
    '(?<![\\w*])\\*([^\\s*](?:[^*\\n]*[^\\s*])?)\\*(?![\\w*])', // 6 em
    '(?<![\\w_])_([^\\s_](?:[^_\\n]*[^\\s_])?)_(?![\\w_])', // 7 em
    '(!?)\\[([^\\]\\n]*)\\]\\(([^)\\s]*)(?:\\s+"[^"]*")?\\)', // 8 bang, 9 label, 10 url
    '(https:\\/\\/[^\\s<>)\\]]+[^\\s<>)\\].,;:!?])', // 11 bare url
    '\\b([TJ]-\\d+)\\b', // 12 task / job id
  ].join('|'),
  'g',
);

const wrapped = (tag, text, linked) => {
  const s = mk(tag);
  s.append(...inline(text, linked));
  return s;
};

function codeSpan(text) {
  const c = mk('code');
  c.textContent = text.replace(/^ (.*) $/, '$1');
  return c;
}

function imageName(alt) {
  const s = mk('span', 'md-image');
  s.textContent = alt ? '[image: ' + alt + ']' : '[image]';
  return s;
}

// An address or a task / job id written in the text.
function written(m) {
  if (m[11] != null) return link([txt(m[11])], m[11]);
  return link([txt(m[12])], (m[12][0] === 'J' ? '#/agents/job/' : '#/agents/task/') + m[12]);
}

// A link written with its label. Inside the label nothing else becomes a link.
const labelled = (label, url, linked) => link(inline(label || url, linked || !!safeHref(url)), url);

// What one match of INLINE stands for.
function span(m, linked) {
  if (m[2] != null) return codeSpan(m[2]);
  const bold = m[3] ?? m[4];
  if (bold != null) return wrapped('strong', bold, linked);
  if (m[5] != null) return wrapped('del', m[5], linked);
  const em = m[6] ?? m[7];
  if (em != null) return wrapped('em', em, linked);
  if (m[9] != null) return m[8] === '!' ? imageName(m[9]) : labelled(m[9], m[10], linked);
  return linked ? txt(m[0]) : written(m);
}

/**
 * The nodes of one line of text.
 * @param {string} text
 * @param {boolean} [linked] inside a link, where no other link is made
 * @returns {Node[]}
 */
function inline(text, linked = false) {
  const out = [];
  let last = 0;
  // A regular expression of this call's own: the nested calls (a label, a
  // bold span) must not move this one's position.
  const re = new RegExp(INLINE.source, 'g');
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(txt(text.slice(last, m.index)));
    last = m.index + m[0].length;
    out.push(span(m, linked));
  }
  if (last < text.length) out.push(txt(text.slice(last)));
  return out;
}

/**
 * A text's front matter as keys and values, and the text after it.
 * @param {string} src
 * @returns {{ front: Record<string, string>, body: string }}
 */
export function splitFrontMatter(src) {
  src = String(src || '').replace(/\r\n?/g, '\n');
  const m = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(src);
  if (!m) return { front: {}, body: src };
  const front = {};
  for (const line of m[1].split('\n')) {
    const k = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/.exec(line);
    if (k) front[k[1]] = k[2].replace(/^["'](.*)["']$/, '$1');
  }
  return { front, body: src.slice(m[0].length) };
}

const RE = {
  fence: /^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/,
  heading: /^(#{1,6})\s+(.*?)(?:(?<=\s)#+)?\s*$/,
  hr: /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/,
  quote: /^\s{0,3}>\s?(.*)$/,
  item: /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/,
  tableSep: /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/,
};

function cells(line) {
  line = line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '');
  const out = [];
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && line[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (line[i] === '|') {
      out.push(cur.trim());
      cur = '';
    } else cur += line[i];
  }
  out.push(cur.trim());
  return out;
}

// Whether a line ends the code block the fence opened.
const closes = (line, fence) => new RegExp('^\\s*' + fence[0] + '{' + fence.length + ',}\\s*$').test(line);
// The line without the first `width` columns of its indent; a tab is four, and
// one that reaches past them leaves the rest as spaces.
function dedent(line, width) {
  let col = 0;
  let cut = 0;
  for (; col < width && (line[cut] === ' ' || line[cut] === '\t'); cut++) col += line[cut] === '\t' ? 4 : 1;
  return ' '.repeat(Math.max(0, col - width)) + line.slice(cut);
}
const spaced = (indent) => indent.replace(/\t/g, '    ');
const isStart = (l) => RE.fence.test(l) || RE.heading.test(l) || RE.hr.test(l) || RE.quote.test(l) || RE.item.test(l);
const tableAt = (lines, i) =>
  i + 1 < lines.length && lines[i].includes('|') && RE.tableSep.test(lines[i + 1]) && lines[i + 1].includes('-');

// Each reader below adds the block that starts at line i to `into` and returns
// the line after it.

function fallbackCopy(text) {
  if (!document.body || typeof document.createElement !== 'function') return false;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  ta.style.pointerEvents = 'none';
  document.body.append(ta);
  ta.select();
  try {
    return typeof document.execCommand === 'function' && document.execCommand('copy');
  } finally {
    ta.remove();
  }
}

async function copyText(text) {
  const clip = typeof navigator !== 'undefined' ? navigator.clipboard : null;
  if (clip && typeof clip.writeText === 'function') {
    try {
      await clip.writeText(text);
      return true;
    } catch {
      return fallbackCopy(text);
    }
  }
  return fallbackCopy(text);
}

function setCopiedState(btn, copied) {
  btn.textContent = copied ? 'Copied' : 'Copy';
  btn.setAttribute('aria-label', copied ? 'Copied' : 'Copy code');
  if (copied) btn.dataset.copied = '1';
  else delete btn.dataset.copied;
}

function copyButton(code) {
  const btn = mk('button', 'md-copy');
  btn.setAttribute('type', 'button');
  btn.setAttribute('aria-label', 'Copy code');
  btn.textContent = 'Copy';
  let timer = 0;
  btn.addEventListener('click', () => {
    void copyText(code.textContent || '').then((ok) => {
      if (!ok) return;
      clearTimeout(timer);
      setCopiedState(btn, true);
      timer = setTimeout(() => {
        setCopiedState(btn, false);
        timer = 0;
      }, 1500);
    });
  });
  return btn;
}

function codeBlock(lines, i, into, /** @type {RegExpExecArray} */ start) {
  const [, indent, fence, lang] = start;
  const body = [];
  i++;
  while (i < lines.length && !closes(lines[i], fence)) body.push(dedent(lines[i++], spaced(indent).length));
  const text = body.join('\n');
  const pre = mk('pre', 'md-code');
  const code = mk('code');
  if (lang) pre.dataset.lang = lang.slice(0, 20);
  code.textContent = text;
  pre.append(code);
  if (!text.trim()) {
    into.append(pre);
    return i + 1;
  }
  const wrap = mk('div', 'md-code-wrap');
  wrap.append(pre, copyButton(code));
  into.append(wrap);
  return i + 1;
}

function quoted(lines, i, into, depth) {
  const q = [];
  while (i < lines.length && RE.quote.test(lines[i])) q.push(/** @type {RegExpExecArray} */ (RE.quote.exec(lines[i++]))[1]);
  const bq = mk('blockquote');
  blocks(q, bq, depth + 1);
  into.append(bq);
  return i;
}

// A run of more than 14 characters without a space, the punctuation around it
// apart, is an id or a path and no word.
const isLong = (run) => run.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').length > 14;

function longRun(text) {
  const s = mk('span', 'md-long');
  s.textContent = text;
  return s;
}

const textOf = (node) => (node.nodeType === 3 ? node.textContent : [...node.childNodes].map(textOf).join(''));

// A text that starts at `from` in its cell, as nodes: what of it belongs to a
// long run in its span, what stands between them whole. Null where none does.
function apart(text, from, long) {
  const out = [];
  let done = 0;
  for (const run of long) {
    const start = Math.max(run.index - from, done);
    const end = Math.min(run.index + run[0].length - from, text.length);
    if (start >= end) continue;
    if (start > done) out.push(txt(text.slice(done, start)));
    out.push(longRun(text.slice(start, end)));
    done = end;
  }
  if (!out.length) return null;
  if (done < text.length) out.push(txt(text.slice(done)));
  return out;
}

// Marks what of the texts under a node belongs to the long runs. `from` is
// where the node starts in its cell; returns where it ends.
function markRuns(node, from, long) {
  const marked = [...node.childNodes].flatMap((child) => {
    if (child.nodeType !== 3) {
      from = markRuns(child, from, long);
      return [child];
    }
    const text = child.textContent;
    const parts = apart(text, from, long);
    from += text.length;
    return parts || [child];
  });
  node.replaceChildren(...marked);
  return from;
}

// Marks the long runs of a cell, which may be broken where an ordinary word may
// not. A run is judged whole, also where a link or a bold word cuts it into
// several nodes.
function markLong(cell) {
  const long = [...textOf(cell).matchAll(/\S+/g)].filter(([run]) => isLong(run));
  if (long.length) markRuns(cell, 0, long);
}

// A table row of `count` cells, each a `tag`.
function tableRow(tag, texts, count) {
  const row = mk('tr');
  for (let c = 0; c < count; c++) {
    const cell = mk(tag);
    cell.append(...inline(texts[c] || ''));
    markLong(cell);
    row.append(cell);
  }
  return row;
}

function table(lines, i, into) {
  const head = cells(lines[i]);
  i += 2;
  const thead = mk('thead');
  thead.append(tableRow('th', head, head.length));
  const tbody = mk('tbody');
  while (i < lines.length && lines[i].trim() && lines[i].includes('|')) tbody.append(tableRow('td', cells(lines[i++]), head.length));
  const inner = mk('table');
  inner.append(thead, tbody);
  const wrap = mk('div', 'md-table');
  wrap.append(inner);
  into.append(wrap);
  return i;
}

// The lines of one paragraph, a space between them.
function appendLines(into, lines) {
  lines.forEach((line, k) => {
    if (k) into.append(txt(' '));
    into.append(...inline(line));
  });
}

// A paragraph runs to a blank line or the start of another block.
function paragraph(lines, i, into) {
  const p = [lines[i++].trim()];
  while (i < lines.length && lines[i].trim() && !isStart(lines[i]) && !tableAt(lines, i)) p.push(lines[i++].trim());
  const el = mk('p');
  appendLines(el, p);
  into.append(el);
  return i;
}

function block(lines, i, into, depth) {
  const line = lines[i];
  const fence = RE.fence.exec(line);
  if (fence) return codeBlock(lines, i, into, fence);
  const heading = RE.heading.exec(line);
  if (heading) {
    const h = mk('h' + heading[1].length);
    h.append(...inline(heading[2].trimEnd()));
    into.append(h);
    return i + 1;
  }
  if (RE.hr.test(line)) {
    into.append(mk('hr'));
    return i + 1;
  }
  if (RE.quote.test(line) && depth < 6) return quoted(lines, i, into, depth);
  if (tableAt(lines, i)) return table(lines, i, into);
  if (RE.item.test(line) && depth < 8) return list(lines, i, into, depth);
  return paragraph(lines, i, into);
}

function blocks(lines, into, depth) {
  let i = 0;
  while (i < lines.length) i = lines[i].trim() ? block(lines, i, into, depth) : i + 1;
}

// The item that goes on the list of this indent and numbering; none for
// another line. A nested item is taken by its parent.
function siblingAt(line, base, ordered) {
  const m = RE.item.exec(line);
  // "* * *" and "- - -" look like items and are rules.
  if (!m || RE.hr.test(line)) return null;
  return spaced(m[1]).length === base && /\d/.test(m[2]) === ordered ? m : null;
}

// A list item with its box when it is a task, and the text after the box.
function newItem(text) {
  const li = mk('li');
  const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
  if (!task) return { li, text };
  const box = mk('input', 'md-check');
  box.setAttribute('type', 'checkbox');
  box.disabled = true;
  box.checked = task[1] !== ' ';
  li.classList.add('md-task');
  li.append(box);
  return { li, text: task[2] };
}

// The fence of the code block open after this line, '' when none is.
function fenceAfter(fence, line) {
  if (!fence) return RE.fence.exec(line)?.[2] || '';
  return closes(line, fence) ? '' : fence;
}

// The lines that belong to an item from line i on: those that go on with its
// text, and those nested under it.
function itemLines(lines, i, base, text) {
  const lead = [text];
  const nested = [];
  let fence = ''; // of the code block open among the nested lines
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) {
      // a blank line followed by more of this item (indented) continues it
      if (i + 1 >= lines.length || spaced(lines[i + 1]).search(/\S/) <= base) break;
      nested.push('');
      continue;
    }
    const indent = spaced(l).search(/\S/);
    if (indent <= base) {
      // lazy continuation of the item's text
      if (nested.length || isStart(l) || tableAt(lines, i)) break;
      lead.push(l.trim());
      continue;
    }
    // Only the item's own indent goes. Outside a code block the rest of the
    // indent is written in spaces, in one it stays as written.
    const inner = dedent(fence ? l : l.replace(/^\s+/, spaced), Math.min(indent, base + 2));
    nested.push(inner);
    fence = fenceAfter(fence, inner);
  }
  return { lead, nested, end: i };
}

function list(lines, i, into, depth) {
  const first = /** @type {RegExpExecArray} */ (RE.item.exec(lines[i]));
  const base = spaced(first[1]).length;
  const ordered = /\d/.test(first[2]);
  const ul = mk(ordered ? 'ol' : 'ul');
  while (i < lines.length) {
    const m = siblingAt(lines[i], base, ordered);
    if (!m) break;
    const { li, text } = newItem(m[3]);
    const { lead, nested, end } = itemLines(lines, i + 1, base, text);
    i = end;
    const tight = mk('span', 'md-li');
    appendLines(tight, lead);
    li.append(tight);
    if (nested.some((l) => l.trim())) blocks(nested, li, depth + 1);
    ul.append(li);
  }
  if (ordered && parseInt(first[2], 10) !== 1) ul.setAttribute('start', String(parseInt(first[2], 10)));
  into.append(ul);
  return i;
}

const firstDefined = (list) => list.find((v) => v != null);

function plainMatch(m) {
  if (m[2] != null) return m[2].replace(/^ (.*) $/, '$1');
  const inner = firstDefined([m[3], m[4], m[5], m[6], m[7]]);
  if (inner != null) return plainInline(inner);
  if (m[9] != null) return m[8] === '!' ? m[9] : plainInline(m[9] || m[10]);
  return m[0];
}

function plainInline(text) {
  const re = new RegExp(INLINE.source, 'g');
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out += text.slice(last, m.index);
    last = m.index + m[0].length;
    out += plainMatch(m);
  }
  return out + text.slice(last);
}

function stripBlock(line, state) {
  if (state.fence) {
    if (closes(line, state.fence)) {
      state.fence = '';
      return '';
    }
    return line.trim();
  }
  const fence = RE.fence.exec(line);
  if (fence) {
    state.fence = fence[2];
    return '';
  }
  if (RE.hr.test(line) || RE.tableSep.test(line)) return '';
  const heading = RE.heading.exec(line);
  if (heading) return plainInline(heading[2].trimEnd());
  return plainInline(line.replace(/^\s{0,3}>\s?/, '').replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/, ''));
}

/**
 * A Markdown text flattened to plain single-line text for compact previews.
 * @param {string | null | undefined} src
 * @returns {string}
 */
export function plainMarkdown(src) {
  const state = { fence: '' };
  return String(src == null ? '' : src)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => stripBlock(line, state))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A Markdown text as an element <div class="md">.
 * @param {string | null | undefined} src
 * @returns {HTMLElement}
 */
export function renderMarkdown(src) {
  const root = mk('div', 'md');
  const lines = String(src == null ? '' : src)
    .replace(/\r\n?/g, '\n')
    .split('\n');
  blocks(lines, root, 0);
  return root;
}
