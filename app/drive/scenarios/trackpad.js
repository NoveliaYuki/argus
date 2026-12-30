// Sent by the drive as two fingers send them: a magnify near two corners of the
// diagram, and flicks with their momentum phases. The page reads where the view is.
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const cv = document.querySelector('.ag-cv');
const view = () => {
  const m = new DOMMatrix(document.querySelector('.ag-world').style.transform);
  return { x: m.e, y: m.f, k: m.a };
};
const fit = async () => {
  /** @type {HTMLElement} */ (document.querySelector('.ag-btn[aria-label^="Fit"]')).click();
  await sleep(1200);
};
const r = cv.getBoundingClientRect();
const seen = /** @type {number[][]} */ ([]);
// What each wheel event told: its two steps and the keys it says are held.
const events = /** @type {string[]} */ ([]);
cv.addEventListener(
  'wheel',
  (e) => {
    seen.push([Math.round(e.deltaX), Math.round(e.deltaY), view().x, view().y]);
    const held = ['shift', 'alt', 'ctrl', 'meta'].filter((key) => e[key + 'Key']);
    events.push([Math.round(e.deltaX), Math.round(e.deltaY), ...held].join(','));
  },
  { passive: true },
);
// The scale of a pinch as the page was last told it: a busy web view loses some
// of the steps of one.
let told = 1;
cv.addEventListener('gesturechange', (/** @type {any} */ e) => (told = e.scale));

// What the drive sends of a flick (drive_darwin.m, driveFlick): `steps` steps
// under the fingers, then a run-out a tenth less each step, until under 2 px.
const sent = (/** @type {number} */ dx, /** @type {number} */ dy, /** @type {number} */ steps) => {
  const each = Array.from({ length: steps }, () => [dx, dy]);
  for (let x = dx, y = dy; Math.abs(Math.trunc(x)) + Math.abs(Math.trunc(y)) >= 2; x *= 0.9, y *= 0.9)
    each.push([Math.trunc(x), Math.trunc(y)]);
  return each;
};
// How many events grew: are no sum of the next steps sent, in their order.
// WebKit hands some steps as one; a step taken twice puts the rest out of step.
const grown = (/** @type {number[]} */ sizes, /** @type {number[]} */ steps) => {
  let next = 0;
  return sizes.filter((size) => {
    let sum = 0;
    while (sum < size && next < steps.length) sum += steps[next++];
    return sum !== size;
  }).length;
};
// Whether a card shows 80 x 60 px of itself, all of a smaller one.
const inSight = () =>
  [...document.querySelectorAll('.ag-box')].some((n) => {
    const b = n.getBoundingClientRect(),
      v = cv.getBoundingClientRect();
    const w = Math.min(b.right, v.right) - Math.max(b.left, v.left),
      h = Math.min(b.bottom, v.bottom) - Math.max(b.top, v.top);
    return w >= Math.min(80, b.width) - 1 && h >= Math.min(60, b.height) - 1;
  });

// The whole of what was sent; a far flick goes well past the fingers' part and
// stops with a card in sight.
const ranOn = (
  /** @type {boolean} */ far,
  /** @type {number[]} */ moved,
  /** @type {number[]} */ all,
  /** @type {number} */ fingers,
  /** @type {boolean} */ card,
) => {
  if (!far) return Math.abs(moved[0] - all[0]) <= 1 && Math.abs(moved[1] - all[1]) <= 1;
  const went = Math.hypot(moved[0], moved[1]);
  return went > fingers * 1.3 && went < Math.hypot(all[0], all[1]) - 50 && card;
};

async function* pinches() {
  for (const [name, x, y] of /** @type {[string, number, number][]} */ ([
    ['top left', r.left + 40, r.top + 40],
    ['top right', r.right - 40, r.top + 40],
  ])) {
    await fit();
    const was = view();
    told = 1;
    yield { pinch: [x, y, 0.02, 20] };
    await sleep(1500);
    const now = view();
    // Where the point that was under the fingers is now.
    const at = (/** @type {number} */ v, /** @type {number} */ p, /** @type {number} */ o) => (p - o - v) / was.k;
    const drift = Math.hypot(at(was.x, x, r.left) * now.k + now.x + r.left - x, at(was.y, y, r.top) * now.k + now.y + r.top - y);
    const said =
      `pinch ${name}: zoom ${was.k.toFixed(3)} to ${now.k.toFixed(3)}, told ${told.toFixed(3)}, ` +
      `the point moved ${drift.toFixed(3)} px`;
    // Not all of the 0.4 sent, for the lost steps; but a pinch of a real size.
    const zoomed = told > 1.1 && Math.abs(now.k - was.k * told) < 0.005;
    yield drift <= 1 && zoomed ? { ok: said } : { fail: said };
  }
}

async function* flicks() {
  const x = r.left + r.width / 2,
    y = r.top + r.height / 2;
  for (const [name, dx, dy, far] of /** @type {[string, number, number, boolean][]} */ ([
    ['down', 0, -14, false],
    ['aside', 14, 0, false],
    // From most of the way down: its steps under the fingers stay well short of
    // where the view stops, its run-out goes well past.
    ['far', 0, -24, true],
  ])) {
    await fit();
    if (far) {
      yield { wheel: [x, y, 0, -420, 1] };
      await sleep(900);
    }
    seen.length = 0;
    events.length = 0;
    const was = view();
    yield { flick: [x, y, dx, dy, 8] };
    await sleep(1600);
    const now = view();
    const card = inSight();
    await sleep(600);
    const later = view();
    const sizes = seen.map(([a, b]) => Math.abs(a) + Math.abs(b));
    const each = sent(dx, dy, 8);
    const grew = grown(
      sizes,
      each.map(([a, b]) => Math.abs(a) + Math.abs(b)),
    );
    const all = each.reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
    const moved = [now.x - was.x, now.y - was.y];
    const fingers = 8 * Math.hypot(dx, dy);
    const ran = ranOn(far, moved, all, fingers, card);
    // Each event left the view no farther back than the one before it.
    const back = seen.filter(([, , vx, vy], i) => i && ((vx - seen[i - 1][2]) * dx < -0.1 || (vy - seen[i - 1][3]) * dy < -0.1)).length;
    const still = later.x === now.x && later.y === now.y;
    const said =
      `flick ${name}: ${seen.length} wheel events, ${grew} grew, sent ${all}, ` +
      `view moved ${moved.map((v) => v.toFixed(1))}, fingers ${fingers}, ${card ? 'a' : 'no'} card in sight, ` +
      `after ${(later.x - now.x).toFixed(1)},${(later.y - now.y).toFixed(1)}, ${back} back, events ${events.join(' ')}`;
    yield ran && !grew && !back && still ? { ok: said } : { fail: said };
  }
}

async function* steps() {
  yield* pinches();
  yield* flicks();
}
window.__play = steps();
return 'ready';
