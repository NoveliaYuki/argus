// Memory: the two side panels, the filters on the left and the reader on the right: docked beside
// the map, lying over it where there is no room, or sheets on a phone held upright; their widths.

import { prefs } from '../../app/util.js';
import { onRelease } from '../../app/release.js';
import { createResizer } from '../../app/resize.js';
import { chevron, foldButton, foldStrip } from '../../app/fold.js';
import { activeCount } from './facets.js';
import { h } from './common.js';

// What the map or table keeps beside the panels, a reader's own width over the page (memory.css)
// and what that reader leaves visible on a window too narrow for MAP_MIN.
const MAP_MIN = 380,
  OVER_W = 430,
  OVER_MIN = 200;

function button(cls, attrs, press, ...kids) {
  const b = h('button', cls, { type: 'button', ...attrs }, ...kids);
  b.addEventListener('click', press);
  return b;
}

// What a closed panel leaves at the edge.
function strip(side, word, open) {
  const b = foldStrip({ side, word, cls: 'mem-strip', open });
  b.append(h('span', 'mem-strip-n', { hidden: true }));
  return b;
}

const leftOpen = (p) => (p.tight.matches ? p.S.tightLeft : p.S.left);
const rightOpen = (p) => !p.slim.matches && (p.tight.matches ? p.S.tightRight : p.S.right);

// The reader's bar: back, dock, close, hide.
function sideBarOf(p) {
  const dockBtn = button('mem-sidebar-btn', {}, () => setRight(p, true), 'Dock');
  const closeBtn = button('mem-sidebar-btn', { title: 'Close the reader' }, () => setPeek(p, false), 'Close');
  const hideBtn = foldButton({ side: 'right', name: 'reader', cls: '.mem-sidebar-btn.mem-hide', fold: () => setRight(p, false) });
  const backBtn = button('mem-sidebar-btn mem-back', { hidden: true }, () => p.page.goBack(), chevron('back'));
  const title = h('span', 'mem-sidebar-k', null, 'Reader');
  const sideBar = h('div', 'mem-sidebar', null, title, backBtn, h('span', 'mem-spacer'), dockBtn, closeBtn, hideBtn);
  return { sideBar, dockBtn, closeBtn, hideBtn, backBtn };
}

// Builds the panels around the map or table in `center`.
function build(p, center) {
  const { facets, reader } = p.page;
  p.leftStrip = strip('left', 'Filters', () => setLeft(p, true));
  p.rightStrip = strip('right', 'Reader', () => setRight(p, true));
  p.collapseLeft = foldButton({ side: 'left', name: 'filters', cls: '.mem-collapse', fold: () => setLeft(p, false) });
  const fHead = facets.root.querySelector('.mem-f-head');
  if (fHead) fHead.append(p.collapseLeft);
  Object.assign(p, sideBarOf(p));
  p.sidePanel = h('div', 'mem-sidepanel', { id: 'mem-sidepanel' }, p.sideBar, reader.root);
  p.left = h('div', 'mem-left', { id: 'mem-left' }, facets.root, p.leftStrip);
  p.side = h('div', 'mem-side', { id: 'mem-side' }, p.sidePanel, p.rightStrip);
  p.state = h('div', 'mem-state', { hidden: true });
  p.main = h('div', 'mem-main', null, p.left, center, p.side, p.state);
}

// A drag handle on the inner edge of each panel; the widths are kept. The reader's goes where the
// reader goes, docked or over the page, and a reader over the page is held back as the filters widen.
// Each leaves the map or table MAP_MIN beside the other panel; a reader over the page may always have
// its own width there (memory.css), and leaves OVER_MIN of a window too narrow for MAP_MIN.
function resizers(p, also) {
  const { main } = p;
  const shared = (other) => main.getBoundingClientRect().width - other.getBoundingClientRect().width;
  const rightRoom = () => {
    const room = shared(p.left),
      over = main.classList.contains('is-peek');
    return { room, rest: over && window.innerWidth < 900 ? OVER_MIN : MAP_MIN, own: over ? Math.min(OVER_W, room) : 0 };
  };
  p.resizeL = createResizer({
    main,
    panel: p.left,
    side: 'left',
    key: 'v3.memory.leftW',
    name: 'filters',
    min: 180,
    max: 420,
    maxShare: 0.3,
    prop: '--mem-lw',
    cls: 'has-lw',
    handle: '.mem-resize.mem-resize-l',
    room: () => ({ room: shared(p.side), rest: MAP_MIN }),
    after: () => p.resizeR.sync(),
  });
  p.resizeR = createResizer({
    main,
    panel: p.sidePanel,
    side: 'right',
    key: 'v3.memory.rightW',
    name: 'reader',
    min: 260,
    max: 960,
    maxShare: 0.7,
    prop: '--mem-rw',
    cls: 'has-rw',
    handle: '.mem-resize.mem-resize-r',
    room: rightRoom,
    released: () => coverMap(p),
    holds: p.page.reader.root,
    also: [p.sidePanel, ...also],
  });
  p.left.append(p.resizeL.root);
  p.sidePanel.append(p.resizeR.root);
  // The first layout brings both kept widths into the room before it is painted: the filters
  // again after the reader, beside whose kept width they were first measured.
  const firstLayout = new ResizeObserver(() => {
    firstLayout.disconnect();
    p.resizeL.fit();
    p.resizeR.fit();
    p.resizeL.sync();
  });
  firstLayout.observe(main);
}

