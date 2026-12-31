// Memory: the shelves, in three dimensions. One column per kind of note, front to
// back how far it can be relied on (measured, estimated, stated, unsourced, any
// value not known here, superseded, expired; one row each, the known ones always
// drawn), height is the date, the newest on top.
// Every author has a shape and a colour; a note no longer current is that shape in
// outline. Drawn by hand on one canvas with a perspective camera: no library, no
// WebGL, nothing from the network.
//
// The camera turns about the fixed centre of the table, always: nothing selected
// or unselected ever moves it. Every name on the picture (row, column, date) is
// projected each frame from the point it names, with the same camera as the marks.
//
// Navigation: drag to turn, wheel to zoom, Fit. Click a note: the rest dims and the
// note and its related notes stay lit, in place. With no note chosen, the pointer
// on one lights it and those a line joins it to (links.js, map-lines.js).
//
// The table is built from every note; a filter that leaves one out only takes its
// mark away, so rows, levels and the other cells stay.
//
// Cost: the canvas is drawn only when something changed (one animation frame per
// change, a short tween for Fit and for a name half faded as the map comes to
// rest); an idle map runs no loop.

import { todayNumber } from './common.js';
import { createFullscreen, FS_ICON_ENTER, FS_ICON_EXIT, FIT_ICON } from '../fullscreen.js';
import { newCamera, newView } from './map-camera.js';
import { dateWidth } from './map-places.js';
import { glide } from './map-centre.js';
import { measure, paintSelection, paintVisibility, rebuild, sameSet } from './map-build.js';
import { draw, invalidate, newFade, stopFlight } from './map-draw.js';
import { closePile, fitView, followKeys, followPointer, forgetPlace, hideTip, html, orbit, zoomBy } from './map-hands.js';
import { probesOf } from './map-probe.js';
import { linksMode, mapEdges } from './links.js';

const NS = 'http://www.w3.org/2000/svg';
const icon = (d) => {
  const s = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24',
    width: 16,
    height: 16,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.9,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  }))
    s.setAttribute(k, String(v));
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', d);
  s.append(p);
  return s;
};

const RESIZE_DELAY_MS = 80;

/**
 * @typedef {{ x: number, y: number, w: number, h: number, px?: number, py?: number }} Box  a rectangle on the screen
 * @typedef {[number, number]} Point
 * @typedef {ReturnType<typeof import('./map-table.js').tableGeo>} Geo
 * @typedef {{ n: number, cap: number, fits: number, mid: number[], grids: number[][][], items: Item[] }} Cell
 * @typedef {ReturnType<typeof import('./common.js').authorStyle> & { data: MemNote, cell: string, of: Cell, x: number, y: number, z: number,
 *   crowd: number, alone: boolean, faces: (ReturnType<typeof import('./common.js').authorStyle> & { owner: string, hollow: boolean })[], authors: number, more?: { text: string, box: { x: number, y: number, w: number, h: number } } | null, bx: number[], bz: number[], room: unknown, sx: number, sy: number, k: number, zc: number,
 *   ok: boolean, pr: number, alpha: number, out: boolean }} Item  one note's mark
 * @typedef {Record<string, number[]> & { css(name: string, a?: number): string, font: string }} Palette
 * @typedef {import('./map-hands.js').Drag} Drag
 */
