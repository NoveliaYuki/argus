// Some 200 cards and a press of Fit (agents-sharp.mjs, Slimes). What keeps the
// frames short is judged in every frame and by counting, not by the clock: a
// drawing that waits for the canvas holds still, every card in view shows a
// slime or its still picture, a new slime takes its design's last picture
// before its own size is painted, and few pictures are painted in one frame.
// Then nothing may stay held or empty: with painting or reading kept from
// ending, through a change of theme, and with the graphics context lost.
import { setAppearance, sleep } from './harness.mjs';
import { fingers } from './touch.mjs';

/** The diagram grown to some 200 running workers, spread over the tasks that have one. */
const GROW = `(busy) => { for (let i = 0; i < 195; i++) { const { t, step } = busy[i % busy.length]; t.steps.push({ ...step, job: 'J-' + (9000 + i) }); } }`;

// In the page: press Fit and look at every frame until each slime in view that
// the canvas may have is on it, at its own size.
const WATCH = `(async () => {
  const cv = document.querySelector('.ag-cv'), box = cv.getBoundingClientRect();
  const before = new Set(cv.querySelectorAll('.mascot:not([data-bench])'));
  const proto = WebGL2RenderingContext.prototype, upload = proto.texImage2D;
  let uploads = 0;
  proto.texImage2D = function (...a) { uploads++; return upload.apply(this, a); };
  const got = { cards: cv.querySelectorAll('.ag-box').length, before: before.size, stills: cv.querySelectorAll('img.sl-still').length, slimes: 0, frames: 0, waiting: 0, moving: 0, empty: 0, off: 0, inOne: 0, left: -1 };
  // How far a picture stands from the middle of its place, or is from its size, in shares of the place.
  const off = (pic, n, times) => {
    const p = pic.getBoundingClientRect(), r = n.getBoundingClientRect();
    return Math.max(Math.abs(r.x + r.width / 2 - p.x - p.width / 2), Math.abs(r.y + r.height / 2 - p.y - p.height / 2), Math.abs(r.width / times - p.width)) / p.width;
  };
  try {
    [...document.querySelectorAll('.ag-controls button')].find((b) => /^Fit/.test(b.getAttribute('aria-label'))).click();
    const end = performance.now() + 20000;
    let calm = 0;
    while (performance.now() < end && calm < 30) {
      await new Promise(requestAnimationFrame);
      got.frames++;
      got.inOne = Math.max(got.inOne, uploads);
      uploads = 0;
      const moving = new Set(document.getAnimations().filter((a) => a.animationName && a.playState === 'running').map((a) => a.effect.target.closest?.('.mascot') || a.effect.target.closest?.('.mo-props')?.previousElementSibling));
      // Every card in view, one without a slime too.
      for (const pic of cv.querySelectorAll('.ag-box .sl-pic')) {
        const r = pic.getBoundingClientRect();
        if (r.right < box.left || r.left > box.right || r.bottom < box.top || r.top > box.bottom) continue;
        const m = pic.querySelector('.mascot'), still = pic.querySelector('img.sl-still');
        if (m) got.off = Math.max(got.off, off(pic, m, 1));
        else if (still && still.complete && still.naturalWidth) got.off = Math.max(got.off, off(pic, still, 2));
        else got.empty++;
      }
      let waiting = 0, left = 0;
      for (const m of cv.querySelectorAll('.ag-box .mascot:not([data-bench])')) {
        const r = m.getBoundingClientRect();
        if (r.right < box.left || r.left > box.right || r.bottom < box.top || r.top > box.bottom) continue;
        const painted = m.classList.contains('m-gl');
        const svg = m.querySelector('svg');
        if (!painted && (!svg || getComputedStyle(svg).display === 'none')) got.empty++;
        const of = painted && window.MascotGL.of(m);
        const own = of && Math.abs((r.width * devicePixelRatio) / 120 / of.res - 1) < 0.01;
        if (!painted && !m.classList.contains('m-paused')) {
          waiting++;
          // The page's observer of what is out of view has a frame of its own to say so.
          if (moving.has(m)) got.moving++;
        }
        if (!m.classList.contains('m-paused') && !own) left++;
      }
      got.waiting = Math.max(got.waiting, waiting);
      got.left = left;
      got.slimes = cv.querySelectorAll('.ag-box .mascot:not([data-bench])').length;
      calm = !left && got.slimes > before.size ? calm + 1 : 0;
    }
  } finally {
    proto.texImage2D = upload;
  }
  return got;
})()`;

// In the page: a zoom in from there to the largest, 3 % a frame: how far a
// slime on the canvas in view is shown larger than its picture holds, and how
// large a picture any has in shares of its size at the largest zoom. With
// `refuse` (an expression for an error) the canvas is left one slime only, the
// zoom goes about that one and more slowly, and every painting fails with the
// error: `paints` is then what that one slime asked for in `ms`.
const zoomIn = (refuse = '') => `(async () => {
  const cv = document.querySelector('.ag-cv'), r = cv.getBoundingClientRect(), k = () => new DOMMatrix(document.querySelector('.ag-world').style.transform).a;
  const got = { from: +k().toFixed(2), to: 0, enlarged: 0, seen: 0, paints: 0, past: 0 };
  let at = r, began = 0, others = [];
  if (${!!refuse}) {
    const one = window.__crowd.slimes().find((m) => m.classList.contains('m-gl'));
    others = [...cv.querySelectorAll('.ag-box .mascot:not([data-bench])')].filter((m) => m !== one);
    for (const m of others) MascotGL.forget(m);
    got.one = !!one;
    if (one) at = one.getBoundingClientRect();
    await new Promise((done) => setTimeout(done, 300));
    began = performance.now();
  }
  const real = MascotGLParts.paintAtlas;
  // (Not the pictures of the other theme, painted ahead while nothing else is to do.)
  try {
    MascotGLParts.paintAtlas = (R, res) => ((got.paints += R.theme === document.documentElement.dataset.theme), ${refuse ? `Promise.reject(${refuse})` : 'real(R, res)'});
    for (let i = 0; i < ${refuse ? 150 : 100} && k() < 2.19; i++) {
      cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: at.x + at.width / 2, clientY: at.y + at.height / 2, deltaY: ${refuse ? -2 : -3} }));
      await new Promise(requestAnimationFrame);
      for (const m of cv.querySelectorAll('.ag-box .mascot.m-gl:not([data-bench])')) {
        const at = m.getBoundingClientRect();
        const of = window.MascotGL.of(m);
        got.past = Math.max(got.past, of.res / ((m.offsetWidth * 2.2 * devicePixelRatio) / 120));
        if (at.right < r.left || at.left > r.right || at.bottom < r.top || at.top > r.bottom) continue;
        const holds = of.holds;
        got.seen++;
        got.enlarged = Math.max(got.enlarged, (at.width * devicePixelRatio) / 120 / holds);
      }
    }
    got.to = +k().toFixed(2);
  } finally {
    MascotGLParts.paintAtlas = real;
    if (${!!refuse}) {
      got.ms = Math.round(performance.now() - began);
      for (const m of others) if (m.isConnected) MascotGL.tend(m);
    }
  }
  got.enlarged = +got.enlarged.toFixed(2);
  got.past = +got.past.toFixed(3);
  got.failed = MascotGL.state().failed;
  got.missed = MascotGL.state().missed;
  return got;
})()`;

