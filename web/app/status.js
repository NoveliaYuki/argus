// What the page could not read, for the one status and the Refresh button.
// Every source has one entry, under its key, which its next good reading
// clears, whoever asked for it. A key starts with the id of the section that
// shows what was read ('all' for every section).

import { mark, marked } from './util.js';

/** @type {Map<string, string>} */
const failures = new Map();
const open = new Map(); // key -> the draft, document or note open under it
const readAt = new Map(); // key -> when it was last read well (a mark)
const since = new Map(); // key -> while it cannot be read: when what is kept of it was read
const live = new Set(); // keys of the lists a stream is bringing now
let changed = () => {};

/** Sets the one listener told when the failures change. */
export function onReadChange(/** @type {() => void} */ fn) {
  changed = fn;
}

/**
 * When what is kept of a source was read, while it cannot be read. (Never read:
 * its age counts from the first failure.) A list a stream is bringing has no
 * age: it is current.
 */
function dateUnread(/** @type {string} */ key, /** @type {string} */ reason) {
  if (!reason) since.delete(key);
  else if (!live.has(key) && !since.has(key)) since.set(key, readAt.get(key) ?? mark());
}

/**
 * A reading of one source: '' when it was good. A reading of something open
 * names it, and counts only while that is still open.
 *
 * @param {string} key
 * @param {unknown} [reason]
 * @param {string} [id]
 */
export function readResult(key, reason, id) {
  if (id !== undefined && open.get(key) !== id) return;
  const next = reason ? String(reason) : '';
  if (!next) readAt.set(key, mark());
  if ((failures.get(key) || '') === next) return;
  if (next) failures.set(key, next);
  else failures.delete(key);
  dateUnread(key, next);
  changed();
}

const shownIn = (/** @type {string} */ key, /** @type {string} */ section) => [section, 'all'].includes(key.split('/')[0]);

/** When the oldest of what a section shows but cannot read now was read, or 0. */
export function unreadSince(/** @type {string} */ section) {
  const times = [...since].filter(([key]) => shownIn(key, section)).map(([, at]) => marked(at));
  return times.length ? Math.min(...times) : 0;
}

/**
 * Notes that a stream is bringing a list, or has stopped. While it brings it,
 * what is kept is current whatever else fails, a Refresh too; up to the stop
 * the list was current.
 *
 * @param {string} key
 * @param {boolean} up
 */
export function streamed(key, up) {
  if (up) live.add(key);
  else if (!live.delete(key)) return;
  readResult(key, '');
}

/**
 * What is open under a key now ('' when nothing). The entry of what was open
 * before goes with it.
 *
 * @param {string} key
 * @param {string} id
 */
export function openThing(key, id) {
  if ((open.get(key) || '') === id) return;
  open.set(key, id);
  readResult(key, '');
  readAt.delete(key); // nothing of what is opened has been read yet
}

/** Why the reads a section shows failed, those for every section among them. */
export function readFailures(/** @type {string} */ section) {
  return [...failures].filter(([key]) => shownIn(key, section)).map(([, reason]) => reason);
}

// Refresh, one round at a time. ask() asks the server and resolves to what it
// says of its sources ([{ key, reason }]); then every [key, fn] of `sources`
// is read. A round that takes longer than `limit` ends for good: what has not
// answered is said to be unread until it is read. end() is called once.
/** @type {Map<string, { reason: string, own?: boolean }>} */
const mine = new Map(); // key -> { reason a round wrote there, own: the page's read failed }
let busy = false;

/** Whether a round of Refresh is under way: it reads the page's sources itself. */
export const roundUnderWay = () => busy;
let newest = 0;

/** @typedef {{ key: string, reason: string }} Said */

// What one round writes into the list of failures. A later round has its own
// answers: an older one no longer writes.
function roundWriter(/** @type {number} */ round) {
  const say = (/** @type {string} */ key, /** @type {string} */ reason, /** @type {boolean | undefined} */ own = undefined) => {
    if (round !== newest) return;
    // A failure that stands and is not the server's word is the page's own.
    const was = mine.get(key);
    const stands = failures.get(key);
    if (stands !== undefined && !(was && !was.own && was.reason === stands)) own = true;
    mine.set(key, { reason, own });
    readResult(key, reason);
  };
  // A good answer takes back only what a round itself had written, and the
  // server's never what the page's own read could not read.
  const good = (/** @type {string} */ key, /** @type {boolean | undefined} */ server = undefined) => {
    const w = mine.get(key);
    if (round === newest && w && failures.get(key) === w.reason && !(server && w.own)) readResult(key, '');
  };
  return { say, good };
}

/**
 * Starts a round, unless one is under way.
 * @param {{ ask: () => Promise<Said[]>, sources: [string, () => unknown][], end: () => void, limit?: number }} round
 */
export function refreshRound({ ask, sources, end, limit = 15000 }) {
  if (busy) return false;
  busy = true;
  const { say, good } = roundWriter(++newest);
  const late = 'not read after ' + limit / 1000 + ' s';
  /** @type {Set<string>} */
  const unread = new Set();
  let server = /** @type {Said[] | null} */ (null);
  let over = false;
  // The server's word comes after the page's own readings, which may have
  // read what the server still keeps from before.
  const tell = () => {
    for (const s of server || []) {
      if (s.reason) say(s.key, s.reason);
      else if (!unread.has(s.key)) good(s.key, true);
    }
  };
  const finish = () => {
    if (over) return;
    over = true;
    busy = false;
    clearTimeout(timer);
    tell();
    end();
  };
  const timer = setTimeout(() => {
    if (!server) say('all/server', 'Refresh ' + late);
    for (const key of unread) say(key, key.replace('/', ' ') + ' ' + late, true);
    finish();
  }, limit);
  (async () => {
    try {
      server = await ask();
    } catch (err) {
      server = [{ key: 'all/server', reason: 'Refresh: ' + ((err && err.message) || 'no answer') }];
    }
    if (over) good('all/server'); // late: it has answered after all
    if (!(/** @type {Said[]} */ (server).some((s) => s.key === 'all/server'))) good('all/server');
    await Promise.all(
      sources.map(async ([key, fn]) => {
        unread.add(key);
        try {
          await fn();
          good(key);
        } catch (err) {
          say(key, (err && err.message) || String(err), true);
        }
        unread.delete(key);
      }),
    );
    if (over) tell();
    finish();
  })();
  return true;
}
