// Where the Agents diagram's view comes to rest by itself: as a whole, at a zoom its
// words can be read at, in a window of another size, while the team changes and
// beside an open panel (canvas.js).

import { prefs } from '../app/util.js';
import { createBeside } from './beside.js';
import { G, G_PRO } from './layout.js';
import { TITLE_LINE } from './pro-title.js';
import { animate, apply, clampK, coarse, halt, inHand, inSight, onPixels, size } from './canvas-view.js';

/** @typedef {import('./canvas.js').Diagram} Diagram */
/** @typedef {import('./canvas.js').Lay} Lay */

const FIT_MAX = 1.25; // a big screen fits the team larger than life size, up to here
const FIT_MAX_PRO = 1.5; // the Professional cards are compact, so they may grow more
// The smallest font of a card (px at zoom 100%, agents.css and agents-pro.css).
const CARD_WORD = 14;
const CARD_WORD_PRO = 12;
// The words of the first view are read at 10 px on the screen or more, 11 in a
// Slimes window this wide. Where a little smaller shows every card whole the view
// starts so, by 15 % at most and with no word under 8.5 px, 9.4 in a window this
// wide, in either look. Else it stays at the reading zoom while only workers run
// out, and they are reached by panning. A coordinator or the Orchestrator is never
// cut: where one would be, the view starts as the Fit button shows it. Where the
// columns of workers are so high that its names would be under 5 px then, the
// coordinators stay whole, the zoom follows the width and the workers run out
// below.
const WIDE = 1440;
const A_LITTLE = 0.85;
const WORD_LEAST = 8.5;
const WORD_LEAST_WIDE = 9.4;
const EDGE = 14; // px round the cards of such a view, and between them and the zoom buttons
const NAME_LEAST = 5; // px on the screen of the smallest card name before columns run out below
// Smallest card name font size in px at 100% zoom (agents.css and agents-pro.css).
const NAME_SIZE = { slimes: 15, professional: 14 };
// A change of the team moves a view nobody moved only where it must, or where the
// team could be this much larger. The view it takes then has room for this many
// workers more in a column: so many may start one by one without another change
// of zoom, and after so many ending it is not yet worth a larger one.
const LARGER = 1.25;
const SPARE = 3;
// On a small screen under a finger the view starts no smaller than this, so that
// a card's smallest word shows at 11 px or more.
const READ_K = 1;
const READ_K_PRO = 1;
const SMALL_SIDE = 600; // a screen whose shorter side is under this is small

// more: px of the diagram kept free under its columns, in this and what follows.
function fitTarget(/** @type {Diagram} */ cv, more = 0) {
  const { w, h } = size(cv);
  const { width, height } = /** @type {Lay} */ (cv.lay);
  const pad = 28;
  const tall = height + more;
  const k = clampK(Math.min((w - pad * 2) / width, (h - pad * 2) / tall, cv.skin === 'professional' ? FIT_MAX_PRO : FIT_MAX));
  // Professional: the diagram hangs from the top with a small margin; Slimes stays centred.
  const at = (/** @type {number} */ k) => {
    const y = cv.skin === 'professional' ? 8 : Math.max(pad, (h - tall * k) / 2);
    return { k, x: (w - width * k) / 2, y };
  };
  return onPhone() ? at(k) : clearOfButtons(cv, k, at, cardBounds(cv, more), more);
}

// A small screen under a finger.
const onPhone = () => coarse.matches && Math.min(window.innerWidth, window.innerHeight) < SMALL_SIDE;

// The cards' own bounds with the tags on them, in px of the diagram.
function cardBounds(/** @type {Diagram} */ cv, more = 0) {
  let l = Infinity,
    t = Infinity,
    r = -Infinity,
    b = -Infinity;
  for (const id of /** @type {Lay} */ (cv.lay).pos.keys()) {
    const p = /** @type {NonNullable<ReturnType<typeof reachOf>>} */ (reachOf(cv, id));
    l = Math.min(l, p.x);
    t = Math.min(t, p.y);
    r = Math.max(r, p.x + p.w);
    b = Math.max(b, p.y + p.h);
  }
  return { l, t, r, b: b + more };
}

// Whether a card at that place lies under the zoom buttons.
function isUnder(/** @type {Diagram} */ cv, to, p, more = 0) {
  const { offsetLeft, offsetWidth, offsetTop } = cv.controls;
  return to.x + p.x * to.k < offsetLeft + offsetWidth && to.y + (p.y + p.h + more) * to.k > offsetTop;
}

