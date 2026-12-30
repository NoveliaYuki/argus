// The hands on the Agents diagram: drag, pinch, two fingers on a trackpad and the
// wheel, and its keys (canvas.js).

import { animate, apply, centreAt, clampK, halt, inHand, inSight, panBy, pullBack, size, take, zoomAt, zoomBy } from './canvas-view.js';
import { fit, followFit, makeUp } from './canvas-fit.js';
import { hideTip, paintHot, restsStill } from './canvas-hover.js';

/** @typedef {import('./canvas.js').Diagram} Diagram */

const LET_GO = 500; // ms after the diagram is let go in which it still does not move by itself
// Wheel events closer than this (ms) are one scroll, with what runs on after the fingers have lifted.
const RUN = 150;
const STILL = 3; // px the pointer may shake by and still rest
const LOST = 1000; // ms after its last step in which a pinch with no end told is still under way
const LINE = 32; // px for one line of a wheel that counts in lines

// Two fingers zoom and pan together: what was between them stays between them.
const between = (p, q) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, span: Math.max(1, Math.hypot(p.x - q.x, p.y - q.y)) });
function letGo(/** @type {Diagram} */ cv) {
  if (cv.pinched) pullBack(cv); // two fingers may have zoomed every card away
  clearTimeout(cv.lettingGo);
  cv.lettingGo = setTimeout(() => {
    cv.lettingGo = 0;
    if (inHand(cv)) return; // held again: that release comes here again
    const held = cv.beside.held(); // judged before the view is made up for, as in setData
    makeUp(cv);
    if (cv.unfit) followFit(cv);
    cv.beside.letGo(held);
  }, LET_GO);
}

function startPinch(/** @type {Diagram} */ cv) {
  halt(cv);
  hideTip(cv);
  if (cv.hovered) {
    cv.hovered = '';
    paintHot(cv);
  }
  const [a, b] = cv.fingers.keys();
  for (const id of [a, b])
    try {
      cv.root.setPointerCapture(id);
    } catch {
      /* the pointer is gone */
    }
  const r = cv.root.getBoundingClientRect();
  const m = between(cv.fingers.get(a), cv.fingers.get(b));
  cv.pinch = {
    a,
    b,
    left: r.left,
    top: r.top,
    span: m.span,
    k: cv.view.k,
    x: (m.x - r.left - cv.view.x) / cv.view.k,
    y: (m.y - r.top - cv.view.y) / cv.view.k,
  };
  cv.drag = null;
  cv.pinched = true;
  cv.root.classList.add('panning');
}

function drawPinch(/** @type {Diagram} */ cv) {
  cancelAnimationFrame(cv.pinchFrame);
  cv.pinchFrame = 0;
  const two = /** @type {NonNullable<Diagram['pinch']>} */ (cv.pinch);
  const m = between(cv.fingers.get(two.a), cv.fingers.get(two.b));
  const k = clampK((two.k * m.span) / two.span);
  cv.view = { k, x: m.x - two.left - two.x * k, y: m.y - two.top - two.y * k };
  take(cv);
  apply(cv);
}

/** That pointer holds the diagram from here on. */
export function grab(/** @type {Diagram} */ cv, id, e) {
  // A glide of a view nobody moved: a press that drags nothing lets it go on.
  const glide = !cv.touched && cv.going ? { to: cv.going, team: cv.team } : null;
  halt(cv);
  cv.drag = { id, x: e.clientX, y: e.clientY, vx: cv.view.x, vy: cv.view.y, control: e.ctrlKey, glide };
  cv.moved = false;
}

// Unless the view was moved or fitted while it was held.
function goOn(/** @type {Diagram} */ cv, /** @type {NonNullable<Diagram['drag']>['glide']} */ glide) {
  if (glide && !cv.moved && !cv.touched && !cv.going && cv.team === glide.team) animate(cv, glide.to);
}

