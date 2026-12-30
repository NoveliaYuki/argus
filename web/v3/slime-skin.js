// The Slimes skin of the Agents canvas: the same agents, the same stable
// layout and the same connections as the Professional boxes, every agent drawn
// as its slime with the engine and the designs of web/slimes/ (the theme pack's
// looks). Pure helpers (look, mood, facts, curves) and the slime of one box.
//
//   look   from the pack's looks.designs, a design key (the coordinator's
//          name, see designKey) to an emblem: a coordinator wears its emblem
//          with the marker of a reviewing bot, a worker the emblem of its
//          coordinator with the marker of a worker, if it has one, the
//          Orchestrator looks.top on a round body. Whatever the pack does not
//          say stays as it is drawn without designs: the Orchestrator wears
//          the logo's item on the logo's flat body (the logo slime's kin), a
//          coordinator the pack's "lead" look, a worker the "worker" look, a
//          reviewing worker the "reviewer" look. Where several of the pack's role
//          rules have the word list of the "lead" look, their items are dealt to
//          the coordinators by name (dealLooks);
//   mood   working -> working, idle -> sleeping, waiting or needs the owner ->
//          waiting, finished -> happy, failed or died -> waiting (faded);
//   curves soft curves instead of the boxes' rounded elbows.

import { el, shortDuration, now, ms, agoWords } from '../app/util.js';
import { stateMark, workerIco, workerMark } from './common.js';
import { isCrowd, openWords, STATE_WORD } from './facts.js';
import { G } from './layout.js';

export { factsOf, isCrowd } from './facts.js';

// Edge of the slime's picture, by what it is (px at zoom 100%).
const PIC = { orchestrator: 102, coordinator: 92, worker: 60 };

// slime-still.js, handed over by app/slimes.js and not imported here: a new try
// for it can then ask at another address.
let { atRest, fromNextFrame, mayHave, onLooks, ROOM, show, stillOf } = /** @type {typeof import('./slime-still.js')} */ ({});

/**
 * Takes what draws the still pictures.
 *
 * @param {typeof import('./slime-still.js')} stills
 */
export function useStill(stills) {
  ({ atRest, fromNextFrame, mayHave, onLooks, ROOM, show, stillOf } = stills);
}

const WORDS = {
  orchestrator: [],
  coordinator: ['lead', 'manager'],
  review: ['reviewer', 'editor'],
  worker: ['worker', 'builder', 'writer'],
};

// The first rule that names one of the words, in the words' order.
function ruleFor(rules, words) {
  if (!Array.isArray(rules)) return null;
  for (const w of words) {
    const r = rules.find((x) => Array.isArray(x.words) && x.words.includes(w));
    if (r && r.item) return r;
  }
  return null;
}

// Its item; '' for none.
const itemFor = (rules, words) => ruleFor(rules, words)?.item || '';

// The item (look) a pack gives a set of role words: its looks.roles first,
// then an alias of that name, else none.
function lookOf(Mascots, words) {
  const item = itemFor(looksOf(Mascots).roles, words);
  if (item) return item;
  const aliases = Mascots.aliases || {};
  return words.find((w) => aliases[w]) || 'none';
}

// The words the pack's role markers are asked with; packs name the coordinator's marker for reviewing.
const MARK = { coordinator: ['reviewer'], worker: ['worker', 'builder'] };

/** A design key: a name in lower case, every run of other characters one "-". */
export function designKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function looksOf(Mascots) {
  const theme = Mascots.themeData && Mascots.themeData();
  return (theme && theme.looks) || {};
}

// The emblem the pack's designs give a coordinator (and so its workers): by
// the coordinator's name, then by its projects. '' for none.
function emblemFor(Mascots, b) {
  const designs = looksOf(Mascots).designs;
  if (!designs || typeof designs !== 'object') return '';
  const keys = b.type === 'worker' ? [b.lane, b.project] : [b.lane || b.name, ...(b.projects || [])];
  for (const k of keys) {
    const e = k && designs[designKey(k)];
    if (e && Mascots.resolveItem(e) !== 'none') return e;
  }
  return '';
}