// In the page: a zoom in to about that scale, 3 % a frame.
const zoomTo = (scale) => `(async () => {
  const cv = document.querySelector('.ag-cv'), r = cv.getBoundingClientRect();
  for (let i = 0; i < 60 && new DOMMatrix(document.querySelector('.ag-world').style.transform).a < ${scale}; i++) {
    cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, deltaY: -3 }));
    await new Promise(requestAnimationFrame);
  }
})()`;

// In the page: what the checks below count, and how they keep painting and reading from ending.
const HELP = `window.__crowd = (() => {
  const P = window.MascotGLParts, paint = P.paintAtlas, read = P.read, waits = [];
  const cv = () => document.querySelector('.ag-cv');
  const inView = (n) => { const r = n.getBoundingClientRect(), b = cv().getBoundingClientRect(); return r.right >= b.left && r.left <= b.right && r.bottom >= b.top && r.top <= b.bottom; };
  const slimes = () => [...cv().querySelectorAll('.ag-box .mascot:not([data-bench])')].filter((m) => inView(m) && !m.classList.contains('m-paused'));
  const moving = () => new Set(document.getAnimations().filter((a) => a.animationName && a.playState === 'running').map((a) => a.effect.target.closest?.('.mascot')));
  const theme = () => document.documentElement.dataset.theme;
  return {
    slimes,
    moving,
    counts() {
      const list = slimes(), off = list.filter((m) => !m.classList.contains('m-gl')), move = moving();
      const of = (m) => MascotGL.of(m) || {};
      return { inView: list.length, painted: list.length - off.length, waiting: off.length, held: list.filter((m) => m.classList.contains('m-gl-wait')).length,
        moving: off.filter((m) => move.has(m)).length, stale: list.filter((m) => of(m).stale).length, failed: list.filter((m) => of(m).failed).length,
        failedHeld: list.filter((m) => of(m).failed && m.classList.contains('m-gl-wait')).length };
    },
    // Every slime is read and painted anew, as if the page had just been opened.
    afresh() { MascotGL.tune({ on: false }); MascotGL.tune({ on: true }); },
    fit() { [...document.querySelectorAll('.ag-controls button')].find((b) => /^Fit/.test(b.getAttribute('aria-label'))).click(); },
    life() { cv().dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true, cancelable: true })); },
    // No painting ends until release() or refuse().
    holdPainting() { P.paintAtlas = (R, res) => new Promise((done, fail) => waits.push({ R, res, done, fail })); },
    release() { P.paintAtlas = paint; for (const w of waits.splice(0)) paint(w.R, w.res).then(w.done, w.fail); },
    refuse() { P.paintAtlas = () => Promise.reject(new Error('refused by the check')); for (const w of waits.splice(0)) w.fail(new Error('refused by the check')); },
    // No picture ahead in the other theme is painted.
    noTwins() { P.paintAtlas = (R, res) => (R.theme !== theme() ? Promise.reject(new Error('refused by the check')) : paint(R, res)); },
    // The reading of the other theme never ends; bench() says whether one is under way.
    endlessTwin() { P.read = function* (a, bench) { if (bench[0].getAttribute('data-theme') !== theme()) for (;;) yield; return yield* read(a, bench); }; },
    // (There is one reading at a time, of whichever slime on the page.)
    bench: () => !!document.querySelector('[data-bench][data-theme]:not([data-theme="' + theme() + '"])'),
    restore() { P.paintAtlas = paint; P.read = read; },
    async theme(to) { (await import('/app/appearance.js')).setChoice(to); },
    // The most that moved and the fewest on the canvas, over the frames of that time.
    async watch(ms) {
      const got = { moving: 0, painted: 1e9 }, end = performance.now() + ms;
      while (performance.now() < end) { await new Promise(requestAnimationFrame); const n = this.counts(); got.moving = Math.max(got.moving, n.moving); got.painted = Math.min(got.painted, n.painted); }
      return got;
    },
  };
})(), 1`;

const COUNTS = 'window.__crowd.counts()';
const ALL_PAINTED = '((n) => n.inView > 0 && n.painted === n.inView && !n.stale)(window.__crowd.counts())';
// Whether it comes to hold in that time.
const within = (h, expr, ms = 20000) => h.until(expr, ms, 100);

// One of them that the pointer reaches in its middle and the one being painted,
// kept as window.__one and window.__painted; says where the first is.
const PICK = `(() => {
  const list = window.__crowd.slimes(), mid = (m) => ((r) => [r.x + r.width / 2, r.y + r.height / 2])(m.closest('.sl-pic').getBoundingClientRect());
  window.__painted = list.find((m) => MascotGL.of(m).state === 'baking');
  window.__one = list.find((m) => m.classList.contains('m-gl-wait') && m !== window.__painted && m.closest('.ag-box').contains(document.elementFromPoint(...mid(m))));
  return window.__one && window.__painted ? mid(window.__one) : null;
})()`;

// Whether a slime on the canvas has a picture of the size it is shown at.
const OWN = `((m) => { const of = m.classList.contains('m-gl') && window.MascotGL.of(m); return !!of && Math.abs((m.getBoundingClientRect().width * devicePixelRatio) / 120 / of.res - 1) < 0.01; })`;

// In the page: press Fit with painting held, and wait until the view rests with
// every card in view built and each new slime whose design had a picture on the
// canvas, for 10 s at most. One worker's of those, the nearest the middle, is
// kept as window.__new; `place` is that of its picture, with a little round it.
const NEW_ONES = `(async () => {
  const cv = document.querySelector('.ag-cv'), box = cv.getBoundingClientRect(), P = window.MascotGLParts, own = ${OWN};
  const all = () => [...cv.querySelectorAll('.ag-box .mascot:not([data-bench])')];
  const inView = (n) => { const r = n.getBoundingClientRect(); return r.right >= box.left && r.left <= box.right && r.bottom >= box.top && r.top <= box.bottom; };
  const before = new Set(all());
  const pictured = new Set([...P.readings].filter(([, R]) => R.textures.length).map(([key]) => key));
  const has = (m) => { const a = P.actors.get(m); return !!a && !!a.surface && !m.classList.contains('m-paused') && pictured.has(a.key || P.keyOf(a)); };
  window.__crowd.holdPainting();
  window.__crowd.fit();
  const end = performance.now() + 10000;
  let calm = 0, was = '', got, shown = [];
  while (performance.now() < end && calm < 30) {
    await new Promise(requestAnimationFrame);
    const at = document.querySelector('.ag-world').style.transform;
    const fresh = all().filter((m) => !before.has(m) && inView(m)), known = fresh.filter(has);
    shown = known.filter((m) => m.classList.contains('m-gl') && !own(m));
    got = { fresh: fresh.length, pictured: known.length, shown: shown.length, ownSize: fresh.filter(own).length,
      unbuilt: [...cv.querySelectorAll('.ag-box .sl-pic')].filter((p) => inView(p) && !p.querySelector('.mascot')).length };
    calm = at === was && !got.unbuilt && got.pictured && got.shown === got.pictured ? calm + 1 : 0;
    was = at;
  }
  const mid = (n) => { const r = n.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  const far = (n) => Math.hypot(mid(n)[0] - box.x - box.width / 2, mid(n)[1] - box.y - box.height / 2);
  window.__new = shown.filter((m) => m.closest('.ag-box').dataset.type === 'worker' && m.closest('.ag-box').contains(document.elementFromPoint(...mid(m)))).sort((a, b) => far(a) - far(b))[0];
  if (window.__new) {
    const r = window.__new.closest('.sl-pic').getBoundingClientRect();
    got.place = { x: r.x - r.width / 4, y: r.y - r.height / 4, width: r.width * 1.5, height: r.height * 1.5, scale: 1 };
  }
  return got;
})()`;