function sync(p) {
  p.resizeL.sync();
  p.resizeR.sync();
}

// the reader over the map: the map puts its titles beside it, also when the window changes its width. While its edge is
// dragged, docked too, the map follows the hand.
function coverMap(p) {
  const over = p.main.classList.contains('is-peek') && !p.main.classList.contains('is-sheets');
  // the reader's own handle: the filters' marks the page as resizing too, and its release is not told to the map
  p.page.map.cover(over ? p.sidePanel.offsetWidth - p.side.offsetWidth : 0, p.resizeR.root.classList.contains('is-dragging'));
}

// what narrows the map while the Filters panel is closed: the filters and a search
function paintStripCount(p) {
  const n = activeCount(p.S.filters) + (p.S.search.ids ? 1 : 0);
  const sn = /** @type {HTMLElement} */ (p.leftStrip.querySelector('.mem-strip-n'));
  sn.hidden = !n;
  sn.textContent = String(n);
}

// Which of the panels are in sight, as the page's width has them.
function inSight(p) {
  const sheets = p.upright.matches;
  if (sheets) return { sheets, left: p.S.sheet === 'filters', right: false, peek: p.S.sheet === 'reader' };
  const right = rightOpen(p);
  return { sheets, left: leftOpen(p), right, peek: !right && p.S.peek };
}

function paintMain(p, { sheets, left, right, peek }) {
  p.main.classList.toggle('is-sheets', sheets);
  if (sheets && p.S.sheet) p.main.dataset.sheet = p.S.sheet;
  else delete p.main.dataset.sheet;
  p.main.classList.toggle('is-left-closed', !left);
  p.main.classList.toggle('is-right-closed', !right);
  p.main.classList.toggle('is-peek', peek);
  p.S.readerUp = right || peek;
}

function paintStrips(p, { sheets, left, right, peek }) {
  p.leftStrip.setAttribute('aria-expanded', String(left));
  p.rightStrip.setAttribute('aria-expanded', String(sheets || p.slim.matches ? peek : right));
  p.leftStrip.tabIndex = left ? -1 : 0;
  p.rightStrip.tabIndex = right || peek ? -1 : 0;
  paintStripCount(p);
}

function paintButtons(p, { sheets, right, peek }) {
  p.dockBtn.hidden = sheets || p.slim.matches || right || !peek;
  p.closeBtn.hidden = right || !peek;
  p.hideBtn.hidden = !right;
}

// On a sheet the filters' button says Close.
function paintCollapse(p, sheets) {
  const b = p.collapseLeft;
  if (b.dataset.sheet === String(sheets)) return;
  b.dataset.sheet = String(sheets);
  const words = sheets ? 'Close the filters' : 'Hide the filters';
  b.title = words;
  b.setAttribute('aria-label', words);
  b.replaceChildren(sheets ? document.createTextNode('Close') : chevron('left'));
}

function paint(p) {
  const now = inSight(p);
  paintMain(p, now);
  paintStrips(p, now);
  paintButtons(p, now);
  paintCollapse(p, now.sheets);
  // The panel that is not shown must not take the keyboard either.
  p.page.facets.root.inert = !now.left;
  p.sidePanel.inert = !now.right && !now.peek;
  sync(p);
  coverMap(p);
}

function setSheet(p, name) {
  p.S.sheet = name;
  paint(p);
}

function setLeft(p, open, o = {}) {
  if (p.upright.matches) {
    setSheet(p, open ? 'filters' : '');
    return;
  }
  if (p.tight.matches) p.S.tightLeft = !!open;
  else {
    p.S.left = !!open;
    prefs.set('v3.memory.left', p.S.left);
  }
  paint(p);
  if (o.focus !== false) (leftOpen(p) ? p.page.facets.root.querySelector('.mem-collapse') : p.leftStrip).focus({ preventScroll: true });
}