/** That pointer lets go of the diagram. */
export const endDrag = (/** @type {Diagram} */ cv, e) => {
  if (cv.pinch && (e.pointerId === cv.pinch.a || e.pointerId === cv.pinch.b)) {
    drawPinch(cv);
    cv.pinch = null;
    cv.slimes.look();
    cv.fingers.delete(e.pointerId);
    if (cv.fingers.size > 1) return startPinch(cv);
    // The finger that stays goes on panning from where it is.
    const [[id, p]] = cv.fingers;
    cv.drag = { id, x: p.x, y: p.y, vx: cv.view.x, vy: cv.view.y };
    cv.moved = true;
    return;
  }
  cv.fingers.delete(e.pointerId);
  if (!cv.drag || cv.drag.id !== e.pointerId) {
    if (cv.pinched && !cv.drag && !cv.fingers.size) cv.root.classList.remove('panning');
    return;
  }
  const { glide } = cv.drag;
  cv.drag = null;
  cv.root.classList.remove('panning');
  goOn(cv, glide);
  letGo(cv);
  // A click of this drag follows at once (a little later from a finger), if
  // the engine sends one at all.
  setTimeout(() => {
    if (!cv.drag) {
      cv.moved = false;
      if (!cv.fingers.size) cv.pinched = false;
    }
  }, 80);
};

// A finger or the mouse goes down: the diagram is held, and by a second finger pinched.
function pressed(/** @type {Diagram} */ cv, /** @type {PointerEvent} */ e) {
  cv.finger = e.pointerType === 'touch';
  if (cv.finger && e.isPrimary) cv.spot = { x: e.clientX, y: e.clientY };
  if (e.button !== 0 || /** @type {Element} */ (e.target).closest('.ag-controls')) return;
  // The first finger of a touch: whatever was left of the one before goes.
  if (e.isPrimary) {
    cancelAnimationFrame(cv.pinchFrame);
    cv.pinchFrame = 0;
    cv.fingers.clear();
    cv.pinch = null;
    cv.pinched = false;
  }
  if (cv.finger) {
    cv.fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (cv.fingers.size > 1) {
      if (!cv.pinch) startPinch(cv);
      return;
    }
  }
  grab(cv, e.pointerId, e);
  cv.fresh = true;
}

// The owner puts the view there: by a drag, or by two fingers or the wheel, and
// as far as a card stays in sight.
function slideTo(/** @type {Diagram} */ cv, x, y) {
  Object.assign(cv.view, inSight(cv, x, y, cv.view.k));
  take(cv);
  apply(cv);
}

// A press becomes a drag once it has gone 4 px.
function dragTo(/** @type {Diagram} */ cv, /** @type {PointerEvent} */ e) {
  const from = /** @type {NonNullable<Diagram['drag']>} */ (cv.drag);
  const dx = e.clientX - from.x;
  const dy = e.clientY - from.y;
  if (!cv.moved && Math.hypot(dx, dy) < 4) return;
  if (!cv.moved) {
    cv.moved = true;
    cv.root.classList.add('panning');
    try {
      cv.root.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is gone */
    }
    hideTip(cv);
  }
  slideTo(cv, from.vx + dx, from.vy + dy);
}

function dragged(/** @type {Diagram} */ cv, /** @type {PointerEvent} */ e) {
  const f = cv.fingers.get(e.pointerId);
  if (f) {
    f.x = e.clientX;
    f.y = e.clientY;
  }
  if (cv.pinch) {
    if (!cv.pinchFrame && (e.pointerId === cv.pinch.a || e.pointerId === cv.pinch.b)) cv.pinchFrame = requestAnimationFrame(cv.drawPinch);
    return;
  }
  if (!cv.drag || cv.drag.id !== e.pointerId) return;
  // A Control-press whose button is up: its menu took the release. (Of another press a busy web view
  // may tell the moves late, with no button, and the drag is a drag still.)
  if (cv.drag.control && !(e.buttons & 1)) endDrag(cv, e);
  else dragTo(cv, e);
}

/** Drag to pan, and pinch with two fingers. */
export function takeDrags(/** @type {Diagram} */ cv) {
  cv.drawPinch = () => drawPinch(cv);
  const end = (e) => endDrag(cv, e);
  cv.root.addEventListener('pointerdown', (e) => pressed(cv, e));
  cv.root.addEventListener('pointermove', (e) => dragged(cv, e));
  cv.root.addEventListener('pointerup', end);
  cv.root.addEventListener('pointercancel', end);
  // The menu of a Control-press takes the release: nothing is dragged from then on.
  cv.root.addEventListener(
    'contextmenu',
    () => {
      if (!cv.finger && cv.drag) endDrag(cv, { pointerId: cv.drag.id });
    },
    true,
  );
}