// What was done so far, for the checks: `searches` is how often the distance of the fit was looked for.
const newCounts = () => ({ frames: 0, rafCalls: 0, lastMs: 0, drawn: 0, builds: 0, searches: 0 });
// What the tip says now: the note, how many are there, the title and a crowd's authors. Then where on the map the pointer
// or the held finger that was told rests, what lies over it, and what a frame asks once its marks stand, set by what
// follows the pointer.
const newTip = () => ({
  tipFor: null,
  tipHere: 1,
  tipTitle: '',
  tipFaces: /** @type {unknown} */ (null),
  toldAt: { x: 0, y: 0 },
  pileBox: /** @type {Box | null} */ (null), // where the open list of the notes at a place lies
  placed: () => {},
});
// Where the map stands (map-centre.js): how much of the right side the middle of the room leaves out, which comes to
// `cover` as Fit moves, and the size of the picture beside the camera's own.
const newPlace = () => ({
  cover: 0, // how much of the map's right side the reader lies over: no title is put there
  lies: 0,
  liesFrom: 0, // what it was when the glide began
  last: /** @type {import('./map-centre.js').Place | null} */ (null), // the place last drawn, at the fit's distance
  from: /** @type {import('./map-centre.js').Place | null} */ (null), // that of the frame a glide took over from
  off: /** @type {import('./map-centre.js').Place | null} */ (null), // how far that was from the glide's end
  hand: false, // the reader's edge is being dragged
  way: 1, // how far the glide has come, 0 to 1
  turnsSeen: 0, // how often all that a whole turn shows was looked at, for the checks
  glide: 0,
  size: 1,
  edge: 0, // px inside the map's border that names are kept
  reach: /** @type {number[] | null} */ (null), // the left and right of a whole turn, for names gone out past marks
  around: /** @type {import('./map-centre.js').Around | null} */ (null),
});
// The connections between the notes: the edges the map can draw (links.js), which of them it draws at
// rest, and the lines the last frame drew.
const newLinks = (mode) => ({
  rawEdges: /** @type {MemEdge[]} */ ([]),
  links: /** @type {MemEdge[]} */ ([]),
  linkMode: linksMode(mode),
  lines: /** @type {import('./map-lines.js').Line[]} */ ([]),
});
// The state of a map nothing was drawn of yet, for the elements it is made of.
const newMap = (elements, opts) => ({
  ...elements,
  ...newCounts(),
  opts,
  w: 800,
  h: 600,
  dpr: 1,
  set: false,
  nodes: /** @type {MemNote[]} */ ([]),
  ...newLinks(opts.links),
  items: /** @type {Map<string, Item>} */ (new Map()),
  list: /** @type {Item[]} */ ([]),
  cells: /** @type {Cell[]} */ ([]),
  geo: /** @type {Geo | null} */ (null),
  dateW: 0,
  cam: newCamera(),
  V: newView(),
  out: [0, 0, 0, 0], // the last projected point: x and y on the screen, the scale, the depth
  fitDist: 900,
  radius: 400,
  selected: /** @type {string | null} */ (null),
  cursor: /** @type {string | null} */ (null),
  hover: /** @type {string | null} */ (null),
  here: 0, // how many notes are at the hovered place
  said: /** @type {{ words: string, by: string[], box: Box } | null} */ (null), // what the last frame's plate told the pointer
  linked: /** @type {ReturnType<typeof import('./common.js').relatedOf>} */ ([]),
  linkedSet: /** @type {Set<string>} */ (new Set()),
  visible: /** @type {Set<string> | null} */ (null),
  used: /** @type {Set<string>} */ (new Set()),
  shaded: /** @type {any[]} */ ([]),
  matches: /** @type {Set<string> | null} */ (null),
  vis: /** @type {Item[]} */ ([]),
  userMoved: false,
  raf: 0,
  anim: 0,
  dirty: false,
  drawnAt: 0, // when the last frame was drawn
  fade: newFade(),
  // the corner the dates stand at, the one the last frame showed, one over the box, and the order of their column
  held: { k: -1, shown: -1, inner: -1, from: -1 },
  pal: /** @type {Palette | null} */ (null),
  labelBoxes: /** @type {Box[]} */ ([]),
  labels: /** @type {any[]} */ ([]),
  laid: /** @type {any[]} */ ([]), // the dates and names of the frame as they are painted
  ox: 0,
  fitOx: 0, // how far right of the map's middle the table's centre is seen, now and at the fit
  oy: 0,
  fitOy: 0, // and how far under it: the fit puts what is seen, not the table's centre, in the middle
  shown: false, // does the map have a size on the page: told by the observer, so a frame reads no layout
  ctl: /** @type {Box | null} */ (null), // the box of the two buttons over the map
  ...newPlace(),
  keep: /** @type {Box[]} */ ([]), // the chosen, hovered and key-cursor marks as drawn: nothing is put over them
  widths: /** @type {Map<string, Map<string, number>>} */ (new Map()), // of texts, by font
  wraps: /** @type {Map<string, string[]>} */ (new Map()), // the lines of texts, by font and width
  ...newTip(),
  pointers: /** @type {Map<number, { x: number, y: number }>} */ (new Map()), // the fingers on the map
  drag: /** @type {Drag | null} */ (null),
  press: /** @type {ReturnType<typeof setTimeout> | number} */ (0),
  resizeTimer: /** @type {ReturnType<typeof setTimeout> | number} */ (0),
  resizeFrame: 0,
});