// Keeps what was chosen of the docked reader; a slim page docks none.
function dock(p, open) {
  if (p.slim.matches) return;
  if (p.tight.matches) p.S.tightRight = open;
  else {
    p.S.right = open;
    prefs.set('v3.memory.right', p.S.right);
  }
}

function setRight(p, open, o = {}) {
  if (p.upright.matches) {
    setSheet(p, open ? 'reader' : '');
    return;
  }
  p.S.peek = p.slim.matches && !!open;
  dock(p, !!open);
  paint(p);
  if (o.focus !== false) (rightOpen(p) ? p.hideBtn : p.S.peek ? p.closeBtn : p.rightStrip).focus({ preventScroll: true });
}

function setPeek(p, on) {
  if (p.upright.matches) {
    if (on) setSheet(p, 'reader');
    else if (p.S.sheet === 'reader') setSheet(p, '');
    return;
  }
  on = !!on && !rightOpen(p);
  if (on === p.S.peek) return;
  p.S.peek = on;
  paint(p);
}

// The page was widened, narrowed or a phone turned: a note that was in sight stays so, in the sheet, docked or
// over the map, as the new width has it.
function relayout(p) {
  const seen = !!p.S.selected && p.S.readerUp;
  p.S.sheet = p.upright.matches && seen ? 'reader' : '';
  p.S.peek = !p.upright.matches && seen && !rightOpen(p);
  paint(p);
}

// A swipe down on a sheet's head closes it.
function swipeShuts(p, head) {
  head.addEventListener('pointerdown', (e) => {
    if (!p.upright.matches || e.target.closest('button, input, label, a')) return;
    const from = e.clientY;
    head.setPointerCapture(e.pointerId);
    onRelease(head, e, (up, broken) => {
      if (!broken && up.clientY - from > 48) setSheet(p, '');
    });
  });
}

// A sheet closes by its button, the system's back (app/back.js) or a swipe down on its head.
function bind(p) {
  new ResizeObserver(() => coverMap(p)).observe(p.sidePanel);
  p.main.addEventListener('mem:close-sheet', () => setSheet(p, ''));
  p.upright.addEventListener('change', () => relayout(p));
  p.tight.addEventListener('change', () => {
    p.S.tightLeft = p.S.tightRight = false;
    relayout(p);
  });
  p.slim.addEventListener('change', () => relayout(p));
  for (const head of [p.sideBar, p.page.facets.root.querySelector('.mem-f-head')]) swipeShuts(p, head);
}

/**
 * The side panels around the map or table. S.left and S.right are what the person set where there is room;
 * they stay as they are on a narrow page and hold again with the room.
 * @param {any} page the Memory page's parts (index.js)
 * @param {{ center: Node, also: Element[] }} around center: what stands between the panels; also: what a
 *   drag of the reader's handle moves beside it
 */
export function createPanels(page, { center, also }) {
  const p = /** @type {any} */ ({
    page,
    S: page.S,
    upright: window.matchMedia('(max-width: 600px) and (orientation: portrait)'),
    // A narrow page has no room for the two panels beside the map: the filters fold, and the reader with no
    // note (a chosen note opens over the map).
    tight: window.matchMedia('(max-width: 999.98px)'),
    // Under 900 px (where the docked panels' handles end) two docked panels would leave the map next to
    // nothing: the reader is not docked there, it lies over the map.
    slim: window.matchMedia('(max-width: 899.98px)'),
  });
  build(p, center);
  resizers(p, also);
  return {
    main: p.main,
    state: p.state,
    sidePanel: p.sidePanel,
    backBtn: p.backBtn,
    bind: () => bind(p),
    paint: () => paint(p),
    sync: () => sync(p),
    paintStripCount: () => paintStripCount(p),
    upright: () => p.upright.matches,
    leftOpen: () => leftOpen(p),
    rightOpen: () => rightOpen(p),
    /** Whether the filters are out of sight. */
    leftHidden: () => (p.upright.matches ? p.S.sheet !== 'filters' : !leftOpen(p)),
    setLeft: (/** @type {boolean} */ open, o = {}) => setLeft(p, open, o),
    setPeek: (/** @type {boolean} */ on) => setPeek(p, on),
    shutSheet: () => setSheet(p, ''),
    toggleLeft: () => setLeft(p, !leftOpen(p), { focus: false }),
    toggleRight: () => setRight(p, !(rightOpen(p) || (p.slim.matches && p.S.peek)), { focus: false }),
  };
}
