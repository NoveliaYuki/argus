// The Agents canvas: an open, calm surface with one box per running agent and
// the connections between them. Pan by drag or two fingers, zoom by pinch, fit to screen.
// Positions come from layout.js, what to draw from agents-model.js.
//
//   const cv = createCanvas({ host });
//   cv.setData(derived);     // cheap when little changed (boxes are keyed and compared)
//   cv.fit(true);            // the whole team in view
//   cv.select('w:J-91');     // highlights this box's connections
//   cv.getView() / cv.setView({x, y, k})
//
// This file has the elements, the state and the public face; canvas-view.js moves
// and paints the view, canvas-fit.js says where it rests, canvas-hands.js and
// canvas-press.js take the pointer, canvas-hover.js says and lights what is under
// it, canvas-cards.js and canvas-links.js draw.

import { el, svgEl, prefs } from '../app/util.js';
import { store } from '../app/store.js';
import { layout, G, G_PRO, G_PRO_TOUCH } from './layout.js';
import { v3icons } from './common.js';
import { slimes } from '../app/slimes.js';
import { createFullscreen } from './fullscreen.js';
import { refresh as refreshTip } from '../app/tooltip.js';
import { apply, centreOn, clampK, coarse, rest, take, zoomBy } from './canvas-view.js';
import { besideOf, fit, followFit, refit, watchRoom } from './canvas-fit.js';
import { onKey, takeDrags, takeWheel } from './canvas-hands.js';
import { takePresses } from './canvas-press.js';
import { hideTip, keepTip, paintHot, sayAgain, select, watchTip } from './canvas-hover.js';
import { clock, drawBoxes, elapsed, placeTurns, watchTurns } from './canvas-cards.js';
import { drawLinks } from './canvas-links.js';

/** @typedef {ReturnType<typeof layout>} Lay */
/**
 * One diagram: its elements, its state, and what was readied for it.
 * @typedef {ReturnType<typeof newElements> & ReturnType<typeof newState> & {
 *   onOpen?: (id: string) => void,
 *   slimes: ReturnType<typeof import('./slime-skin.js').createSlimeField>,
 *   beside: ReturnType<typeof import('./beside.js').createBeside>,
 *   fs: ReturnType<typeof createFullscreen>,
 *   controls: HTMLElement,
 *   drawPinch: () => void,
 *   pointed: (e: PointerEvent) => void,
 *   spins: { spots: Float32Array, node: HTMLElement, view: () => { x: number, y: number, k: number }, still: () => boolean },
 *   slotSize: ResizeObserver | null,
 *   turning: IntersectionObserver | null,
 * }} Diagram
 */

function newElements() {
  const root = el('div.ag-cv', { tabindex: '0', role: 'application', 'aria-label': 'Agents canvas' });
  const dots = el('div.ag-dots');
  const world = el('div.ag-world');
  const svg = svgEl('svg', { class: 'ag-links', 'aria-hidden': 'true' });
  const labels = el('div.ag-labels');
  const boxesLayer = el('div.ag-boxes');
  // A layer that is only moved or scaled keeps the pixels it was drawn with. So
  // what is scaled, the drawing, is no layer: it is painted at its zoom on the
  // sheet, a layer that undoes that zoom and so lies on the screen pixel for
  // pixel. A layer within the drawing would make it one: what turns by itself
  // lies beside it (placeTurns).
  const sheet = el('div.ag-sheet');
  const drawing = el('div.ag-drawing');
  const turns = el('div.ag-turns', { 'aria-hidden': 'true' });
  drawing.append(svg, labels, boxesLayer);
  sheet.append(drawing, turns);
  world.append(sheet);
  const shield = el('div.ag-shield', { 'aria-hidden': 'true' }); // over the cards while a scroll runs
  const tip = /** @type {HTMLElement & { again?: () => void }} */ (el('div.ag-tip', { role: 'tooltip', hidden: true }));
  const empty = el('div.ag-empty', { hidden: true }); // kept for setEmpty(); the page shows its own cards
  const zoomWord = el('button.ag-zoomword', { type: 'button', 'aria-label': 'Zoom level', 'data-tip': 'Zoom level', text: '100%' });
  return { root, dots, world, svg, labels, boxesLayer, sheet, drawing, turns, shield, tip, empty, zoomWord };
}

