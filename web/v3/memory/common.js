// Memory: what the pieces of the page share: the kinds, the axes of the map, each author's mark
// (a shape and a colour together, the same everywhere), the groups of namespaces, small helpers
// and the three reads of the monitor's API.

import { prefs, dateWords, isRecord } from '../../app/util.js';

const NS = 'http://www.w3.org/2000/svg';
/**
 * An SVG element with its attributes.
 * @param {string} tag
 * @param {Record<string, unknown>} [attrs]
 */
export function svgEl(tag, attrs) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, String(v));
  return node;
}

/**
 * Sets the attributes: one that is null or false is left out, one that is true is set empty.
 * @param {Element} node
 * @param {Record<string, unknown> | null | undefined} attrs
 */
function setAttributes(node, attrs) {
  for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) node.setAttribute(k, v === true ? '' : String(v));
}

/**
 * An element with its class, attributes and children. A child that is not a node is written as text,
 * never as markup.
 * @param {string} tag
 * @param {string | null} [cls]
 * @param {Record<string, unknown> | null} [attrs]
 * @param {...any} kids
 * @returns {any} the element; the caller knows its kind by the tag
 */
export function h(tag, cls, attrs, ...kids) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  setAttributes(n, attrs);
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}

/** The kinds of note, in the order of the map's columns. */
export const KINDS = [
  { key: 'decision', label: 'Decision' },
  { key: 'lesson', label: 'Lesson' },
  { key: 'result', label: 'Result' },
  { key: 'artefact', label: 'Artefact' },
  { key: 'state', label: 'State' },
];
/** The kinds by their key. */
export const KIND = Object.fromEntries(KINDS.map((k) => [k.key, k]));

/**
 * The kind of this key; a key every object has, as "constructor", is none.
 * @param {unknown} key
 */
export const kindOf = (key) => (Object.hasOwn(KIND, String(key)) ? KIND[String(key)] : undefined);

/** How far a note can be relied on, the surest first. */
export const CONFIDENCE = [
  { key: 'measured', label: 'Measured' },
  { key: 'estimated', label: 'Estimated' },
  { key: 'stated', label: 'Stated' }, // its named source says it, nobody measured it
  { key: 'unsourced', label: 'Unsourced' },
];
/**
 * The values the notes are told apart by: the known ones, then every other one a note carries,
 * under its own text.
 * @param {MemNote[]} notes
 */
export function confidenceValues(notes) {
  const other = new Set(notes.map((n) => n.confidence).filter((v) => !CONFIDENCE.some((c) => c.key === v)));
  return [...CONFIDENCE, ...[...other].sort().map((v) => ({ key: v, label: v }))];
}
/** What became of a note, as the Status filter offers it. */
export const STATUSES = [
  { key: 'active', label: 'In force' },
  { key: 'superseded', label: 'Superseded' },
  { key: 'expired', label: 'Expired' },
];
/** The notes no longer in force: shown with the others, fainter, each on its own shelf of the map. */
const RETIRED = STATUSES.slice(1);
/** Whether the note is no longer in force: the one rule for the rows, the marks, the related notes and the filter.
 * A status not known here is in force.
 * @param {{ status?: string }} n
 */
export const retired = (n) => RETIRED.some((s) => s.key === n.status);
/** The key of STATUSES a note stands under.
 * @param {{ status?: string }} n
 */
export const statusOf = (n) => (retired(n) ? n.status : STATUSES[0].key);
/** The notes as the map is given them, each under its key of STATUSES, so that all it draws follows the same rule.
 * @param {MemNote[]} notes
 */
export const underStatus = (notes) => notes.map((n) => ({ ...n, status: statusOf(n) }));

