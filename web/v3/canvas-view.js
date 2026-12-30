// The view of the Agents diagram: where it lies and how large, painted sharp at its
// zoom, and the ways to move it (canvas.js).

import { prefs, reducedMotion } from '../app/util.js';
import { followTip } from './canvas-hover.js';
import { makeUp } from './canvas-fit.js';
import { isCrowd } from './facts.js';

/** @typedef {import('./canvas.js').Diagram} Diagram */

const K_MIN = 0.25;
const K_MAX = 2.2;
const REST = 120; // ms without a step after which the view stands still
// A zoom is also drawn anew on its way, each time it has gone this far, so that
// its words stay sharp, as far as no frame is late for it: many cards in farther
// steps and only on the way in, Professional ones in the farthest, as theirs cost
// a longer frame (what is painted is enlarged by the step and a turn of the wheel
// more). Out from a zoom larger than life many are drawn once: at life size,
// before more of them comes into view to be painted at the zoom it came from.
const STEP = 1.25;
const STEP_MANY = { slimes: 1.33, professional: 1.6 };
const LEAVES = 0.8; // of the zoom it is painted at: such a zoom out has begun

/** Whether the main pointer is a finger. */
export const coarse = window.matchMedia('(pointer: coarse)');

/** The size of the diagram's window. */
export const size = (/** @type {Diagram} */ cv) => ({ w: cv.root.clientWidth || 1, h: cv.root.clientHeight || 1 });
function draw(/** @type {Diagram} */ cv, k = cv.view.k) {
  if (cv.drawnK === k) return;
  cv.drawnK = k;
  cv.sheet.style.transform = 'scale(' + 1 / cv.drawnK + ')';
  cv.drawing.style.transform = 'scale(' + cv.drawnK + ')';
  cv.turns.style.setProperty('--k', String(cv.drawnK));
}

// On the way, once a frame at most: a wheel may turn several times in one.
function onWay(/** @type {Diagram} */ cv, k) {
  if (cv.drew) return;
  cv.drew = requestAnimationFrame(() => (cv.drew = 0));
  draw(cv, k);
}

/** Between two pixels of the screen a layer would be blurred. */
export const onPixels = (v) => {
  const d = window.devicePixelRatio || 1;
  return { x: Math.round(v.x * d) / d, y: Math.round(v.y * d) / d, k: v.k };
};

/**
 * Once the view stands still, whatever moved it, it is drawn at its own zoom.
 * Another screen has other pixels (tick looks for one: not every change of it is
 * told): they are taken from where the view was before, so that the way back
 * leads to the same place.
 */
export function rest(/** @type {Diagram} */ cv) {
  const from = cv.stood && cv.stood.x === cv.view.x && cv.stood.y === cv.view.y ? cv.stood.from : { x: cv.view.x, y: cv.view.y };
  const { x, y } = onPixels(from);
  cv.stood = { x, y, from, density: window.devicePixelRatio };
  if (x !== cv.view.x || y !== cv.view.y) {
    cv.view = { x, y, k: cv.view.k };
    put(cv);
  }
  draw(cv);
}

function put(/** @type {Diagram} */ cv) {
  cv.world.style.transform = 'translate(' + cv.view.x + 'px,' + cv.view.y + 'px) scale(' + cv.view.k + ')';
  // Far out the dots would crowd the small cards: every second one is left out.
  const s = 28 * cv.view.k * (cv.view.k < 0.5 ? 2 : 1);
  cv.dots.style.backgroundSize = s + 'px ' + s + 'px';
  cv.dots.style.backgroundPosition = cv.view.x + 'px ' + cv.view.y + 'px';
  // The slimes painted over the diagram follow in the same frame.
  if (window.MascotGL) window.MascotGL.moved(K_MAX / cv.view.k);
}

function keepSharp(/** @type {Diagram} */ cv) {
  const far = cv.view.k / cv.drawnK,
    few = !isCrowd(cv.boxEls.size);
  if (few ? far < 1 / STEP || far > STEP : far > STEP_MANY[cv.skin === 'slimes' ? 'slimes' : 'professional']) onWay(cv, cv.view.k);
  else if (!few && cv.drawnK > 1 && far < LEAVES) onWay(cv, 1);
}

/** Shows the view as it is now, and keeps it for the next start. */
export function apply(/** @type {Diagram} */ cv) {
  put(cv);
  cv.zoomWord.textContent = Math.round(cv.view.k * 100) + '%';
  if (!cv.drawnK) draw(cv);
  else keepSharp(cv);
  clearTimeout(cv.restT);
  cv.restT = setTimeout(rest, REST, cv);
  cv.slimes.look();
  followTip(cv);
  clearTimeout(cv.saveT);
  cv.saveT = setTimeout(() => {
    const own = cv.beside.home() || cv.view; // not the place beside a panel, which goes with it
    if (cv.touched) prefs.set('agents.view3', { x: Math.round(own.x), y: Math.round(own.y), k: +own.k.toFixed(3) });
  }, 400);
}

/** The owner moves the diagram: its place is theirs from then on, also while a panel is open. */
export function take(/** @type {Diagram} */ cv) {
  cv.touched = true;
  cv.beside.leave();
}

