// Memory: the map under the hand: drag to turn, wheel or pinch to zoom, the note under the pointer and its tip, the list of
// the notes at one place, and the keys. Nothing here moves the point the camera turns about.

import { authorMark, plural, retired } from './common.js';
import { onRelease } from '../../app/release.js';
import { DEFAULT_VIEW, clamp, project, updateCam } from './map-camera.js';
import { MARK_PX } from './map-table.js';
import { linkedShown } from './map-build.js';
import { CROWD_H, draw, flyTo, invalidate, reachOf, stopFlight } from './map-draw.js';

/**
 * @typedef {import('./map3d.js').Item} Item
 */

const PITCH_MIN = -0.25,
  PITCH_MAX = 1.5;

// The notes one point cannot tell apart: the mark under it, those more than half hidden with it and, at a crowd
// mark, all the notes it stands for. Newest first.
const hidden = (top) => (it) =>
  it !== top && ((top.crowd && it.cell === top.cell) || Math.hypot(it.sx - top.sx, it.sy - top.sy) <= 0.5 * (it.pr + top.pr));
function pileAt(S, top) {
  if (!top) return [];
  return [top, ...(S.vis || []).filter(hidden(top))].sort((a, b) =>
    a.data.date < b.data.date ? 1 : a.data.date > b.data.date ? -1 : a.data.title.localeCompare(b.data.title, undefined, { numeric: true }),
  );
}
// How many notes pileAt lists, counted only: a move of the pointer sorts nothing.
function pileSize(S, top) {
  const under = hidden(top);
  let n = 1;
  for (const it of S.vis || []) if (under(it)) n++;
  return n;
}
/** Closes the list of the notes at one place. False when none was open. */
export const closePile = (S) => {
  if (S.pile.hidden) return false;
  S.pile.hidden = true;
  S.pile.replaceChildren();
  invalidate(S);
  return true;
};
// How many notes a crowd's list holds, so that one which goes on below its edge shows it at every height; and of how
// many authors, where its mark cannot show them all.
function pileHead(list) {
  const authors = new Set(list.map((it) => it.data.owner)).size;
  return html('div', 'mem-pile-head', null, plural(list.length, 'note') + (authors > 3 ? ' · ' + authors + ' authors' : ''));
}
function openPile(S, list, clientX, clientY) {
  // a note that stands over a crowd may sort first: any of its notes makes the list a crowd's
  const head = list.some((it) => it.crowd) ? pileHead(list) : null;
  // the group is named as the focus goes into it: its head is heard with that name
  S.pile.setAttribute('aria-label', head ? 'Notes here: ' + head.textContent : 'Notes here');
  S.pile.replaceChildren(
    ...(head ? [head] : []),
    ...list.map((it) => {
      const b = html(
        'button',
        'mem-pile-note',
        { type: 'button', title: it.data.title, 'data-id': it.data.id },
        authorMark(it.data.owner, 11, retired(it.data)),
        html('span', null, null, it.data.title),
      );
      b.addEventListener('click', () => {
        closePile(S);
        S.root.focus({ preventScroll: true });
        S.opts.onSelect(it.data.id, { from: 'map' });
      });
      return b;
    }),
  );
  S.pile.hidden = false;
  hideTip(S);
  invalidate(S);
  const r = S.root.getBoundingClientRect();
  const x = clamp(clientX - r.left + 8, 8, Math.max(8, r.width - S.pile.offsetWidth - 8)),
    y = clamp(clientY - r.top + 8, 8, Math.max(8, r.height - S.pile.offsetHeight - 8));
  S.pile.style.transform = `translate(${x}px,${y}px)`;
  S.pile.scrollTop = 0;
  S.pileBox = { x, y, w: S.pile.offsetWidth, h: S.pile.offsetHeight };
  S.pile.querySelector('button').focus({ preventScroll: true });
}
// The pointer on a number box is told how many notes are there and whose, and on a mark whose it is: the plate on the
// map says so (map-draw.js), and the tip keeps the words unseen, for who hears the page. The keyboard cursor stands on
// one note and is told its title, which Enter opens, also in a crowded place: its tip is seen.
const showTip = (S, it, cx, cy, here, byName) => {
  S.tip.classList.toggle('is-unseen', !byName);
  writeTip(S, it, byName && it.crowd ? it.crowd : here, byName);
  placeTip(S, cx, cy);
};
// The title, and whose the note is, or whose the notes of a crowd are.
function tipLines(title, it, here, crowd) {
  const lines = title ? [html('div', 'mem-tip-title', null, title)] : [],
    { owner } = it.data,
    by = (name, hollow, ...more) => html('div', 'mem-tip-meta', null, authorMark(name, 11, hollow), name, ...more);
  if (!crowd) return [...lines, by(owner, retired(it.data), here > 1 ? ' · ' + here + ' notes here' : '')];
  const rest = it.authors > it.faces.length ? [html('div', 'mem-tip-meta', null, it.authors + ' authors')] : [];
  return [...lines, ...it.faces.map((face) => by(face.owner, face.hollow)), ...rest];
}
// The words of the tip, built once per note and count, not once per pointer move or frame.
function writeTip(S, it, here, byName) {
  const crowd = !!it.crowd && !byName,
    title = byName ? it.data.title : crowd ? it.crowd + ' notes here' : '';
  if (S.tipFor === it.data && S.tipHere === here && S.tipTitle === title && S.tipFaces === it.faces) return;
  S.tipFor = it.data;
  S.tipHere = here;
  S.tipTitle = title;
  S.tipFaces = it.faces;
  S.tip.replaceChildren(...tipLines(title, it, here, crowd));
}
// Shows the tip by the point, inside the map. It reads layout: never in a frame.
function placeTip(S, clientX, clientY) {
  S.tip.hidden = false;
  const r = S.root.getBoundingClientRect();
  let x = clientX - r.left + 14,
    y = clientY - r.top + 16;
  const tw = S.tip.offsetWidth,
    th = S.tip.offsetHeight;
  if (x + tw > r.width - 8) x = Math.max(8, clientX - r.left - tw - 14);
  if (y + th > r.height - 8) y = Math.max(8, clientY - r.top - th - 14);
  S.tip.style.transform = `translate(${x}px,${y}px)`;
}
/** Hides the tip. */
export const hideTip = (S) => {
  S.tip.hidden = true;
};
// Tells what is under the pointer at (px, py) of the map; `e` says where that is in the window.
function setHover(S, it, e, px, py) {
  S.toldAt = { x: px, y: py, cell: it?.cell, crowd: !!it?.crowd };
  const id = it ? it.data.id : null,
    here = it ? pileSize(S, it) : 0;
  if (id !== S.hover || here !== S.here) {
    S.hover = id;
    S.here = here;
    invalidate(S);
  }
  if (it && S.pile.hidden) showTip(S, it, e.clientX, e.clientY, here);
  else hideTip(S);
  S.canvas.style.cursor = it ? 'pointer' : '';
}
const local = (S, e) => {
  const r = S.canvas.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
};
// What the pointer or a held finger was told goes once the hand or the map has moved on; a chosen note keeps its title.
function forget(S) {
  if (!S.hover) return;
  unsay(S);
  hideTip(S);
  invalidate(S);
}
function unsay(S) {
  S.hover = null;
  S.here = 0;
  S.canvas.style.cursor = '';
}
// The tip of the pointer is unseen; the one of the keys is seen and is not the pointer's to take away.
const tipIsPointers = (S) => !S.tip.hidden && S.tip.classList.contains('is-unseen');
// The pointer is told nothing more, and the tip of the keys stays.
function untell(S) {
  if (tipIsPointers(S)) hideTip(S);
  unsay(S);
}
/** At a new size of the map, where the pointer was told is no place of it any more: it is told nothing. */
export function forgetPlace(S) {
  if (!S.hover) return;
  untell(S);
  invalidate(S);
}
const inBox = (b, x, y) => !!b && x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;
// Does what stands over the map lie over its point (x, y)? The reader, which may not have slid all the way over it yet,
// the open list of the notes at a place, or the buttons.
const lidded = (S, x, y) => x > S.w - S.cover || (!S.pile.hidden && inBox(S.pileBox, x, y)) || inBox(S.ctl, x, y);
// What a click would take where the pointer rests, if that is still what it was told: the same note or, in the same
// crowd, a member that is left there.
function stillTold(S) {
  const { x, y, cell, crowd } = S.toldAt,
    top = lidded(S, x, y) ? null : pick(S, x, y);
  return top && (top.data.id === S.hover || (top.cell === cell && (crowd || !!top.crowd))) ? top : null;
}
// However the map has moved, the pointer stays told only what a click would take. Every frame asks, as soon as it has
// placed the marks, and so draws what is left. It reads no layout: the point is kept in map pixels, and a new size of the
// map forgets it (map3d.js).
function keepTold(S) {
  if (!S.hover) return;
  const it = stillTold(S);
  if (it) {
    S.hover = it.data.id;
    S.toldAt.crowd = !!it.crowd;
    S.here = pileSize(S, it);
    if (tipIsPointers(S)) writeTip(S, it, S.here);
    return;
  }
  untell(S);
}
/** Moves the camera; f > 1 comes closer. */
export function zoomBy(S, f) {
  // f > 1 comes closer
  S.cam.dist = clamp(S.cam.dist / f, S.fitDist * 0.3, S.fitDist * 3);
  S.userMoved = true;
  closePile(S);
  invalidate(S);
}
/** Turns the camera about the centre of the table, by angles. */
export function orbit(S, dyaw, dpitch) {
  closePile(S);
  S.cam.yaw += dyaw;
  S.cam.pitch = clamp(S.cam.pitch + dpitch, PITCH_MIN, PITCH_MAX);
  S.userMoved = true;
  invalidate(S);
}
// A press that was no drag: the note under it is chosen, or the list of the notes at one place opens.
function choose(S, note, e) {
  // the map may have been built again since the press (new notes, a resize): the note pressed is taken as it stands now
  if (S.dirty) draw(S);
  const top = note && S.items.get(note.data.id);
  if (note && !top) return; // the note pressed is gone: the press chooses nothing, and closes nothing
  const here = pileAt(S, top);
  if (here.length > 1) openPile(S, here, e.clientX, e.clientY);
  else S.opts.onSelect(top ? top.data.id : null, { from: 'map' });
}
const endDrag = (S, id, e, broken) => {
  S.pointers.delete(id);
  if (!S.drag || id !== S.drag.id) return;
  const d = S.drag;
  S.drag = null;
  S.root.classList.remove('is-turning');
  clearTimeout(S.press);
  if (!broken && d.moved <= 4 && !d.held) choose(S, d.note, e);
};