// That view, moved right or up just so far that no card is under the zoom buttons;
// null where the window has not so much room beside or above the cards.
function offButtons(/** @type {Diagram} */ cv, to, c, more = 0) {
  const right = cv.controls.offsetLeft + cv.controls.offsetWidth + EDGE,
    floor = cv.controls.offsetTop - EDGE;
  let aside = 0,
    up = 0;
  for (const p of /** @type {Lay} */ (cv.lay).pos.values()) {
    if (!isUnder(cv, to, p, more)) continue;
    aside = Math.max(aside, right - (to.x + p.x * to.k));
    up = Math.max(up, to.y + (p.y + p.h + more) * to.k - floor);
  }
  if (!aside) return to;
  if (to.x + c.r * to.k + aside <= size(cv).w - EDGE) return { ...to, x: to.x + aside };
  return to.y + c.t * to.k - up >= EDGE ? { ...to, y: to.y - up } : null;
}

// The largest view from zoom k down with no card under the zoom buttons; at(k):
// where the diagram stands at a zoom.
function clearOfButtons(/** @type {Diagram} */ cv, k, at, c, more = 0) {
  let to = offButtons(cv, at(k), c, more);
  while (!to && clampK(k * 0.995) < k) to = offButtons(cv, at((k = clampK(k * 0.995))), c, more);
  return to || at(k);
}

// Whether every card is whole at that place, none of them under the zoom buttons.
function showsAll(/** @type {Diagram} */ cv, to, c, more = 0) {
  const { w, h } = size(cv);
  const left = to.x + c.l * to.k,
    bottom = to.y + c.b * to.k;
  if (left < 0 || to.x + c.r * to.k > w || to.y + c.t * to.k < 0 || bottom > h) return false;
  return ![...(cv.lay?.pos.values() || [])].some((p) => isUnder(cv, to, p, more));
}

// The largest view, no larger than life, with every card whole and none under the zoom buttons.
function allClear(/** @type {Diagram} */ cv, c, more) {
  const { w, h } = size(cv);
  const wide = c.r - c.l,
    tall = c.b - c.t;
  const k = clampK(Math.min((w - EDGE * 2) / wide, (h - EDGE * 2) / tall, 1));
  const at = (/** @type {number} */ k) => ({ k, x: (w - wide * k) / 2 - c.l * k, y: (h - tall * k) / 2 - c.t * k });
  return clearOfButtons(cv, k, at, c, more);
}

// The view its words are read at, or the one a little smaller that shows every card.
function readTarget(/** @type {Diagram} */ cv, at, more) {
  const c = cardBounds(cv, more);
  if (showsAll(cv, at, c, more)) return at;
  const all = allClear(cv, c, more);
  const word = cv.skin === 'professional' ? CARD_WORD_PRO : CARD_WORD;
  const least = Math.max(at.k * A_LITTLE, (window.innerWidth >= WIDE ? WORD_LEAST_WIDE : WORD_LEAST) / word);
  return all.k >= least && showsAll(cv, all, c, more) ? all : at;
}

// The zoom the smallest word of a card is read at: 10 px, 11 in a wide Slimes window
// (rounded up to a whole percent, so that the word is not a hair under).
function readZoom(/** @type {boolean} */ pro) {
  const least = pro ? 10 / CARD_WORD_PRO : (window.innerWidth >= WIDE ? 11 : 10) / CARD_WORD;
  return Math.ceil(least * 100 - 1e-9) / 100;
}

// Whether a coordinator or the Orchestrator is not whole there, or lies under the zoom buttons.
function cutsLead(/** @type {Diagram} */ cv, to) {
  const { w, h } = size(cv);
  return [...cv.boxEls].some(([id, e]) => {
    const p = e.box.type !== 'worker' && cv.lay?.pos.get(id);
    if (!p) return false;
    const x = to.x + p.x * to.k,
      y = to.y + p.y * to.k;
    return x < 0 || y < 0 || x + p.w * to.k > w || y + p.h * to.k > h || isUnder(cv, to, p);
  });
}

// Where a view of the zoom `read` at would cut a coordinator or the Orchestrator.
function wholeTeam(/** @type {Diagram} */ cv, read, all) {
  return NAME_SIZE[cv.skin === 'slimes' ? 'slimes' : 'professional'] * all.k < NAME_LEAST ? widthTarget(cv, read, all) : all;
}

