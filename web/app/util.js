// Small shared helpers: DOM building, time formats, local settings.

/**
 * The time, in ms. Every time in the interface comes from here, so one clock rules
 * the whole page (the checks shift Date.now() to test the 10-minute and 08:00 rules).
 */
export function now() {
  return Date.now();
}

/** @typedef {{ wall: number, ran: number }} Mark a moment on both clocks of the page */

/**
 * Marks the moment `age` ms ago, for marked() to tell its age later.
 * @returns {Mark}
 */
export function mark(age = 0) {
  return { wall: now() - age, ran: performance.now() - age };
}

/**
 * A marked moment on the clock as it now stands, so that now() less it is the moment's age.
 * The wall clock counts a sleep of the computer, which performance.now() may not. Where the
 * wall clock was set back by more (in whole seconds) than it ran ahead of performance.now(),
 * the age is what performance.now() tells: a sleep since the mark is then left out. A set back
 * no longer than such a sleep shortens the age by all of itself. A clock set on cannot be told
 * from a sleep: the age is then too high by as much.
 */
export function marked(/** @type {Mark} */ m) {
  const setBack = Math.round((performance.now() - m.ran - (now() - m.wall)) / 1000) * 1000;
  return setBack > 0 ? m.wall - setBack : m.wall;
}

/**
 * Whether a value is an object with named parts: not null, not a list.
 *
 * @param {unknown} v
 */
export const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Checks an answer that has to be an object, as the server's are.
 *
 * @param {unknown} v
 * @returns {any}
 * @throws {Error} in words for the owner, when it is none
 */
export function asRecord(v) {
  if (!isRecord(v)) throw new Error("The monitor's answer is not readable.");
  return v;
}

/**
 * Reads the body of a stream event, which is an object or is passed over.
 *
 * @param {string} text
 * @returns {any} null for a text that is no JSON, or holds null, a number, a text or a list
 */
export function parseRecord(text) {
  try {
    const v = JSON.parse(text);
    return isRecord(v) ? v : null;
  } catch {
    return null;
  }
}

function setAttrs(/** @type {HTMLElement} */ node, /** @type {Record<string, unknown>} */ attrs) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'text') node.textContent = /** @type {string} */ (v);
    else if (k === 'class') node.className += (node.className ? ' ' : '') + v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
}

/**
 * el('div.card.working', {attrs}, children...) builds an element. Text is
 * always set as text, never as HTML.
 *
 * @param {string} spec
 * @param {Record<string, unknown> | null} [attrs]
 * @param {...unknown} children
 * @returns {HTMLElement}
 */
