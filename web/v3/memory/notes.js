// Memory: what the page is given from outside (the monitor's answers, the address and the stored
// settings) made into what it holds. Nothing here draws.

import { excerptWords, isRecord, prefs } from '../../app/util.js';
import { kindOf, STATUSES } from './common.js';
import { linksMode } from './links.js';

// The most notes the server answers a search with (SearchLimit): a full answer may have left some out.
const SEARCH_LIMIT = 60;

/** @typedef {{ id: string, score?: number | string, excerpt?: string }} Found  what a search answers for one note */

const SEARCH_WORDS = { fts: 'Full-text', semantic: 'By meaning', 'fts-fallback': 'Full-text (the meaning search is not available)' };

/**
 * A search's mode in words; one the page does not know is said as the server names it.
 * @param {string} mode
 */
export const modeWords = (mode) => (Object.hasOwn(SEARCH_WORDS, mode) ? SEARCH_WORDS[mode] : mode);

/**
 * What the settings kept from another time say; anything else reads as the page's own choice.
 * @returns {{ view: 'map' | 'table', semantic: boolean, left: boolean, right: boolean, status: string[],
 *   links: ReturnType<typeof linksMode> }}
 */
export function storedSettings() {
  return {
    view: prefs.get('v3.memory.view', 'map') === 'table' ? 'table' : 'map',
    semantic: prefs.get('v3.memory.semantic', false) === true,
    left: prefs.get('v3.memory.left', true) !== false,
    right: prefs.get('v3.memory.right', true) !== false,
    status: statusesIn(prefs.get('v3.memory.status', [])),
    links: linksMode(prefs.get('v3.memory.links')),
  };
}

// A field as text; what is neither a text nor a number says nothing.
const text = (v, fallback = '') => String((typeof v === 'string' || typeof v === 'number') && v ? v : fallback);

// One note, every field of the type the page expects.
function noteFrom(n) {
  return {
    id: n.id,
    title: text(n.title, n.id),
    kind: kindOf(text(n.kind))?.key || 'lesson',
    namespace: text(n.namespace, text(n.scope, 'common/policy')),
    scope: text(n.scope, text(n.namespace)),
    owner: text(n.owner, 'unknown'),
    date: text(n.date),
    confidence: text(n.confidence, 'unknown'),
    status: text(n.status, 'active'),
    excerpt: excerptWords(text(n.excerpt)),
    task: text(n.task),
    topic: text(n.topic),
    stamp: text(n.stamp),
  };
}

/**
 * The whole note the monitor answers with, its fields made like those of the graph's; a kind the page does not know keeps
 * its name. Throws for an answer that is not the note asked for or has no body.
 * @param {any} n
 * @param {string} id
 * @returns {MemNoteFull}
 */
export function wholeNote(n, id) {
  if (n?.id !== id || typeof n.body !== 'string') throw Object.assign(new Error("The monitor's answer is not readable."), { status: 200 });
  return {
    ...noteFrom(n),
    kind: text(n.kind, 'unknown'),
    body: n.body,
    quote: text(n.quote),
    source: text(n.source),
    saved_at: text(n.saved_at),
    superseded_by: text(n.superseded_by),
    review_date: text(n.review_date),
    expires: text(n.expires),
  };
}

// Each note's links, both ways round.
function linksOf(edges) {
  const adj = new Map();
  for (const e of edges) {
    for (const [a, b] of [
      [e.from, e.to],
      [e.to, e.from],
    ]) {
      if (!adj.has(a)) adj.set(a, []);
      adj.get(a).push({ to: b, type: e.type, dir: a === e.from ? 'out' : 'in' });
    }
  }
  return adj;
}

/** @param {unknown} raw */
function aliasesOf(raw) {
  /** @type {Record<string, string>} */
  const aliases = {};
  if (!isRecord(raw)) return aliases;
  for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (raw))) {
    if (typeof k === 'string' && typeof v === 'string' && k.trim() && v.trim()) aliases[k] = v;
  }
  return aliases;
}

/** @param {unknown} raw */
function marksOf(raw) {
  /** @type {Record<string, { shape: string, tone: string }>} */
  const marks = {};
  if (!isRecord(raw)) return marks;
  for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (raw))) {
    if (!k.trim() || !isRecord(v)) continue;
    const rec = /** @type {Record<string, unknown>} */ (v);
    const shape = typeof rec.shape === 'string' ? rec.shape.trim() : '';
    const tone = typeof rec.tone === 'string' ? rec.tone.trim() : '';
    if (shape && tone) marks[k] = { shape, tone };
  }
  return marks;
}