// The view whose zoom follows the width, hung from the top: the workers run out
// below. No larger than the zoom `read` at, smaller where that keeps the
// coordinators and the Orchestrator whole; `all` where that is no gain.
function widthTarget(/** @type {Diagram} */ cv, read, all) {
  const { w } = size(cv);
  const { width } = /** @type {Lay} */ (cv.lay);
  const at = (/** @type {number} */ k) => ({ k, x: (w - width * k) / 2, y: 8 });
  let k = clampK(Math.min(read, (w - 28 * 2) / width));
  while (k > all.k && cutsLead(cv, at(k))) k *= 0.99;
  return k > all.k ? at(k) : all;
}

// The box that matters most: one that needs the owner, the Orchestrator, one that runs.
const foremost = (/** @type {AgentBox[]} */ boxes) =>
  boxes.find((b) => b.needs && b.needs.length) ||
  boxes.find((b) => b.type === 'orchestrator') ||
  boxes.find((b) => b.state === 'running') ||
  boxes[0];

// That box in the middle, but the diagram never starts lower than its own top.
function firstAt(/** @type {Diagram} */ cv, /** @type {number} */ k) {
  const { pos } = /** @type {Lay} */ (cv.lay);
  if (!pos.has(cv.first)) cv.first = foremost(cv.data ? cv.data.boxes : [])?.id; // a layout was made from data
  const p = pos.get(cv.first);
  if (!p) return null;
  const { w, h } = size(cv);
  return { k, x: w / 2 - (p.x + p.w / 2) * k, y: Math.min(8, h / 2 - (p.y + p.h / 2) * k) };
}

// Where an untouched view rests, until the whole team is asked for: the whole
// team where its words can be read at that zoom, or nearly. Else the zoom they
// can be read at, the diagram in the middle sideways and hung from the top, unless
// that cuts a coordinator or the Orchestrator: then the whole team, as Fit shows
// it, or where its names would be too small then, as wide as the window. On a
// small screen under a finger, the box that matters most.
const restTarget = (/** @type {Diagram} */ cv, more = 0) => onPixels(restingAt(cv, more));
function restingAt(/** @type {Diagram} */ cv, more) {
  const all = fitTarget(cv, more);
  if (cv.whole) return all;
  const pro = cv.skin === 'professional';
  const phone = onPhone();
  const k = phone ? (pro ? READ_K_PRO : READ_K) : readZoom(pro);
  if (all.k >= k) return all;
  if (phone) return firstAt(cv, k) || all;
  const { w, h } = size(cv);
  const drawn = /** @type {Lay} */ (cv.lay);
  const at = { k, x: (w - drawn.width * k) / 2, y: pro ? 8 : Math.max(8, (h - (drawn.height + more) * k) / 2) };
  const to = readTarget(cv, at, more);
  return to === at && cutsLead(cv, at) ? wholeTeam(cv, k, all) : to;
}

const coordsOf = (/** @type {Diagram} */ cv) => [...cv.boxEls].filter(([, e]) => e.box.type === 'coordinator').map(([id]) => id);

// What the diagram rests at by itself, and of the team it showed there: a later
// change of the team is judged by it.
function noteTeam(/** @type {Diagram} */ cv, view) {
  cv.team = { view, skin: cv.skin, coords: coordsOf(cv), all: showsAll(cv, view, cardBounds(cv)) };
}

// The px that many more workers in a column take (a Professional worker may take two title lines).
const spareRoom = (/** @type {Diagram} */ cv) => {
  const pro = cv.skin === 'professional';
  const g = pro ? G_PRO : G;
  return SPARE * (g.worker.h + (pro ? TITLE_LINE : 0) + g.workerGap);
};

// The view a changed team is offered: with room to spare, or the plain resting
// one where that room alone would let cards run out.
function offer(/** @type {Diagram} */ cv) {
  const c = cardBounds(cv);
  const plain = restTarget(cv),
    spare = restTarget(cv, spareRoom(cv));
  return { to: showsAll(cv, plain, c) && !showsAll(cv, spare, c) ? plain : spare, plain };
}

// Whether a team that need not get smaller moves from `from`: where it would be
// that much larger, both in `to` and as it stands, in `plain`, or where the
// plain view shows every card and `from` does not.
function gains(/** @type {Diagram} */ cv, { to, plain }, from) {
  if (to.k >= from.k * LARGER && plain.k >= from.k * LARGER) return true;
  const c = cardBounds(cv);
  return showsAll(cv, plain, c) && !showsAll(cv, from, c);
}