// A card or a connection's chip reached from the keyboard is brought into view
// by the diagram's own pan (the canvas clips and never scrolls). It is judged
// where a pan already running will leave it.
function reveal(/** @type {Diagram} */ cv, /** @type {FocusEvent} */ e) {
  const hit = /** @type {Element} */ (e.target);
  const node = hit.closest('.ag-box, .ag-llabel');
  if (cv.staying || !node || !hit.matches(':focus-visible')) return;
  const r = node.getBoundingClientRect(),
    v = cv.root.getBoundingClientRect();
  const to = cv.going || cv.view;
  const x = (r.left + r.width / 2 - v.left - cv.view.x) / cv.view.k;
  const y = (r.top + r.height / 2 - v.top - cv.view.y) / cv.view.k;
  const w = ((r.width / cv.view.k) * to.k) / 2,
    h = ((r.height / cv.view.k) * to.k) / 2;
  const cx = to.x + x * to.k,
    cy = to.y + y * to.k;
  if (cx - w >= 0 && cx + w <= v.width && cy - h >= 0 && cy + h <= v.height) return;
  centreAt(cv, x, y);
}

// While a scroll moves the view nothing of it takes the pointer (agents.css): the
// browser leaves what the pointer rested on, comes to nothing that passes, and
// once the view stands says by itself what is under the pointer then. A pause
// without a frame makes it say nothing, so a tip that was shown is said again
// where the pointer is still on what it is about. Returns what each step is told.
function hoverRests(/** @type {Diagram} */ cv) {
  let moving = 0,
    said = /** @type {Element | null | undefined} */ (null); // what the tip was about when the scroll began
  return (/** @type {WheelEvent} */ { clientX, clientY }) => {
    clearTimeout(moving);
    if (!cv.root.classList.contains('scrolling')) said = cv.tip.hidden ? null : cv.tipFor;
    cv.root.classList.add('scrolling');
    moving = setTimeout(() => {
      if (!cv.root.classList.contains('scrolling')) return; // a press ended it
      cv.root.classList.remove('scrolling');
      if (!cv.tip.hidden || cv.tipFor !== said || cv.drag || !said) return;
      if (restsStill(cv, said, clientX, clientY)) cv.tip.again?.();
    }, RUN);
  };
}

/** A press while a scroll holds the cards back from the pointer: what it is on all the same. */
export function pressedOn(/** @type {Diagram} */ cv, /** @type {MouseEvent} */ e) {
  if (e.target !== cv.shield || !cv.root.classList.contains('scrolling')) return e;
  cv.root.classList.remove('scrolling');
  const { clientX, clientY, detail } = e;
  return { target: document.elementFromPoint(clientX, clientY) || cv.root, clientX, clientY, detail };
}

// One scroll of two fingers, or turns of a wheel, stays what it began as: where
// it began, and whether Command made it a zoom. So what runs on of a scroll over
// a panel or on another page moves nothing here. What runs on comes without a
// pause, under a pointer that rests, and gets smaller, but WebKit hands some of
// its steps as one: two mostly, three in a busy window. So a new scroll also
// shows by a step of more than twice the one before, or by growing twice in a
// row; three steps handed as one can be more than twice, and then count as new.
function watchScrolls(/** @type {Diagram} */ cv) {
  const scroll = { at: -Infinity, x: 0, y: 0, size: 0, grew: false, ours: false, command: false };
  document.addEventListener(
    'wheel',
    (e) => {
      const step = Math.hypot(e.deltaX, e.deltaY);
      const grew = step > scroll.size;
      const larger = step > 2 * scroll.size || (grew && scroll.grew);
      if (e.timeStamp - scroll.at > RUN || larger || Math.hypot(e.clientX - scroll.x, e.clientY - scroll.y) > STILL) {
        scroll.ours = cv.root.contains(/** @type {Node} */ (e.target));
        scroll.command = e.metaKey;
        scroll.x = e.clientX;
        scroll.y = e.clientY;
      }
      scroll.size = step;
      scroll.grew = grew;
      scroll.at = e.timeStamp;
    },
    { capture: true, passive: true },
  );
  return scroll;
}

// To `f` times the zoom at once, about that place of the window.
function zoomAbout(/** @type {Diagram} */ cv, f, /** @type {{ clientX: number, clientY: number }} */ at) {
  const r = cv.root.getBoundingClientRect();
  makeUp(cv); // before the zoom is read: the step is from the view as it is then
  zoomAt(cv, cv.view.k * f, at.clientX - r.left, at.clientY - r.top);
}