/** A new element with a class, attributes and children; an attribute that is null or false is left out. */
export function html(tag, cls, attrs, ...kids) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) n.setAttribute(k, v === true ? '' : String(v));
  n.append(...kids.flat().filter((c) => c != null && c !== false));
  return n;
}
// How far the point (u, v), in mark radii, is outside a shape: 0 on it.
function outsideBy(pts, u, v) {
  if (!pts) return Math.max(0, Math.hypot(u, v) - 1);
  let inside = false,
    best = Infinity;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [x1, y1] = pts[j],
      [x2, y2] = pts[i];
    if (y1 > v !== y2 > v && u < x1 + ((x2 - x1) * (v - y1)) / (y2 - y1)) inside = !inside;
    const dx = x2 - x1,
      dy = y2 - y1,
      t = clamp(((u - x1) * dx + (v - y1) * dy) / (dx * dx + dy * dy), 0, 1);
    best = Math.min(best, Math.hypot(u - x1 - t * dx, v - y1 - t * dy));
  }
  return inside ? 0 : best;
}
/** Where a point of the world stands now, in client pixels. */
export function screenOf(S, x, y, z) {
  if (!S.set) return null;
  updateCam(S);
  if (!project(S, x, y, z)) return null;
  const r = S.canvas.getBoundingClientRect();
  return { x: r.left + S.out[0], y: r.top + S.out[1] };
}
/** The start view, all of the table seen. */
export function fitView(S, animate) {
  if (!S.set || !S.geo) return;
  S.ox = S.fitOx;
  S.oy = S.fitOy;
  S.userMoved = false;
  flyTo(S, { yaw: DEFAULT_VIEW.yaw, pitch: DEFAULT_VIEW.pitch, dist: S.fitDist }, animate ? 380 : 0);
}