// Where a view nobody moved goes from `from` now that the team has changed; null:
// it stays. It gets smaller only where a coordinator would be cut, or a card of a
// team that was whole or is now, and larger only where it could be by a quarter. A
// coordinator that goes gives its room back: the rest stand in the middle again,
// with room for more workers where that is no smaller, else as a first view.
function forTeam(/** @type {Diagram} */ cv, from) {
  const was = /** @type {NonNullable<Diagram['team']>} */ (cv.team);
  const offered = offer(cv),
    { to, plain } = offered;
  if (cutsLead(cv, from)) return to;
  if (was.coords.some((id) => !cv.lay?.pos.has(id))) return to.k >= from.k ? to : plain;
  const c = cardBounds(cv);
  if (was.all && !showsAll(cv, from, c)) return to.k <= from.k || to.k >= from.k * LARGER || showsAll(cv, to, c) ? to : null;
  return gains(cv, offered, from) ? to : null;
}

/** Fits the view again as if nobody had moved it; `all`: the whole team from now on. */
export function fit(/** @type {Diagram} */ cv, smooth, all = false) {
  if (!cv.lay || !cv.lay.width) return;
  // The owner's Fit while a change waits: the look from before it moves no card after.
  if (all && cv.late) cv.beside.forget();
  if (!cv.drag && !cv.pinch) cv.late = null; // it is made for the room as it is now
  cv.touched = false;
  cv.beside.leave();
  if (all) cv.whole = true;
  prefs.set('agents.view3', null);
  const to = restTarget(cv);
  noteTeam(cv, to);
  if (smooth) return animate(cv, to);
  setAtOnce(cv, to);
}

// A view set at once ends a glide that runs, which would else draw over it.
function setAtOnce(/** @type {Diagram} */ cv, to) {
  halt(cv);
  cv.view = to;
  apply(cv);
}

/** The diagram is shown again, or its window has another size: a view nobody moved fits it. */
export function refit(/** @type {Diagram} */ cv) {
  if (cv.lay && !cv.touched && !cv.beside.moved()) fit(cv, false);
  else apply(cv);
}

// A card with the tag that hangs on it, in px of the diagram.
function reachOf(/** @type {Diagram} */ cv, id) {
  const p = cv.lay && cv.lay.pos.get(id);
  if (!p) return null;
  const tag = /** @type {HTMLElement | null | undefined} */ (cv.boxEls.get(id)?.el.querySelector('.ag-need'));
  if (!tag) return p;
  const up = Math.max(0, -tag.offsetTop),
    out = Math.max(0, tag.offsetLeft + tag.offsetWidth - p.w);
  return { x: p.x, y: p.y - up, w: p.w + out, h: p.h + up };
}

/**
 * A change of the room (window, full screen, anything beside the canvas): an
 * untouched view fits it, a moved one keeps its zoom and its middle.
 */
function resized(/** @type {Diagram} */ cv, dw, dh) {
  if (cv.touched) {
    const to = cv.going;
    cv.view.x += dw / 2;
    cv.view.y += dh / 2;
    cv.beside.shift(dw / 2, dh / 2);
    // A pan or zoom under way ends as much farther, instead of drawing over the change.
    if (to) animate(cv, { k: to.k, x: to.x + dw / 2, y: to.y + dh / 2 });
  } else {
    halt(cv);
    const to = restTarget(cv);
    noteTeam(cv, to);
    if (to.x === cv.view.x && to.y === cv.view.y && to.k === cv.view.k) return;
    cv.view = to;
  }
  apply(cv);
}

const moves = (to, from) => Math.abs(to.k - from.k) > 0.001 || Math.abs(to.x - from.x) > 1 || Math.abs(to.y - from.y) > 1;

/**
 * The cards are drawn anew. A view nobody moved holds still while the team
 * allows it, and else glides where the diagram fits now. A team seen for the
 * first time or in another look, and one on a small screen, is fitted at once.
 */
export function followFit(/** @type {Diagram} */ cv) {
  openWithin(cv);
  cv.unfit = inHand(cv);
  if (cv.unfit || leftAlone(cv)) return;
  if (!knows(cv)) return fitAtOnce(cv);
  const from = cv.going || cv.view;
  const to = forTeam(cv, from);
  noteTeam(cv, to || from);
  if (to && moves(to, from)) animate(cv, to);
}

