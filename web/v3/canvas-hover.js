// What the Agents diagram says and lights under the pointer and for the keyboard's
// focus: the hover box and the highlight (canvas.js).

import { el, now, since } from '../app/util.js';
import { factsOf } from './facts.js';

/** @typedef {import('./canvas.js').Diagram} Diagram */

// A line of the tip is a text, or texts and times ({ since, words }) that count on while shown.
function said(/** @type {Diagram} */ cv, /** @type {string | AgentAge} */ p) {
  if (typeof p === 'string') return p;
  // a running time is held for every page of this section (util.js)
  if (!cv.awayAt || p.words === 'for') return since(p.since, p.words);
  // worded as at the last reading, and left so
  const still = since(p.since + now() - cv.awayAt, p.words);
  delete still.dataset.words;
  return still;
}

// Where the tip of a Professional line's chip may stand, best first: above it,
// below, beside it, then above or below from either of its ends.
function places(/** @type {DOMRect} */ r, tw, th) {
  const mid = r.left + r.width / 2 - tw / 2,
    level = r.top + r.height / 2 - th / 2;
  const over = r.top - th - 8,
    under = r.bottom + 8;
  return [
    [mid, over],
    [mid, under],
    [r.right + 8, level],
    [r.left - tw - 8, level],
    ...[r.left, r.right - tw].flatMap((x) => [
      [x, over],
      [x, under],
    ]),
  ];
}

// The first of those places in the diagram's window at which the tip covers no
// other chip and no name; nothing where there is none.
function freePlace(/** @type {Diagram} */ cv, /** @type {Element} */ target, r, rr, tw, th) {
  const taken = [...cv.root.querySelectorAll('.ag-llabel, .ag-name')].filter((n) => n !== target).map((n) => n.getBoundingClientRect());
  return places(r, tw, th).find(
    ([x, y]) =>
      x >= rr.left + 8 &&
      x + tw <= rr.right - 8 &&
      y >= rr.top + 8 &&
      y + th <= rr.bottom - 8 &&
      !taken.some((t) => t.width && t.left < x + tw && t.right > x && t.top < y + th && t.bottom > y),
  );
}

// Above the node, or below where there is no room (a Professional chip's: where
// it covers no other chip and no name); of a card that is out of view nothing is
// said until it is back.
function placeTip(/** @type {Diagram} */ cv, /** @type {Element} */ target) {
  const r = target.getBoundingClientRect();
  const rr = cv.root.getBoundingClientRect();
  const tw = cv.tip.offsetWidth;
  const th = cv.tip.offsetHeight;
  let x = Math.max(8, Math.min(rr.width - tw - 8, r.left - rr.left + r.width / 2 - tw / 2));
  let y = r.top - rr.top - th - 8;
  if (y < 8) y = r.bottom - rr.top + 8;
  const free = cv.skin === 'professional' && target.matches('.ag-llabel') && freePlace(cv, target, r, rr, tw, th);
  if (free) [x, y] = [free[0] - rr.left, free[1] - rr.top];
  cv.tip.style.visibility = r.right < rr.left || r.left > rr.right || r.bottom < rr.top || r.top > rr.bottom ? 'hidden' : '';
  cv.tip.style.left = x + 'px';
  cv.tip.style.top = y + 'px';
}

/** Says something about that node, above it or below: a title, and a line or several. */
export function showTip(/** @type {Diagram} */ cv, target, title, body, tone = '') {
  if (!title && !body) return hideTip(cv);
  const lines = Array.isArray(body) ? body : body ? [body] : [];
  cv.tip.dataset.tone = tone;
  cv.tip.replaceChildren(
    title ? el('b', { text: title }) : '',
    ...lines.map((t) => el('span', null, ...[].concat(t).map((p) => said(cv, p)))),
  );
  cv.tip.hidden = false;
  cv.tipFor = target;
  cv.tip.again = () => {
    if (target.isConnected) showTip(cv, target, title, body, tone);
  };
  placeTip(cv, target);
}

/** Says nothing any more. */
export function hideTip(/** @type {Diagram} */ cv) {
  cv.tip.hidden = true;
}

const tipFocused = (/** @type {Diagram} */ cv) =>
  /** @type {Element} */ (cv.tipFor).matches(':focus-visible') || !!cv.tipFor?.querySelector(':focus-visible');
/**
 * The view or the boxes moved: the tip of what has the keyboard's focus moves
 * along; so does the tip of what a running pan brought under the pointer. Any
 * other was for a pointer that rested there, and goes.
 */
export function followTip(/** @type {Diagram} */ cv) {
  if (cv.tip.hidden) return;
  if (tipFocused(cv) || (cv.going && cv.tipFor?.matches(':hover'))) cv.tip.again?.();
  else hideTip(cv);
}

// The lines to light, those of the card `hot` and the one under the pointer, and the cards they join.
function lineage(/** @type {Diagram} */ cv, /** @type {string} */ hot, lh) {
  const related = new Set();
  const on = new Set(lh ? [lh] : []);
  for (const l of (hot && cv.linksOf.get(hot)) || []) {
    related.add(l.from).add(l.to);
    on.add(l);
  }
  if (lh) related.add(lh.from).add(lh.to);
  return { related, on };
}

const cardOf = (/** @type {Diagram} */ cv, /** @type {string} */ id) => cv.boxEls.get(id)?.el;

function light(/** @type {Diagram} */ cv, /** @type {Element | null | undefined} */ node, /** @type {string} */ cls) {
  if (!node) return;
  node.classList.add(cls);
  cv.lit.push([node, cls]);
}