// The view as it was left, else where a diagram begins.
function leftView() {
  const view = prefs.get('agents.view3', null);
  if (view && [view.x, view.y, view.k].every(Number.isFinite)) return { view, touched: true, saved: true };
  return { view: { x: 40, y: 40, k: 1 }, touched: false, saved: false };
}

const newState = () => ({
  ...leftView(), // touched: the owner moved the view: it is theirs from then on
  data: /** @type {Pick<AgentsDiagram, 'boxes' | 'links'> | null} */ (null), // what setData was last given
  lay: /** @type {Lay | null} */ (null),
  skin: 'professional', // or 'slimes': the same boxes and connections, drawn as slimes
  boxEls: new Map(), // box id -> { el, sig, time }
  linkEls: new Map(), // link id -> { path, dot, label, sig }
  linksOf: new Map(), // box id -> its links, of linkEls
  awayAt: 0, // the moment of the last reading while the server is away, else 0

  // the highlight and the tip
  selected: '',
  hovered: '',
  linkHot: '', // a connection's chip or line under the pointer
  lit: /** @type {[Element, string][]} */ ([]), // [element, class] of what is highlighted now
  raised: /** @type {any[]} */ ([]), // the links drawn over the others: the lit ones
  tipFor: /** @type {Element | null} */ (null), // what the shown tip is about: it goes when that goes
  shut: '', // the card that was opened under the pointer: it says nothing until the pointer has left it
  still: /** @type {{ x: number, y: number } | null} */ (null), // where the pointer was then, until it moves
  staying: false, // a focus that is given back moves nothing
  hushed: false, // and after a click elsewhere it says nothing either

  // the view
  drawnK: 0, // the zoom the diagram is painted at
  drew: 0, // the frame in which it was painted on its way
  stood: /** @type {{ x: number, y: number, from: { x: number, y: number }, density: number } | null} */ (null), // the view at rest, the pixels it was put on and how dense they are
  saveT: 0,
  restT: 0,
  zoomT: 0, // runs from a step of the wheel's zoom until it has ended
  anim: 0,
  going: /** @type {any} */ (null), // where the running pan ends, null while none runs
  whole: false, // the whole team was asked for
  team: /** @type {{ view: { x: number, y: number, k: number }, skin: string, coords: string[], all: boolean } | null} */ (null), // where it rested by itself, and the team then
  first: '', // the box the view opened at: it stays that one
  room: /** @type {{ w: number, h: number } | null} */ (null), // the last size seen; a hidden canvas has none and keeps it
  late: /** @type {{ w: number, h: number } | null} */ (null), // the change of the size that waits for the diagram to be let go
  unfit: false, // and so does a fit

  // the pointer
  // glide: where the view was on its way by itself when it was pressed, and for which team
  drag: /** @type {{ id: number, x: number, y: number, vx: number, vy: number, control?: boolean, glide?: { to: { x: number, y: number, k: number }, team: unknown } | null } | null} */ (
    null
  ),
  moved: false,
  fingers: new Map(), // pointer id -> where that finger is
  finger: false, // the last pointer down was a finger
  // Where that finger really was: a browser may put a tap's click a few px off,
  // onto something near that can be clicked.
  spot: /** @type {{ x: number, y: number } | null} */ (null),
  // the two fingers and what they started from
  pinch: /** @type {{ a: number, b: number, left: number, top: number, span: number, k: number, x: number, y: number } | null} */ (null),
  pinched: false, // this touch had two fingers: nothing of it is a click
  pinchFrame: 0, // both fingers' moves are drawn once a frame
  lettingGo: 0, // runs from the release until the diagram may move again
  // where the press is and what it is on (thingAt); off: not to be answered
  press:
    /** @type {{ x: number, y: number, off: boolean, slime?: string, card?: string, badge?: boolean, still?: boolean, link?: string, href?: string | null } | null} */ (
      null
    ),
  fresh: false, // a pointerdown came, its mousedown not yet
});

const btn = (icon, label, fn) => {
  const b = el('button.ag-btn', { type: 'button', 'aria-label': label, 'data-tip': label });
  b.innerHTML = v3icons[icon];
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    fn();
  });
  return b;
};