export function el(spec, attrs, ...children) {
  const m = /^([a-z0-9-]+)?((?:\.[A-Za-z0-9_-]+)*)$/.exec(spec);
  const node = document.createElement((m && m[1]) || 'div');
  if (m && m[2]) node.className = m[2].slice(1).split('.').join(' ');
  if (attrs) setAttrs(node, attrs);
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

// Drawing again in place: what did not change stays the same element, so its
// focus, scrolling, selection and what was opened or typed in it stay too.

/**
 * Makes the nodes (or texts) the children of parent, in that order; one that is
 * there already is not touched.
 *
 * @param {Node} parent
 * @param {(Node | string | null | undefined | (Node | string | null | undefined)[])[]} nodes
 */
export function arrange(parent, nodes) {
  const next = /** @type {(Node | string)[]} */ (nodes.flat().filter((n) => n != null && n !== ''));
  /** @type {Set<Node | string>} */
  const stay = new Set(next);
  for (const n of [...parent.childNodes]) if (!stay.has(n)) n.remove();
  let at = parent.firstChild;
  for (const n of next) {
    if (n === at) at = /** @type {ChildNode} */ (at).nextSibling;
    else parent.insertBefore(n instanceof Node ? n : document.createTextNode(n), at);
  }
}

/** @typedef {HTMLElement & { said?: string }} Said */
/**
 * The shown element, where it had been made to say what next says; else next.
 *
 * @template {Said | null | undefined} T
 * @param {Said | null | undefined} had
 * @param {T} next
 * @returns {T}
 */
export function same(had, next) {
  if (!next) return next;
  next.said = next.outerHTML;
  return had && had.said === next.said ? /** @type {T} */ (had) : next;
}

/** @typedef {<T>(name: string, make: () => T) => T} Keep */
/**
 * Makes round(draw): draw gets keep(name, make), which gives what was made under
 * that name in the round before, else make().
 */
export function keeper() {
  let had = new Map();
  return /** @type {<R>(draw: (keep: Keep) => R) => R} */ (
    (draw) => {
      const now = new Map();
      const out = draw((/** @type {string} */ name, /** @type {() => unknown} */ make) => {
        while (now.has(name)) name += '\n'; // the same name once more
        now.set(name, had.get(name) || make());
        return now.get(name);
      });
      had = now;
      return out;
    }
  );
}

/**
 * svgEl('path', {d: ...}) builds an SVG element.
 *
 * @param {string} tag
 * @param {Record<string, string | number>} [attrs]
 */
export function svgEl(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/**
 * The text of an address or a part of one, its %-escapes read. One that is
 * escaped wrongly (typed by hand, cut short) stays as it is written.
 *
 * @param {string} address
 */
export function unescaped(address) {
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
}

/**
 * Parses an RFC 3339 time; returns NaN for null or bad input.
 *
 * @param {string | number | null | undefined} t
 */
export function ms(t) {
  if (t == null || t === '') return NaN;
  return typeof t === 'number' ? t : Date.parse(t);
}

/**
 * Compact duration with one unit: "31s", "9m", "9h", "38h", "3d".
 *
 * @param {number} d
 */
export function shortDuration(d) {
  if (!(d >= 0)) d = 0;
  const s = Math.floor(d / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm';
  const h = Math.floor(m / 60);
  if (h < 48) return h + 'h';
  return Math.floor(h / 24) + 'd';
}

/**
 * Duration with two units: "45s", "9m 12s", "9h 43m", "3d 4h".
 *
 * @param {number} d
 */
export function longDuration(d) {
  if (!(d >= 0)) d = 0;
  const s = Math.floor(d / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ' + (s % 60) + 's';
  const h = Math.floor(m / 60);
  if (h < 48) return h + 'h ' + (m % 60) + 'm';
  return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
}

const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');

/**
 * Local clock time "22:16".
 *
 * @param {string | number | null | undefined} t
 */
export function clock(t) {
  const d = new Date(ms(t));
  if (isNaN(d.getTime())) return '';
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}

// Every page writes dates and times the one way, in local time.

/** The days' short names, Sunday first. */
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** The months' short names. */
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A count with its word.
 * @param {number} n
 * @param {string} one
 * @param {string} many
 */
export function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many);
}

/** What a change's squares of added and removed lines say. */
export const diffWords = (/** @type {number} */ add, /** @type {number} */ del) =>
  plural(add, 'addition', 'additions') + ', ' + plural(del, 'deletion', 'deletions');
/** The line under the names a list does not show. */
export const moreMatches = (/** @type {number} */ n) => plural(n, 'more match', 'more matches') + ': type to narrow';
/** The row of the jobs a table does not name. */
export const moreJobs = (/** @type {number} */ n) => plural(n, 'more job', 'more jobs');

/**
 * The start of a note comes cut after 200 characters, in the middle of a word:
 * what is cut ends with a whole word and says that it goes on.
 *
 * @param {string | null | undefined} text
 */
export function excerptWords(text) {
  const t = String(text || '');
  return [...t].length !== 200 || /[.!?…]\s*$/.test(t) ? t : t.replace(/\s+\S*$/, '') + '…';
}

/**
 * A calendar day written "2026-12-25…" as "25 Dec 2026" (no time zone shift);
 * other text stays.
 *
 * @param {string | null | undefined} d
 */
export function dateWords(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || '');
  return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1] : d || '';
}

/**
 * The local day of an instant: "25 Dec 2026".
 *
 * @param {string | number | null | undefined} t
 */
export function dateOf(t) {
  const d = new Date(ms(t));
  return isNaN(d.getTime()) ? '' : d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
}

/**
 * An instant in full: "25 Dec 2026 18:32".
 *
 * @param {string | number | null | undefined} t
 */
export function fullWhen(t) {
  return dateOf(t) && dateOf(t) + ' ' + clock(t);
}

/**
 * Usage is counted in UTC days and weeks; what they span is said in local time.
 * The UTC day an instant is counted in: "2026-12-20" ('' where none is read).
 *
 * @param {string | number | null | undefined} t
 */
