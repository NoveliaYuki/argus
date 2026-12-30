// The lines of a followed log: what is kept, what is in the page, what waits,
// what a resumed stream passes over, and following the newest line only while
// the reader lets it.

import { el } from '../app/util.js';
import { clockSeconds, timeKey } from './containers-model.js';

const MAX_LOG_LINES = 2000; // what a followed log keeps
const MAX_KEPT = 6 * MAX_LOG_LINES; // the one bound of a log: never more lines, in the page and waiting
const MAX_DRAWN = MAX_KEPT - MAX_LOG_LINES; // the page leaves that much of it to the lines that wait

const SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '];
const HAND_MS = 300; // a scroll this soon after the hand's last one is still its own

/** @typedef {{ t: string, s: string, text: string, lower: string, gap: boolean, li: HTMLElement | null, mark: HTMLElement | null }} Line */
/** @typedef {{ at: string, there: Map<string, number>, first: boolean, gap: boolean }} Replay a resumed stream passes over what was received before */
/**
 * Every line kept, oldest first; the first `drawn` of them are in the page, the
 * rest wait.
 * @typedef {object} Lines
 * @property {HTMLElement} box the list the lines are drawn in
 * @property {() => void} changed called when the reader turned following on or off
 * @property {Line[]} lines
 * @property {number} drawn
 * @property {number} dropped waiting lines the bound took (they still count as new)
 * @property {string} seenAt the latest instant received (see timeKey)
 * @property {Map<string, number>} seenThere "stream, text" -> how many lines of that instant
 * @property {Replay | null} replay
 * @property {HTMLElement | null} endNote the note of a stream that ended, below every line
 * @property {boolean} paused
 * @property {string} query the log filter, lower case
 * @property {boolean} stick keep the newest line in view
 * @property {number} unseen lines that arrived while scrolled up
 * @property {boolean} cleared the view was cleared by hand
 * @property {number} seq the number of the next log line
 * @property {number} viewTop where the view was last seen
 * @property {string} viewSize what the lines and the box took up then
 * @property {boolean} handHeld
 * @property {number} handAt
 * @property {() => void} see notes where the view is now
 */

/**
 * The lines of a log not yet opened.
 * @param {HTMLElement} box
 * @param {() => void} changed
 * @returns {Lines}
 */
export function createLines(box, changed) {
  /** @type {Lines} */
  const b = {
    box,
    changed,
    lines: [],
    drawn: 0,
    dropped: 0,
    seenAt: '',
    seenThere: new Map(),
    replay: null,
    endNote: null,
    paused: false,
    query: '',
    stick: true,
    unseen: 0,
    cleared: false,
    seq: 0,
    viewTop: 0,
    viewSize: '',
    handHeld: false,
    handAt: -Infinity,
    see: () => seeView(b),
  };
  return b;
}

/**
 * Forgets every line, for another log; the filter and Pause stay.
 * @param {Lines} b
 */
export function resetLines(b) {
  b.lines = [];
  b.drawn = 0;
  b.dropped = 0;
  b.seenAt = '';
  b.seenThere = new Map();
  b.endNote = null;
  b.unseen = 0;
  b.cleared = false;
  b.stick = true;
  handOff(b);
  b.seq = 0;
  b.box.textContent = '';
}

/**
 * A stream opens: a resume keeps the lines and passes over the tail the server
 * sends again (see addLines). The note of the ended stream goes.
 * @param {Lines} b
 * @param {boolean} [resume]
 * @returns {boolean} whether there is something to pass over
 */
export function startStream(b, resume) {
  b.replay = resume && b.seenAt ? { at: b.seenAt, there: new Map(b.seenThere), first: true, gap: false } : null;
  if (b.endNote) b.endNote.remove();
  b.endNote = null;
  return !!b.replay;
}

/**
 * Says below every line how the stream ended.
 * @param {Lines} b
 * @param {string} text of the note
 */
export function addEndNote(b, text) {
  b.endNote = el('li.ctr-line.ctr-line-end', null, el('span.ctr-line-text', { text }));
  b.box.append(b.endNote);
}

/**
 * Whether the filter shows a line.
 * @param {Lines} b
 * @param {Line} l
 */
export function lineMatches(b, l) {
  return !b.query || l.lower.includes(b.query);
}

/** Fills a line's text, with the filter's matches marked. */
function paintText(b, l) {
  const span = l.li.lastChild;
  const query = b.query;
  span.textContent = '';
  if (!query || !l.lower.includes(query)) {
    span.textContent = l.text;
    return;
  }
  let at = 0;
  for (;;) {
    const i = l.lower.indexOf(query, at);
    if (i < 0) break;
    if (i > at) span.append(document.createTextNode(l.text.slice(at, i)));
    span.append(el('mark.ctr-mark', { text: l.text.slice(i, i + query.length) }));
    at = i + query.length;
  }
  if (at < l.text.length) span.append(document.createTextNode(l.text.slice(at)));
}