// In the page: for each picture of one place, the pixels in which it differs
// from `bare`, the same place without the canvas: how many, and the box round
// them. `apart` counts those far from the colour the final picture of the list
// has there.
const inkOf = (bare, pictures) => `(async () => {
  const read = async (d) => { const img = new Image(); img.src = 'data:image/png;base64,' + d; await img.decode(); const c = new OffscreenCanvas(img.width, img.height).getContext('2d'); c.drawImage(img, 0, 0); return c.getImageData(0, 0, img.width, img.height); };
  const [none, ...shown] = await Promise.all(${JSON.stringify([bare, ...pictures])}.map(read));
  const exact = shown[shown.length - 1].data;
  return shown.map(({ data, width }) => {
    let n = 0, apart = 0, l = 1e9, t = 1e9, r = -1, b = -1;
    for (let i = 0; i < data.length; i += 4) {
      if ([0, 1, 2].some((j) => Math.abs(data[i + j] - exact[i + j]) > 64)) apart++;
      if (![0, 1, 2].some((j) => Math.abs(data[i + j] - none.data[i + j]) > 24)) continue;
      const x = (i / 4) % width, y = Math.floor(i / 4 / width);
      n++; l = Math.min(l, x); t = Math.min(t, y); r = Math.max(r, x); b = Math.max(b, y);
    }
    return { n, apart, box: [l, t, r, b] };
  });
})()`;

// Whether the first shows what the second does, whole and where it does.
const alike = (last, exact) =>
  exact.n > 40 &&
  Math.abs(last.n - exact.n) < 0.35 * exact.n &&
  last.apart < 0.2 * exact.n &&
  last.box.every((v, i) => Math.abs(v - exact.box[i]) <= 3);

// Fit from life size, with pictures of that size only and painting held: a new
// slime shows its design's picture. Its pixels are those it has once its own
// size is painted, give or take the edges, its movements held at one moment.
async function checkLastPicture({ h, E }) {
  await E(HELP);
  await E('window.__crowd.afresh(), 1');
  await within(h, ALL_PAINTED);
  const shot = async (clip) => (await h.page('Page.captureScreenshot', { format: 'png', clip })).data;
  const canvas = (shown) => E(`(document.querySelector('.ag-cv .m-gl-canvas').style.visibility = '${shown ? '' : 'hidden'}', 1)`);
  let got,
    ink = null;
  try {
    await E('MascotGL.tune({ time: 1000 }), 1');
    got = await E(NEW_ONES);
    if (got.place) {
      const last = await shot(got.place);
      await E('window.__crowd.release(), 1');
      got.sized = await within(h, `[window.__new, ...window.__crowd.slimes()].every(${OWN})`);
      const exact = await shot(got.place);
      await canvas(false);
      ink = await E(inkOf(await shot(got.place), [last, exact]));
    }
  } finally {
    await E('window.__crowd.release(), MascotGL.tune({ time: null }), 1');
    await canvas(true);
  }
  h.check(
    "slimes: a new one shows its design's last picture until its size is painted",
    got.pictured > 0 && got.shown === got.pictured && got.sized && !!ink && alike(ink[0], ink[1]),
    JSON.stringify([got, ink]),
  );
  // Life size again, with its pictures only.
  await E('window.__crowd.life(), 1');
  await sleep(1500);
  await E('window.__crowd.afresh(), 1');
  await within(h, ALL_PAINTED);
}

// Painting never ends: what waits holds still, and whatever happens to one lets it move.
async function checkHeld({ h, E }) {
  await E('window.__crowd.life(), 1');
  await sleep(1500);
  await E('window.__crowd.holdPainting(), window.__crowd.afresh(), 1');
  await sleep(2000);
  const waits = await E(COUNTS);
  h.check(
    'slimes: among many, while nothing is painted every waiting slime in view holds still',
    waits.waiting > 3 && waits.held === waits.waiting && waits.moving === 0,
    JSON.stringify(waits),
  );
  const at = await E(PICK);
  const [x, y] = at || [5, 500];
  const moves = `!window.__one.classList.contains('m-gl-wait') && window.__crowd.moving().has(window.__one)`;
  await h.move(x, y, 2);
  h.check('slimes: the pointer on a held slime lets it move', !!at && (await within(h, moves, 3000)), JSON.stringify(at));
  await h.click(x, y);
  const joy = await within(
    h,
    `window.__one.classList.contains('m-joy') && window.__one.querySelector('.m-hearts').childElementCount > 0`,
    3000,
  );
  h.check('slimes: a press on a held slime is answered with joy and hearts', joy, String(joy));
  await h.move(5, 500, 2);
  const again = await within(h, `window.__one.classList.contains('m-gl-wait')`, 9000);
  h.check('slimes: left alone it is held again', again, String(again));
  // The one being painted is handed back and held again before its painting fails.
  await E(`window.__painted.classList.add('m-assist'), setTimeout(() => window.__painted.classList.remove('m-assist'), 100), 1`);
  await sleep(1500);
  await E('window.__crowd.refuse(), 1');
  await sleep(2500);
  const refused = await E(COUNTS);
  const one = await E(`({ failed: !!MascotGL.of(window.__painted).failed, held: window.__painted.classList.contains('m-gl-wait') })`);
  h.check(
    'slimes: a slime that could not be painted is never held',
    refused.failed > 0 && refused.failedHeld === 0 && one.failed && !one.held,
    JSON.stringify([refused, one]),
  );
  await E('window.__crowd.restore(), window.__crowd.afresh(), 1');
}

// A change of theme moves nothing that waits, and hands nothing on the canvas back.
async function checkThemed({ h, E, theme }) {
  const other = theme === 'light' ? 'dark' : 'light';
  await E('window.__crowd.holdPainting(), window.__crowd.afresh(), 1');
  await sleep(1500);
  await E(`window.__crowd.theme('${other}')`);
  const waiting = await E('window.__crowd.watch(1200)');
  const held = await E(COUNTS);
  h.check(
    'slimes: a change of theme among many leaves every waiting slime held',
    held.waiting > 3 && held.held === held.waiting && waiting.moving === 0,
    JSON.stringify([waiting, held]),
  );
  await E('window.__crowd.release(), 1');
  await E(setAppearance(theme));
  await E(`window.__crowd.theme('${theme}')`);
  await E('window.__crowd.noTwins(), window.__crowd.afresh(), 1');
  await within(h, ALL_PAINTED);
  const before = await E(COUNTS);
  await E(`window.__crowd.theme('${other}')`);
  const through = await E('window.__crowd.watch(1200)');
  const after = await within(h, ALL_PAINTED);
  h.check(
    'slimes: without pictures ahead a change of theme keeps many on the canvas until they are painted anew',
    before.painted > 3 && through.painted === before.painted && through.moving === 0 && after,
    JSON.stringify([before, through, after, await E(COUNTS)]),
  );
  await E('window.__crowd.restore(), 1');
  await E(`window.__crowd.theme('${theme}')`);
  await sleep(600);
}

