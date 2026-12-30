// What a press or a tap on the Agents diagram belongs to: a slime, a card, a badge or a
// connection (canvas.js).
//
// Whose it is, a slime's or a card's, is settled when the button goes down,
// and it comes to that whatever happens until the button is up. Left to the
// browser it would be lost: no click follows when what was pressed has been
// drawn anew meanwhile, the page itself gets the release while a change of
// theme fades, and a release told while a button is down again (a second
// press, before a busy app came to the first) is a pointermove, no pointerup:
// the diagram went on being dragged, away from under the next press.

import { onPress } from '../app/release.js';
import { coarse } from './canvas-view.js';
import { endDrag, grab, pressedOn } from './canvas-hands.js';
import { select } from './canvas-hover.js';

/** @typedef {import('./canvas.js').Diagram} Diagram */

const REACH = 22; // half of the square, in px of the screen, in which a finger reaches a badge or a chip
// The words of a card, in either skin.
const WORDS = '.sl-name, .sl-line > *, .sl-task, .ag-name, .pr-status, .pr-tid, .pr-tx, .ag-time, .ag-count-chip, .ag-count-text';
const holds = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

const MOUSE = 1; // the mouse's pointerId, in every browser

// What the mouse is on: a slime, a badge or a card (the ids of the boxes) or a
// connection (the id of the link), with the address it opens; nothing of these
// is the background. `still`: the card has no slime and this is its still.
function thingAt(/** @type {Diagram} */ cv, e) {
  const hit = /** @type {Element} */ (e.target);
  const badge = !!hit.closest('.ag-need');
  const slime = badge ? null : slimeAt(cv, e, true, (s, near) => s.claims(e, near));
  if (slime) return { slime: slime.box.id };
  const node = /** @type {HTMLElement | null} */ (hit.closest('.ag-box'));
  const on = node ? { card: node.dataset.id, badge } : { link: [...cv.linkEls.keys()].find((id) => ofLink(cv, id, hit)) };
  const still = !!node && !badge && !!cv.boxEls.get(node.dataset.id)?.slime?.onStill(e);
  return { ...on, still, href: hrefOf(cv, on) };
}

// Whether a node is of that connection: its chip, or the line that opens it.
function ofLink(/** @type {Diagram} */ cv, id, node) {
  const l = cv.linkEls.get(id);
  return !!l && (l.hit === node || !!l.label?.contains(node));
}

// The link a card, a badge or a connection has now.
function linkOf(/** @type {Diagram} */ cv, p) {
  if (p.link) return cv.linkEls.get(p.link)?.label;
  return cv.boxEls.get(p.card)?.el.querySelector(p.badge ? '.ag-need' : '.ag-open');
}

const hrefOf = (/** @type {Diagram} */ cv, p) => linkOf(cv, p)?.getAttribute('href');

// The click of a press, given to what the press was on, as it is now; to
// nothing when that is gone or opens something else by now.
function send(/** @type {Diagram} */ cv, p, e) {
  const link = p.slime ? null : linkOf(cv, p);
  const to = p.slime ? cv.root : link?.getAttribute('href') === p.href ? link : null;
  if (!to) return;
  cv.press = p;
  to.dispatchEvent(
    new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      view: window,
      detail: 1,
      clientX: p.x,
      clientY: p.y,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      shiftKey: e.shiftKey,
      altKey: e.altKey,
    }),
  );
  cv.press = null;
}

// Whether the click is on the card or badge that was pressed: it may have moved
// from under the pointer, or a slime over it.
function stillOn(/** @type {Diagram} */ cv, p, e) {
  const own = cv.boxEls.get(p.card);
  if (!own || e.target.closest('.ag-box') !== own.el || !!e.target.closest('.ag-need') !== p.badge) return false;
  return !(e.target.closest('.mascot') && own.slime?.claims(e, false));
}

// The click of a press on a slime. One on a still was the card's, as it had no
// slime: its click, which no drag has, is the slime's after all if the slime is
// hit, built by this click or by the field since the press.
function toSlime(/** @type {Diagram} */ cv, p, e) {
  const slime = cv.boxEls.get(p.slime || p.card)?.slime;
  if (!p.slime) return !!p.still && !!slime?.press(e, false);
  slime?.jump(e);
  return true;
}