// A number from the whole name, in any script, its high bits folded into the
// low ones, which pick the item.
function hashOf(name) {
  let h = 0x811c9dc5;
  for (const c of name) h = Math.imul(h ^ /** @type {number} */ (c.codePointAt(0)), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  return (h ^ (h >>> 13)) >>> 0;
}

const wordList = (r) => [...new Set(r.words)].sort().join(' ');

/**
 * The items dealt to the coordinators of these names, by name: those of the
 * rules with the same word list as the one that gives the "lead" look; empty
 * where there are fewer than two. In the order of the names (by code unit) each
 * takes the item its name picks, or the next one nobody has; when all are
 * worn, a new round begins. So only the names decide, and a name changes
 * nothing for those that sort before it.
 */
export function dealLooks(rules, names) {
  const looks = /** @type {Map<string, string>} */ (new Map());
  const first = ruleFor(rules, WORDS.coordinator);
  if (!first) return looks;
  const list = wordList(first);
  const items = rules.filter((r) => r.item && Array.isArray(r.words) && wordList(r) === list).map((r) => r.item);
  if (items.length < 2) return looks;
  const taken = new Set();
  for (const name of [...new Set(names)].sort()) {
    if (taken.size === items.length) taken.clear();
    let i = hashOf(name) % items.length;
    while (taken.has(i)) i = (i + 1) % items.length;
    taken.add(i);
    looks.set(name, items[i]);
  }
  return looks;
}

// The coordinators of the diagram as it is now, and what they were last dealt.
let coordinators = /** @type {any[]} */ ([]);
let deal = { theme: null, of: coordinators, looks: /** @type {Map<string, string>} */ (new Map()) };
const laneKey = (b) => String(b.lane || b.name || '').normalize('NFC');

// The look a coordinator is dealt; '' where the pack deals none. One that
// wears an emblem takes no item from the others.
function dealtTo(Mascots, b) {
  if (b.type !== 'coordinator') return '';
  const theme = (Mascots.themeData && Mascots.themeData()) || null;
  if (deal.theme !== theme || deal.of !== coordinators) {
    const names = coordinators.filter((c) => !emblemFor(Mascots, c)).map(laneKey);
    deal = { theme, of: coordinators, looks: dealLooks(looksOf(Mascots).roles, names) };
  }
  return deal.looks.get(laneKey(b)) || '';
}

// looks.top is one item or a combination ("wings+constellation"): the engine
// draws every item of it at once (the first one gives the body).
function topDesign(Mascots) {
  const top = Mascots.resolveItem(looksOf(Mascots).top);
  if (top !== 'none') return { item: top, shape: undefined };
  return { item: Mascots.logoItem(), shape: 'flat' };
}

// An emblem with the marker of its wearer's kind, which joins it only while
// the look stays within the engine's three items.
function marked(Mascots, emblem, type) {
  const parts = Mascots.resolveItem(emblem).split('+');
  const mark = itemFor(looksOf(Mascots).markers, MARK[type === 'coordinator' ? 'coordinator' : 'worker']);
  const m = mark ? Mascots.resolveItem(mark) : 'none';
  if (m !== 'none' && !parts.includes(m) && parts.length < 3) parts.push(m);
  return parts.join('+');
}

/**
 * The design of a box: its look and its body. By what it is and by its role,
 * from the theme pack only. Nothing here reads the bots of the monitor's
 * configuration: the slimes are the agents of the work feed and nothing else.
 */
export function designFor(Mascots, b) {
  if (b.type === 'orchestrator') return topDesign(Mascots);
  const emblem = emblemFor(Mascots, b);
  if (emblem) return { item: marked(Mascots, emblem, b.type), shape: undefined };
  const own = dealtTo(Mascots, b);
  if (own) return { item: own, shape: undefined };
  const words = b.type === 'coordinator' ? WORDS.coordinator : b.role === 'review' ? WORDS.review : WORDS.worker;
  return { item: lookOf(Mascots, words), shape: undefined };
}

/** The item a box's slime wears. */
export function lookFor(Mascots, b) {
  return designFor(Mascots, b).item;
}

// The dots that go round the Orchestrator's design when it has an orbit (the
// constellation): one per project of the configuration (projects[]), in the
// configuration's order, each in that project's own colour. No fixed palette:
// a project without a colour gets the engine's neutral one.
let orbit = [];

// A setup with no project in its configuration gets one dot per project the
// coordinators of the work feed name, else one per coordinator lane.
function feedKeys(coords) {
  const keys = new Set();
  for (const b of coords) {
    for (const p of b.projects || []) {
      const k = designKey(p);
      if (k) keys.add(k);
    }
  }
  if (!keys.size) for (const b of coords) keys.add(designKey(b.name) || 'c' + keys.size);
  return [...keys];
}

/** Takes from the boxes and the configured teams the dots of the orbit, and the coordinators looks are dealt to. */
export function setWorld(boxes, teams) {
  const was = coordinators;
  coordinators = boxes.filter((b) => b.type === 'coordinator');
  // Another set of names may dress the others anew, their stills too.
  if (JSON.stringify(was.map(laneKey).sort()) !== JSON.stringify(coordinators.map(laneKey).sort())) looks++;
  const configured = (teams || []).filter((t) => t && t.project && t.key);
  const next = configured.length
    ? configured.map((t) => ({ key: t.key, color: t.color || '' }))
    : feedKeys(coordinators).map((key) => ({ key, color: '' }));
  if (JSON.stringify(next) !== JSON.stringify(orbit)) looks++;
  orbit = next;
}

function moodOf(b) {
  if (b.needs && b.needs.length) return 'waiting';
  switch (b.state) {
    case 'running':
      return 'working';
    case 'waiting':
      return 'waiting';
    case 'idle':
      return 'sleeping';
    case 'finished':
      return 'happy';
    case 'failed':
    case 'died':
      return 'waiting';
    default:
      return 'calm';
  }
}

function elapsedOf(b, at = now()) {
  const st = ms(b.started);
  if (b.state === 'running' && !isNaN(st)) return shortDuration(Math.max(0, at - st));
  if (b.state !== 'running' && b.type === 'worker') {
    const en = ms(b.ended);
    if (!isNaN(en)) return agoWords(Math.max(0, at - en));
  }
  return '';
}

const taskWords = (b) => (b.type === 'worker' ? '' : b.task || openWords(b.openTasks));

/**
 * A soft curve through the ends of a connection (layout.js gives the elbows).
 * An order's and a request's are drawn from the Orchestrator: the curve ends
 * where that line's horizontal run is, above both chips, and comes down
 * straight, so each chip stands on its own line.
 */
export function softPath(pts, type) {
  const a = pts[0];
  const b = pts[pts.length - 1];
  if (pts.length === 2) return 'M' + a[0] + ' ' + a[1] + 'L' + b[0] + ' ' + b[1];
  // A worker's runs straight down, on the same spot as the others of its
  // coordinator (curves of their own would fray the trunk), and bends softly
  // into its card. (The straight run is written as a curve with no bulge.)
  if (type === 'worker') {
    const y = b[1] - Math.min(b[0] - a[0], b[1] - a[1]);
    return (
      'M' + a[0] + ' ' + a[1] + 'Q' + a[0] + ' ' + (a[1] + y) / 2 + ' ' + a[0] + ' ' + y + 'Q' + a[0] + ' ' + b[1] + ' ' + b[0] + ' ' + b[1]
    );
  }
  // Both leave the Orchestrator straight down, a request farther than its arrow is
  // long, and turn in a round corner; the request's levels off higher than the
  // order's, so the two stay apart.
  const [drop, down] = type === 'vault' ? [G.vaultBus, 8] : [G.bus, 14];
  const by = b[0] - a[0];
  if (Math.abs(by) < 1) return 'M' + a[0] + ' ' + a[1] + 'L' + b[0] + ' ' + b[1];
  const knee = a[1] + drop;
  const r = Math.min(10, Math.abs(by) / 2);
  const level = a[1] + down + r;
  const out = a[0] + Math.sign(by) * r;
  return (
    ['M' + a[0], a[1] + 'L' + a[0], a[1] + down + 'Q' + a[0], level, out, level + 'C' + (a[0] + by / 2), level].join(' ') +
    [' ' + b[0], (level + knee) / 2, b[0], knee + 'L' + b[0], b[1]].join(' ')
  );
}

// Light: a slime that is off screen, or whose worker is over (faded), stands
// still (the engine's own m-paused). The one script loop is the engine's
// shared one that turns the eyes of every slime towards the pointer.
let watcher = /** @type {IntersectionObserver | null} */ (null);
function watch(/** @type {Element} */ node) {
  if (typeof IntersectionObserver !== 'function') return;
  if (!watcher) {
    watcher = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          // A page that is out of sight keeps what it shows: the canvas sets the
          // drawings aside there, and marking them would only style every one of
          // them again on the way back.
          const m = /** @type {HTMLElement | null} */ (e.target.firstElementChild);
          if (!e.isIntersecting && m && e.target.closest('[hidden]') && /** @type {MascotGL} */ (window.MascotGL).of(m)) continue;
          e.target.classList.toggle('sl-off', !e.isIntersecting);
          if (e.isIntersecting && m) /** @type {MascotGL} */ (window.MascotGL).comes(m);
        }
      },
      { rootMargin: '120px' },
    );
  }
  /** @type {IntersectionObserver} */ (watcher).observe(node);
}