// How far outside a mark the point (dx, dy) off its centre is, 0 on it.
const offMark = (it, dx, dy) =>
  it.crowd
    ? Math.hypot(Math.max(0, Math.abs(dx) - reachOf(it)), Math.max(0, Math.abs(dy) - (CROWD_H / 2) * (it.pr / MARK_PX)))
    : outsideBy(it.shape.pts, dx / it.pr, dy / it.pr) * it.pr;
// How far beside a mark the pointer is still on it.
const slopOf = (it) => Math.max(6 - it.pr, 0) + 3;
// The mark whose drawn shape is under the point, else one the point is just beside; of several, the
// one whose centre is nearest for its size.
function pick(S, px, py) {
  let best = /** @type {Item | null} */ (null),
    bon = false,
    bd = Infinity;
  for (let i = S.vis.length - 1; i >= 0; i--) {
    const it = S.vis[i],
      dx = px - it.sx,
      dy = py - it.sy,
      slop = slopOf(it);
    if (Math.abs(dx) > Math.max(it.pr * 1.43, reachOf(it)) + slop || Math.abs(dy) > it.pr * 1.43 + slop) continue;
    const off = offMark(it, dx, dy);
    if (off > slop) continue;
    const on = off === 0,
      d = Math.hypot(dx, dy) - reachOf(it);
    if (on === bon ? d < bd : on) {
      best = it;
      bon = on;
      bd = d;
    }
  }
  return best;
}
// The arrow keys walk the list, Escape closes it.
function onPileKey(S, e) {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closePile(S);
    S.root.focus({ preventScroll: true });
    return;
  }
  const own = /** @type {Element} */ (document.activeElement),
    next = e.key === 'ArrowDown' ? own.nextElementSibling : e.key === 'ArrowUp' ? own.previousElementSibling : null;
  if (!next?.matches('button')) return; // the head of the list is no line of it
  e.preventDefault();
  /** @type {HTMLElement} */ (next).focus();
}
/** @typedef {{ id: number, x: number, y: number, moved: number, note: Item | null, pinch: number, held?: boolean }} Drag  a press on the canvas */
function onDown(S, e) {
  const { canvas, pointers } = S;
  stopFlight(S);
  // a mouse or a pen still stands where it pointed; a finger that comes down has left that place
  if (e.pointerType === 'touch') forget(S);
  canvas.setPointerCapture(e.pointerId);
  onRelease(canvas, e, (up, broken) => endDrag(S, e.pointerId, up, broken));
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const [lx, ly] = local(S, e),
    d = /** @type {Drag} */ ({ id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0, note: pick(S, lx, ly), pinch: 0 });
  S.drag = d;
  hideTip(S);
  clearTimeout(S.press);
  // a finger held still on a mark names it, as the mouse over it does
  if (e.pointerType === 'touch' && pointers.size === 1 && d.note)
    S.press = setTimeout(() => {
      if (S.drag !== d || d.moved > 4 || pointers.size !== 1) return;
      d.held = true;
      setHover(S, d.note, e, lx, ly);
    }, 500);
  S.root.focus({ preventScroll: true });
}
// Two fingers apart or together zoom.
function pinch(S) {
  const { drag } = S,
    [a, b] = [...S.pointers.values()],
    d = Math.hypot(a.x - b.x, a.y - b.y);
  if (drag.pinch) zoomBy(S, d / drag.pinch);
  drag.pinch = d;
  drag.moved = 99;
}
function turnBy(S, e) {
  const { drag } = S,
    dx = e.clientX - drag.x,
    dy = e.clientY - drag.y;
  drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
  if (drag.moved <= 4) return;
  S.root.classList.add('is-turning');
  forget(S); // a hand that turns the map is not resting on a mark
  orbit(S, -dx * 0.0058, dy * 0.0058);
  drag.x = e.clientX;
  drag.y = e.clientY;
}
function onMove(S, e) {
  const { drag, pointers } = S;
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (drag && pointers.size === 2) pinch(S);
  else if (drag && e.pointerId === drag.id && e.buttons) turnBy(S, e);
  else {
    const [lx, ly] = local(S, e);
    setHover(S, pick(S, lx, ly), e, lx, ly);
  }
}
// A lifted finger "leaves": the name stays until the next touch.
function onLeave(S, e) {
  if (e.pointerType === 'touch') return;
  if (S.hover) {
    unsay(S);
    invalidate(S);
  }
  hideTip(S);
}
function onWheel(S, e) {
  e.preventDefault();
  stopFlight(S);
  zoomBy(S, Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0016) * (e.deltaMode === 1 ? 16 : 1)));
  if (!tipIsPointers(S)) hideTip(S);
}
/**
 * The drags, the wheel and the hover of the canvas, and what closes the list of the notes at one place. Returns what
 * takes the page's own listener away.
 */