// Takes the click of the press; says whether that was all of it.
function settle(/** @type {Diagram} */ cv, p, e) {
  if (p.off) return true;
  if (toSlime(cv, p, e)) return true;
  if (!p.card && !p.link) return !!e.target.closest('.ag-box, .ag-llabel, .ag-hit');
  const there = p.link ? ofLink(cv, p.link, e.target) : stillOn(cv, p, e);
  if (there && hrefOf(cv, p) === p.href) return false;
  send(cv, p, e);
  return true;
}

// A click on something of a slime is the slime's, not the box's or the
// canvas's: a part may reach past its own box, over a neighbour or the
// background. The slime of the box under the pointer is asked first, and
// another one only when it is seen there: not under a later box's card.
const pressSlime = (/** @type {Diagram} */ cv, e, miss = true) => !!slimeAt(cv, e, miss, (slime, near) => slime.press(e, near));

// Whether a click may be a slime's or a near chip's: one from the keyboard (Enter on a
// card) has no place, it is the link's; a control, a chip and a badge have theirs.
const onDiagram = (e) => !!e.detail && !e.target.closest('.ag-controls, .ag-llabel, .ag-need');

// How far from a slime a click still counts for it. Never on the words of a card, nor on
// a line that opens something: only what is painted of a slime comes before those.
function nearness(/** @type {Diagram} */ cv, e, /** @type {boolean} */ miss) {
  if (!miss || e.target.closest('.ag-hit')) return false;
  if ([...cv.boxEls.values()].some((entry) => entry.slime?.wordsAt(e.clientX, e.clientY))) return false;
  return cv.finger ? 'finger' : true;
}

// Whether the card under the pointer lies over that box's slime.
const covered = (entry, node) =>
  !!node && !entry.slime.above() && !!(entry.el.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);

const says = (entry, near, ask) => !!entry?.slime && ask(entry.slime, near);

// The box whose slime says yes to `ask`.
function slimeAt(/** @type {Diagram} */ cv, e, miss, ask) {
  if (cv.skin !== 'slimes' || !onDiagram(e)) return null;
  const node = e.target.closest('.ag-box');
  const own = node && cv.boxEls.get(node.dataset.id);
  const near = nearness(cv, e, miss);
  if (says(own, near, ask)) return own;
  for (const entry of cv.boxEls.values()) if (entry !== own && entry.slime && !covered(entry, node) && says(entry, near, ask)) return entry;
  return null;
}

// Whether words of a card lie at that place. Where the cards are laid out for a
// mouse, a one-line card is all words: rows of them touch, so the whole width of a
// row stays the card's.
function wordsAt(/** @type {number} */ x, /** @type {number} */ y) {
  const node = document.elementFromPoint(x, y)?.closest('.ag-box');
  if (!node) return false;
  if (!coarse.matches && node.querySelector('.pr-solo')) return true;
  return [...node.querySelectorAll(WORDS)].some((w) => holds(w.getBoundingClientRect(), x, y));
}

// The needs-you badge and the chips are smaller than a finger: it reaches
// them in a square about their middle, unseen, and the nearest one wins. Not
// from another control, from what is painted of a slime (that comes before the
// reach, a near miss on it after) nor from the words of a card.
function reached(/** @type {Diagram} */ cv, e) {
  if (!cv.finger || !cv.spot || !onDiagram(e)) return null;
  const { x, y } = cv.spot;
  if (wordsAt(x, y)) return null;
  let best = /** @type {HTMLElement | null} */ (null),
    least = Infinity;
  for (const c of cv.root.querySelectorAll('.ag-need, .ag-llabel')) {
    const r = c.getBoundingClientRect(),
      mx = (r.left + r.right) / 2,
      my = (r.top + r.bottom) / 2;
    if (Math.abs(x - mx) > Math.max(REACH, r.width / 2) || Math.abs(y - my) > Math.max(REACH, r.height / 2)) continue;
    const away = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
    // One that lies under a card or the zoom buttons is not there to reach.
    if (away < least && c.contains(document.elementFromPoint(mx, my))) {
      best = c;
      least = away;
    }
  }
  return best;
}