// Fit while the other theme is being read, which here never ends: what is wanted is still painted.
async function checkReadBeside({ h, E }) {
  await E('window.__crowd.life(), window.__crowd.endlessTwin(), window.__crowd.afresh(), 1');
  const under = await within(h, 'window.__crowd.bench()');
  await E('window.__crowd.fit(), 1');
  await sleep(900);
  const all = await within(h, ALL_PAINTED);
  h.check(
    'slimes: a reading of the other theme that does not end keeps nothing from the canvas after Fit',
    under && all,
    JSON.stringify([under, await E(COUNTS)]),
  );
  await E('window.__crowd.restore(), window.__crowd.afresh(), 1');
}

// The context of the canvas is lost: every slime runs as a drawing; restored or not.
async function checkLost({ h, E }, cards) {
  const lose = `(window.__lose = document.querySelector('.ag-cv .m-gl-canvas').getContext('webgl2').getExtension('WEBGL_lose_context')).loseContext(), 1`;
  const running = async (when) => {
    await sleep(2500);
    const n = await E(COUNTS);
    h.check(
      `slimes: with ${cards} cards and the context ${when} every slime in view runs as a drawing`,
      n.inView > 0 && n.painted === 0 && n.held === 0 && n.moving === n.inView,
      JSON.stringify(n),
    );
  };
  await within(h, ALL_PAINTED);
  await E(lose);
  await running('lost');
  await E('window.__lose.restoreContext(), 1');
  const back = await within(h, ALL_PAINTED);
  h.check(`slimes: with ${cards} cards they come back to the canvas when it is restored`, back, JSON.stringify(await E(COUNTS)));
  await E(lose);
  await running('lost for good');
}

// A zoom from a Fit that has rested: only pictures of that size are left by
// then, and those in view get larger ones before the zoom shows them soft.
async function checkRested({ h, E }) {
  await E('window.__crowd.life(), 1');
  await sleep(1500);
  await E('window.__crowd.fit(), 1');
  await sleep(10000);
  const way = await E(zoomIn());
  h.check(
    'slimes: on the way of a zoom in from a rested Fit none of many is shown at more than 1.35 times what its picture holds',
    way.seen > 0 && way.paints > 0 && way.to > 2 && way.from < 0.3 && way.enlarged <= 1.35,
    JSON.stringify(way),
  );
}

// In the page: two zooms from Fit, far enough to outgrow the pictures of several
// designs, with the new ones held back and every upload of one held back made to
// hold its frame for 5 ms. `mixed` counts the looks in
// which slimes both in the window and outside it asked for a picture, `late`
// those in which one in the window asked after one outside. `together` pictures
// of the first zoom are let go at once, `most` of them went up in one frame.
// `alone` are on their way in the second, once one is known to hold long.
const PACED = `(async () => {
  const P = MascotGLParts, paint = P.paintAtlas, sharpen = P.sharpen;
  const cv = document.querySelector('.ag-cv'), r = cv.getBoundingClientRect(), patched = [];
  const frame = () => new Promise(requestAnimationFrame), looks = new Map(), ups = new Map();
  let holding = false, held = [];
  // The canvas of the moment: painting anew makes another.
  const slow = () => {
    const gl = cv.querySelector('.m-gl-canvas').getContext('webgl2'), upload = gl.texImage2D;
    gl.texImage2D = function (...args) {
      if (args[5] && args[5].heldBack) {
        const at = document.timeline.currentTime, began = performance.now();
        ups.set(at, (ups.get(at) || 0) + 1);
        while (performance.now() - began < 5);
      }
      return upload.apply(this, args);
    };
    patched.push(gl);
  };
  const zoom = async () => {
    for (let i = 0; i < 40; i++) {
      cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, deltaY: -3 }));
      await frame();
    }
  };
  const settle = async () => {
    for (let i = 0; i < 120 && [...P.actors.values()].some((a) => a.painting); i++) await frame();
  };
  const got = {};
  try {
    P.sharpen = (a, ...rest) => {
      const b = a.el.getBoundingClientRect(), at = document.timeline.currentTime;
      if (!looks.has(at)) looks.set(at, []);
      looks.get(at).push(b.bottom <= 0 || b.top >= innerHeight || b.right <= 0 || b.left >= innerWidth);
      return sharpen(a, ...rest);
    };
    // (No picture of the other theme is painted ahead: it is no zoom's, and
    // what it holds a frame for would change what the zoom's are expected to.)
    P.paintAtlas = (R, res) => R.theme !== document.documentElement.dataset.theme ? Promise.reject(new Error('refused by the check')) :
      paint(R, res).then((atlas) => holding ? new Promise((done) => held.push(() => { atlas.picture.heldBack = true; done(atlas); })) : atlas);
    slow();
    await settle();
    P.costs(0.5);
    holding = true;
    await zoom();
    holding = false;
    got.together = held.length;
    for (const go of held.splice(0)) go();
    for (let i = 0; i < 120 && [...ups.values()].reduce((a, b) => a + b, 0) < got.together; i++) await frame();
    got.most = Math.max(0, ...ups.values());
    await settle();
    window.__crowd.fit();
    await new Promise((done) => setTimeout(done, 1500));
    window.__crowd.afresh();
    for (let i = 0; i < 600 && (({ inView, painted }) => !inView || painted < inView)(window.__crowd.counts()); i++) await frame();
    await settle();
    P.costs(5);
    holding = true;
    await zoom();
    got.alone = held.length;
  } finally {
    holding = false;
    for (const go of held.splice(0)) go();
    P.paintAtlas = paint;
    P.sharpen = sharpen;
    await settle();
    for (const gl of patched) delete gl.texImage2D;
  }
  const all = [...looks.values()];
  got.mixed = all.filter((l) => l.includes(true) && l.includes(false)).length;
  got.late = all.filter((l) => l.includes(true) && l.lastIndexOf(false) > l.indexOf(true)).length;
  return got;
})()`;

// How a zoom among many shares out its painting: those in the window first, and
// no frame held past 8 ms by the pictures that arrive.
async function checkPaced({ h, E }) {
  await E('window.__crowd.life(), 1');
  await sleep(1500);
  await E('window.__crowd.fit(), 1');
  await sleep(1500);
  await E('window.__crowd.afresh(), 1');
  await within(h, ALL_PAINTED);
  const got = await E(PACED);
  const seen = JSON.stringify(got);
  h.check('slimes: on the way of a zoom the slimes in the window ask for their pictures first', got.mixed > 0 && got.late === 0, seen);
  h.check(
    'slimes: pictures that arrive together and would hold a frame past 8 ms go up one a frame',
    got.together > 1 && got.most === 1,
    seen,
  );
  h.check('slimes: one picture at a time is on its way once one holds a frame past 4 ms', got.alone === 1, seen);
}

