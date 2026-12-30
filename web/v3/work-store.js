// The one place that reads the agent system's state (GET /api/work) for the
// pages. One request serves every page and the numbered dot on the rail. The server sends the feed (or names it) on the stream when it changes;
// the page polls only as the fallback (see follow() in app/store.js) and reads
// again at once when it comes back to the foreground or after an answer.
//
// Nothing here makes a number up: before the first reading `data` is null,
// and `workState()` says why a tab has nothing to show.

import { fetchJSON, follow, freshOf, readResult, store, SLOW_MS } from '../app/store.js';
import { now, shortDuration } from '../app/util.js';
import { shaped, rowsOf, WORK } from './shapes.js';
import { feedRead, asOf } from './answers.js';

export const workStore = {
  data: /** @type {WorkFeed | null} */ (null), // the last /api/work answer (the snapshot plus source, fresh_s, error, ...)
  fetchError: '', // set while the monitor itself cannot be reached ("" after a good request)
  at: 0, // page clock (ms) when `data` arrived
  loaded: false, // a request has finished (well or badly)
  asked: 0, // how many requests were sent
};

const listeners = new Set();
let started = false;
let adopted = 0; // feeds taken from the stream
let drawn = '';
let drawnAt = 0;
let frame = 0;
const CLOCKS = /"(generated_at|now|\w*(age|fresh)_s)":("[^"]*"|[0-9.]+|null),?/g;

const MIN_MS = 2000;
const MAX_MS = 30000;
const OFF_MS = 60000;

function emit() {
  for (const fn of [...listeners]) {
    try {
      fn(workStore);
    } catch (err) {
      console.error(err);
    }
  }
}

/**
 * Calls fn(workStore) now (when something was read already) and after every
 * reading.
 * @param {(store: typeof workStore) => void} fn
 * @returns {() => void} stops it
 */
export function onWork(fn) {
  listeners.add(fn);
  start();
  if (workStore.loaded) {
    try {
      fn(workStore);
    } catch (err) {
      console.error(err);
    }
  }
  return () => listeners.delete(fn);
}

function start() {
  if (started) return;
  started = true;
  window.addEventListener('pageshow', () => loop.now());
  loop.watch();
  loop.now();
}

// How often the feed is written, in seconds.
const intervalS = (d) => (d && Number(d.interval_s) > 0 ? Number(d.interval_s) : 5);

function delay() {
  const d = workStore.data;
  if (d && d.source === 'off') return OFF_MS;
  return Math.min(MAX_MS, Math.max(MIN_MS, intervalS(d) * 1000));
}