// Lines share runs: a lit one is drawn last, and a quiet one goes back under,
// unless it has left the diagram since.
function raise(/** @type {Diagram} */ cv, on) {
  for (const l of cv.raised) if (l.quiet && !on.has(l) && l.path.isConnected) cv.svg.prepend(l.path);
  cv.raised = [...on].filter((l) => l.path.isConnected);
  for (const l of cv.raised) cv.svg.append(l.path, l.dot);
}

/** Lights the card and the connection under the pointer, or the chosen card, with all they are connected to. */
export function paintHot(/** @type {Diagram} */ cv) {
  const hot = cv.hovered || cv.selected;
  const lh = cv.linkHot && cv.linkEls.get(cv.linkHot);
  // Only what was lit and what is to be lit is touched, never every box.
  for (const [node, cls] of cv.lit) node.classList.remove(cls);
  cv.lit = [];
  const { related, on } = lineage(cv, hot, lh);
  light(cv, cardOf(cv, cv.selected), 'is-selected');
  light(cv, cardOf(cv, hot), 'is-hot');
  for (const id of related) if (id !== hot) light(cv, cardOf(cv, id), 'is-related');
  for (const l of on) for (const node of [l.path, l.dot, l.label]) light(cv, node, 'on');
  raise(cv, on);
  cv.root.classList.toggle('has-hot', !!hot || !!lh);
}

/** Chooses a card, or none. */
export function select(/** @type {Diagram} */ cv, id) {
  if (cv.selected === id) return;
  cv.selected = id;
  paintHot(cv);
}

/** A box, badge or chip that left with the data sends no pointerleave. */
export function keepTip(/** @type {Diagram} */ cv) {
  if (!cv.tipFor) return;
  if (!cv.tipFor.isConnected) {
    hideTip(cv);
    cv.linkHot = '';
  } else if (tipFocused(cv)) followTip(cv);
}

/**
 * A chip written anew under a pointer that rests on its line says it again:
 * the line stays, so it sends no second pointerenter. Another tip that is
 * shown, such as that of the card with the focus, stays.
 */
export function sayAgain(/** @type {Diagram} */ cv, /** @type {string} */ id, chipWas) {
  const under = cv.linkEls.get(id);
  if (cv.tip.hidden && under?.chip !== chipWas && under?.hit.matches(':hover')) under.chip?.open();
}

/**
 * Whether the pointer at x, y still rests on what a tip was about: a box, a
 * badge, a chip or that chip's line. :hover may still be from before a scroll,
 * so the place is asked too.
 */
export function restsStill(/** @type {Diagram} */ cv, /** @type {Element} */ about, x, y) {
  const line = [...cv.linkEls.values()].find((l) => l.label === about)?.hit;
  const on = line ? [about, line] : [about];
  const at = document.elementFromPoint(x, y);
  return on.some((n) => n.matches(':hover')) && on.some((n) => n.contains(at));
}

// Whether the slime of that card is in the jump of a click, its hearts, which
// stay longer than the jump, among it.
function jumps(/** @type {Diagram} */ cv, /** @type {string} */ id) {
  const slime = cardOf(cv, id)?.querySelector('.mascot');
  return !!slime && (slime.classList.contains('m-joy') || !!slime.querySelector('.m-heart'));
}

// A clicked slime jumps to where the box about its card stands: that goes, and
// comes back once the jump is over, if the pointer is still on the card.
function watchJumps(/** @type {Diagram} */ cv) {
  let wait = 0;
  // also while the pointer is off the card for a moment
  const after = (/** @type {string} */ id) => {
    window.clearTimeout(wait);
    wait = window.setTimeout(() => {
      if (jumps(cv, id) || jumps(cv, cv.hovered)) after(id);
      else if (cv.tip.hidden && !cv.root.closest('[hidden]')) facts(cv, cv.hovered);
    }, 100);
  };
  cv.root.addEventListener('mascotclick', (e) => {
    hideTip(cv);
    after(/** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('.ag-box'))?.dataset.id || '');
  });
}

/** The pointer over a card says what the card has no room for, in both looks. */
export function facts(/** @type {Diagram} */ cv, id) {
  const e = cv.boxEls.get(id);
  if (!e || !e.box || cv.drag || cv.shut === id || jumps(cv, id)) return;
  const f = factsOf(e.box);
  showTip(cv, e.el, f.title, f.lines);
}

/** Whether the pointer has not moved since a card was opened under it. */
export const rests = (/** @type {Diagram} */ cv, /** @type {MouseEvent} */ e) =>
  !!cv.still && Math.abs(e.clientX - cv.still.x) < 1 && Math.abs(e.clientY - cv.still.y) < 1;
// (A card drawn anew under the pointer sends a pointerleave too: only a move tells that it left.)
function pointed(/** @type {Diagram} */ cv, /** @type {PointerEvent} */ e) {
  if (rests(cv, e)) return;
  cv.still = null;
  const on = /** @type {Node} */ (e.target);
  if (!cv.boxEls.get(cv.shut)?.el.contains(on)) {
    cv.shut = '';
    document.removeEventListener('pointermove', cv.pointed, true);
  }
  if (cv.tip.hidden && cv.boxEls.get(cv.hovered)?.el.contains(on)) facts(cv, cv.hovered);
}

/** The card was opened: it says nothing until the pointer has left it. */
export function shutFacts(/** @type {Diagram} */ cv, id, /** @type {MouseEvent} */ e) {
  hideTip(cv);
  if (!e.detail || cv.finger) return; // from the keyboard, or no pointer stays
  cv.shut = id;
  cv.still = { x: e.clientX, y: e.clientY };
  document.addEventListener('pointermove', cv.pointed, true);
}

/** Readies the tip: it goes with the page. */
export function watchTip(/** @type {Diagram} */ cv) {
  cv.pointed = (e) => pointed(cv, e);
  window.addEventListener('hashchange', () => hideTip(cv));
  watchJumps(cv);
}
