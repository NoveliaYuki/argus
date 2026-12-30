// The lines of a task title on a Professional card (canvas-cards.js): the number
// stands before the first and the time at its right, the others take the whole
// width. The layout grows a card by them (layout.js), so both ask here.

/** The height of a title's line after the first, px (agents-pro.css). */
export const TITLE_LINE = 18;
const MOST = { orch: 3, coord: 3, worker: 2 };
// Between the card's outer width and its words: the borders (a worker's has no
// stripe), the body's padding (agents-pro.css) and a px to spare.
const EDGES = { orch: 24, coord: 24, worker: 21 };
const GAP = 6; // between the number, the title and the time
// The room of the time is kept also where a card shows none: no change of state
// or of the time parts a title anew, so no card moves for it (layout.js).
const WIDEST_TIME = '00m'; // no running time is wider

const KIND = { orchestrator: 'orch', coordinator: 'coord', worker: 'worker' };
const FALLBACK_SIZE = { tx: 13, tid: 12, time: 12 };

const segmenter =
  typeof Intl === 'object' && typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

function graphemes(/** @type {string} */ word) {
  return segmenter ? Array.from(segmenter.segment(word), (s) => s.segment) : Array.from(word);
}

/**
 * How wide a text is as drawn (agents-pro.css: .pr-measure-* share the card rules);
 * where nothing can be drawn (a unit test), about that.
 */
function measurer() {
  if (typeof document !== 'object' || !document.body) {
    return (/** @type {string} */ text, /** @type {'tx' | 'tid' | 'time'} */ role) => text.length * FALLBACK_SIZE[role] * 0.55;
  }
  const host = document.createElement('div');
  host.className = 'pr-measure';
  host.setAttribute('aria-hidden', 'true');
  const spans = /** @type {Record<'tx' | 'tid' | 'time', HTMLSpanElement>} */ ({});
  for (const role of /** @type {const} */ (['tx', 'tid', 'time'])) {
    const s = document.createElement('span');
    s.className = 'pr-measure-' + role;
    host.append(s);
    spans[role] = s;
  }
  document.body.append(host);
  return (/** @type {string} */ text, /** @type {'tx' | 'tid' | 'time'} */ role) => {
    if (!text) return 0;
    const s = spans[role];
    s.textContent = text;
    return s.getBoundingClientRect().width;
  };
}

/** @type {ReturnType<typeof measurer> | undefined} */
let measure;

// The longest grapheme prefix of a word that fits in `room`, or empty if none fits.
function headOf(/** @type {string} */ word, /** @type {number} */ room, /** @type {(text: string) => number} */ width) {
  const chars = graphemes(word);
  if (!chars.length || width(chars[0]) > room) return '';
  let n = 1;
  while (n < chars.length && width(chars.slice(0, n + 1).join('')) <= room) n++;
  return chars.slice(0, n).join('');
}

// One line of a title: the words that fit in `room`, and those that are left.
function lineOf(/** @type {string[]} */ words, /** @type {number} */ room, /** @type {(text: string) => number} */ width) {
  let line = '',
    n = 0;
  while (n < words.length && width(line ? line + ' ' + words[n] : words[n]) <= room) {
    line = line ? line + ' ' + words[n] : words[n];
    n++;
  }
  const left = words.slice(n);
  // A single word (or unspaced script) wider than this line is broken at grapheme boundaries.
  if (!line && left.length) {
    const head = headOf(left[0], room, width);
    if (head) {
      left[0] = left[0].slice(head.length);
      if (!left[0]) left.shift();
      return { line: head, left, broken: true };
    }
  }
  return { line, left, broken: false };
}

/**
 * The lines of a title of at most `most`: the first has `first` px, the others
 * `whole`. The last takes all that is left and is cut where it shows (`cut`).
 * Each but the last ends in the space it was parted at.
 *
 * @param {string} title
 * @param {{ first: number, whole: number, most: number, width: (text: string) => number }} room
 */
export function wrapTitle(title, { first, whole, most, width }) {
  let words = title.split(/\s+/).filter(Boolean);
  const lines = [];
  while (lines.length < most - 1) {
    const room = lines.length ? whole : first;
    if (!words.length || width(words.join(' ')) <= room) break;
    const { line, left, broken } = lineOf(words, room, width);
    words = left;
    lines.push(line && !broken ? line + ' ' : line);
  }
  const last = words.join(' ');
  lines.push(last);
  return { lines, cut: width(last) > (lines.length > 1 ? whole : first) };
}

const known = new Map();

// The task's number and its title without it.
function partsOf({ task = '', taskId: tid = '' }) {
  return { tid, title: tid && task.startsWith(tid) ? task.slice(tid.length).trim() : task };
}

/** The number and the title's lines on the card of that box, `w` px wide. */
export function proTitle(b, w) {
  const kind = KIND[b.type] || 'worker';
  const { tid, title } = partsOf(b);
  const key = [kind, w, tid, title].join('\n');
  let was = known.get(key);
  if (!was) {
    if (known.size > 2000) known.clear();
    const m = (measure ||= measurer());
    const whole = w - EDGES[kind];
    const before = tid ? m(tid, 'tid') + GAP : 0;
    const after = m(WIDEST_TIME, 'time') + GAP;
    const room = { first: whole - before - after, whole, most: MOST[kind], width: (t) => m(t, 'tx') };
    was = { tid, ...wrapTitle(title, room) };
    known.set(key, was);
  }
  return was;
}

/** How much taller than a card with one line of title the card of that box is, px. */
export const titleGrowth = (b, w) => (b.task ? (proTitle(b, w).lines.length - 1) * TITLE_LINE : 0);