// The elements of one box's slime: the words, and the place of its picture.
// The role is shortened where it has too little room; the state and the time
// are always whole. A coordinator and the Orchestrator carry no role there:
// their place says it. A worker's state has its mark before it, as in the
// Professional look.
function partsOf(type, size) {
  const pic = el('span.sl-pic', { 'data-type': type });
  pic.style.width = pic.style.height = size + 'px';
  pic.style.setProperty('--sl-pic', size + 'px');
  const name = el('b.sl-name');
  const roleName = el('span.sl-rn');
  const role = el('span.sl-role', null, roleName);
  const when = el('span.sl-when');
  const mark = el('span.sl-mark', { 'aria-hidden': 'true' });
  const line = el('span.sl-line', null, role, el('span.sl-state', null, mark, when));
  const task = el('span.sl-task');
  const root = el('span.sl-body', { 'data-type': type }, pic, el('span.sl-text', null, name, line, task));
  return { root, pic, name, roleName, when, mark, task };
}

/**
 * One box's slime: its elements, the box as last painted and the picture, when built.
 *
 * @typedef {object} Slime
 * @property {any} Mascots the engine
 * @property {any} box
 * @property {number} size
 * @property {ReturnType<typeof partsOf>} parts
 * @property {HTMLElement | null} mascot
 * @property {string} failed what the box was when its build threw
 * @property {boolean} told whether that was said on the console
 * @property {string} marked the state the mark is drawn for
 * @property {boolean} crowd whether it is one of a crowd, which shows a still until it is built
 * @property {HTMLImageElement | null} still that picture, while it shows
 * @property {() => void} again shows it, when its turn to be made has come
 * @property {any} shownFor the box its still was last shown for
 * @property {number} shownAt and the looks of the page then (restill)
 */