// Painting ahead of a zoom, from slimes that have only small pictures: no
// farther than the zoom goes, and one that does not fit fails no slime.
async function checkAhead({ h, E }) {
  const small = async () => {
    await E('window.__crowd.fit(), 1');
    await sleep(900);
    await E('window.__crowd.afresh(), 1');
    await within(h, ALL_PAINTED);
  };
  // From part of the way in, with pictures of that size only: the ones painted
  // ahead from there end at the largest zoom, and would pass it if let.
  await small();
  await E(zoomTo(0.65));
  await E('window.__crowd.afresh(), 1');
  await within(h, ALL_PAINTED);
  const way = await E(zoomIn());
  h.check(
    'slimes: ahead of a zoom nothing is painted larger than the largest zoom shows',
    way.paints > 0 && way.past > 0.9 && way.past <= 1.001,
    JSON.stringify(way),
  );
  // Too large stays so for that size and larger: at most one painting ahead and
  // one at the real size. Any other failure is tried again, half a second on at
  // the earliest, those two each time.
  const failures = [
    {
      what: 'does not fit',
      why: 'refused by the check',
      marked: false,
      then: 'is tried again a while later',
      tried: (n) => n.paints > 2 && n.paints <= 2 * (n.ms / 500 + 1),
    },
    {
      what: 'is too large',
      why: 'too large for the check',
      marked: true,
      then: 'is not tried again at that size or larger',
      tried: (n) => n.paints > 0 && n.paints <= 2,
    },
  ];
  for (const { what, why, marked, then, tried } of failures) {
    await small();
    const refused = await E(zoomIn(`Object.assign(new Error('${why}'), { tooLarge: ${marked} })`));
    h.check(
      `slimes: a painting ahead that ${what} fails no slime, ${then}, and the counts say why`,
      refused.one && tried(refused) && !refused.failed.length && refused.missed[why] > 0,
      JSON.stringify(refused),
    );
  }
}

// In the page: the canvas is left one slime only, its pictures holding no more
// than the size they are painted for, so that a zoom about it soon outgrows
// them. `moves` are the zoom's factors, one a frame. `asked` is what each look
// asked for over the size on screen: `jumped` at the first one after a step of
// more than half, `after` those more than 60 ms after the last step, one of
// them asked for with every frame so that there is one under load too.
// `paints` counts its paintings, on the way and once the zoom has rested,
// `enlarged` is how far it was shown larger than its picture holds. With
// `refuse`, a painting more than that many times the size on screen is too
// large. A 0 among the moves lets the zoom rest there and the pictures no slime
// shows go; `tries` is how many had been refused at each.
const ONE_ZOOMED = `(async (moves, refuse) => {
  const P = MascotGLParts, paint = P.paintAtlas, sharpen = P.sharpen;
  const cv = document.querySelector('.ag-cv'), frame = () => new Promise(requestAnimationFrame);
  const one = window.__crowd.slimes().find((m) => m.classList.contains('m-gl'));
  const others = [...cv.querySelectorAll('.ag-box .mascot:not([data-bench])')].filter((m) => m !== one);
  for (const m of others) MascotGL.forget(m);
  const size = () => (one.getBoundingClientRect().width * devicePixelRatio) / 120;
  const shown = () => MascotGL.of(one) || {};
  const rested = () => shown().state === 'gl' && Math.abs(size() / shown().res - 1) < 0.01;
  const settle = async () => { for (let i = 0; i < 300 && !rested(); i++) await frame(); return rested(); };
  const mine = (R) => { const a = P.actors.get(one); return !!a && P.readings.get(a.key) === R; };
  const got = { paints: 0, refused: 0, asked: [], jumped: 0, after: [], tries: [], enlarged: 0, moved: 0 };
  let stepped = 0, stopped = 0, jumped = false, at;
  const over = () => stopped && performance.now() - stopped > 60;
  try {
    P.paintAtlas = (R, res) => {
      // (No picture of the other theme is painted ahead: it is no zoom's.)
      if (R.theme !== document.documentElement.dataset.theme) return Promise.reject(new Error('refused by the check'));
      if (refuse && mine(R) && res > size() * refuse) {
        got.refused++;
        return Promise.reject(Object.assign(new Error('too large for the check'), { tooLarge: true }));
      }
      if (mine(R)) got.paints++;
      return paint(R, res / 2).then((atlas) => Object.assign(atlas, { fine: 1 }));
    };
    MascotGL.tune({ on: false });
    MascotGL.tune({ on: true });
    got.ready = await settle();
    await new Promise((done) => setTimeout(done, 600));
    P.sharpen = (a, now, ...rest) => {
      if (a.el === one) {
        const times = +(rest[0] / now).toFixed(3);
        got.asked.push(times);
        if (jumped && !got.jumped) got.jumped = times;
        if (over()) got.after.push(times);
      }
      return sharpen(a, now, ...rest);
    };
    at = one.getBoundingClientRect();
    const from = size();
    got.paints = got.refused = 0;
    for (const f of moves) {
      if (!f) {
        await settle();
        await new Promise((done) => setTimeout(done, 600));
        for (const T of P.actors.get(one).R.textures) T.used = 0;
        P.sweep();
        got.tries.push(got.refused);
        continue;
      }
      cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: at.x + at.width / 2, clientY: at.y + at.height / 2, deltaY: -Math.log(f) / 0.01 }));
      stepped = performance.now();
      if (f > 1.5) jumped = true;
      await frame();
      got.enlarged = Math.max(got.enlarged, size() / shown().holds);
    }
    stopped = stepped;
    got.moved = +(size() / from).toFixed(2);
    for (let i = 0; i < 40; i++) {
      if (over()) P.soon();
      await frame();
    }
    got.sized = await settle();
    got.failed = MascotGL.state().failed.length;
  } finally {
    P.paintAtlas = paint;
    P.sharpen = sharpen;
    for (const m of others) if (m.isConnected) MascotGL.tend(m);
  }
  got.enlarged = +got.enlarged.toFixed(2);
  got.most = Math.max(1, ...got.asked);
  got.looks = got.asked.length;
  delete got.asked;
  return got;
})`;
const oneZoomed = (moves, refuse = 0) => `${ONE_ZOOMED}(${JSON.stringify(moves)}, ${refuse})`;

const steps = (n, f) => Array(n).fill(f);

// One slime of many through those zoom factors: what was counted, that in
// words, and whether it was painted at its size before and after.
async function zoomOne({ h, E }, moves, refuse = 0) {
  await E('window.__crowd.fit(), 1');
  await sleep(900);
  await E('window.__crowd.afresh(), 1');
  await within(h, ALL_PAINTED);
  const got = await E(oneZoomed(moves, refuse));
  return { got, seen: JSON.stringify(got), whole: got.ready && got.sized && !got.failed };
}

async function checkSteadyZoom(c) {
  const { got, seen, whole } = await zoomOne(c, steps(70, 1.03));
  c.h.check(
    'slimes: a steady zoom paints ahead of itself, a slime of many no more often than it outgrows what was painted',
    whole && got.moved > 6 && got.most > 1.05 && got.most <= 1.5 && got.paints >= 2 && got.paints <= 5,
    seen,
  );
  c.h.check(
    'slimes: once a zoom has stopped only the size on screen is asked for',
    whole && got.after.length > 0 && got.after.every((v) => v === 1),
    seen,
  );
}

async function checkSingleStep(c) {
  const { got, seen, whole } = await zoomOne(c, [1.2]);
  c.h.check(
    'slimes: a single step of the wheel is no zoom going on: nothing is painted ahead of it',
    whole && got.moved > 1.1 && got.looks > 0 && got.most === 1 && got.paints === 1,
    seen,
  );
}

async function checkJump(c) {
  const { got, seen, whole } = await zoomOne(c, [...steps(30, 1.02), 3, ...steps(12, 1.02)]);
  c.h.check(
    'slimes: a jump in the middle of a zoom asks for the size on screen',
    whole &&
      got.moved > 5 &&
      got.jumped === 1 &&
      got.most <= 1.5 &&
      got.after.length > 0 &&
      got.after.every((v) => v === 1) &&
      got.paints <= 4,
    seen,
  );
}

