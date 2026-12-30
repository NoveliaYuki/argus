// A drag handle on the inner edge of a side panel, one for all of them: the pointer
// (mouse, touch or pen) drags it, and the keyboard moves it as a window splitter
// does (arrows, Home, End, Enter or a double click for the default). The width is
// kept in the browser (prefs) and set as a CSS custom property, so each panel's
// stylesheet decides where it applies. The look is in app.css (.side-resize).
//
//   createResizer({ main, panel, side: 'left' | 'right', key, name, min, max, maxShare, prop, cls, handle, room, after, released, holds, target, also, follow })
//                   main: the box the panel shares with the rest of the page. side: which
//                   side the panel is on (its handle sits on the other one). prop and cls:
//                   the property set to the width and the class that says it is set, both
//                   on target (else main). also: elements that read the property by
//                   inherit, which get it set on themselves too: WKWebView lays such an
//                   element out anew only for the first value it inherits. handle: more class names for the handle. follow:
//                   watch main's width itself, for a panel nobody calls sync() or fit() for
//                   (the panel must not set main's width). The limits live here
//                   only (min, max, maxShare of the window width, the rest's room): the
//                   stylesheet applies the width as set, so the stored width is the drawn one
//     room()        { room, rest, own }: the width the panel and the rest share, what of it
//                   the rest keeps, and a width the panel may have even so (its usual one,
//                   so that widening never makes it narrower)
//     .root         the handle (a separator the caller puts inside the panel)
//     after()       told when this handle has set a width
//     released()    told when a drag of it ends
//     holds         a scrolled box in the panel: what is read at its top stays there as lines break anew
//     .sync()       call after a panel opens, closes or the window changes size: a saved
//                   width is held back (not forgotten) while it would leave the rest too little
//     .fit()        call once the browser has first laid the page out: until then nothing is
//                   measured and a kept width stands as it is

import { el, prefs } from './util.js';
import { onRelease } from './release.js';

const STEP = 16,
  BIG = 64;

// Notes the block crossing the top edge of a scrolled box and how far into it the edge is, and
// returns what scrolls back there after its lines have broken anew. Null at the very top.
function placeIn(/** @type {Element | null | undefined} */ box) {
  if (!box || !box.scrollTop) return null;
  const top = box.getBoundingClientRect().top;
  const crossing = (/** @type {Element} */ n) => [...n.children].find((c) => c.getBoundingClientRect().bottom > top + 1);
  let at = crossing(box);
  for (let next = at; next && getComputedStyle(next).display !== 'inline'; next = crossing(next)) at = next;
  if (!at) return null;
  const was = at.getBoundingClientRect();
  const into = was.top < top ? (top - was.top) / was.height : 0,
    below = Math.max(0, was.top - top);
  return () => {
    const is = at.getBoundingClientRect();
    box.scrollTop += is.top + into * is.height - below - box.getBoundingClientRect().top;
  };
}

/** @typedef {{ main: HTMLElement, panel: HTMLElement, side: string, key: string, name: string, min: number, max: number, maxShare?: number, prop: string, cls: string, handle?: string, room: () => { room: number, rest: number, own?: number }, after?: () => void, released?: () => void, holds?: Element | null, target?: HTMLElement, also?: HTMLElement[], follow?: boolean }} Parts */
// width null: the stylesheet's own. laid: the browser has laid the page out, so it may be measured.
/** @typedef {Parts & { maxShare: number, target: HTMLElement, also: HTMLElement[], root: HTMLElement, width: number | null, laid: boolean }} Resizer */

const measured = (/** @type {Resizer} */ r) => Math.round(r.panel.getBoundingClientRect().width);

// The largest width that still leaves the rest its room. Never below min, nor below the width
// the panel may have in any case.
function limit(/** @type {Resizer} */ r) {
  const { room: both, rest, own = 0 } = r.room();
  const share = Math.floor(window.innerWidth * r.maxShare); // a panel never takes more than its share of the window
  return Math.max(r.min, Math.min(r.max, share, Math.floor(both - rest)), Math.floor(own));
}

const clamp = (/** @type {Resizer} */ r, /** @type {number} */ n) => Math.round(Math.max(r.min, Math.min(limit(r), n)));

// What is shown: the kept width, held back when the rest would get too little.
// (Before the page has a size, nothing can be measured and the kept width is used as is.)
const shown = (/** @type {Resizer} */ r) =>
  r.width == null || !r.laid || !r.main.getBoundingClientRect().width ? r.width : clamp(r, r.width);

function apply(/** @type {Resizer} */ r) {
  const { target, also, cls, prop } = r;
  const w = shown(r);
  if (w == null) {
    target.classList.remove(cls);
    for (const node of [target, ...also]) node.style.removeProperty(prop);
  } else {
    target.classList.add(cls);
    for (const node of [target, ...also]) node.style.setProperty(prop, w + 'px');
  }
}

// What the handle says of itself takes a layout to know.
function tell(/** @type {Resizer} */ r) {
  const now = shown(r) ?? measured(r);
  r.root.setAttribute('aria-valuemin', String(r.min));
  r.root.setAttribute('aria-valuemax', String(limit(r)));
  r.root.setAttribute('aria-valuenow', String(now));
  r.root.setAttribute('aria-valuetext', now + ' pixels wide');
}