const button = (label, d, onclick, extra) => {
  const b = html('button', 'mem-ctl', { type: 'button', 'aria-label': label, title: label, ...(extra || {}) });
  b.append(icon(d));
  b.addEventListener('click', onclick);
  return b;
};
// The canvas with what stands over it; the two buttons come with addControls.
function mapElements() {
  const root = html('div', 'mem-c3', {
    tabindex: '0',
    role: 'group',
    'aria-label': 'Memory: notes on shelves by kind, reliability and date',
  });
  const canvas = html('canvas', 'mem-c3-canvas', { 'aria-hidden': 'true' });
  return {
    root,
    canvas,
    ctx: /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d')),
    probeEl: html('span', 'mem-c3-probe', { 'aria-hidden': 'true' }),
    tip: html('div', 'mem-tip', { role: 'tooltip', hidden: true }),
    pile: html('div', 'mem-pile', { role: 'group', 'aria-label': 'Notes here', hidden: true }),
    controls: html('div', 'mem-controls', { role: 'toolbar', 'aria-label': 'Map controls' }),
  };
}
// Fit and Full screen. Returns the full view.
function addControls(S) {
  const fsBtn = button('Full screen', FS_ICON_ENTER, () => fs.toggle(), { 'data-fullscreen': 'off' });
  const fs = createFullscreen(S.root, {
    onChange: (on) => {
      const label = on ? 'Leave full screen' : 'Full screen';
      fsBtn.setAttribute('aria-label', label);
      fsBtn.title = label;
      fsBtn.dataset.fullscreen = on ? 'on' : 'off';
      fsBtn.querySelector('path').setAttribute('d', on ? FS_ICON_EXIT : FS_ICON_ENTER);
    },
  });
  S.controls.append(
    button('Fit the whole table', FIT_ICON, () => fitView(S, true)),
    fsBtn,
  );
  return fs;
}

function settle(S) {
  S.resizeTimer = 0;
  if (S.nodes.length) rebuild(S);
  if (!S.userMoved) fitView(S, false);
  else invalidate(S);
}
function onResize(S) {
  const first = !S.set;
  // no size, or the table already stands at this one; what changed out of sight is drawn before this frame is shown
  if (!measure(S)) {
    if (S.dirty && !S.anim) draw(S);
    return;
  }
  forgetPlace(S);
  clearTimeout(S.resizeTimer);
  cancelAnimationFrame(S.resizeFrame);
  if (first) {
    settle(S);
    return;
  }
  invalidate(S);
  // After the delay, and once a whole frame has passed without a new size: where a frame takes longer than
  // the delay, the next size of a drag is not told yet when the time is up.
  S.resizeTimer = setTimeout(() => {
    S.resizeFrame = requestAnimationFrame(() => {
      S.resizeFrame = requestAnimationFrame(() => settle(S));
    });
  }, RESIZE_DELAY_MS);
}
// The date names are measured in the UI font: fit again when a font that comes changes them. The event comes for every
// face: the camera stays unless the measured width of the names changed.
function onFonts(S) {
  S.widths.clear();
  S.wraps.clear();
  S.around = null;
  if (!S.set || !S.geo) return;
  if (Math.abs(dateWidth(S, S.geo) - S.dateW) > 0.5) {
    rebuild(S);
    if (!S.userMoved) fitView(S, false);
  }
  invalidate(S);
}
// Follows the map's size, the theme and the fonts. Returns what ends that.
function followPage(S) {
  const size = new ResizeObserver(() => onResize(S)),
    theme = new MutationObserver(() => {
      S.pal = null;
      invalidate(S);
    });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
  size.observe(S.root);
  // told by the event: asking for document.fonts.ready lays out the half-built page at once
  const fonts = () => onFonts(S);
  document.fonts?.addEventListener('loadingdone', fonts);
  return () => {
    document.fonts?.removeEventListener('loadingdone', fonts);
    size.disconnect();
    theme.disconnect();
    stopFlight(S);
    clearTimeout(S.resizeTimer);
    clearTimeout(S.fade.timer);
    cancelAnimationFrame(S.resizeFrame);
    cancelAnimationFrame(S.raf);
    cancelAnimationFrame(S.glide);
  };
}