async function checkOnlyAheadRefused(c) {
  const { got, seen, whole } = await zoomOne(c, steps(70, 1.03), 1.001);
  c.h.check(
    'slimes: where only a size larger than the one on screen does not fit, the one on screen is painted',
    whole && got.moved > 6 && got.refused > 0 && got.paints > 1 && got.enlarged <= 2,
    seen,
  );
}

// A picture is painted 1.5 times the size on screen ahead, and by the pace of the
// zoom farther. Where only that farther does not fit: one try, then none until
// the zoom has rested.
async function checkFailedAhead(c) {
  const zoom = steps(55, 1.03);
  const { got, seen, whole } = await zoomOne(c, [...zoom, 0, 1.03 ** -55, 0, ...zoom], 1.55);
  c.h.check(
    'slimes: after a try farther ahead fails none is made until the zoom has rested, and then again',
    whole && got.tries.join() === '1,1' && got.refused === 2,
    seen,
  );
}

// How much a zoom among many paints for one slime: ahead of where it is only
// while it goes on, and the size on screen where the one ahead cannot be had.
async function checkLookAhead(c) {
  await checkSteadyZoom(c);
  await checkSingleStep(c);
  await checkJump(c);
  await checkOnlyAheadRefused(c);
  await checkFailedAhead(c);
}

// In the page: the reads of a still's address while the clocks of the cards
// tick, with no news from the server.
const AT_REST = `(async () => {
  const fetch = window.fetch, read = Element.prototype.getAttribute;
  let go, reads = 0;
  const gate = new Promise((done) => (go = done));
  try {
    window.fetch = (...a) => gate.then(() => fetch(...a));
    await new Promise((done) => setTimeout(done, 800));
    Element.prototype.getAttribute = function (n) {
      if (n === 'src' && this.classList.contains('sl-still')) reads++;
      return read.call(this, n);
    };
    await new Promise((done) => setTimeout(done, 2500));
  } finally {
    Element.prototype.getAttribute = read;
    window.fetch = fetch;
    go();
  }
  return { reads, stills: document.querySelectorAll('.ag-cv img.sl-still').length };
})()`;

async function checkAtRest({ h, E }) {
  await E('window.__crowd.life(), 1');
  await sleep(2000);
  const got = await E(AT_REST);
  h.check('slimes: at rest no still that has not changed is looked up again', got.stills > 0 && got.reads === 0, JSON.stringify(got));
}

// In the page: how many pixels of each still have the outline's colour of the
// page's theme, and how many that of the other.
const OUTLINES = `(async () => {
  const theme = document.documentElement.dataset.theme, probe = document.createElement('div');
  probe.dataset.theme = theme === 'light' ? 'dark' : 'light';
  document.body.append(probe);
  const colour = (el) => getComputedStyle(el).getPropertyValue('--slime-outline').trim().match(/[0-9a-f]{2}/gi).map((v) => parseInt(v, 16));
  const own = colour(document.documentElement), other = colour(probe);
  probe.remove();
  const stills = [...document.querySelectorAll('.ag-cv img.sl-still')];
  const got = { theme, stills: stills.length, drawings: 0, wrong: 0, least: null };
  for (const src of new Set(stills.map((i) => i.getAttribute('src')))) {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 480;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, 480, 480);
    const data = context.getImageData(0, 0, 480, 480).data;
    const count = (c) => { let n = 0; for (let i = 0; i < data.length; i += 4) if (data[i + 3] === 255 && Math.abs(data[i] - c[0]) < 3 && Math.abs(data[i + 1] - c[1]) < 3 && Math.abs(data[i + 2] - c[2]) < 3) n++; return n; };
    const mine = count(own), theirs = count(other);
    got.drawings++;
    if (mine < 200 || mine < 4 * theirs) got.wrong++;
    if (!got.least || mine < got.least[0]) got.least = [mine, theirs];
  }
  return got;
})()`;

// In the page: the most stills, over the frames of that time, that show a
// picture made in a theme the page is not in.
const OF_ANOTHER = `(async () => {
  let most = 0;
  const end = performance.now() + 1500;
  while (performance.now() < end) {
    await new Promise(requestAnimationFrame);
    const theme = document.documentElement.dataset.theme;
    most = Math.max(most, [...document.querySelectorAll('.ag-cv img.sl-still[src]')].filter((i) => i.dataset.of !== theme).length);
  }
  return most;
})()`;

// The stills have the theme's own colours, and keep to the theme through a change.
async function checkStillLooks({ h, E, theme }) {
  const other = theme === 'light' ? 'dark' : 'light';
  for (const to of [theme, other, theme]) {
    await E(`window.__crowd.theme('${to}')`);
    const another = await E(OF_ANOTHER);
    const got = await E(OUTLINES);
    h.check(
      `slimes: in the ${to} theme every still has that theme's outline, and none shows the other's`,
      another === 0 && got.theme === to && got.drawings > 1 && !got.wrong,
      JSON.stringify([another, got]),
    );
  }
}

// In the page: a worker's card in view that has its still and no slime, the
// nearest the middle (which the field builds first), and a point on the drawing.
const UNBUILT = `(() => {
  const view = document.querySelector('.ag-cv').getBoundingClientRect();
  const far = (n) => ((r) => Math.hypot(r.x + r.width / 2 - view.x - view.width / 2, r.y + r.height / 2 - view.y - view.height / 2))(n.closest('.ag-box').getBoundingClientRect());
  for (const pic of [...document.querySelectorAll('.ag-cv .ag-box[data-type="worker"] .sl-pic')].sort((a, b) => far(a) - far(b))) {
    const still = pic.querySelector('img.sl-still'), r = pic.getBoundingClientRect();
    if (!still?.complete || !still.naturalWidth || pic.querySelector('.mascot')) continue;
    const x = r.x + r.width * 0.49, y = r.y + r.height * 0.62;
    if (document.elementFromPoint(x, y)?.closest('.sl-pic') !== pic) continue;
    window.__card = pic.closest('.ag-box');
    return [x, y];
  }
  return null;
})()`;