// A view saved with no card in sight (in a larger window, of another team) opens with one.
function openWithin(/** @type {Diagram} */ cv) {
  if (!cv.saved || !cv.lay?.width || !cv.root.clientWidth) return;
  cv.saved = false;
  Object.assign(cv.view, inSight(cv, cv.view.x, cv.view.y, cv.view.k));
  apply(cv);
}

// The owner's view, or a diagram out of sight, which is fitted when it is shown (refit).
const leftAlone = (/** @type {Diagram} */ cv) => cv.touched || cv.beside.moved() || !cv.root.clientWidth;

// Whether a change of the team can be judged by what was seen before.
const knows = (/** @type {Diagram} */ cv) => !!cv.team?.coords.length && cv.team.skin === cv.skin && !onPhone();

function fitAtOnce(/** @type {Diagram} */ cv) {
  const to = restTarget(cv);
  noteTeam(cv, to);
  halt(cv); // also where the view is there now: a glide would lead away
  if (moves(to, cv.view)) setAtOnce(cv, to);
}

// Where the diagram rests once a panel has closed: where it stood before, while the team allows it.
function restAgain(/** @type {Diagram} */ cv) {
  const stood = knows(cv) ? cv.team?.view : null;
  const to = stood ? forTeam(cv, stood) || stood : restTarget(cv);
  noteTeam(cv, to);
  return to;
}

// Whether there is something to keep in place: a view that was moved in a room
// that is known, or a team that is drawn.
const placed = (/** @type {Diagram} */ cv, /** @type {Diagram['room']} */ was) => (cv.touched ? !!was : !!cv.lay && !!cv.lay.width);

// The window of the diagram has that size now; a hidden one has none.
function roomIs(/** @type {Diagram} */ cv, /** @type {number} */ w, /** @type {number} */ h) {
  const was = cv.room;
  if (!w || !h || (was && was.w === w && was.h === h)) return;
  cv.room = { w, h };
  openWithin(cv);
  cv.slimes.look();
  if (!placed(cv, was)) return;
  const held = cv.beside.held(),
    from = was || cv.room;
  if (inHand(cv)) keepLate(cv, w - from.w, h - from.h);
  else resized(cv, w - from.w, h - from.h);
  cv.beside.keep(held);
}

// A change that waits, with those that wait already.
function keepLate(/** @type {Diagram} */ cv, /** @type {number} */ dw, /** @type {number} */ dh) {
  const { w, h } = cv.late || { w: 0, h: 0 };
  cv.late = { w: w + dw, h: h + dh };
}

/**
 * Makes up for a change that waited, once nothing holds the diagram: when its time
 * has come, or before the owner moves the diagram again, who sees the new room.
 */
export function makeUp(/** @type {Diagram} */ cv) {
  if (!cv.late || cv.drag || cv.pinch) return;
  const { w, h } = cv.late;
  cv.late = null;
  // A move before the wait ends is the owner's: the change that waited moves no card after it.
  if (cv.lettingGo) cv.beside.forget();
  // Beside a panel, that move starts from what is seen, not from the rest view.
  if (cv.lettingGo && !cv.touched && cv.beside.moved()) return;
  resized(cv, w, h);
}

/**
 * Follows the size of the diagram's window. The observer runs after layout and
 * before paint, at most once a frame. While the diagram is held or just let go,
 * the change is made up for once it is let go.
 */
export function watchRoom(/** @type {Diagram} */ cv) {
  if (typeof ResizeObserver === 'function')
    new ResizeObserver(() => roomIs(cv, cv.root.clientWidth, cv.root.clientHeight)).observe(cv.root);
}

/** What keeps the opened card beside its panel. */
export const besideOf = (/** @type {Diagram} */ cv) =>
  createBeside({
    root: cv.root,
    buttons: cv.controls,
    card: (id) => reachOf(cv, id),
    target: () => cv.going || cv.view,
    rest: () => (cv.touched ? cv.view : null),
    busy: () => inHand(cv),
    go(to, smooth) {
      const end = to || (cv.lay && cv.lay.width ? restAgain(cv) : cv.view);
      if (smooth) return animate(cv, end);
      halt(cv);
      cv.view = onPixels(end);
      apply(cv);
    },
  });