function makeLine(raw, gap) {
  const text = String(raw.text == null ? '' : raw.text);
  return { t: raw.t || '', s: raw.s || '', text, lower: text.toLowerCase(), gap, li: null, mark: null };
}

function buildLine(b, l) {
  l.li = el(
    'li.ctr-line' + (l.s === 'stderr' ? '.ctr-line-err' : ''),
    { 'data-n': ++b.seq },
    el('time.ctr-line-time', { datetime: l.t || null, text: l.t ? clockSeconds(l.t) : '' }),
    el('span.ctr-line-text'),
  );
  paintText(b, l);
  if (b.query && !lineMatches(b, l)) l.li.hidden = true;
  return l.li;
}

/** Whether a line of the last instant was received before, and counts it off. */
function seenBefore(replay, at, key) {
  const left = at === replay.at ? replay.there.get(key) : 0;
  if (!(left > 0)) return false;
  replay.there.set(key, left - 1);
  return true;
}

/**
 * A resumed stream starts with the server's tail again, in one batch or more:
 * what was received before is passed over. That tail is one line longer than
 * what it is to bring, so a first line that is new says that lines are missing.
 * It is left out itself: the mark is then true however many lines came.
 * @returns {boolean | null} null to pass the line over, else whether lines are missing before it
 */
function passOver(b, at, key) {
  const replay = b.replay;
  if (!replay) return false;
  const older = at && at < replay.at;
  const same = seenBefore(replay, at, key);
  const probe = replay.first && !older && !same;
  replay.first = false;
  if (probe) replay.gap = true;
  if (older || same || probe) return null;
  const gap = replay.gap;
  replay.gap = false;
  if (at > replay.at) b.replay = null;
  return gap;
}

/**
 * The one place that adds lines.
 * @param {Lines} b
 * @param {{ t?: string, s?: string, text?: string }[]} raw
 * @returns {number} how many were new
 */
export function addLines(b, raw) {
  let added = 0;
  for (const r of raw) {
    const at = timeKey(r.t);
    const key = (r.s || '') + '\n' + r.text;
    const gap = passOver(b, at, key);
    if (gap === null) continue;
    if (at > b.seenAt) {
      b.seenAt = at;
      b.seenThere = new Map();
    }
    if (at && at === b.seenAt) b.seenThere.set(key, (b.seenThere.get(key) || 0) + 1);
    b.lines.push(makeLine(r, gap));
    added++;
  }
  return added;
}

/**
 * The one place that decides what is kept and what is in the page. A followed
 * log keeps the newest MAX_LOG_LINES. A reader further up keeps their place:
 * nothing above goes, lines are added below (MAX_DRAWN at most) and the rest
 * wait, as all new lines do while paused. Beyond MAX_KEPT the oldest waiting
 * lines go, and the next one says so.
 * @param {Lines} b
 */
export function settle(b) {
  const seen = !b.stick && sizeNow(b) === b.viewSize;
  if (b.stick) cut(b, 0, (b.paused ? b.drawn : b.lines.length) - MAX_LOG_LINES);
  if (!b.paused) draw(b, Math.min(b.lines.length, MAX_DRAWN));
  const over = b.lines.length - MAX_KEPT;
  if (over > 0) {
    cut(b, b.drawn, over);
    b.lines[b.drawn].gap = true;
    b.dropped += over;
  }
  if (b.drawn === b.lines.length) b.dropped = 0;
  if (b.stick && !b.paused) scrollToEnd(b);
  else if (seen) b.viewSize = sizeNow(b); // lines added below move nothing
}

function draw(b, upto) {
  if (b.drawn >= upto) return;
  const frag = document.createDocumentFragment();
  for (; b.drawn < upto; b.drawn++) {
    const l = b.lines[b.drawn];
    if (l.gap) frag.append((l.mark = el('li.ctr-line-gap', { text: 'Lines not shown' })));
    frag.append(buildLine(b, l));
    if (!b.stick && !l.li.hidden) b.unseen++;
  }
  b.box.insertBefore(frag, b.endNote);
}

function cut(b, from, n) {
  if (n <= 0) return;
  for (const l of b.lines.splice(from, n)) {
    if (l.li) l.li.remove();
    if (l.mark) l.mark.remove();
  }
  b.drawn -= Math.max(0, Math.min(n, b.drawn - from));
}