// A press on a still is a press on its slime. No slime can be built while the
// view comes over cards that have none, so that a still is there to be pressed.
async function checkPressed({ h, E }) {
  await E('window.__crowd.life(), 1');
  await sleep(1500);
  await E(
    `(window.__real = [Mascots.create, console.error], console.error = () => {}, Mascots.create = () => { throw new Error('no slime for now'); }, 1)`,
  );
  let at = null;
  try {
    for (let i = 0; i < 12 && !at; i++) {
      await E(
        `document.querySelector('.ag-cv').dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 500 })), 1`,
      );
      await sleep(700);
      at = await E(UNBUILT);
    }
  } finally {
    await E('([Mascots.create, console.error] = window.__real, 1)');
  }
  const where = await E('location.href');
  const built = `!!window.__card?.querySelector('.mascot')`;
  // A press on the card's words, its own opening held off, and a drag that
  // begins on the still and comes back to where it began.
  const [wx, wy] = at
    ? await E(`((r) => [r.x + 6, r.y + r.height / 2])(window.__card.querySelector('.sl-name').getBoundingClientRect())`)
    : [5, 500];
  await E(`(window.addEventListener('click', (e) => e.preventDefault(), { capture: true, once: true }), 1)`);
  await h.click(wx, wy);
  const byWords = await E(built);
  const [x, y] = at || [5, 500];
  await h.move(x, y, 2);
  await h.mouse('mousePressed', x, y);
  for (const to of [x + 30, x]) await h.mouse('mouseMoved', to, y, { buttons: 1 });
  await h.mouse('mouseReleased', x, y);
  await sleep(300);
  const byDrag = await E(built);
  h.check(
    'slimes: a press on a card’s words or a drag from its still builds no slime',
    !!at && !byWords && !byDrag,
    JSON.stringify([byWords, byDrag]),
  );
  await h.click(x, y);
  const joy = await within(
    h,
    `!!window.__card?.querySelector('.mascot.m-joy') && window.__card.querySelector('.m-hearts').childElementCount > 0`,
    3000,
  );
  const stayed = (await E('location.href')) === where;
  // (A card that opens gives its slime joy too: both are judged as one.)
  h.check(
    'slimes: a press on a still is its slime’s: joy and hearts, and no card opens',
    !!at && joy && stayed,
    JSON.stringify([at, joy, stayed]),
  );
}

// In the page: holds back every frame asked for from here on, so that the field
// builds nothing, until __frames.run().
const HOLD_FRAMES = `(window.__frames = ((real) => {
  const held = [];
  window.requestAnimationFrame = (f) => held.push(f);
  return { run() { window.requestAnimationFrame = real; for (const f of held.splice(0)) real(f); } };
})(window.requestAnimationFrame), 1)`;

// In the page: whether the next click reaches the end of its way, as one that
// opens a card does; nothing opens meanwhile.
const WATCH_CLICK = `(window.__click?.stop(), window.__click = (() => {
  const got = { opened: false };
  const keep = (e) => e.preventDefault(), tell = () => (got.opened = true);
  window.addEventListener('click', keep, true);
  window.addEventListener('click', tell);
  got.stop = () => { window.removeEventListener('click', keep, true); window.removeEventListener('click', tell); };
  return got;
})(), 1)`;

// A card in view with its still and no slime, with the field held: pans on until there is one.
async function comeUponStill({ E }) {
  await E(HOLD_FRAMES);
  await sleep(300);
  let at = null;
  for (let i = 0; i < 24 && !at; i++) {
    const turn = i < 12 ? 500 : -500;
    await E(
      `document.querySelector('.ag-cv').dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: ${turn} })), 1`,
    );
    await sleep(700);
    at = await E(UNBUILT);
  }
  return at;
}

// A press on the still (or on the card's words, or one that drags and comes
// back), held while the field builds that card's slime, then the release.
async function pressHeld(c, finger, what) {
  const { h, E } = c;
  const touch = fingers(h);
  let at = await comeUponStill(c);
  if (at && what === 'words')
    at = await E(`((r) => [r.x + 6, r.y + r.height / 2])(window.__card.querySelector('.sl-name').getBoundingClientRect())`);
  const [x, y] = at || [5, 500];
  const built = `!!window.__card?.querySelector('.mascot')`;
  await E(WATCH_CLICK);
  if (finger) await touch.down(0, x, y);
  else {
    await h.move(x, y, 2);
    await h.mouse('mousePressed', x, y);
  }
  const got = { at: !!at, before: await E(built) };
  await E('window.__frames.run(), 1');
  got.built = await within(h, built, 3000);
  if (what === 'drag') for (const to of [x + 30, x]) await h.mouse('mouseMoved', to, y, { buttons: 1 });
  if (finger) await touch.up();
  else await h.mouse('mouseReleased', x, y);
  const joy = `!!window.__card?.querySelector('.mascot.m-joy') && window.__card.querySelector('.m-hearts').childElementCount > 0`;
  got.joy = await within(h, joy, what === 'still' ? 3000 : 500);
  got.opened = await E('window.__click.opened');
  await E('window.__click.stop(), 1');
  return got;
}

// Whether that press was on a card without its slime, which was then built.
const heldThrough = (got) => !!got.at && !got.before && got.built;

async function checkHeldBy(c, finger) {
  const who = finger ? 'a finger' : 'the mouse';
  const still = await pressHeld(c, finger, 'still');
  c.h.check(
    `slimes: ${who} held on a still while the field builds its slime: joy and hearts at the release, and no card opens`,
    heldThrough(still) && still.joy && !still.opened,
    JSON.stringify(still),
  );
  const words = await pressHeld(c, finger, 'words');
  c.h.check(
    `slimes: ${who} held on a card’s words while the field builds its slime opens the card`,
    heldThrough(words) && !words.joy && words.opened,
    JSON.stringify(words),
  );
}

// The click of a press is the slime's also when the field builds it meanwhile.
async function checkPressedHeld(c) {
  const { h } = c;
  await c.E('window.__crowd.life(), 1');
  await sleep(1500);
  const touched = (enabled) => h.page('Emulation.setTouchEmulationEnabled', { enabled, maxTouchPoints: 5 });
  await checkHeldBy(c, false);
  await touched(true);
  await checkHeldBy(c, true);
  await touched(false);
  const drag = await pressHeld(c, false, 'drag');
  h.check(
    'slimes: a drag from a still while the field builds its slime gives no joy and opens nothing',
    heldThrough(drag) && !drag.joy && !drag.opened,
    JSON.stringify(drag),
  );
}

// The pack's styles come anew: every still is to be made again.
const NEW_STYLES = `(() => {
  const sheet = document.getElementById('mascots-theme-css') || document.head.appendChild(Object.assign(document.createElement('meta'), { id: 'mascots-theme-css' }));
  sheet.dispatchEvent(new Event('load'));
  return 1;
})()`;

// In the page: from here on the field sees a canvas out of sight and builds
// nothing, while the canvas is drawn and stills are made as ever; __shown() ends it.
const NO_BUILD = `(() => {
  const cv = document.querySelector('.ag-cv'), was = cv.getAttribute('style');
  cv.style.setProperty('display', getComputedStyle(cv).display, 'important');
  cv.setAttribute('hidden', '');
  window.__shown = () => { cv.removeAttribute('hidden'); if (was === null) cv.removeAttribute('style'); else cv.setAttribute('style', was); };
  return 1;
})()`;

// In the page: for each card a still is made of from here on, whether it is in the window.
const ASKED = `(() => {
  const asked = [];
  const seen = new MutationObserver((records) => {
    for (const { target, addedNodes } of records) {
      if (![...addedNodes].some((n) => n.classList?.contains('sl-rest'))) continue;
      const r = target.getBoundingClientRect();
      asked.push(r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight);
    }
  });
  seen.observe(document.querySelector('.ag-cv'), { childList: true, subtree: true });
  window.__asked = () => (seen.disconnect(), asked);
  return 1;
})()`;

// After a change of looks the cards in the window have their stills made first.
async function checkOrder({ h, E }) {
  await E('window.__crowd.life(), 1');
  await sleep(1500);
  await E(NO_BUILD);
  // Down, until the first cards of the diagram are far above the window.
  for (let i = 0; i < 4; i++) {
    await E(`document.querySelector('.ag-cv').dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 500 })), 1`);
    await sleep(200);
  }
  await sleep(600);
  await E(ASKED);
  await E(NEW_STYLES);
  await sleep(2000);
  const asked = await E('window.__asked()');
  await E('window.__shown(), 1');
  const inside = asked.filter(Boolean).length;
  h.check(
    'slimes: after a change of looks the stills of the cards in the window are asked first',
    inside > 0 && inside < asked.length && asked.slice(0, inside).every(Boolean),
    JSON.stringify({ inside, outside: asked.length - inside, first: asked.slice(0, 8) }),
  );
}