export function followPointer(S) {
  const { canvas, pile } = S;
  S.placed = () => keepTold(S);
  pile.addEventListener('keydown', (e) => onPileKey(S, e));
  const elsewhere = (/** @type {PointerEvent} */ e) => {
    if (!pile.contains(/** @type {Node} */ (e.target))) closePile(S);
    if (e.target !== canvas) forget(S);
  };
  document.addEventListener('pointerdown', elsewhere, true);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => onDown(S, e));
  canvas.addEventListener('pointermove', (e) => onMove(S, e));
  // No click after a tap: it would press what the tap has just put under the finger (the list, the reader).
  canvas.addEventListener('touchend', (e) => e.preventDefault(), { passive: false });
  canvas.addEventListener('pointerleave', (e) => onLeave(S, e));
  canvas.addEventListener('wheel', (e) => onWheel(S, e), { passive: false });
  return () => document.removeEventListener('pointerdown', elsewhere, true);
}

const turnKey = (S, dy, dp) => {
  stopFlight(S);
  orbit(S, dy, dp);
};
const zoomKey = (S, f) => {
  stopFlight(S);
  zoomBy(S, f);
};
// walk between the notes related to the selected one: a ring marks the cursor, the tip names it
function walk(S, dir) {
  const near = linkedShown(S);
  if (!near.length) return;
  let i = S.cursor ? near.findIndex((l) => l.id === S.cursor) : -1;
  if (i < 0) i = dir > 0 ? -1 : near.length;
  const { id } = near[(i + dir + near.length) % near.length],
    it = S.items.get(id);
  S.cursor = id;
  invalidate(S);
  const p = screenOf(S, it.x, it.y, it.z);
  if (p) showTip(S, it, p.x + 4, p.y + 4, 1, true);
}
function dropCursor(S) {
  if (!S.cursor) return false;
  S.cursor = null;
  hideTip(S);
  invalidate(S);
  return true;
}
function openCursor(S) {
  const id = S.cursor;
  if (!dropCursor(S)) return false;
  S.opts.onSelect(id, { from: 'keyboard' });
  return true;
}
// What each key does; one that answers false leaves the key to the page.
/** @type {Record<string, (S: any, e: KeyboardEvent) => unknown>} */
const KEYS = {
  ArrowRight: (S, e) => (e.shiftKey ? turnKey(S, -0.14, 0) : walk(S, 1)),
  ArrowLeft: (S, e) => (e.shiftKey ? turnKey(S, 0.14, 0) : walk(S, -1)),
  ArrowDown: (S, e) => (e.shiftKey ? turnKey(S, 0, -0.1) : walk(S, 1)),
  ArrowUp: (S, e) => (e.shiftKey ? turnKey(S, 0, 0.1) : walk(S, -1)),
  Enter: openCursor,
  Backspace: (S) => S.opts.onBack && void S.opts.onBack(),
  // without a walking cursor the key is the page's: the full view, then the open note
  Escape: dropCursor,
  '+': (S) => zoomKey(S, 1.3),
  '=': (S) => zoomKey(S, 1.3),
  '-': (S) => zoomKey(S, 1 / 1.3),
  _: (S) => zoomKey(S, 1 / 1.3),
  f: (S) => fitView(S, true),
  F: (S) => fitView(S, true),
};
/** The keys of the map while it has the focus. */
export function followKeys(S) {
  const { root } = S;
  root.addEventListener('keydown', (e) => {
    if (e.target !== root || e.metaKey || e.ctrlKey || e.altKey || !Object.hasOwn(KEYS, e.key)) return;
    if (KEYS[e.key](S, e) !== false) e.preventDefault();
  });
  root.addEventListener('blur', () => {
    if (S.cursor) {
      S.cursor = null;
      invalidate(S);
    }
    hideTip(S);
  });
}