/** The project's name as people read it. */
export const PROJECT = 'Argus';
// The project was renamed: a namespace keeps its old name, people read the new.
const readName = (name) => (name === 'agent-monitor' ? PROJECT : name);
/** What the reader calls each kind of related note. */
export const RELATED_WORDS = { replaced_by: 'Replaced by', replaces: 'Replaces', same_topic: 'Same topic' };
/**
 * The notes related to one note, from what the notes really have: the same scope, and the
 * supersedes chain (the notes it replaces, the notes that replace it). Never a count made up.
 * @param {string} id
 * @param {MemNote[]} notes
 * @param {MemEdge[]} edges
 */
export function relatedOf(id, notes, edges) {
  const me = notes.find((n) => n.id === id);
  if (!me) return [];
  const out = [];
  const seen = new Set([id]);
  const walk = (dir, type) => {
    let frontier = [id];
    while (frontier.length) {
      const next = [];
      for (const cur of frontier) {
        for (const e of edges) {
          if (e.type !== 'supersedes') continue;
          const other = dir === 'older' ? (e.from === cur ? e.to : null) : e.to === cur ? e.from : null;
          if (other && !seen.has(other)) {
            seen.add(other);
            out.push({ id: other, type });
            next.push(other);
          }
        }
      }
      frontier = next;
    }
  };
  walk('newer', 'replaced_by');
  walk('older', 'replaces');
  for (const n of notes)
    if (!seen.has(n.id) && n.namespace === me.namespace) {
      seen.add(n.id);
      out.push({ id: n.id, type: 'same_topic' });
    }
  return out;
}

/** The groups of namespaces the filters show. */
export const GROUPS = {
  common: { label: 'Common' },
  topics: { label: 'Topics' },
  agents: { label: 'Agents' },
  tasks: { label: 'Tasks' },
};
/** The groups in the order they are listed. */
export const GROUP_ORDER = ['common', 'topics', 'agents', 'tasks'];
/** The group of a namespace.
 * @param {string} [ns]
 */
export const groupOf = (ns) => String(ns || '').split('/')[0] || 'common';
/** A namespace without its group.
 * @param {string} [ns]
 */
export const shortNs = (ns) =>
  readName(
    String(ns || '')
      .split('/')
      .slice(1)
      .join('/') || String(ns || ''),
  );

/**
 * The map's shelves in depth: the values of confidence, then one for each way a note is no longer
 * in force. (Along the bottom the map has the kind of note, as height the date.)
 * @param {MemNote[]} notes
 */
export const shelvesOf = (notes) => [...confidenceValues(notes), ...RETIRED];
/**
 * The note's column; an unknown kind stands with the lessons.
 * @param {{ kind?: string }} n
 */
export const columnOf = (n) => {
  const i = KINDS.findIndex((k) => k.key === n.kind);
  return i < 0 ? 1 : i;
};
/**
 * A note that is no longer current stands on the shelf that says so; else on the one of its confidence.
 * @param {{ status?: string, confidence?: string }} n
 * @param {{ key: string }[]} shelves
 */
export const rowOf = (n, shelves) =>
  retired(n) ? shelves.findLastIndex((s) => s.key === n.status) : shelves.findIndex((s) => s.key === n.confidence);

// The outlines of the author marks, centred on 0,0 for a radius of 1. No point lies further than
// 1.43 from the centre: the map keeps that room between marks. `pts` null is the circle.
const ring = (n, r, from = -Math.PI / 2) =>
  Array.from({ length: n }, (_, i) => [Math.cos(from + (i * 2 * Math.PI) / n) * r, Math.sin(from + (i * 2 * Math.PI) / n) * r]);
