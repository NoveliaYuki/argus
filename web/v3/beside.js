// Makes room in the diagram for what is opened over its right side: the card it is
// about comes to stand whole beside the panel and off the zoom buttons, moved just
// enough and only when it is not free already. On close the diagram goes back, unless the owner moved it.
//
//   const beside = createBeside({ root, buttons, card, target, rest, go, busy });
//   beside.open(id, panel);   // that card is shown in this panel now
//   beside.close(smooth);
//   beside.leave();           // the owner moved the diagram: it stays there on close
//   const held = beside.held(); ...a change of the size, the cards or the view...; beside.keep(held)
//   beside.letGo(held)  // no longer busy: what was kept back meanwhile is done, where it still has to be
//   beside.forget()           // ...unless the owner moves the diagram before that
//   beside.home()             // the view without the panel, null while the diagram stands there
//   beside.strip()            // what the panel leaves free of the diagram's window, null with no panel

const GAP = 12; // px of the screen between the card and what it stands beside
const LEAST = 160; // a strip narrower than this (a phone's) has no place for a card
const NEAR = 0.5; // px of the screen that are no move

/** @typedef {{ x: number, y: number, k: number }} View */
/** @typedef {{ x: number, y: number, w: number, h: number }} Card in px of the diagram */
/** @typedef {{ w: number, h: number, corner?: { x: number, y: number } }} Strip what is free of the diagram's window,
 * from its top left, in px of the screen; corner: the zoom buttons cover it left of x and below y */

// Whether the card lies under what covers the strip's lower left.
function under(/** @type {View} */ v, /** @type {Card} */ c, /** @type {Strip['corner']} */ corner) {
  return !!corner && v.x + c.x * v.k < corner.x - NEAR && v.y + (c.y + c.h) * v.k > corner.y + NEAR;
}

/** Whether the card is whole in the strip.
 * @param {View} v
 * @param {Card} c
 * @param {Strip} s */
export function isFree(v, c, s) {
  const left = v.x + c.x * v.k,
    top = v.y + c.y * v.k;
  return left >= -NEAR && top >= -NEAR && left + c.w * v.k <= s.w + NEAR && top + c.h * v.k <= s.h + NEAR && !under(v, c, s.corner);
}

// How far a span has to go to lie within `room`: nowhere from inside it, else to the gap from its end.
function shift(/** @type {number} */ from, /** @type {number} */ long, /** @type {number} */ room, /** @type {number} */ gap) {
  if (from < -NEAR) return gap - from;
  return from + long > room + NEAR ? room - gap - from - long : 0;
}

/** The view nearest to `v` in which the card is whole in the strip; a card larger
 * than the strip is made smaller, about its middle.
 * @param {View} v
 * @param {Card} c
 * @param {Strip} s
 * @param {number} [gap] what stays between the card and the strip's end
 * @returns {View} */
export function placeBeside(v, c, s, gap = GAP) {
  if (s.w < LEAST || isFree(v, c, s)) return v;
  const k = Math.min(v.k, (s.w - 2 * gap) / c.w, (s.h - 2 * gap) / c.h);
  const x = v.x + (c.x + c.w / 2) * (v.k - k),
    y = v.y + (c.y + c.h / 2) * (v.k - k);
  const to = { k, x: x + shift(x + c.x * k, c.w * k, s.w, gap), y: y + shift(y + c.y * k, c.h * k, s.h, gap) };
  return under(to, c, s.corner) ? offCorner(to, c, s, GAP - gap) : to;
}

// How well a move leaves the card, by what stays between it and the strip's edge it
// goes towards: 2 with the gap, 1 in the strip, 0 out of it.
const fits = (/** @type {number} */ spare) => (spare >= GAP - NEAR ? 2 : spare >= -NEAR ? 1 : 0);

// Off the corner: up or to the right. A way that keeps the gap comes first, then one
// that keeps the card in the strip; of two alike, the shorter one. `past`: how far
// the strip goes on to the right behind the end it is given with.
function offCorner(/** @type {View} */ v, /** @type {Card} */ c, /** @type {Strip} */ s, /** @type {number} */ past) {
  const corner = /** @type {NonNullable<Strip['corner']>} */ (s.corner);
  const aside = corner.x + GAP - (v.x + c.x * v.k),
    up = v.y + (c.y + c.h) * v.k - (corner.y - GAP);
  const right = fits(s.w + past - (v.x + (c.x + c.w) * v.k + aside)),
    top = fits(v.y + c.y * v.k - up);
  if (right && (right > top || (right === top && aside < up))) return { ...v, x: v.x + aside };
  // Too large for either way: made small enough to stand above the corner.
  return top ? { ...v, y: v.y - up } : placeBeside(v, c, { w: s.w + past, h: corner.y });
}