// What of a box its picture is made from.
const madeOf = (b) => JSON.stringify([b.type, b.role, b.lane, b.project, b.name, b.projects, b.state, !!(b.needs && b.needs.length)]);
const over = (state) => ['finished', 'failed', 'died'].includes(state);
const write = (node, text) => {
  if (node.textContent !== text) node.textContent = text;
};

function dress(/** @type {Slime} */ { Mascots, box }, /** @type {HTMLElement} */ mascot) {
  Mascots.setMood(mascot, moodOf(box));
  mascot.classList.toggle('m-paused', over(box.state));
  Mascots.setItem(mascot, lookFor(Mascots, box));
  if (box.type === 'orchestrator') Mascots.setOrbit(mascot, orbit);
}

// A card of a crowd whose slime is not built yet shows the still picture of the
// slime (slime-still.js), in the same place and size.
const appearance = () => document.documentElement.dataset.theme || '';

// What a still is one of: the design and its mood, in this theme and pack, and
// for the Orchestrator the dots of its orbit.
function stillKey(/** @type {Slime} */ { Mascots, box }) {
  const { item, shape } = designFor(Mascots, box);
  const pack = Mascots.themeData && Mascots.themeData();
  const dots = box.type === 'orchestrator' ? orbit.map((d) => d.key + d.color).join() : '-';
  return [appearance(), pack && pack.id, item, shape, moodOf(box), dots].join('|');
}