const PLUS = [
  [-0.42, -1.25],
  [0.42, -1.25],
  [0.42, -0.42],
  [1.25, -0.42],
  [1.25, 0.42],
  [0.42, 0.42],
  [0.42, 1.25],
  [-0.42, 1.25],
  [-0.42, 0.42],
  [-1.25, 0.42],
  [-1.25, -0.42],
  [-0.42, -0.42],
];
const shape = (name, pts) => ({
  name,
  pts,
  d: pts ? 'M' + pts.map(([x, y]) => +x.toFixed(3) + ',' + +y.toFixed(3)).join('L') + 'Z' : 'M-1,0a1,1 0 1,0 2,0a1,1 0 1,0 -2,0Z',
});
/** The outlines of the author marks. */
export const AUTHOR_SHAPES = [
  shape('circle', null),
  shape('diamond', ring(4, 1.3)),
  shape('triangle', [
    [0, -1.3],
    [1.15, 0.82],
    [-1.15, 0.82],
  ]),
  shape('square', ring(4, 1.3, (-Math.PI * 3) / 4)),
  shape('pentagon', [
    [0, -1.35],
    [1.1, -0.35],
    [1.1, 0.9],
    [-1.1, 0.9],
    [-1.1, -0.35],
  ]), // pointed like a roof: not a circle
  shape(
    'star',
    ring(10, 1).map(([x, y], i) => (i % 2 ? [x * 0.7, y * 0.7] : [x * 1.4, y * 1.4])),
  ), // arms thick enough for 10 px
  shape('down-triangle', [
    [0, 1.3],
    [-1.15, -0.82],
    [1.15, -0.82],
  ]),
  shape('plus', PLUS),
  shape('hourglass', [
    [-0.95, -1.05],
    [0.95, -1.05],
    [0.32, 0],
    [0.95, 1.05],
    [-0.95, 1.05],
    [-0.32, 0],
  ]),
  shape(
    'cross',
    PLUS.map(([x, y]) => [(x - y) * Math.SQRT1_2, (x + y) * Math.SQRT1_2]),
  ),
];
/** The colours of the author marks, by token name. */
export const AUTHOR_TONES = ['accent', 'warn', 'violet', 'ok', 'text-2', 'cyan', 'bad', 'muted'];
const AUTHOR_SHAPE_BY_NAME = new Map(AUTHOR_SHAPES.map((sh) => [sh.name, sh]));
const AUTHOR_MARK_TONES = new Set([...AUTHOR_TONES, 'pink']);