// Follows a press of the mouse from its mousedown to its click.
function follow(/** @type {Diagram} */ cv, /** @type {MouseEvent} */ e) {
  if (cv.finger || e.button !== 0) return;
  cv.press = null;
  const told = cv.fresh;
  cv.fresh = false;
  if (/** @type {Element} */ (e.target).closest('.ag-controls')) return;
  if (!told) grab(cv, MOUSE, e);
  const held = cv.drag; // this press's own drag
  const p = (cv.press = { x: e.clientX, y: e.clientY, off: /** @type {boolean} */ (false), ...thingAt(cv, pressedOn(cv, e)) });
  const same = (up) => {
    if (cv.moved || !cv.root.contains(up.target) || up.target.closest('.ag-controls')) return false;
    const on = thingAt(cv, up);
    return ['slime', 'card', 'badge', 'link', 'href'].every((k) => on[k] === p[k]);
  };
  onPress(e, same, (up, good) => {
    // Nothing is left of a press that ended unheard: nor of its drag, which would
    // hold the diagram through a next press that is not on it.
    if (!up && held && cv.drag === held) endDrag(cv, { pointerId: held.id });
    if (cv.press !== p) return;
    if (!up) {
      cv.press = null;
      return;
    }
    p.off = cv.moved || !good;
    // Its click comes with the release, if it comes.
    setTimeout(() => {
      if (cv.press !== p) return;
      cv.press = null;
      if (!p.off && !cv.root.closest('[hidden]')) send(cv, p, up);
    });
  });
}

const swallow = (/** @type {MouseEvent} */ e) => {
  e.preventDefault();
  e.stopPropagation();
};

// The click that comes with the release of the press `p`.
function clickOf(/** @type {Diagram} */ cv, p, /** @type {MouseEvent} */ e) {
  // With Control held nothing of ours answers, but a click the browser itself
  // sends to a link is left to it (a new tab).
  if (p.off && e.ctrlKey && !p.slime && /** @type {Element} */ (e.target).closest('a')) e.stopPropagation();
  else if (settle(cv, p, e)) swallow(e);
  else if (!p.card) select(cv, '');
}

// A tap, or a click with no press before it (from the keyboard, or a script's).
function tapped(/** @type {Diagram} */ cv, /** @type {MouseEvent} */ e) {
  const small = reached(cv, e);
  // Before a reached chip comes only what is painted of a slime under the finger.
  const under = small && {
    clientX: /** @type {{ x: number }} */ (cv.spot).x,
    clientY: /** @type {{ y: number }} */ (cv.spot).y,
    detail: 1,
    target: e.target,
    preventDefault() {},
    stopPropagation() {},
  };
  if (small ? pressSlime(cv, under, false) : pressSlime(cv, e)) swallow(e);
  else if (small) {
    swallow(e);
    small.click();
  } else if (!(/** @type {Element} */ (e.target).closest('.ag-box'))) select(cv, '');
}

// A drag or a pinch that ends on a box is not a click on it.
function clicked(/** @type {Diagram} */ cv, /** @type {MouseEvent} */ e) {
  const p = e.detail && !cv.finger ? cv.press : null;
  cv.press = null;
  if (cv.pinched && e.detail) swallow(e);
  else if (cv.moved) {
    swallow(e);
    cv.moved = false;
  } else if (p) clickOf(cv, p, e);
  else tapped(cv, e);
}

/** The mouse's presses and every click on the diagram. */
export function takePresses(/** @type {Diagram} */ cv) {
  cv.root.addEventListener('mousedown', (e) => follow(cv, e), true);
  document.addEventListener(
    'mouseup',
    (e) => {
      if (!cv.finger && e.button === 0 && cv.drag) endDrag(cv, { pointerId: cv.drag.id });
    },
    true,
  );
  // Cards, badges and chips are links: the browser's own drag of a link would
  // cancel the pointer after the first step.
  cv.root.addEventListener('dragstart', (e) => e.preventDefault());
  cv.root.addEventListener('click', (e) => clicked(cv, e), true);
}