// Built where the card's picture is, so that the same styles hold for it, and
// taken away again.
function portray(/** @type {Slime} */ s) {
  const mascot = mascotFor(s);
  const host = el('span.sl-rest', null, mascot);
  try {
    dress(s, mascot);
    mascot.setAttribute('data-bench', '');
    s.parts.pic.append(host);
    return atRest(/** @type {Element} */ (mascot.querySelector('svg.m-svg')));
  } finally {
    host.remove();
    s.Mascots.destroy(mascot);
  }
}

// The slimes that show a still: those a change of theme or pack re-shows.
const stilled = /** @type {Set<Slime>} */ (new Set());
// How often the theme, the pack or the orbit have changed: a still shown for a
// box as it is now is not looked up again before that.
let looks = 0;
// Those in the window are asked first, and so made first.
const inWindow = (/** @type {Slime} */ s) => {
  const r = s.parts.pic.getBoundingClientRect();
  return r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
};
const restill = () => {
  looks++;
  fromNextFrame();
  new Set([...[...stilled].filter(inWindow), ...stilled]).forEach(showStill);
};

function stillPicture() {
  const img = /** @type {HTMLImageElement} */ (el('img.sl-still', { alt: '', draggable: 'false' }));
  img.decoding = 'sync';
  const out = (ROOM / 120) * 100;
  Object.assign(img.style, {
    position: 'absolute',
    left: -out + '%',
    top: -out + '%',
    width: 100 + 2 * out + '%',
    height: 100 + 2 * out + '%',
    maxWidth: 'none',
    pointerEvents: 'none',
  });
  return img;
}

// One of a crowd without its slime, unless its still is already that of the box
// as it is now and of the looks of the page.
const due = (/** @type {Slime} */ s) =>
  s.crowd && !s.mascot && s.parts.pic.isConnected && !(s.still && s.shownFor === s.box && s.shownAt === looks);

function pictureOf(/** @type {Slime} */ s) {
  if (!s.still) {
    s.still = stillPicture();
    s.parts.pic.append(s.still);
    stilled.add(s);
  }
  return s.still;
}

function showStill(/** @type {Slime} */ s) {
  if (!due(s)) return;
  try {
    onLooks(restill);
    const theme = appearance();
    // Never one of the theme the page has left, nor one still on its way for what the card was.
    if (s.still) show(s.still, null);
    if (s.still && s.still.dataset.of !== theme) s.still.removeAttribute('src');
    const key = stillKey(s);
    if (!mayHave(key, s.again)) return;
    const still = stillOf(key, () => portray(s));
    const img = pictureOf(s);
    img.dataset.of = theme;
    show(img, still);
    s.shownFor = s.box;
    s.shownAt = looks;
  } catch (err) {
    console.error(err);
  }
}

function hideStill(/** @type {Slime} */ s) {
  s.still?.remove();
  s.still = null;
  stilled.delete(s);
}

function drop(/** @type {Slime} */ s) {
  if (!s.mascot) return;
  const gone = s.mascot;
  s.mascot = null;
  if (watcher) watcher.unobserve(s.parts.pic);
  gone.remove(); // first: letting go of a detached slime styles nothing
  /** @type {MascotGL} */ (window.MascotGL).forget(gone);
  s.Mascots.destroy(gone);
  showStill(s);
}

// Every animation of a slime stays: its moods and idle motion, the items' own
// (springs, floats, spins, the orbit). The eyes of a slime drawn on the agents
// canvas stay still: they do not follow the pointer (every other slime's eyes
// do).
function mascotFor(/** @type {Slime} */ { Mascots, box, size }) {
  const design = designFor(Mascots, box);
  return Mascots.create({
    item: design.item,
    mood: moodOf(box),
    size,
    seed: box.id,
    label: '',
    followPointer: false,
    settles: false, // the diagram does, for the parts outside the box too (canvas-press.js)
    shape: design.shape,
    orbit: box.type === 'orchestrator' ? orbit : undefined,
    // A click on the drawn slime is its own: the engine plays the joyful
    // reaction (happy face, hearts, the jump) and the box stays closed. A click
    // anywhere else in the box (the engine calls this only over the slime) goes
    // on to the box and opens it.
    onClick: (e) => {
      e.preventDefault();
      e.stopPropagation();
    },
  });
}