// Takes new notes and links; the camera stays where the user put it.
function setData(S, nodes, edges) {
  S.nodes = nodes;
  S.rawEdges = edges;
  S.links = mapEdges(edges);
  closePile(S);
  // the notes may come before the observer has told the first size: build at the real one, once
  if (!S.set) measure(S);
  rebuild(S);
  if (S.set && !S.userMoved) fitView(S, false);
  invalidate(S);
}
// after midnight the floors are named (and counted) again
function newDay(S) {
  if (!S.geo || S.geo.today === todayNumber()) return false;
  rebuild(S);
  if (!S.userMoved) fitView(S, false);
  invalidate(S);
  return true;
}
// Changes one of the sets of notes: those a filter leaves (`visible`) or those a search found (`matches`). A list
// of notes at a place would be out of date then: it closes.
function setNotes(S, which, set) {
  if (!sameSet(S[which], set)) closePile(S);
  S[which] = set;
  if (which !== 'matches') {
    paintVisibility(S);
    paintSelection(S);
  }
  invalidate(S);
}
// which connections the map draws at rest
function setLinks(S, mode) {
  S.linkMode = linksMode(mode);
  invalidate(S);
}
// Clicking a note changes nothing about the camera: the rest dims, the note and its related notes stay lit.
function select(S, id) {
  S.cursor = null;
  S.selected = id && S.items.has(id) ? id : null;
  paintSelection(S);
  hideTip(S);
  invalidate(S);
}
// the reader lies over this much of the map's right side, and `hand` drags its edge
function cover(S, px, hand) {
  const v = Math.max(0, px);
  // the edge taken or let go where it is, with no glide to stop, changes nothing on screen
  if (v === S.cover && (hand === S.hand || !S.glide)) {
    S.hand = hand;
    return;
  }
  S.cover = v;
  glide(S, hand, () => draw(S));
  invalidate(S);
}
/** The map of the notes; `opts` holds what it calls, onSelect(id, how) and onBack(), and the kept `links` mode. */
export function createMap3D(opts) {
  const S = newMap(mapElements(), opts),
    { root } = S,
    fs = addControls(S);
  root.append(S.canvas, S.controls, S.tip, S.probeEl, S.pile);
  const letGo = followPointer(S),
    leavePage = followPage(S);
  followKeys(S);
  const api = {
    root,
    controls: S.controls, // the buttons over the map
    setData: (nodes, edges) => setData(S, nodes, edges),
    newDay: () => newDay(S),
    leaveFullscreen: () => fs.exit(),
    setVisible: (set) => setNotes(S, 'visible', set),
    setMatches: (set) => setNotes(S, 'matches', set),
    select: (id) => select(S, id),
    setLinks: (mode) => setLinks(S, mode),
    hasNote: (id) => S.items.has(id),
    linkedIds: () => S.linked.map((l) => l.id),
    zoomBy(f) {
      stopFlight(S);
      zoomBy(S, f);
    },
    orbit(dyaw, dpitch) {
      stopFlight(S);
      orbit(S, dyaw, dpitch);
    },
    // the camera, for the checks
    get view() {
      return { ...S.cam };
    },
    fit: (animate) => fitView(S, animate),
    cover: (px, hand = false) => cover(S, px, hand),
    destroy() {
      letGo();
      leavePage();
    },
    ...probesOf(S),
  };
  root._mem3 = api;
  return api;
}