/**
 * The graph the monitor answers with: notes without an id and links to none are left out.
 * @param {{ nodes?: unknown, edges?: unknown, aliases?: unknown, marks?: unknown }} g
 */
export function ingest(g) {
  const nodes = (Array.isArray(g.nodes) ? g.nodes : []).filter((n) => n && typeof n.id === 'string').map(noteFrom);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = (Array.isArray(g.edges) ? g.edges : []).filter((e) => e && byId.has(e.from) && byId.has(e.to) && e.from !== e.to);
  return { nodes, byId, edges, adj: linksOf(edges), aliases: aliasesOf(g.aliases), marks: marksOf(g.marks) };
}

/**
 * Says the same as long as a reading shows nothing new.
 * @param {ReturnType<typeof ingest>} d
 */
export function signatureOf(d) {
  const aliases = Object.entries(d.aliases || {})
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => k + '\u0001' + v)
    .join('|');
  const marks = Object.entries(d.marks || {})
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => k + '\u0001' + v.shape + '\u0001' + v.tone)
    .join('|');
  return (
    d.nodes
      .map((n) => [n.id, n.status, n.title, n.kind, n.namespace, n.date, n.confidence, n.owner, n.excerpt, n.stamp].join('\u0001'))
      .join('|') +
    '#' +
    d.edges.length +
    '#' +
    aliases +
    '#' +
    marks
  );
}

/**
 * The ids of the supersede chain a note stands in, the oldest first.
 * @param {string} id
 * @param {Map<string, { to: string, type: string, dir: string }[]>} adj
 */
export function chainIds(id, adj) {
  const walk = (dir) => {
    const out = [];
    const seen = new Set([id]);
    let cur = id;
    for (;;) {
      const next = (adj.get(cur) || []).find((l) => l.type === 'supersedes' && l.dir === dir && !seen.has(l.to));
      if (!next) return out;
      seen.add(next.to);
      out.push(next.to);
      cur = next.to;
    }
  };
  return [...walk('out').reverse(), id, ...walk('in')];
}

// The part of the address that names the ticked statuses. "show=" is what an older page wrote for the
// statuses it added to the view: it is still read as no note, and ticks nothing.
const STATUS_PART = /^(status|show)=/;

/**
 * The statuses among `keys`, in the order of the filter; what is none is left out.
 * @param {unknown} keys
 */
const statusesIn = (keys) => STATUSES.map((s) => s.key).filter((k) => Array.isArray(keys) && keys.includes(k));

/**
 * The address of the page with a note open and the ticked statuses at its end.
 * @param {string | null | undefined} id
 * @param {Set<string>} ticked
 */
export function addressOf(id, ticked) {
  const only = statusesIn([...ticked]);
  return '#/memory' + (id ? '/' + id : '') + (only.length ? '/status=' + only.join(',') : '');
}

/**
 * What the address's parts name: a note and the part with the statuses.
 * @param {string} [sub]
 */
export function addressParts(sub) {
  const parts = (sub || '').split('/');
  return { id: STATUS_PART.test(parts[0]) ? '' : parts[0], shows: parts.find((p) => STATUS_PART.test(p)) };
}

/**
 * The statuses a part of the address ticks.
 * @param {string} part
 */
export const ticksOf = (part) => (part.startsWith('status=') ? statusesIn(part.slice('status='.length).split(',')) : []);

/**
 * What a search answered, as far as the page knows the notes.
 * @param {{ results?: unknown, mode?: unknown }} answer
 * @param {Map<string, unknown>} byId
 */
export function foundIn(answer, byId) {
  const all = /** @type {any[]} */ (Array.isArray(answer.results) ? answer.results : []);
  return {
    full: all.length >= SEARCH_LIMIT,
    found: /** @type {Found[]} */ (all.filter((x) => x && byId.has(x.id))),
    mode: String(answer.mode || 'fts'),
  };
}

/**
 * What a search found, as the page shows it: the list, the ids it marks and their scores.
 * @param {Found[]} found
 * @param {Map<string, MemNote>} byId
 */
export function matchesIn(found, byId) {
  const results = found.filter((r) => byId.has(r.id));
  return {
    results,
    ids: new Set(results.map((r) => r.id)),
    scores: new Map(results.map((r) => [r.id, Number(r.score) || 0])),
  };
}