function build(/** @type {Slime} */ s) {
  if (s.mascot) return;
  try {
    const mascot = (s.mascot = mascotFor(s));
    dress(s, mascot);
    hideStill(s);
    s.parts.pic.append(mascot);
    watch(s.parts.pic);
    /** @type {MascotGL} */ (window.MascotGL).tend(mascot);
    s.failed = '';
  } catch (err) {
    drop(s); // nothing half built stays
    s.failed = madeOf(s.box);
    if (!s.told) console.error(err);
    s.told = true;
  }
}

// Writes the box as it now is; `at` is the moment its run time is counted to.
function paint(/** @type {Slime} */ s, next, at) {
  const box = (s.box = next);
  const { name, roleName, when, mark, task } = s.parts;
  if (s.mascot) dress(s, s.mascot);
  else showStill(s);
  write(name, box.name);
  const word = STATE_WORD[box.state] || box.state;
  const worker = box.type === 'worker';
  write(roleName, worker ? box.role : '');
  const time = elapsedOf(box, at);
  write(when, [word, time].filter(Boolean).join(time === 'just now' ? ' ' : ' · '));
  if (s.marked !== box.state) {
    s.marked = box.state;
    if (worker) mark.dataset.ico = workerIco(box.state);
    mark.innerHTML = worker ? workerMark(box.state) : stateMark(box.state);
  }
  write(task, taskWords(box));
}

// Whether it shows over the cards of the boxes after its own: the canvas paints
// over all of them, and a jump raises the drawing (a box that is over keeps its
// slime to itself).
function above(/** @type {Slime} */ { mascot, box }) {
  if (!mascot) return false;
  const painter = /** @type {MascotGL} */ (window.MascotGL);
  return painter.of(mascot)?.state === 'gl' || (mascot.classList.contains('m-joy') && !over(box.state));
}

// Nothing of a slime is farther from its picture than the picture is wide.
function close(/** @type {Slime} */ s, { clientX: x, clientY: y }) {
  if (!s.mascot) return false;
  const r = s.parts.pic.getBoundingClientRect();
  return x >= r.left - r.width && x <= r.right + r.width && y >= r.top - r.width && y <= r.bottom + r.width;
}

// Whether a click is on the drawing of a still: on the card under it, by its
// picture and not on its words. The drawing and its items reach half a picture
// past the picture's place.
function onStill(/** @type {Slime} */ { parts }, { target, clientX: x, clientY: y }) {
  if (!target.closest('.ag-box')?.contains(parts.root) || onWords(parts.root, x, y)) return false;
  const r = parts.pic.getBoundingClientRect();
  const out = r.width / 2;
  return x >= r.left - out && x <= r.right + out && y >= r.top - out && y <= r.bottom + out;
}

// A click on a still is a click on the slime: it is built at once, and the field
// takes it over at its next look (step).
const pressed = /** @type {Set<any>} */ (new Set());
function wake(/** @type {Slime} */ s, e, handle) {
  if (s.mascot || !s.still || !onStill(s, e)) return;
  build(s);
  if (s.mascot) pressed.add(handle);
}

// Whether a point of the window is on the words of this card: the column right
// of the picture.
function onWords(/** @type {HTMLElement} */ root, x, y) {
  const card = root.getBoundingClientRect();
  const words = /** @type {HTMLElement} */ (root.lastChild).getBoundingClientRect();
  if (x > card.right || y > card.bottom) return false;
  return x >= words.left && y >= card.top;
}

/**
 * The slime part of one box: the words and the place of the picture at once,
 * the picture itself only while the box is in or near the view (build, drop).
 */
