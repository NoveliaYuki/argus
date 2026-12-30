// The reader's place in a draft. A draft that changes while it is read keeps the
// block being read where it is (WebKit anchors no scrolling itself), and text
// selected in it is not taken away: the new text is drawn once the selection is
// let go. Nothing is drawn anew under a button that is down.

/**
 * @typedef {object} Place
 * @property {HTMLElement} view
 * @property {HTMLElement} body the scroller
 * @property {() => void} draw draws the page, if it is shown
 * @property {() => void} release lets go of the place being held
 * @property {boolean} waiting a redraw waits for the button or the selection
 * @property {boolean} pointerDown
 */

const BLOCKS = '.pr-panel :is(p, h1, h2, h3, h4, h5, h6, li, pre, tr, summary, .pr-commit-row)';

/**
 * Every block of the page with a name that outlives a redraw.
 * @param {HTMLElement} view
 */
function blocks(view) {
  const count = new Map();
  // (Not the file tree: it stays put while the files move.)
  return [...view.querySelectorAll(BLOCKS)]
    .filter((node) => !node.closest('.pr-tree'))
    .map((node) => {
      const file = node.closest('.pr-file');
      // (A diff row by its code: the numbers move with lines added above; a
      // commit by its id: its age counts on.)
      const text = node.tagName === 'TR' ? node.lastElementChild?.textContent || '' : node.dataset.id || node.textContent;
      const name = (file ? file.getAttribute('aria-label') : '') + '\n' + node.tagName + '\n' + text;
      const nth = count.get(name) || 0;
      count.set(name, nth + 1);
      return { node, key: nth + '\n' + name };
    });
}

/** Whether an element is drawn: what is folded away has no place to be put back to. */
const isDrawn = (/** @type {Element} */ n) => (n.checkVisibility ? n.checkVisibility() : n.getClientRects().length > 0);

/**
 * What stands where now, as a function that puts it back; null at the top,
 * where what is new is to be seen.
 * @param {Place} R
 * @returns {(() => void) | null}
 */
export function readingPlace(R) {
  const { view, body } = R;
  if (!body.scrollTop) return null;
  const edge = body.getBoundingClientRect();
  const seen = [];
  for (const b of blocks(view)) {
    const r = b.node.getBoundingClientRect();
    if (r.height && r.bottom > edge.top && r.top < edge.bottom && isDrawn(b.node)) seen.push({ key: b.key, at: r.top - edge.top });
  }
  if (!seen.length) return null;
  // Blocks that begin on screen first; the one begun above it last.
  seen.sort((a, b) => Number(a.at < 0) - Number(b.at < 0));
  return () => {
    const now = new Map(blocks(view).map((b) => [b.key, b.node]));
    const hit = seen.find((m) => now.has(m.key) && isDrawn(/** @type {Element} */ (now.get(m.key))));
    if (!hit) return;
    body.scrollTop += /** @type {Element} */ (now.get(hit.key)).getBoundingClientRect().top - body.getBoundingClientRect().top - hit.at;
  };
}

/**
 * Puts the place back, and again while what is above it takes its size (math,
 * diagrams), until the reader moves.
 * @param {Place} R
 * @param {() => void} restore
 */
export function keepPlace(R, restore) {
  restore();
  if (typeof ResizeObserver !== 'function' || !R.view.firstElementChild) return;
  const moves = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  const watch = new ResizeObserver(restore);
  watch.observe(R.view.firstElementChild);
  const stop = () => {
    watch.disconnect();
    clearTimeout(timer);
    for (const type of moves) window.removeEventListener(type, stop, true);
  };
  const timer = setTimeout(stop, 5000);
  for (const type of moves) window.addEventListener(type, stop, { capture: true, passive: true });
  R.release = stop;
}

/**
 * Whether text of the view is selected.
 * @param {Place} R
 */
export function selecting(R) {
  const s = document.getSelection();
  return !!s && !s.isCollapsed && (R.view.contains(s.anchorNode) || R.view.contains(s.focusNode));
}

/**
 * Draws once the selection is gone and no button is held (a new selection being
 * dragged, or a click about to land on what would be replaced).
 * @param {Place} R
 */
function drawWaiting(R) {
  setTimeout(() => {
    if (!R.waiting || R.pointerDown || selecting(R)) return;
    R.waiting = false;
    R.draw();
  }, 0);
}

/** @param {Place} R */
function watchReader(R) {
  document.addEventListener('selectionchange', () => {
    if (R.waiting) drawWaiting(R);
  });
  document.addEventListener(
    'pointerdown',
    () => {
      R.pointerDown = true;
    },
    true,
  );
  // (Let go of over a scroll bar or outside the window, only the next move tells.)
  for (const type of ['pointerup', 'pointercancel', 'contextmenu', 'pointermove']) {
    document.addEventListener(
      type,
      (e) => {
        if (!R.pointerDown || (type === 'pointermove' && /** @type {PointerEvent} */ (e).buttons)) return;
        R.pointerDown = false;
        if (R.waiting) drawWaiting(R);
      },
      true,
    );
  }
}

/**
 * Starts watching the reader of a view.
 * @param {HTMLElement} view
 * @param {HTMLElement} body
 * @param {() => void} draw
 * @returns {Place}
 */
export function createPlace(view, body, draw) {
  const R = { view, body, draw, release: () => {}, waiting: false, pointerDown: false };
  watchReader(R);
  return R;
}