// Tells the listeners, at most once per frame, and only when the feed says
// something else (or long enough ago that the ages drawn from it have moved).
function publish() {
  const next = JSON.stringify([workStore.data, workStore.fetchError])
    .replace(CLOCKS, '')
    .replace(/"(rev|epoch|server_time)":("[^"]*"|[0-9]+),?/g, '');
  if (next === drawn && now() - drawnAt < 30000) return;
  drawn = next;
  const tell = () => {
    frame = 0;
    drawnAt = now();
    emit();
  };
  if (document.hidden) tell();
  else if (!frame) frame = requestAnimationFrame(tell);
}

function adopt(body) {
  shaped(body, WORK);
  workStore.data = body;
  workStore.fetchError = '';
  workStore.at = now();
  workStore.loaded = true;
  if (hasSnapshot(body))
    feedRead(
      rowsOf(body.needs_owner, (words) => ({ question: words })),
      asOf(workStore.at, body),
    );
}

function load() {
  workStore.asked++;
  const before = adopted;
  // A feed that came on the stream meanwhile is newer than this answer.
  return fetchJSON('/api/work')
    .then((body) => {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('unexpected answer');
      if (before === adopted) adopt(body);
    })
    .catch((err) => {
      if (before === adopted) workStore.fetchError = String((err && err.message) || err || 'no answer');
    })
    .then(() => {
      workStore.loaded = true;
      readResult('agents/work', workStore.fetchError);
      publish();
    });
}

// A pushed event is the whole feed, or a bare stamp: then the feed is read.
function take(body) {
  if (!body || !body.source) return false;
  adopted++;
  adopt(body);
  readResult('agents/work', '');
  publish();
  return true;
}

const loop = follow('work', load, delay, { take, eager: true });

/** Reads /api/work anew (one request at a time) and returns the store. */
export function refresh() {
  return loop.reread().then(() => workStore);
}

/**
 * Whether the answer command takes the owner's words (the feed's
 * answer_words). False means no words box and no answer in words alone: the
 * words would be dropped. A feed that does not say (or none yet) counts as yes.
 * @param {WorkFeed | null} [d]
 */
export function answerTakesWords(d = workStore.data) {
  return !(d && d.answer_words === false);
}

/**
 * Whether the last answer holds a snapshot of the agent system to show.
 * @returns {d is WorkFeed & { schema: 1 }}
 */
export function hasSnapshot(d = workStore.data) {
  return !!d && d.schema === 1;
}

// The age the server's last check of the feed gives (the freshness table's
// "work" entry, checkedAt, which comes with every heartbeat and state); NaN
// when it does not say, or the snapshot's own age is older (a state file
// nobody updates).
function checkedAgeMs(d, made, since) {
  const read = freshOf('work');
  if (!read || isNaN(read.checkedAge) || !store.connected) return NaN;
  const own = made + (d.source === 'file' ? since : 0);
  return own <= Math.max(30, intervalS(d) * 4) * 1000 ? Math.max(0, read.checkedAge) : NaN;
}

// How old the data is, in ms: the time since the server's last good reading of
// the feed, or (when it does not say) the time since this page's last one.
function dataAgeMs() {
  const d = workStore.data;
  if (!hasSnapshot(d)) return NaN;
  const since = now() - workStore.at;
  const made = typeof d.generated_age_s === 'number' ? d.generated_age_s * 1000 : 0;
  const checked = checkedAgeMs(d, made, since);
  if (!isNaN(checked)) return checked;
  // While the server pushes, a feed that has not changed is still the current one.
  const fresh = typeof d.fresh_s === 'number' ? d.fresh_s * 1000 - (loop.pushing() ? since : 0) : 0;
  return Math.max(fresh, made) + since;
}

const noSnapshot = (kind, message) => ({ kind, data: null, ageMs: NaN, message });

// The state of a tab that has a snapshot to show.
function snapshotState(d) {
  const age = dataAgeMs();
  if (d.error) return { kind: 'error', data: d, ageMs: age, message: d.error };
  const late = age > Math.max(30, intervalS(d) * 4) * 1000 + (loop.pushing() ? SLOW_MS : 0);
  return { kind: late ? 'stale' : 'ok', data: d, ageMs: age, message: '' };
}

// What a tab can show. kind:
//   loading      the first request has not finished
//   unreachable  the monitor does not answer (data, if any, is the last known)
//   off          the monitor has no agent system configured
//   waiting      configured, but no good reading yet (error says why)
//   error        a reading failed: the snapshot is the last good one
//   stale        no error, but the data is old
//   ok           fresh (demo: data.source is "demo")
// `data` is the snapshot to show or null, never a made-up one.
/** What a tab can show of the work feed, as said above. */
export function workState() {
  const d = workStore.data;
  if (!workStore.loaded) return noSnapshot('loading', '');
  if (workStore.fetchError) {
    return { kind: 'unreachable', data: hasSnapshot(d) ? d : null, ageMs: dataAgeMs(), message: workStore.fetchError };
  }
  if (d && d.source === 'off') return noSnapshot('off', d.error || '');
  if (!hasSnapshot(d)) return noSnapshot('waiting', (d && d.error) || '');
  return snapshotState(d);
}

/**
 * The work feed's source in plain words, for the top bar: whether the work
 * the pages show is live, demo or absent, so nobody takes live work
 * for demo data or the reverse.
 * @param {ReturnType<typeof workState>} [st]
 * @returns {{ kind: string, text: string, title: string } | null} kind is the
 *   state of workState(), with "demo" for a fresh demo feed and "live" for a
 *   fresh real one; null before the first reading
 */
export function workChip(st = workState()) {
  const age = () => shortDuration(st.ageMs) + ' ago';
  switch (st.kind) {
    case 'loading':
      return null;
    case 'off':
      return { kind: 'off', text: 'Work: not connected', title: 'Not connected' };
    case 'waiting':
      return { kind: 'waiting', text: 'Work: no reading yet', title: '' };
    case 'unreachable':
      return { kind: 'unreachable', text: 'Work: monitor not answering', title: '' };
    case 'error':
      return { kind: 'error', text: 'Work: failing \u00b7 data ' + age(), title: '' };
    case 'stale':
      return { kind: 'stale', text: 'Work: stale \u00b7 data ' + age(), title: '' };
    default:
      if (st.data && st.data.source === 'demo') return { kind: 'demo', text: 'Work: demo', title: 'Demo data' };
      return { kind: 'live', text: 'Work: live \u00b7 ' + age(), title: '' };
  }
}