// An author keeps one shape and colour for good: the page's settings hold the authors in the order
// they were given a pair, a newcomer takes the next free one (several at once in the order of their
// first note) and nobody else's changes, also after a reload.
const AUTHORS_KEY = 'v3.memory.authors';
const authors = new Map();
const aliasMap = new Map();
const markMap = new Map();
const pinnedPairs = new Set();
const resolvedStyles = new Map();
let stylesDirty = true;
const pairKey = (st) => st.shape.name + '\0' + st.tone;
function slotStyle(i) {
  const n = AUTHOR_SHAPES.length;
  // ten shapes over eight colours give forty pairs; the next forty shift the colour by one
  // the sixth author alone is pink: its cyan was too near the blue, and every later author keeps the colour it had
  return { shape: AUTHOR_SHAPES[i % n], tone: i === 5 ? 'pink' : AUTHOR_TONES[(i + Math.floor(i / 40)) % AUTHOR_TONES.length] };
}
function setAliases(aliases) {
  if (aliases === undefined) return;
  aliasMap.clear();
  stylesDirty = true;
  if (!isRecord(aliases)) return;
  for (const [k, v] of Object.entries(aliases)) {
    if (typeof k !== 'string' || typeof v !== 'string') continue;
    const from = k.trim();
    const to = v.trim();
    if (from && to && from !== to) aliasMap.set(from, to);
  }
}
function parseMark(v) {
  if (!isRecord(v)) return null;
  const shape = typeof v.shape === 'string' ? AUTHOR_SHAPE_BY_NAME.get(v.shape.trim()) : undefined;
  const tone = typeof v.tone === 'string' ? v.tone.trim() : '';
  return shape && AUTHOR_MARK_TONES.has(tone) ? { shape, tone } : null;
}
function applyMark(k, v, directOnly) {
  const rawKey = typeof k === 'string' ? k.trim() : '';
  if (!rawKey) return;
  const c = canon(rawKey);
  if ((c === rawKey) !== directOnly || markMap.has(c)) return;
  const st = parseMark(v);
  if (!st) return;
  markMap.set(c, st);
  pinnedPairs.add(pairKey(st));
}
function setMarks(marks) {
  if (marks === undefined) return;
  markMap.clear();
  pinnedPairs.clear();
  stylesDirty = true;
  if (!isRecord(marks)) return;
  const entries = Object.entries(marks);
  // Direct canonical keys win over aliased legacy keys if both are present.
  for (const directOnly of [true, false]) for (const [k, v] of entries) applyMark(k, v, directOnly);
}
function freeSlotStyle(idx, used) {
  for (let off = 0; off < 360; off++) {
    const candidate = slotStyle(idx + off);
    const key = pairKey(candidate);
    if (!used.has(key)) {
      used.add(key);
      return candidate;
    }
  }
  return slotStyle(idx);
}
function resolveStyles() {
  resolvedStyles.clear();
  stylesDirty = false;
  if (!pinnedPairs.size) return;
  const used = new Set(pinnedPairs);
  for (const [owner, idx] of authors) {
    resolvedStyles.set(owner, markMap.get(owner) || freeSlotStyle(idx, used));
  }
}
function canon(owner) {
  let cur = owner;
  const seen = new Set();
  while (typeof cur === 'string' && aliasMap.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    cur = aliasMap.get(cur);
  }
  return cur;
}
function sameList(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
function remember(newcomers) {
  const raw = prefs.get(AUTHORS_KEY, []); // read each time: another tab may have added some
  const kept = Array.isArray(raw) ? raw : [];
  const next = [];
  const seen = new Set();
  const put = (o) => {
    if (typeof o !== 'string') return;
    const c = canon(o);
    if (!seen.has(c)) {
      seen.add(c);
      next.push(c);
    }
  };
  for (const o of kept) put(o);
  for (const o of authors.keys()) put(o);
  for (const o of newcomers) put(o);
  authors.clear();
  for (const o of next) authors.set(o, authors.size);
  stylesDirty = true;
  if (newcomers.length || !sameList(kept, next)) prefs.set(AUTHORS_KEY, next);
}
/**
 * Gives every author of these notes their shape and colour. When aliases is given,
 * legacy names map to their canonical names and kept authors are migrated in place.
 * When marks is given, listed authors are pinned to that exact shape and colour tone.
 * @param {{ owner: string, date?: string }[]} notes
 * @param {Record<string, string>} [aliases]
 * @param {Record<string, { shape: string, tone: string }>} [marks]
 */
export function registerAuthors(notes, aliases, marks) {
  setAliases(aliases);
  setMarks(marks);
  remember([]);
  const first = new Map();
  for (const n of notes) {
    const owner = canon(n.owner);
    if (authors.has(owner)) continue;
    const d = String(n.date || '');
    if (!first.has(owner) || d < first.get(owner)) first.set(owner, d);
  }
  if (first.size) remember([...first].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[0] < b[0] ? -1 : 1)).map(([owner]) => owner));
}
/**
 * The shape and colour of an author.
 * @param {string} owner
 */
export function authorStyle(owner) {
  const c = canon(owner);
  if (!authors.has(c)) remember([c]);
  if (pinnedPairs.size) {
    if (stylesDirty) resolveStyles();
    const st = resolvedStyles.get(c);
    if (st) return st;
  }
  return slotStyle(authors.get(c));
}
/**
 * An author's mark for chips, lists and the table; in outline for a note that is no longer current.
 * @param {string} owner
 */
export function authorMark(owner, size = 12, hollow = false) {
  const st = authorStyle(owner);
  const s = svgEl('svg', {
    viewBox: '-1.6 -1.6 3.2 3.2',
    width: size,
    height: size,
    class: 'mem-mark t-' + st.tone + (hollow ? ' is-hollow' : ''),
    'data-shape': st.shape.name,
    'data-author': owner,
    'aria-hidden': 'true',
    focusable: 'false',
  });
  s.append(svgEl('path', { d: st.shape.d }));
  return s;
}