/**
 * Clears the view only: the log keeps following.
 * @param {Lines} b
 */
export function clearLines(b) {
  cut(b, 0, b.lines.length);
  b.dropped = 0;
  b.unseen = 0;
  b.stick = true;
  b.cleared = true;
  handOff(b);
}

/**
 * Filters the lines shown; those that wait are filtered when they are drawn.
 * @param {Lines} b
 * @param {string} query lower case
 */
export function filterLines(b, query) {
  b.query = query;
  for (const l of b.lines.slice(0, b.drawn)) {
    const ok = lineMatches(b, l);
    paintText(b, l);
    const li = /** @type {HTMLElement} */ (l.li);
    if (li.hidden === ok) li.hidden = !ok;
  }
  relaid(b);
}

/**
 * Back to the newest line: what waited is shown and the oldest lines go.
 * @param {Lines} b
 */
export function follow(b) {
  b.stick = true;
  b.unseen = 0;
  settle(b);
  scrollToEnd(b);
}

/**
 * Brings the newest line into view.
 * @param {Lines} b
 */
export function scrollToEnd(b) {
  b.box.scrollTop = b.box.scrollHeight;
  seeView(b);
}

function sizeNow({ box }) {
  return box.scrollHeight + ' ' + box.clientHeight + ' ' + box.clientWidth;
}

function seeView(b) {
  b.viewTop = b.box.scrollTop;
  b.viewSize = sizeNow(b);
}

/**
 * The page moves the view itself: what the hand did before is over.
 * @param {Lines} b
 */
export function handOff(b) {
  b.handHeld = false;
  b.handAt = -Infinity;
}

/**
 * After a change of what the lines take up: a followed log stays at its end.
 * @param {Lines} b
 */
export function relaid(b) {
  handOff(b);
  if (b.stick) scrollToEnd(b);
  // Looked at again once the scrolls this brought about are over.
  else requestAnimationFrame(() => requestAnimationFrame(b.see));
}

const byHand = (b) => b.handHeld || performance.now() - b.handAt < HAND_MS;

function handMoved(b) {
  b.handAt = performance.now();
}

function handLifted(b) {
  if (!b.handHeld) return;
  b.handHeld = false;
  handMoved(b); // a flick goes on after the finger
  if (b.stick) scrollToEnd(b); // the box may have changed meanwhile
}

/** A finger or a button held on the log. */
function watchHeld(b) {
  const lifted = () => handLifted(b);
  b.box.addEventListener(
    'touchstart',
    (e) => {
      b.handHeld = true;
      // On the line itself: it may be cut under the finger, and its end is told to it alone.
      for (const type of ['touchend', 'touchcancel'])
        /** @type {EventTarget} */ (e.target).addEventListener(type, lifted, { passive: true, once: true });
    },
    { passive: true },
  );
  // A finger is followed by its touches: its pointer is cancelled as soon as it scrolls.
  b.box.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') b.handHeld = true;
  });
  for (const type of /** @type {const} */ (['pointerup', 'pointercancel', 'pointermove'])) {
    window.addEventListener(
      type,
      (e) => {
        // A move with no button held: the release went elsewhere.
        if (e.pointerType !== 'touch' && (type !== 'pointermove' || !e.buttons)) handLifted(b);
      },
      { passive: true },
    );
  }
}

function onScroll(b) {
  const box = b.box;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
  const moved = sizeNow(b) === b.viewSize ? box.scrollTop - b.viewTop : 0;
  seeView(b);
  if (byHand(b))
    handMoved(b); // smooth and momentum scrolling go on after the hand
  else if (atBottom ? moved <= 1 : moved >= -1) return;
  if (atBottom === b.stick) return;
  if (atBottom) follow(b);
  else b.stick = false;
  b.changed();
}

/**
 * Only the reader turns following on or off: the wheel, a finger, the keys, the
 * scroll bar (any press held on the log) and the buttons. A scroll the page
 * brings about itself changes neither. A web view may tell no pointer event for
 * its scroll bar, so with the sizes as they were, a view that went up and away
 * from the end, or down to it, is the reader's too.
 * @param {Lines} b
 */
export function watchReader(b) {
  b.box.addEventListener('wheel', () => handMoved(b), { passive: true });
  b.box.addEventListener('keydown', (e) => {
    if (SCROLL_KEYS.includes(e.key)) handMoved(b);
  });
  watchHeld(b);
  // The log's box changes size: the window, the split, the toolbar's lines.
  if (typeof ResizeObserver === 'function')
    new ResizeObserver(() => {
      if (!b.handHeld) relaid(b);
    }).observe(b.box);
  b.box.addEventListener('scroll', () => onScroll(b), { passive: true });
}