// What is free of the diagram's window: left of the panel, and off the zoom buttons.
function stripOf(/** @type {HTMLElement} */ root, /** @type {HTMLElement} */ buttons, /** @type {HTMLElement} */ panel) {
  const o = root.getBoundingClientRect(),
    p = panel.getBoundingClientRect();
  // In full screen the panel is not to be seen.
  if (!p.width || root.classList.contains('v3-fs')) return { w: o.width, h: o.height };
  const b = buttons.getBoundingClientRect();
  return { w: p.left - o.left, h: o.height, corner: { x: b.right - o.left, y: b.top - o.top } };
}

// The way back: the view from before the diagram was moved for a card, which it
// takes again on close. No way is left once the owner moved the diagram.
function wayBack() {
  let from = /** @type {{ view: View | null } | null} */ (null);
  return {
    // Only the first move is noted: a later one starts beside the panel already.
    note(/** @type {View | null} */ view) {
      from ||= { view };
    },
    leave() {
      from = null;
    },
    // The diagram's window changed: what it goes back to moves as the view does.
    shift(/** @type {number} */ dx, /** @type {number} */ dy) {
      if (from?.view) from.view = { k: from.view.k, x: from.view.x + dx, y: from.view.y + dy };
    },
    moved: () => !!from,
    home: () => (from ? from.view : null),
    // The way is taken once.
    take() {
      const way = from;
      from = null;
      return way;
    },
  };
}

/** Keeps the opened card beside its panel.
 * @param {object} on
 * @param {HTMLElement} on.root the diagram's window
 * @param {HTMLElement} on.buttons the zoom buttons, over its lower left
 * @param {(id: string) => Card | null} on.card where a card is, with all that hangs on it
 * @param {() => View} on.target the view, or where a running pan will leave it
 * @param {() => View | null} on.rest the owner's own view; null while the diagram fits by itself
 * @param {(to: View | null, smooth: boolean) => void} on.go moves the diagram; null: to where it fits by itself
 * @param {() => boolean} on.busy the diagram is in the owner's hand: a change moves nothing now */
export function createBeside({ root, buttons, card, target, rest, go, busy }) {
  let panel = /** @type {HTMLElement | null} */ (null);
  let opened = ''; // the card the panel is about
  const back = wayBack();
  let seen = /** @type {{ card: Card, strip: Strip } | null} */ (null); // what the last look found

  function look() {
    const c = card(opened);
    return panel && c ? { card: c, strip: stripOf(root, buttons, panel) } : null;
  }
  function settle(/** @type {boolean} */ smooth) {
    const was = seen;
    seen = look();
    if (!seen) return;
    const { card: c, strip } = seen,
      at = target();
    // An edge that comes nearer pushes the card from the gap on, so that it does not go by jerks.
    const pushed = !!was && strip.w < was.strip.w && strip.h === was.strip.h;
    const to = pushed ? placeBeside(at, c, { ...strip, w: strip.w - GAP }, 0) : placeBeside(at, c, strip);
    if (to === at) return;
    back.note(rest() && { ...at });
    go(to, smooth);
  }
  // Whether the card is to be kept free: it was, until now.
  const held = () => !!panel && (back.moved() || (!!seen && isFree(target(), seen.card, seen.strip)));
  let owed = false; // a change came while the diagram was in the owner's hand
  function keep(/** @type {boolean} */ was, smooth = false) {
    // What was seen stays as it was: by it, held() judges once the diagram is let go.
    owed = busy();
    if (!owed && was) settle(smooth);
    else if (!owed && panel) seen = look();
  }
  // A width that is being dragged is followed at once, another one glides.
  const sized = new ResizeObserver(() => {
    if (panel && panel.offsetWidth) keep(held(), !panel.parentElement?.classList.contains('is-resizing'));
  });

  return {
    open(/** @type {string} */ id, /** @type {HTMLElement} */ node) {
      if (panel !== node) sized.observe(node);
      panel = node;
      opened = id;
      settle(true);
    },
    close(/** @type {boolean} */ smooth) {
      if (panel) sized.unobserve(panel);
      const way = back.take();
      panel = seen = null;
      opened = '';
      if (way) go(way.view, smooth);
    },
    leave: back.leave,
    shift: back.shift,
    held,
    keep,
    // was: held(), asked before the view was made up for
    letGo(/** @type {boolean} */ was) {
      if (owed) keep(was, true);
    },
    // The last look, from before a change that waited, is not to move the card by.
    forget() {
      seen = null;
    },
    moved: back.moved,
    home: back.home,
    strip: () => (panel ? stripOf(root, buttons, panel) : null),
  };
}