export { dateWords };
/**
 * The day of a date written "2026-12-25…", counted from 1970; NaN for what is no day.
 * @param {string} [d]
 */
export function dayNumber(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || '');
  if (!m) return NaN;
  // setUTCFullYear keeps a year under 100 as written; a day no calendar has (31 February) cannot be read
  const t = new Date(new Date(0).setUTCFullYear(+m[1], +m[2] - 1, +m[3]));
  return t.toISOString().slice(0, 10) === m[0] ? t.getTime() / 86400000 : NaN;
}
/** The day number of today on this computer's calendar (note dates are calendar days, not instants). */
export function todayNumber(nowMs = Date.now()) {
  return Math.floor((nowMs - new Date(nowMs).getTimezoneOffset() * 60000) / 86400000);
}
/**
 * How long ago a date was, in words; empty for what is no date.
 * @param {string} d
 */
export function agoWords(d, nowMs = Date.now()) {
  const n = todayNumber(nowMs) - dayNumber(d);
  if (!Number.isFinite(n)) return '';
  if (n <= 0) return 'today';
  if (n === 1) return 'yesterday';
  if (n < 14) return n + ' days ago';
  if (n < 60) return Math.round(n / 7) + ' weeks ago';
  return Math.round(n / 30) + ' months ago';
}
/**
 * A count with its word.
 * @param {number} n
 * @param {string} one
 * @param {string} [many]
 */
export function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many || one + 's');
}

/** The order of the newest notes: by date, among one day's by id. */
export const newestFirst = (/** @type {MemNote} */ a, /** @type {MemNote} */ b) =>
  a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? -1 : 1;

/** A task id in a note's text. */
export const TASK_RE = /\bT-[0-9]+\b/g;

/**
 * The monitor's answer to one request, waited for 20 s.
 * @param {string} url
 * @param {AbortSignal} [signal]
 */
async function answerTo(url, signal) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  if (signal) signal.addEventListener('abort', () => ctl.abort(), { once: true });
  try {
    return await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store', signal: ctl.signal });
  } catch {
    if (signal && signal.aborted) throw Object.assign(new Error('cancelled'), { cancelled: true });
    throw Object.assign(new Error('The monitor does not answer.'), { status: 0, lost: true });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What a refusing answer is thrown as.
 * @param {number} status
 * @param {any} body
 */
function refusal(status, body) {
  // A gateway's status without the monitor's own words: the monitor was not reached.
  const lost = status >= 502 && status <= 504 && !(body && body.error);
  return Object.assign(new Error((body && body.error) || 'The monitor answered ' + status + '.'), { status, body, lost });
}

/**
 * One read of the monitor's API; throws an Error whose message is for the owner.
 * `lost` is set when nothing of the monitor's answered.
 * @param {string} url
 * @param {AbortSignal} [signal]
 */
export async function getJSON(url, signal) {
  const resp = await answerTo(url, signal);
  let body = /** @type {any} */ (null);
  try {
    body = await resp.json();
  } catch {
    /* not JSON */
  }
  if (!resp.ok) throw refusal(resp.status, body);
  if (!isRecord(body)) throw Object.assign(new Error("The monitor's answer is not readable."), { status: resp.status });
  return body;
}

/** The three reads of the Memory page. */
export const api = {
  /** Every note without its body. */
  graph: (/** @type {AbortSignal | undefined} */ signal = undefined) => getJSON('api/v3/memory/graph', signal),
  /** One whole note. */
  note: (/** @type {string} */ id, /** @type {AbortSignal | undefined} */ signal = undefined) =>
    getJSON('api/v3/memory/note/' + encodeURIComponent(id), signal),
  /** The notes a search finds. */
  search: (/** @type {string} */ q, /** @type {boolean} */ semantic, /** @type {AbortSignal | undefined} */ signal = undefined) =>
    getJSON('api/v3/memory/search?q=' + encodeURIComponent(q) + (semantic ? '&semantic=1' : ''), signal),
};
