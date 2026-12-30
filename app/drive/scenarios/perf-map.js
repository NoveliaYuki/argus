// Readings of the memory map for perf-map.txt: a hover, its drag and zooms,
// then notes and side panels.
const { sleep, act, seen, all, mid, press, go } = window.__m;
const tip = () => seen(document.querySelector('.mem-tip'));

/** Finds a mark, reads the hover over it, and leaves the pointer off the marks. */
async function* marks(map) {
  const box = () => map().getBoundingClientRect();
  // A spot of the map where a mark is, found with events made in the page.
  let mark = /** @type {number[] | null} */ (null),
    bare = /** @type {number[] | null} */ (null);
  const b = box();
  for (let y = b.top + 40; y < b.bottom - 40 && !mark; y += 9)
    for (let x = b.left + 40; x < b.right - 40; x += 9) {
      map().dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y }));
      if (tip()) {
        mark = [x, y];
        break;
      }
      bare = [x, y];
    }
  map().dispatchEvent(new PointerEvent('pointerleave'));
  if (!mark) yield { say: 'no mark found on the map' };
  else
    for (let n = 0; n < 3; n++) {
      yield { move: [...mark, .../** @type {number[]} */ (bare), 1] };
      await sleep(500);
      yield* act('hover a map mark', { move: [.../** @type {number[]} */ (bare), ...mark, 1] }, () => String(tip()), 500, map());
    }
  yield { move: [...(bare || mid(map())), 5, 5, 1] };
  await sleep(500);
}

const reader = () => document.querySelector('.mem-reader');
const readerSig = () => location.hash + reader().getElementsByTagName('*').length + (reader().querySelector('h2,h3') || {}).textContent;

/** A note opened and left three times, then each panel's edge dragged. */
async function* panels() {
  for (let n = 0; n < 3; n++) {
    const chips = all('.mem-recent-chip');
    if (!chips.length) {
      yield { say: 'no note to open' };
      break;
    }
    yield* act('open a note', press(chips[n]), readerSig, 900);
    await sleep(600);
    yield { menu: 'Back' };
    await go('#/memory', () => all('.mem-recent-chip').length > 0);
  }
  for (const [i, handle] of all('.mem-resize').entries()) {
    for (let n = 0; n < 3; n++) {
      const [x, y] = mid(handle);
      const to = n % 2 ? x - 90 * (i ? -1 : 1) : x + 90 * (i ? -1 : 1);
      yield* act(
        'drag side panel ' + (i + 1),
        { drag: [x, y, to, y, 40] },
        () => String(Math.round(handle.getBoundingClientRect().x)),
        750,
      );
      await sleep(600);
    }
  }
}

// The map is a canvas: each clearing of it counts as one new picture.
let drawn = 0;
for (const [C, f] of /** @type {[any, string][]} */ ([
  [CanvasRenderingContext2D, 'clearRect'],
  [window.WebGL2RenderingContext, 'clear'],
  [window.WebGLRenderingContext, 'clear'],
])) {
  const real = C && C.prototype[f];
  if (real)
    C.prototype[f] = function (...a) {
      if (this.canvas.classList.contains('mem-c3-canvas')) drawn++;
      return real.apply(this, a);
    };
}
const map = () => document.querySelector('.mem-c3-canvas');
const reset = async () => {
  const b = all('.mem-ctl').find((e) => /fit|reset|whole|all/i.test(e.getAttribute('aria-label') || e.title || ''));
  if (b) b.click();
  await sleep(1200);
};
async function* steps() {
  await go('#/memory', () => !!map());
  await sleep(2000);
  yield* marks(map);
  const sig = () => String(drawn);
  for (let n = 0; n < 3; n++) {
    const [x, y] = mid(map());
    await reset();
    yield* act('pan the map (drag)', { drag: [x - 120, y, x + 120, y + 60, 40] }, sig, 750);
    await reset();
    yield* act('wheel zoom the map', { wheel: [x, y, 0, 6, 40] }, sig, 750);
    await reset();
    yield* act('pinch zoom the map', { pinch: [x, y, 0.02, 40] }, sig, 750);
  }
  await reset();
  yield* panels();
}
window.__play = steps();
return 'ready';