export function createSlime(Mascots, b) {
  const size = PIC[b.type] || PIC.worker;
  /** @type {Slime} */
  const s = {
    Mascots,
    box: b,
    size,
    parts: partsOf(b.type, size),
    mascot: null,
    failed: '',
    told: false,
    marked: '',
    crowd: false,
    still: null,
    again: () => showStill(s),
    shownFor: null,
    shownAt: 0,
  };
  const handle = {
    root: s.parts.root,
    built: () => !!s.mascot,
    // Nothing to build: built, or the build threw and the box is as it was then.
    settled: () => !!s.mascot || s.failed === madeOf(s.box),
    build: () => build(s),
    // Has the page style and lay out what was built, so that its cost is paid and counted now.
    measure: () => void s.parts.pic.offsetWidth,
    // One of a crowd shows its still picture whenever it has no slime.
    among: (crowd) => {
      s.crowd = crowd;
      if (crowd) showStill(s);
      else hideStill(s);
    },
    drop: () => drop(s),
    wordsAt: (x, y) => onWords(s.parts.root, x, y),
    above: () => above(s),
    // A click on the diagram: the slime's when something of it is painted
    // there, wherever that is (past its box, over a neighbour). With `near` a
    // few pixels about its parts, and where they were a moment ago, count too.
    press: (e, near) => {
      wake(s, e, handle);
      return close(s, e) && Mascots.press(s.mascot, e, near);
    },
    // Whether such a click would be the slime's, and the click of a press that was.
    // Asking builds nothing: a press may yet be a drag.
    claims: (e, near) => close(s, e) && Mascots.claims(s.mascot, e.clientX, e.clientY, near),
    // Whether a press is on the still of a card that has no slime: the field may
    // build that slime before the click comes.
    onStill: (e) => !s.mascot && !!s.still && onStill(s, e),
    jump: (e) => !!s.mascot && Mascots.press(s.mascot, e, false, true),
    // Teardown: the engine forgets the slime and the picture is no longer watched.
    destroy: () => {
      s.crowd = false;
      pressed.delete(handle);
      drop(s);
      hideStill(s);
    },
    paint: (next, at) => paint(s, next, at),
  };
  return handle;
}

// Which boxes have their slime built: those in the view and in a margin round
// it, so one that a pan or a zoom brings in is there before it is seen. A few
// are built a frame, the ones in view first, and those far away are let go.
// The boxes are kept in squares of the diagram, so a look at the view costs
// what is near it, however many boxes there are elsewhere.
const CELL = 800; // the edge of a square (diagram px)
const NEAR = 0.4; // the margin that is built, in views
const FAR = 0.9; // beyond this margin a slime is let go
const PER_FRAME = 6; // most slimes built in one frame, fewer while frames run long
const HOLD = 8; // and no new one after this long (ms)
// Among many boxes a new drawing costs the frame its styling and layout on top,
// and the frames are long for other reasons too: what is built in one is bounded
// by the time it takes, however fast the screen is, and each waiting card shows
// its still picture meanwhile.
const BUDGET = 4; // ms
const grown = (v, by) => ({ x: v.x - v.w * by, y: v.y - v.h * by, w: v.w * (1 + 2 * by), h: v.h * (1 + 2 * by) });
const meets = (p, v) => p.x < v.x + v.w && p.x + p.w > v.x && p.y < v.y + v.h && p.y + p.h > v.y;
function cells(v, each) {
  for (let i = Math.floor(v.x / CELL); i <= Math.floor((v.x + v.w) / CELL); i++) {
    for (let j = Math.floor(v.y / CELL); j <= Math.floor((v.y + v.h) / CELL); j++) each(i + ',' + j);
  }
}

/**
 * The slimes of the diagram and where the building of them stands.
 *
 * @typedef {object} Field
 * @property {() => { x: number, y: number, w: number, h: number } | null} view
 * @property {Map<any, { x: number, y: number, w: number, h: number }>} at slime -> its box's place
 * @property {Map<string, any[]>} grid "column,row" -> slimes
 * @property {Set<any>} built
 * @property {number} raf
 * @property {number} per how many the next frame builds
 * @property {number} last when the frame before built, 0 when it did not
 * @property {boolean} wait the boxes are new: they are shown before any slime
 * @property {() => void} tick the one function every frame is asked with
 */

// With no slime at all (Professional) a move of the view asks for no frame.
function look(/** @type {Field} */ f) {
  if (!f.raf && (f.at.size || f.built.size)) f.raf = requestAnimationFrame(f.tick);
}