// Nothing is kept for "the stylesheet's own width": the saved entry is removed, never set to null.
function keep(/** @type {Resizer} */ r) {
  if (r.width == null) prefs.remove(r.key);
  else prefs.set(r.key, r.width);
}

/**
 * @param {Resizer} r
 * @param {number | null} n
 * @param {boolean} [store] false while a drag goes on: its end keeps the width
 */
function setWidth(r, n, store) {
  r.width = n == null ? null : clamp(r, n);
  if (store !== false) keep(r);
  const back = placeIn(r.holds);
  apply(r);
  if (back) back();
  tell(r);
  if (r.after) r.after();
}

// The pointer's drag of the handle, from its pointerdown to its release.
function drag(/** @type {Resizer} */ r, /** @type {PointerEvent} */ e) {
  const { root, main } = r;
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  root.setPointerCapture(e.pointerId);
  root.classList.add('is-dragging');
  main.classList.add('is-resizing');
  // Relative to where the handle was grabbed, so the panel's edge never jumps to the pointer.
  const startX = e.clientX,
    startW = measured(r),
    dir = r.side === 'left' ? 1 : -1;
  let moved = false; // a press and release without movement changes and stores nothing
  // However often the pointer is told, the page is laid out once a frame, for where it is last.
  let x = startX,
    due = 0;
  const draw = () => {
    due = 0;
    setWidth(r, startW + dir * (x - startX), false);
  };
  const move = (/** @type {PointerEvent} */ ev) => {
    if (ev.clientX === startX && !moved) return;
    moved = true;
    x = ev.clientX;
    if (!due) due = requestAnimationFrame(draw);
  };
  const end = () => {
    root.removeEventListener('pointermove', move);
    root.classList.remove('is-dragging');
    main.classList.remove('is-resizing');
    if (due) {
      cancelAnimationFrame(due);
      draw();
    }
    if (moved) keep(r);
    if (r.released) r.released();
  };
  root.addEventListener('pointermove', move);
  onRelease(root, e, end);
}

/**
 * The width a key asks for, from the width `now`; undefined for a key that is not the handle's.
 *
 * @param {Resizer} r
 * @param {KeyboardEvent} e
 * @param {number} now
 */
function keyWidth(r, e, now) {
  // The edge the handle sits on moves with the arrow: the left panel's edge is its right side.
  const step = (r.side === 'left' ? 1 : -1) * (e.shiftKey ? BIG : STEP);
  if (e.key === 'ArrowRight') return now + step;
  if (e.key === 'ArrowLeft') return now - step;
  if (e.key === 'Home') return r.min;
  if (e.key === 'End') return r.max;
  return e.key === 'Enter' ? null : undefined;
}

function onKey(/** @type {Resizer} */ r, /** @type {KeyboardEvent} */ e) {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const next = keyWidth(r, e, shown(r) ?? measured(r));
  if (next === undefined) return;
  e.preventDefault();
  setWidth(r, next);
}

// Fits the panel whenever main's width changes.
function watchMain(/** @type {Resizer} */ r, /** @type {() => void} */ fit) {
  let was = 0; // nothing while main is not shown
  const seen = new ResizeObserver(([e]) => {
    const now = e.contentRect.width;
    if (!now || now === was) return;
    was = now;
    // Not observed meanwhile: the width set here may change main's height, which would be told as a loop.
    seen.unobserve(r.main);
    fit();
    requestAnimationFrame(() => seen.observe(r.main));
  });
  seen.observe(r.main);
}

function bindHandle(/** @type {Resizer} */ r) {
  r.root.addEventListener('pointerdown', (e) => drag(r, e));
  r.root.addEventListener('mousedown', (e) => e.preventDefault());
  r.root.addEventListener('dblclick', () => setWidth(r, null));
  r.root.addEventListener('keydown', (e) => onKey(r, e));
}

/**
 * The handle of one side panel's width; the file's head says what each part is.
 * @param {Parts} parts
 */
export function createResizer(parts) {
  const { main, panel, key, name, min, max, handle = '', follow } = parts;
  const root = el('div.side-resize' + handle, {
    role: 'separator',
    'aria-orientation': 'vertical',
    tabindex: '0',
    'aria-controls': panel.id || null,
    'aria-label': 'Resize the ' + name,
  });
  const { maxShare = 1, target = main, also = [] } = parts;
  /** @type {Resizer} */
  const r = { ...parts, maxShare, target, also, root, width: null, laid: false };

  // A width saved by an older window size or another screen is brought into range.
  const saved = Number(prefs.get(key, null));
  if (Number.isFinite(saved) && saved > 0) r.width = Math.round(Math.max(min, Math.min(max, saved)));
  bindHandle(r);

  // Told after the layout the browser makes anyway, so showing the page reads none for it.
  const sized = new ResizeObserver(() => tell(r));
  sized.observe(panel);
  if (!follow) sized.observe(main);
  function sync() {
    apply(r);
    // Observed anew, the panel is reported at the next layout also when its size stayed: the
    // handle's limit hangs on the other panel too.
    sized.unobserve(panel);
    sized.observe(panel);
  }
  const fit = () => {
    r.laid = true;
    sync();
  };
  if (follow) watchMain(r, fit);
  apply(r);
  return { root, sync, fit };
}
