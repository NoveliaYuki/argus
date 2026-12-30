// What the draft pages read: the list's stream while the section is shown and
// the page is visible, one draft when its version changes, and a second reading
// of the list before a draft is taken to be gone.

import { readResult, streamed } from '../app/store.js';
import { asRecord, parseRecord } from '../app/util.js';
import { setAuthor, addAuthor } from './prparts.js';

/** @typedef {import('./prpreviews.js').Page} Page */
/** @typedef {import('./prpreviews.js').Listing} Listing */
/** @typedef {import('./prpreviews.js').DraftReply} DraftReply */
/** @typedef {import('./prpreviews.js').Detail} Detail */
/** @typedef {{ connect(): void, disconnect(): void, readAnew(): void }} Stream */
/** @typedef {{ es: EventSource | null, retryTimer: number, retryDelay: number, lost: boolean }} Link */

// A folder that is written anew is missing for a moment: a second reading
// this much later decides whether a draft is gone.
export const AGAIN_MS = 1000;

/**
 * The draft as the list has it.
 * @param {Page} P
 * @param {string} id
 */
export function summaryFor(P, id) {
  return P.listing && P.listing.available ? P.listing.drafts.find((d) => d.id === id) : null;
}

/**
 * Whether a list has the draft; one that was read before must still be readable.
 * @param {Page} P
 * @param {Listing} list
 * @param {string} id
 */
export function listed(P, list, id) {
  const sum = list.available && list.drafts.find((d) => d.id === id);
  const had = P.details.get(id);
  return !!sum && (sum.readable || !had?.data?.draft.readable);
}

/**
 * The second reading of the list for a draft it does not have.
 * @param {Page} P
 * @param {{ id: string, said: boolean }} mine
 */
export async function lookAgain(P, mine) {
  if (P.away !== mine) return;
  if (!P.shown || P.route.id !== mine.id) {
    P.away = null;
    return;
  }
  let list = null;
  let failed = '';
  try {
    list = asRecord(await P.app.fetchJSON('/api/prdrafts'));
  } catch (err) {
    failed = err.message;
  }
  // A list that cannot be read is told: this is asked again without end.
  readResult('pr-previews/draft', failed, mine.id);
  if (P.away !== mine) return;
  if (!list) {
    setTimeout(lookAgain, AGAIN_MS, P, mine);
    return;
  }
  P.listing = list;
  mine.said = !listed(P, list, mine.id);
  if (P.shown) P.render();
}

/**
 * Whether a draft was read and could be shown, and has not been missed yet.
 * @param {Detail | undefined} had
 */
const readableBefore = (had) => !had?.missed && !!had?.data?.draft.readable;

/**
 * What to keep of a reply. One read between a folder's going and its return:
 * what was read stays and it is asked once more; a second such answer is taken
 * as it is.
 * @param {Page} P
 * @param {string} id
 * @param {string} version
 * @param {DraftReply} data
 * @returns {Detail}
 */
function draftRead(P, id, version, data) {
  const had = P.details.get(id);
  const missed = !data.draft.readable && readableBefore(had) && !!summaryFor(P, id)?.readable;
  const entry = { asked: version, data: missed ? /** @type {Detail} */ (had).data : data, missed };
  P.misses.forget('draft/' + id);
  addAuthor(data);
  return entry;
}

/**
 * What to keep of a reading that failed, and what the bar is to say of it. A
 * draft already read stays on screen; the bar's status says why.
 * @param {Page} P
 * @param {string} id
 * @param {string} version
 * @param {any} err
 * @returns {{ entry: Detail, failed: string }}
 */
function draftFailed(P, id, version, err) {
  const had = P.details.get(id);
  const gone = err.status === 404;
  const failed = gone ? '' : err.message;
  const missed = gone && readableBefore(had);
  // With no answer the draft is waited for; an answer that is an error is said.
  const answer = gone ? null : P.app.answerOf(err, 'This draft could not be read');
  if ((failed || missed) && had && had.data) return { failed, entry: { asked: version, data: had.data, again: !!failed, missed } };
  const error = gone ? 'It no longer exists.' : '';
  return { failed, entry: { asked: version, again: !!failed, unanswered: !gone && !answer, answer, error } };
}

/**
 * A draft never read that a server that is there does not give is asked once
 * more soon.
 * @param {Page} P
 * @param {string} id
 */
function askDraft(P, id) {
  const entry = P.details.get(id);
  if (!entry || entry.data) return;
  entry.stale = true;
  if (P.shown && P.route.id === id) P.render();
}

/**
 * Takes what was read of a draft and draws it.
 * @param {Page} P
 * @param {string} id
 * @param {Detail} entry
 */