/**
 * Whether one more slime may be begun in this frame, after `n` that took
 * `spent` ms; `per`: how many a frame has among few, whose pace follows the frames.
 */
export function mayBuild(crowd, n, spent, per) {
  if (!n) return true;
  return crowd ? n < PER_FRAME && spent < BUDGET : n < per && spent < HOLD;
}

// Among few the next frame builds fewer while frames run long, more while they are short.
function pace(/** @type {Field} */ f, frame) {
  const took = frame - f.last;
  if (f.last) f.per = took > 38 ? Math.max(2, f.per - 1) : took < 24 ? Math.min(PER_FRAME, f.per + 1) : f.per;
  f.last = 0;
}

function letGo(/** @type {Field} */ f, far) {
  for (const s of f.built) {
    const p = f.at.get(s);
    if (p && meets(p, far)) continue;
    s.drop();
    f.built.delete(s);
  }
}

function wantedIn(/** @type {Field} */ f, near) {
  const wanted = new Set();
  cells(near, (key) => {
    for (const s of f.grid.get(key) || []) if (!s.settled() && meets(f.at.get(s), near)) wanted.add(s);
  });
  return wanted;
}

// In view before the margin, then from the middle outwards.
function nearestFirst(/** @type {Field['at']} */ at, wanted, v) {
  const cx = v.x + v.w / 2;
  const cy = v.y + v.h / 2;
  return [...wanted]
    .map((s) => {
      const p = /** @type {{ x: number, y: number, w: number, h: number }} */ (at.get(s));
      return { s, far: (meets(p, v) ? 0 : 1e12) + (p.x + p.w / 2 - cx) ** 2 + (p.y + p.h / 2 - cy) ** 2 };
    })
    .sort((a, b) => a.far - b.far);
}

// As many as this frame may (mayBuild). Says how many.
function buildSome(/** @type {Field} */ f, order) {
  const began = performance.now();
  const crowd = isCrowd(f.at.size);
  let n = 0;
  while (n < order.length && mayBuild(crowd, n, performance.now() - began, f.per)) {
    const { s } = order[n++];
    f.built.add(s);
    try {
      s.build();
      if (crowd) s.measure();
    } catch (err) {
      console.error(err);
    }
  }
  return n;
}

function step(/** @type {Field} */ f) {
  f.raf = 0;
  const v = f.view();
  if (!v) return;
  if (f.wait) {
    f.wait = false;
    look(f);
    return;
  }
  const frame = performance.now();
  pace(f, frame);
  for (const s of pressed) {
    if (!f.at.has(s)) continue;
    pressed.delete(s);
    f.built.add(s);
  }
  const near = grown(v, NEAR);
  letGo(f, grown(v, FAR));
  const wanted = wantedIn(f, near);
  if (!wanted.size) return;
  const order = nearestFirst(f.at, wanted, v);
  if (buildSome(f, order) < order.length) {
    f.last = frame;
    look(f);
  }
}

// The boxes as they are now: [slime, { x, y, w, h }] each.
function place(/** @type {Field} */ f, list) {
  f.wait = !f.built.size;
  f.at = new Map(list);
  const crowd = isCrowd(f.at.size);
  /** @type {MascotGL | undefined} */ (window.MascotGL)?.crowd(crowd);
  for (const s of f.at.keys()) s.among(crowd);
  f.grid = new Map();
  for (const [s, p] of f.at) {
    cells(p, (key) => {
      const c = f.grid.get(key);
      if (c) c.push(s);
      else f.grid.set(key, [s]);
    });
  }
  for (const s of f.built) if (!f.at.has(s)) f.built.delete(s);
  look(f);
}

/**
 * Builds and lets go of the slimes as the diagram is moved. view(): the part of
 * the diagram on screen { x, y, w, h }, or null while the canvas is out of sight.
 */
export function createSlimeField(view) {
  /** @type {Field} */
  const f = { view, at: new Map(), grid: new Map(), built: new Set(), raf: 0, per: 4, last: 0, wait: false, tick: () => step(f) };
  return {
    look: () => look(f),
    place: (list) => place(f, list),
  };
}