function sizeTo(/** @type {Diagram} */ cv, drawn) {
  cv.svg.setAttribute('width', String(drawn.width));
  cv.svg.setAttribute('height', String(drawn.height));
  cv.svg.setAttribute('viewBox', '0 0 ' + drawn.width + ' ' + drawn.height);
  cv.world.style.width = drawn.width + 'px';
  cv.world.style.height = drawn.height + 'px';
}

const spacing = (/** @type {Diagram} */ cv) => (cv.skin !== 'professional' ? G : coarse.matches ? G_PRO_TOUCH : G_PRO);
function setData(/** @type {Diagram} */ cv, /** @type {Pick<AgentsDiagram, 'boxes' | 'links'>} */ d) {
  const lineWas = cv.linkHot,
    chipWas = cv.linkEls.get(lineWas)?.chip,
    held = cv.beside.held();
  cv.data = d;
  slimes.skin?.setWorld(d.boxes, store.snapshot && store.snapshot.teams);
  cv.lay = layout(d.boxes, d.links, spacing(cv));
  drawBoxes(cv, d.boxes);
  drawLinks(cv, d.links);
  cv.slimes.place([...cv.boxEls].filter(([, e]) => e.slime).map(([id, e]) => [e.slime, cv.lay?.pos.get(id)]));
  sizeTo(cv, cv.lay);
  cv.empty.hidden = true;
  keepTip(cv);
  paintHot(cv);
  followFit(cv);
  cv.beside.keep(held, true);
  sayAgain(cv, lineWas, chipWas);
  placeTurns(cv);
}

// The clocks of the running boxes, once a second.
function tick(/** @type {Diagram} */ cv) {
  if (cv.stood && cv.stood.density !== window.devicePixelRatio) rest(cv);
  for (const e of cv.boxEls.values()) {
    if (!e.time || !e.box) continue;
    const t = elapsed(cv, e.box);
    if (e.time.textContent !== t) e.time.textContent = t;
    if (cv.skin === 'slimes' && e.slime) e.slime.paint(e.box, clock(cv));
  }
}

// The server went (at: the moment of the last reading, which may move on) or is back (0).
function setAway(/** @type {Diagram} */ cv, at) {
  if (at === cv.awayAt) return;
  cv.awayAt = at;
  cv.root.toggleAttribute('data-away', !!at);
  tick(cv);
  if (!cv.tip.hidden && cv.tip.again) cv.tip.again();
}

function setEmpty(/** @type {Diagram} */ cv, title, text) {
  cv.empty.replaceChildren(el('b', { text: title }), text ? el('span', { text }) : '');
  cv.empty.hidden = !!(cv.data && cv.data.boxes.length);
}

// Professional or Slimes: the same canvas, so the view (pan and zoom) stays.
function setSkin(/** @type {Diagram} */ cv, next) {
  next = next === 'slimes' ? 'slimes' : 'professional';
  if (next === cv.skin) return;
  cv.skin = next;
  cv.root.dataset.skin = cv.skin;
  cv.root.removeAttribute('data-spun'); // the canvas says so again
  hideTip(cv);
  if (!cv.data) return;
  setData(cv, cv.data);
  rest(cv);
}

// The buttons over the lower left, and the full view one of them opens.
function addControls(/** @type {Diagram} */ cv) {
  const fsBtn = btn('fullscreen', 'Full screen', () => cv.fs.toggle());
  fsBtn.dataset.fullscreen = 'off';
  cv.fs = createFullscreen(cv.root, {
    onChange: (on) => {
      const label = on ? 'Leave full screen' : 'Full screen';
      fsBtn.setAttribute('aria-label', label);
      fsBtn.dataset.tip = label;
      refreshTip(fsBtn);
      fsBtn.dataset.fullscreen = on ? 'on' : 'off';
      fsBtn.innerHTML = v3icons[on ? 'fullscreenExit' : 'fullscreen'];
      setTimeout(refit, 50, cv);
    },
  });
  cv.controls = el(
    'div.ag-controls',
    null,
    btn('minus', 'Zoom out', () => zoomBy(cv, 1 / 1.3)),
    cv.zoomWord,
    btn('plus', 'Zoom in', () => zoomBy(cv, 1.3)),
    btn('fit', 'Fit all agents', () => fit(cv, true, true)),
    fsBtn,
  );
}