// In the page: every picture painted from here on waits for __come(); __late
// holds those waiting.
const LATE = `(() => {
  const Real = window.Image, src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  let come;
  const gate = new Promise((done) => (come = done));
  window.__late = [];
  window.Image = function () {
    const image = new Real();
    Object.defineProperty(image, 'src', { configurable: true, set: (url) => {
      window.__late.push(image);
      gate.then(() => (delete image.src, src.set.call(image, url)));
    } });
    return image;
  };
  window.__come = () => ((window.Image = Real), come());
  return 1;
})()`;

const OTHERS = `[...document.querySelectorAll('.ag-cv img.sl-still[src]')].filter((i) => i.dataset.of !== document.documentElement.dataset.theme).length`;

// A still on its way is dropped when its card is to show another: here one of the
// theme the page leaves before it is painted, with the next one not yet made.
// (The attribute is set at once, not through the fade, which waits for frames.)
async function checkDropped({ h, E, theme }) {
  const other = theme === 'light' ? 'dark' : 'light';
  const turn = (to) => E(`(document.documentElement.setAttribute('data-theme', '${to}'), 1)`);
  await E('window.__crowd.life(), 1');
  await sleep(1500);
  await E(LATE);
  await E(NEW_STYLES);
  await sleep(1500);
  await E(HOLD_FRAMES);
  await turn(other);
  const late = await E('window.__late.length');
  await E('window.__come(), 1');
  const come = await within(h, 'window.__late.every((i) => i.complete)');
  await sleep(200);
  const shown = await E(OTHERS);
  await E('window.__frames.run(), 1');
  await turn(theme);
  await sleep(600);
  h.check(
    'slimes: a still on its way is dropped when its card is to show another',
    late > 0 && come && shown === 0,
    JSON.stringify({ late, come, shown }),
  );
}

// In the page: what the crowd has left once it is few, and what the canvas holds.
const LEFT = `(() => {
  const cv = document.querySelector('.ag-cv'), box = cv.getBoundingClientRect();
  const inView = [...cv.querySelectorAll('.ag-box .sl-pic')].filter((p) => ((r) => r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom)(p.getBoundingClientRect()));
  return { cards: cv.querySelectorAll('.ag-box').length, stills: cv.querySelectorAll('img.sl-still').length,
    held: cv.querySelectorAll('.mascot.m-gl-wait').length, inView: inView.length, without: inView.filter((p) => !p.querySelector('.mascot')).length };
})()`;

// A crowd that shrinks where it stands, with slimes held and stills shown.
async function checkShrunk({ h, E, answer }) {
  await E('window.__crowd.life(), window.__crowd.holdPainting(), window.__crowd.afresh(), 1');
  await sleep(1500);
  const before = await E(LEFT);
  await answer('() => {}');
  await sleep(2500);
  const after = await E(LEFT);
  h.check(
    'slimes: a crowd that shrinks in place keeps no slime held and no still',
    before.held > 0 && before.stills > 0 && after.cards > 0 && after.cards <= 40 && !after.held && !after.stills && !after.without,
    JSON.stringify([before, after]),
  );
  await E('window.__crowd.release(), window.__crowd.restore(), 1');
}

// Under reduced motion a crowd's slimes are drawings that stand still: none is
// held or on the canvas.
async function checkReduced({ h, E, load, answer }) {
  const motion = (value) => h.page('Emulation.setEmulatedMedia', { features: value ? [{ name: 'prefers-reduced-motion', value }] : [] });
  await motion('reduce');
  await load();
  await E(HELP);
  await answer(GROW);
  await sleep(1500);
  await E('window.__crowd.fit(), 1');
  const built = await within(h, `((n) => n.cards > 180 && n.inView > 0 && !n.without)(${LEFT})`);
  await sleep(1000);
  const got = await E(LEFT);
  const painted = await E('({ painted: MascotGL.state().painted, moving: window.__crowd.counts().moving })');
  h.check(
    'slimes: a crowd under reduced motion has every slime in view as a drawing, none held, moving or on the canvas',
    built && !got.held && !painted.painted && !painted.moving,
    JSON.stringify([got, painted]),
  );
  await motion('');
}

// A new crowd on a page opened anew.
async function crowdAnew({ E, load, answer }) {
  await load();
  await E(HELP);
  await answer(GROW);
  await sleep(3000);
}

/**
 * Grows the diagram, presses Fit, zooms in, and judges both; then what may not
 * stay held or empty.
 * @param {{ h: any, E: (x: string) => Promise<any>, theme: string, load: () => Promise<void>, answer: (change: string) => Promise<any> }} c
 */
export async function checkCrowd(c) {
  const { h, E, load, answer } = c;
  // At life size first: Fit then asks every slime for another size.
  await E(`document.querySelector('.ag-cv').dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true, cancelable: true }))`);
  await answer(GROW);
  await new Promise((done) => setTimeout(done, 3000));
  await checkLastPicture(c);
  const got = await E(WATCH);
  const seen = JSON.stringify(got);
  h.check(
    'slimes: after Fit on some 200 cards every slime in view comes to the canvas at its own size',
    got.cards > 180 && got.slimes > 60 && got.slimes > got.before && !got.left,
    seen,
  );
  h.check('slimes: meanwhile no drawing that waits for the canvas moves', got.waiting > 0 && got.moving === 0, seen);
  h.check('slimes: from the press of Fit on no card in view is without a slime or its still', got.stills > 0 && got.empty === 0, seen);
  h.check('slimes: a still stands where its slime then does, at its size', got.off < 0.02, seen);
  h.check('slimes: two pictures at most are painted in one frame', got.inOne <= 2, seen);
  const way = await E(zoomIn());
  h.check(
    'slimes: on the way of a zoom in none of many is shown at more than 1.35 times what its picture holds',
    way.seen > 0 && way.to > 2 && way.from < 0.3 && way.enlarged <= 1.35,
    JSON.stringify(way),
  );
  await checkRested(c);
  await checkPaced(c);
  await checkAhead(c);
  await checkLookAhead(c);
  await checkHeld(c);
  await checkThemed(c);
  await checkReadBeside(c);
  await E('window.__crowd.fit(), 1');
  await sleep(900);
  await checkLost(c, 'many');
  await load();
  await E(HELP);
  await checkLost(c, 'few');
  await checkStills(c);
  await load();
}

/**
 * What a card of a crowd shows without its slime, and the ways a crowd ends.
 * @param {{ h: any, E: (x: string) => Promise<any>, theme: string, load: () => Promise<void>, answer: (change: string) => Promise<any> }} c
 */
export async function checkStills(c) {
  await crowdAnew(c);
  await checkAtRest(c);
  await checkStillLooks(c);
  await checkPressed(c);
  // Anew: a card whose build threw above is left alone by the field.
  await crowdAnew(c);
  await checkPressedHeld(c);
  await crowdAnew(c);
  await checkOrder(c);
  await checkDropped(c);
  await crowdAnew(c);
  await checkShrunk(c);
  await checkReduced(c);
}