function keepDraft(P, id, entry) {
  const open = () => P.shown && P.route.id === id;
  if (entry.unanswered) {
    // Left meanwhile: it counts for nothing, and is asked anew when it is looked at.
    if (open()) entry.unread = !P.misses.waits('draft/' + id, () => askDraft(P, id));
    else entry.stale = true;
  }
  P.details.set(id, entry);
  if (P.details.size > 12) P.details.delete(/** @type {string} */ (P.details.keys().next().value));
  if (entry.missed)
    setTimeout(() => {
      entry.stale = true;
      if (open()) P.render();
    }, AGAIN_MS);
  if (open()) P.render();
}

/**
 * Reads a draft, unless that version of it is being read.
 * @param {Page} P
 * @param {string} id
 * @param {string} version
 */
export async function fetchDraft(P, id, version) {
  const key = id + '@' + version;
  if (P.loading === key) return;
  P.loading = key;
  /** @type {Detail} */
  let entry;
  let failed = '';
  try {
    const data = asRecord(await P.app.fetchJSON('/api/prdrafts/draft/' + encodeURIComponent(id)));
    entry = draftRead(P, id, version, data);
  } catch (err) {
    ({ entry, failed } = draftFailed(P, id, version, err));
  }
  readResult('pr-previews/draft', failed, id);
  if (P.loading !== key) return;
  P.loading = '';
  keepDraft(P, id, entry);
}

/**
 * A draft, and what was asked of its clone, that could not be had is not kept
 * as the answer: the next drawing asks again.
 * @param {Page} P
 */
function askAgain(P) {
  for (const e of P.details.values()) if (e.again) e.stale = true;
  P.compare.retry();
}

/** @param {Link} link */
function disconnect(link) {
  streamed('pr-previews/list', false);
  clearTimeout(link.retryTimer);
  if (link.es) {
    link.es.close();
    link.es = null;
  }
}

/**
 * @param {Page} P
 * @param {Link} link
 * @param {MessageEvent} e
 */
function takeList(P, link, e) {
  link.retryDelay = 3000;
  const listing = /** @type {Listing | null} */ (parseRecord(e.data));
  if (!listing) return;
  P.listing = listing;
  P.unanswered = false;
  setAuthor(String(listing.author || ''), !!listing.authorAvatar);
  streamed('pr-previews/list', true);
  if (link.lost) {
    link.lost = false;
    askAgain(P);
  }
  P.render();
}

/**
 * @param {Page} P
 * @param {Link} link
 */
function connect(P, link) {
  if (link.es || !P.shown || document.hidden) return;
  clearTimeout(link.retryTimer);
  link.es = new EventSource('/api/prdrafts/stream');
  link.es.addEventListener('drafts', (e) => takeList(P, link, e));
  link.es.addEventListener('error', () => {
    streamed('pr-previews/list', false);
    link.lost = true;
    readResult('pr-previews/list', 'The list of drafts could not be read.');
    if (!P.listing && !P.unanswered) {
      P.unanswered = true;
      P.render();
    }
    // The browser retries by itself unless the stream was refused.
    if (link.es && link.es.readyState === EventSource.CLOSED) {
      disconnect(link);
      link.retryTimer = setTimeout(connect, link.retryDelay, P, link);
      link.retryDelay = Math.min(link.retryDelay * 2, 60000);
    }
  });
}

/**
 * A refused stream waits ever longer: not once the app's connection is back.
 * @param {Page} P
 * @param {Link} link
 * @param {boolean} up
 */
function connectionChanged(P, link, up) {
  if (up) {
    connect(P, link);
    return;
  }
  // What was said of a draft goes as the server does: it is waited for again.
  P.misses.clear();
  for (const e of P.details.values()) e.unread = false;
  if (P.shown && P.route.id) P.render();
}

/**
 * The list's stream, following the section, the page and the app's connection.
 * @param {Page} P
 * @returns {Stream}
 */
export function createStream(P) {
  /** @type {Link} */
  const link = { es: null, retryTimer: 0, retryDelay: 3000, lost: false };
  const stop = () => disconnect(link);
  const start = () => connect(P, link);
  P.app.on('connection', (/** @type {boolean} */ up) => connectionChanged(P, link, up));
  document.addEventListener('visibilitychange', () => {
    if (!P.shown) return;
    if (document.hidden) stop();
    else start();
  });
  // Leaving the page (reload, close, the back/forward cache): the stream goes
  // at once, so the next page's first request is not queued behind it.
  window.addEventListener('pagehide', stop);
  window.addEventListener('pageshow', (e) => {
    if (e.persisted && P.shown) start();
  });
  return {
    connect: start,
    disconnect: stop,
    readAnew() {
      stop();
      P.unanswered = false;
      P.render();
      start();
    },
  };
}