// Two fingers on a trackpad, or the wheel, move the view by what they say; a
// view moved so is held like a dragged one until a little after the last step.
function scrollView(/** @type {Diagram} */ cv, /** @type {WheelEvent} */ e, rested) {
  const unit = e.deltaMode === 1 ? LINE : 1;
  let dx = e.deltaX * unit,
    dy = e.deltaY * unit;
  // Shift, or Alt, turns a wheel that only goes up and down sideways.
  if ((e.shiftKey || e.altKey) && !dx) [dx, dy] = [dy, 0];
  if (!dx && !dy) return;
  rested(e);
  makeUp(cv);
  const { x, y } = cv.view;
  slideTo(cv, x - dx, y - dy);
  // A drag that holds the diagram goes on from there.
  if (cv.drag) {
    cv.drag.vx += cv.view.x - x;
    cv.drag.vy += cv.view.y - y;
  }
  letGo(cv);
}

// A pinch as WebKit tells it. Where its default is not prevented it sends wheel
// events with Control for it too, as other engines do; returns whether a pinch
// is under way, so that none is taken twice.
function takeGestures(/** @type {Diagram} */ cv) {
  let scale = 0, // as last told; 0: no pinch
    told = 0; // and when
  cv.root.addEventListener('gesturestart', (e) => {
    e.preventDefault();
    halt(cv);
    scale = 1;
    told = e.timeStamp;
  });
  cv.root.addEventListener('gesturechange', (/** @type {any} */ e) => {
    e.preventDefault(); // or the page itself is magnified
    // Fingers on a touch screen pinch by their pointers (startPinch).
    if (!scale || cv.fingers.size) return;
    const f = e.scale / scale;
    scale = e.scale;
    told = e.timeStamp;
    halt(cv);
    zoomAbout(cv, f, e);
  });
  cv.root.addEventListener('gestureend', (e) => {
    e.preventDefault();
    scale = 0;
    pullBack(cv);
  });
  return (/** @type {Event} */ e) => scale > 0 && e.timeStamp - told < LOST;
}

/** Two fingers and the wheel, a pinch, the button that says the zoom, and the keyboard's focus. */
export function takeWheel(/** @type {Diagram} */ cv) {
  const scroll = watchScrolls(cv);
  const rested = hoverRests(cv);
  const pinching = takeGestures(cv);
  cv.root.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (!scroll.ours) return;
      halt(cv);
      // A pinch is a wheel with Control; with Command a wheel zooms too.
      if (e.shiftKey || e.altKey || !(e.ctrlKey || scroll.command)) return scrollView(cv, e, rested);
      if (e.ctrlKey && pinching(e)) return;
      const dy = e.deltaY * (e.deltaMode === 1 ? LINE : 1);
      zoomAbout(cv, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0016)), e);
      // A wheel tells no end: the zoom has ended with a pause.
      clearTimeout(cv.zoomT);
      cv.zoomT = setTimeout(pullBack, RUN, cv);
    },
    { passive: false },
  );
  cv.zoomWord.addEventListener('click', (e) => {
    e.stopPropagation();
    lifeSize(cv);
  });
  cv.root.addEventListener('focusin', (e) => reveal(cv, e));
}

// To life size, about the middle.
function lifeSize(/** @type {Diagram} */ cv) {
  const { w, h } = size(cv);
  zoomAt(cv, 1, w / 2, h / 2);
  pullBack(cv);
}

/**
 * What each key does; `far`: three times as far with Shift.
 * @type {Record<string, (cv: Diagram, far: number) => void>}
 */
const KEYS = {
  ArrowLeft: (cv, far) => panBy(cv, 90 * far, 0),
  ArrowRight: (cv, far) => panBy(cv, -90 * far, 0),
  ArrowUp: (cv, far) => panBy(cv, 0, 90 * far),
  ArrowDown: (cv, far) => panBy(cv, 0, -90 * far),
  '+': (cv) => zoomBy(cv, 1.3),
  '=': (cv) => zoomBy(cv, 1.3),
  '-': (cv) => zoomBy(cv, 1 / 1.3),
  _: (cv) => zoomBy(cv, 1 / 1.3),
  0: lifeSize,
  f: (cv) => fit(cv, true, true),
  F: (cv) => fit(cv, true, true),
};

/** A key on the page, which is the diagram's while nothing else takes it; whether it was one of its. */
export function onKey(/** @type {Diagram} */ cv, e) {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey) return false;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return false;
  if (!Object.hasOwn(KEYS, e.key)) return false;
  KEYS[e.key](cv, e.shiftKey ? 3 : 1);
  e.preventDefault();
  return true;
}