/** A zoom within the limits. */
export const clampK = (k) => Math.min(K_MAX, Math.max(K_MIN, k));
const SEEN = { w: 80, h: 60 }; // px of a card that the owner's hand leaves in sight
const within = (v, from, to) => Math.min(to, Math.max(from, v));

/**
 * The place nearest to x, y at zoom k at which one card is in sight, left of any
 * panel: 80 px of its width and 60 px of its height, all of a smaller one. It
 * holds for the owner's hand and a saved view; a view the code sets is not asked.
 */
export function inSight(/** @type {Diagram} */ cv, x, y, k) {
  const { w, h } = size(cv);
  const free = cv.beside.strip()?.w ?? w;
  let best = { x, y },
    least = Infinity;
  for (const p of cv.lay?.pos.values() || []) {
    const cw = p.w * k,
      ch = p.h * k;
    const nw = Math.min(SEEN.w, cw, free),
      nh = Math.min(SEEN.h, ch, h);
    const to = { x: within(x, nw - cw - p.x * k, free - nw - p.x * k), y: within(y, nh - ch - p.y * k, h - nh - p.y * k) };
    const away = Math.hypot(to.x - x, to.y - y);
    if (away >= least) continue;
    best = to;
    least = away;
    if (!away) break;
  }
  return best;
}

/** After a zoom of the owner's that left no card in sight: back to where one is. */
export function pullBack(/** @type {Diagram} */ cv) {
  // Of a diagram out of the layout there is no size to judge by.
  if (cv.drag || cv.pinch || cv.going || !cv.root.clientWidth) return;
  const { x, y, k } = cv.view;
  const to = inSight(cv, x, y, k);
  if (Math.hypot(to.x - x, to.y - y) > 0.5) animate(cv, { ...to, k });
}

/** To that zoom at once; the place under sx, sy (px of the window) stays there. */
export function zoomAt(/** @type {Diagram} */ cv, k2, sx, sy) {
  makeUp(cv);
  k2 = clampK(k2);
  const f = k2 / cv.view.k;
  cv.view.x = sx - (sx - cv.view.x) * f;
  cv.view.y = sy - (sy - cv.view.y) * f;
  cv.view.k = k2;
  take(cv);
  apply(cv);
}

/** Smoothly to `f` times the zoom, about the middle. */
export function zoomBy(/** @type {Diagram} */ cv, f) {
  makeUp(cv);
  const { w, h } = size(cv);
  const k2 = clampK(cv.view.k * f);
  const g = k2 / cv.view.k;
  take(cv);
  animate(cv, { ...inSight(cv, w / 2 - (w / 2 - cv.view.x) * g, h / 2 - (h / 2 - cv.view.y) * g, k2), k: k2 });
}

/** Stops a running pan or zoom where it is. */
export function halt(/** @type {Diagram} */ cv) {
  cancelAnimationFrame(cv.anim);
  cv.going = null;
}

/** Smoothly to that view. */
export function animate(/** @type {Diagram} */ cv, to) {
  halt(cv);
  followTip(cv);
  to = onPixels(to);
  if (reducedMotion.matches) {
    cv.view = to;
    apply(cv);
    return;
  }
  cv.going = to;
  const t0 = performance.now();
  const f0 = { ...cv.view };
  const step = (t) => {
    // the time of the frame may lie before t0: no step the other way first
    const p = Math.max(0, Math.min(1, (t - t0) / 300));
    const e = 1 - Math.pow(1 - p, 3);
    cv.view = { x: f0.x + (to.x - f0.x) * e, y: f0.y + (to.y - f0.y) * e, k: f0.k + (to.k - f0.k) * e };
    apply(cv);
    if (p < 1) cv.anim = requestAnimationFrame(step);
    else cv.going = null;
  };
  cv.anim = requestAnimationFrame(step);
}

/** Moves the diagram by that many px, as far as a card stays in sight. */
export function panBy(/** @type {Diagram} */ cv, dx, dy) {
  makeUp(cv);
  halt(cv);
  Object.assign(cv.view, inSight(cv, cv.view.x + dx, cv.view.y + dy, cv.view.k));
  take(cv);
  apply(cv);
}

/** A pan that puts a place of the diagram (diagram px) in the middle. */
export function centreAt(/** @type {Diagram} */ cv, x, y) {
  makeUp(cv);
  const { w, h } = size(cv);
  const { k } = cv.going || cv.view; // a zoom under way still ends where it was asked to
  take(cv);
  animate(cv, { k, x: w / 2 - x * k, y: h / 2 - y * k });
}

/** A pan that puts a card in the middle. */
export function centreOn(/** @type {Diagram} */ cv, id) {
  const p = cv.lay && cv.lay.pos.get(id);
  if (p) centreAt(cv, p.x + p.w / 2, p.y + p.h / 2);
}

/**
 * While a finger or the mouse holds the diagram, and right after, it does not
 * move by itself: what a change asks for meanwhile is done then, if it still is.
 */
export const inHand = (/** @type {Diagram} */ cv) => !!cv.drag || !!cv.pinch || !!cv.lettingGo;