// Slimes are built for the boxes in and near the view; none while the canvas is
// out of sight, or while two fingers pinch it (a build would hold a frame up).
function seenBySlimes(/** @type {Diagram} */ cv) {
  if (!cv.room || cv.pinch || cv.root.closest('[hidden]')) return null;
  return { x: -cv.view.x / cv.view.k, y: -cv.view.y / cv.view.k, w: cv.room.w / cv.view.k, h: cv.room.h / cv.view.k };
}

function setView(/** @type {Diagram} */ cv, v) {
  cv.view = { x: v.x, y: v.y, k: clampK(v.k) };
  take(cv);
  apply(cv);
}

// stay: the diagram does not pan to it; hush: no hover box, the pointer is elsewhere.
function focusBox(/** @type {Diagram} */ cv, id, stay, hush) {
  const e = cv.boxEls.get(id);
  const a = e && e.el.querySelector('.ag-open');
  cv.staying = stay;
  cv.hushed = hush;
  if (a) a.focus({ preventScroll: true });
  cv.staying = cv.hushed = false;
}

// The slimes of the diagram's cards, built and let go as they come into view:
// made once there is a Slimes skin to make them with.
function slimeField(view) {
  let field = /** @type {Diagram['slimes'] | undefined} */ (undefined);
  const made = () => (field ||= slimes.skin?.createSlimeField(view));
  return {
    look: () => made()?.look(),
    place: (/** @type {Parameters<Diagram['slimes']['place']>[0]} */ list) => made()?.place(list),
  };
}

/**
 * Makes a diagram in `host`; onOpen(id) is told of a card that is opened (Professional).
 * @param {{ host: HTMLElement, onOpen?: (id: string) => void }} on
 */
export function createCanvas({ host, onOpen }) {
  const cv = /** @type {Diagram} */ (Object.assign(newElements(), newState(), { onOpen }));
  const { root } = cv;
  addControls(cv);
  root.append(cv.dots, cv.world, cv.shield, cv.controls, cv.tip, cv.empty);
  host.append(root);
  cv.slimes = slimeField(() => seenBySlimes(cv));
  cv.beside = besideOf(cv);
  watchRoom(cv);
  // In this order: one that takes an event away is asked before the next.
  takeDrags(cv);
  takePresses(cv);
  takeWheel(cv);
  watchTip(cv);
  watchTurns(cv);
  root.dataset.skin = cv.skin;
  // A finger or a mouse gives a one-line card its height (layout.js).
  coarse.addEventListener('change', () => {
    if (cv.data) setData(cv, cv.data);
  });

  return {
    root,
    setData: (/** @type {Pick<AgentsDiagram, 'boxes' | 'links'>} */ d) => setData(cv, d),
    // The next data is fitted as a team seen for the first time.
    fitNext: () => void (cv.team = null),
    setSkin: (/** @type {string} */ next) => setSkin(cv, next),
    skin: () => cv.skin,
    fit: (smooth, all) => fit(cv, smooth, all),
    tick: () => tick(cv),
    setAway: (/** @type {number} */ at) => setAway(cv, at),
    select: (/** @type {string} */ id) => select(cv, id),
    setEmpty: (title, text) => setEmpty(cv, title, text),
    onKey: (/** @type {KeyboardEvent} */ e) => onKey(cv, e),
    leaveFullscreen: () => cv.fs.exit(),
    getView: () => ({ ...cv.view }),
    setView: (v) => setView(cv, v),
    centreOn: (/** @type {string} */ id) => centreOn(cv, id),
    // The view is drawn again (the page was hidden while the size changed).
    redraw: () => refit(cv),
    // A card is opened in a panel over the diagram, and closed again: at once, or smoothly.
    openBeside: cv.beside.open,
    closeBeside: cv.beside.close,
    selected: () => cv.selected,
    // Focus the card (its link) of a box, e.g. after the details panel closes.
    focusBox: (/** @type {string} */ id, stay = false, hush = false) => focusBox(cv, id, stay, hush),
    boxOf: (id) => (cv.boxEls.get(id) || {}).box || null,
    boxIds: () => [...cv.boxEls.keys()],
    layout: () => cv.lay,
  };
}

export { G };