export function countedDay(t) {
  const d = new Date(ms(t));
  return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

/**
 * From one instant to another, both in full: '' where one cannot be read.
 *
 * @param {string | number | null | undefined} start
 * @param {string | number | null | undefined} end
 */
export function localSpan(start, end) {
  const a = fullWhen(start),
    b = fullWhen(end);
  return a && b ? a + ' – ' + b : '';
}

/**
 * What a counted day spans.
 *
 * @param {string} day
 */
export function daySpan(day) {
  const from = Date.parse(day + 'T00:00:00Z');
  return localSpan(from, from + 86400000);
}

/**
 * Local time with the day when it is not today: "22:16", "Mon 22:16",
 * "3 Dec 22:16", and with the year when it is another: "3 Dec 2025 22:16".
 *
 * @param {string | number | null | undefined} t
 */
export function when(t) {
  const v = ms(t);
  if (isNaN(v)) return '';
  const d = new Date(v);
  const today = new Date(now());
  if (d.toDateString() === today.toDateString()) return clock(v);
  const days = Math.round((startOfDay(today) - startOfDay(d)) / 86400000);
  if (days > -7 && days < 7) {
    return WEEKDAYS[d.getDay()] + ' ' + clock(v);
  }
  if (d.getFullYear() !== today.getFullYear()) return fullWhen(v);
  return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + clock(v);
}

function startOfDay(/** @type {Date} */ d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Browser storage that never throws (private windows, blocked storage). */
export const prefs = {
  /**
   * What is kept under the key, else the fallback.
   * @param {string} key
   * @param {any} [fallback] stored JSON has the type the caller keeps under the key
   */
  get(key, fallback) {
    try {
      const v = localStorage.getItem('agent-monitor.' + key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  /** Keeps a value under the key; without storage, for this page only. */
  set(/** @type {string} */ key, /** @type {unknown} */ value) {
    try {
      localStorage.setItem('agent-monitor.' + key, JSON.stringify(value));
    } catch {
      /* storage unavailable: the setting lasts for this page only */
    }
  },
  /** The keys in use that start so. */
  keys(/** @type {string} */ start) {
    try {
      return Object.keys(localStorage)
        .filter((k) => k.startsWith('agent-monitor.' + start))
        .map((k) => k.slice('agent-monitor.'.length));
    } catch {
      return [];
    }
  },
  /** Forgets the value kept under the key. */
  remove(/** @type {string} */ key) {
    try {
      localStorage.removeItem('agent-monitor.' + key);
    } catch {
      /* storage unavailable: nothing was kept */
    }
  },
};

/** Whether the system asks for less motion. */
export const reducedMotion =
  globalThis.window && window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : { matches: false, addEventListener() {} };

// Project and team colours on the light theme
//
// A configured colour is made for the dark page. On the light page it gets
// a variant by one rule, the same for every colour: keep its hue, lower its
// OKLCH lightness step by step (0.01 at a time, the chroma scaled down
// only as far as needed to stay a real sRGB colour) until it has a contrast
// of at least 5:1 with the light page (LIGHT_PAGE, its
// --bg-main), so a box label in it reads as text (4.5:1 or more also on
// the box's own faint tint) and its frame and curves stay visible. A colour
// that already reaches it is kept as it is.
// Labels, frames, outlines, connectors and chip dots use the variant on the
// light theme; drawings of a theme pack keep var(--project) as configured.

const LIGHT_PAGE = '#f3f4f6';
const LIGHT_CONTRAST = 5;

function hexRGB(hex) {
  let h = String(hex || '').replace('#', '');
  if (h.length === 3)
    h = h
      .split('')
      .map((x) => x + x)
      .join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
}
const toLin = (/** @type {number} */ c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGam = (/** @type {number} */ c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function luminance(/** @type {number[]} */ rgb) {
  const [r, g, b] = rgb.map(toLin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/**
 * @param {number[]} a
 * @param {number[]} b
 */
function contrastRatio(a, b) {
  const la = luminance(a),
    lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function toOklch(rgb) {
  const [r, g, b] = rgb.map(toLin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}
function fromOklch(L, C, H) {
  const A = C * Math.cos(H),
    B = C * Math.sin(H);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  if (lin.some((v) => v < -1e-4 || v > 1 + 1e-4)) return null;
  return lin.map((v) => toGam(Math.min(1, Math.max(0, v))));
}
const toHex = (rgb) =>
  '#' +
  rgb
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');

// The first lightness under its own at which the colour reads on the page, or null.
function darkened(/** @type {number[]} */ rgb, /** @type {number[]} */ page) {
  const [L0, C0, H] = toOklch(rgb);
  for (let L = L0 - 0.01; L > 0; L -= 0.01) {
    let C = C0,
      /** @type {number[] | null} */ c;
    while (!(c = fromOklch(L, C, H)) && C > 0.001) C *= 0.97;
    c = c || fromOklch(L, 0, H);
    if (c && contrastRatio(/** @type {number[]} */ (hexRGB(toHex(c))), page) >= LIGHT_CONTRAST) return toHex(c);
  }
  return null;
}

const variants = new Map();
/**
 * The light theme's variant of a "#rrggbb" or "#rgb" colour (lower case,
 * six digits); anything else comes back as it was.
 * @param {string | null | undefined} hex
 */
export function lightVariant(hex) {
  const key = String(hex || '').toLowerCase();
  if (variants.has(key)) return variants.get(key);
  const rgb = hexRGB(key);
  let out = key;
  if (rgb) {
    const page = /** @type {number[]} */ (hexRGB(LIGHT_PAGE));
    out = toHex(rgb);
    if (contrastRatio(rgb, page) < LIGHT_CONTRAST) out = darkened(rgb, page) || out;
  }
  variants.set(key, out);
  return out;
}

// Times that count
//
// Every "ago" and "left" on a page. An element keeps the moment it counts
// from (data-since) or to (data-until), in ms on the page's clock, and the
// name of its wording; its text is made from that once a second while the
// page is seen, with no redraw and no request. A redraw that moves the moment
// only changes the attribute.

/** How long ago, in words: "just now", "3m ago". */
export const agoWords = (/** @type {number} */ d) => (d < 5000 ? 'just now' : shortDuration(d) + ' ago');

const words = new Map([
  ['ago', /** @type {(ms: number, node: HTMLElement) => string} */ (agoWords)],
  // What follows a word such as "Finished": "Finished just now", "Finished · 3m ago".
  ['ended', (d) => (d < 5000 ? ' just now' : ' · ' + agoWords(d))],
  ['for', (d) => shortDuration(d)],
  ['expires', (left) => (left > 0 ? 'expires in ' + shortDuration(left) : 'expired')],
]);

/**
 * A wording of its own: fn(ms, node) returns the text.
 *
 * @param {string} name
 * @param {(ms: number, node: HTMLElement) => string} fn
 */
export function addWording(name, fn) {
  words.set(name, fn);
}

// The moment running times ('for') stand at while the server is away; 0: they count.
let heldAt = 0;

/**
 * Holds the running times at an instant while the server is away; 0 lets them
 * count again.
 *
 * @param {number} at
 */
export function holdRunning(at) {
  heldAt = at;
  paintTimes(document);
}

function paint(/** @type {HTMLElement} */ node) {
  const until = node.dataset.until;
  const clock = heldAt && node.dataset.words === 'for' ? heldAt : now();
  const d = until === undefined ? Math.max(0, clock - Number(node.dataset.since)) : Number(until) - now();
  const fn = words.get(/** @type {string} */ (node.dataset.words));
  if (!fn) return;
  const text = fn(d, node);
  if (node.textContent !== text) node.textContent = text;
}

/**
 * Writes anew every counting time under root.
 *
 * @param {ParentNode} root
 */
export function paintTimes(root) {
  for (const n of root.querySelectorAll('[data-words]')) paint(n);
}

/**
 * @param {string} key
 * @param {number} moment
 * @param {string} wording
 * @param {Record<string, unknown>} [attrs]
 * @param {string} [tag]
 */
function timed(key, moment, wording, attrs, tag) {
  const n = el(tag || 'span', Object.assign({ [key]: String(Math.round(moment)), 'data-words': wording }, attrs));
  paint(n);
  return n;
}

/** @typedef {(moment: number, wording?: string, attrs?: Record<string, unknown>, tag?: string) => HTMLElement} Counting */
/**
 * An element that says how long ago a moment was, and keeps counting.
 *
 * @type {Counting}
 */
export const since = (moment, wording = 'ago', attrs, tag) => timed('data-since', moment, wording, attrs, tag);
/**
 * An element that says how long it is until a moment, and keeps counting.
 *
 * @type {Counting}
 */
export const until = (moment, wording = 'expires', attrs, tag) => timed('data-until', moment, wording, attrs, tag);

if (typeof document !== 'undefined' && typeof setInterval === 'function') {
  let timer = 0;
  const run = () => {
    clearInterval(timer);
    timer = 0;
    if (document.hidden) return;
    paintTimes(document);
    timer = setInterval(() => paintTimes(document), 1000);
  };
  if (document.addEventListener) document.addEventListener('visibilitychange', run);
  // Absent in the stand-in document the Go tests give this module.
  if (/** @type {unknown} */ (document.querySelectorAll)) run();
}
