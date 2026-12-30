// Checks of the canvas the Slimes are painted on (web/slimes/engine/gl.js), run by slimes.mjs.
// Here: what every step shares, the order of the steps, and the checks of zoom, pixel ratio, lost
// context, a clip over what stands still, change of theme, reduced motion, no WebGL2, sharp edges,
// builds that throw and many slimes in view. slimes-canvas-press.mjs has swaps of theme and
// presses, slimes-canvas-sight.mjs what is out of sight or out of view.
import { sleep } from './harness.mjs';
import { pressLeftOut, presses, swap, unanswered } from './slimes-canvas-press.mjs';
import { away, awayAndBack, focusFar, followers, reach, resting, wayBack } from './slimes-canvas-sight.mjs';

const LOOK = `(localStorage.setItem('agent-monitor.look', '"slimes"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`;

// Behind a document, reached from the diagram or from another page, the drawings stand still.
async function heldBehind(h) {
  const E = (/** @type {string} */ x) => h.evaluate(x);
  const state = `(() => { const all = [...document.querySelectorAll('.ag-cv .sl-pic:not(.sl-off) .mascot, .ag-cv .sl-pic:not(.sl-off) .mascot *')];
    return { held: document.querySelector('.ag-cv').classList.contains('ag-held'), run: all.filter((n) => { const s = getComputedStyle(n); return s.animationName !== 'none' && s.animationPlayState !== 'paused'; }).length }; })()`;
  const at = async (/** @type {string} */ hash, /** @type {string} */ shown) => {
    await E(`location.hash = '${hash}'`);
    await h.until(shown, 12000);
    await sleep(500);
    return E(state);
  };
  const doc = await E(`document.querySelector('.ag-box[data-type="worker"]').dataset.id.replace('w:', '#/agents/job/')`);
  const open = `!document.querySelector('.ag-doc').hidden && document.body.dataset.section === 'agents'`;
  const got = {
    doc: await at(doc, open),
    page: await at('#/usage', `document.body.dataset.section === 'usage'`),
    again: await at(doc, open),
    back: await at('#/agents', `document.querySelector('.ag-doc').hidden`),
  };
  h.check(
    'canvas: without WebGL2 the drawings behind a document or a page stand still, and move again on the diagram',
    [got.doc, got.page, got.again].every((x) => x.held && !x.run) && !got.back.held && got.back.run > 0,
    JSON.stringify(got),
  );
}

// Where the slime of one box is, as an expression of the page.
const boxAt = (id) => `document.querySelector('.ag-box[data-id="${id}"] .mascot')`;

// The page loaded anew under Slimes, fitted, with the pointer out of the way.
async function openSlimes(h, srv) {
  const E = (x) => h.evaluate(x);
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.page('Page.navigate', { url: srv.base });
  await h.until(`!document.documentElement.hasAttribute('data-veil') && document.querySelectorAll('.ag-box').length > 3`, 25000);
  await E(LOOK);
  await h.until(`document.querySelectorAll('.ag-box .mascot:not([data-bench])').length > 20`, 8000);
  await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
  await sleep(700);
  h.pointer = null;
  await h.move(2, 2, 1);
}

// A picture of the page where one slime stands.
async function cropOf(h, id) {
  const E = (x) => h.evaluate(x);
  const r = await E(
    `(() => { const r = ${boxAt(id)}.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height, scale: 1 }; })()`,
  );
  return (await h.page('Page.captureScreenshot', { format: 'png', clip: r })).data;
}

// Whether two pictures of one place differ. Headless Chrome may draw a tile or a radial gradient
// under a translucent veil up to two levels off from one picture to the next with nothing moving,
// so small compositing jitter is not a difference.
const differsIn = async (E, a, b) =>
  a !== b &&
  E(`(async () => {
    const load = async (d) => { const img = new Image(); img.src = 'data:image/png;base64,' + d; await img.decode(); const c = new OffscreenCanvas(img.width, img.height).getContext('2d'); c.drawImage(img, 0, 0); return c.getImageData(0, 0, img.width, img.height).data; };
    const a = await load('${a}'), b = await load('${b}');
    return a.length !== b.length || a.some((v, i) => Math.abs(v - b[i]) > 3);
  })()`);

async function movesAt(c, id) {
  const { crop, differs } = c;
  const first = await crop(id);
  for (let i = 0; i < 4; i++) {
    await sleep(350);
    if (await differs(await crop(id), first)) return true;
  }
  return false;
}

const inViewOf = (E) =>
  E(`[...document.querySelectorAll('.ag-box')].map((b) => {
    // (a box far out of view has no slime; one in view without it is not settled yet)
    const m = b.querySelector('.mascot'), r = (m || b).getBoundingClientRect(), v = document.querySelector('.ag-cv').getBoundingClientRect(), o = (m && window.MascotGL.of(m)) || {};
    return { id: b.dataset.id, design: (m && m.dataset.item) || '', paused: !!m && m.classList.contains('m-paused'), state: o.state, res: o.res, wants: r.width * devicePixelRatio / 120,
      inside: r.left >= v.left && r.right <= v.right && r.top >= v.top && r.bottom <= v.bottom && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.ag-box') === b };
  }).filter((x) => x.inside)`);

// Every slime in view that may be painted is, at the size it has now, and nothing was taken for a while.
async function settledIn(E) {
  const inView = () => inViewOf(E);
  let bakes = -1;
  for (let i = 0; i < 40; i++) {
    await sleep(600);
    const s = await E(`window.MascotGL.state().bakes`);
    if (s === bakes && (await inView()).every((x) => x.paused || (x.state === 'gl' && Math.abs(x.res / x.wants - 1) < 0.021))) return true;
    bakes = s;
  }
  return false;
}

// Whether a click on the slime's body makes it jump and opens nothing.
async function joyOf(h, id) {
  const E = (x) => h.evaluate(x);
  const at = await E(
    `(() => { const r = ${boxAt(id)}.querySelector('.m-jelly > path').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await h.click(at[0], at[1]);
  await sleep(300);
  const got = await E(`({ joy: ${boxAt(id)}.classList.contains('m-joy'), hash: location.hash })`);
  await h.move(2, 2, 1);
  await sleep(1800);
  return got.joy && got.hash === '#/agents';
}

const centreOf = (E) =>
  E(
    `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );

// A choice of theme as Settings makes it, as an expression of the page.
const choose = (c) =>
  `(localStorage.setItem('agent-monitor.theme', '"${c}"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.theme' })))`;

// The one context of the steps: the harness, the check's server and the moves they share.
function canvasContext(h, srv) {
  const E = (x) => h.evaluate(x);
  const c = {
    h,
    srv,
    E,
    box: boxAt,
    choose,
    open: () => openSlimes(h, srv),
    crop: (id) => cropOf(h, id),
    differs: (a, b) => differsIn(E, a, b),
    moves: (id) => movesAt(c, id),
    inView: () => inViewOf(E),
    settled: () => settledIn(E),
    joy: (id) => joyOf(h, id),
    centre: () => centreOf(E),
    go: async (hash) => {
      await E(`location.hash = '${hash}'`);
      await sleep(600);
    },
    // The pictures of the other theme are read ahead: until then a change hands the drawing back.
    ahead: () =>
      h.until(
        `(() => { const on = [...document.querySelectorAll('.ag-box .mascot.m-gl:not([data-bench])')]; return on.length > 5 && on.every((m) => window.MascotGL.of(m).ahead); })()`,
        15000,
      ),
    otherTheme: async () => ((await E(`document.documentElement.dataset.theme`)) === 'light' ? 'dark' : 'light'),
  };
  return c;
}

// Frames in which the diagram's canvas drew, a second; while panning, by shift and wheel, to and fro.
const drawn = (E, pan) =>
  E(`new Promise((done) => {
    const cv = document.querySelector('.ag-cv'), c = cv.querySelector(':scope > .m-gl-canvas');
    if (c && !c.__counted) { const gl = c.getContext('webgl2'), real = gl.drawArraysInstanced.bind(gl); c.__counted = true; c.__passes = 0; gl.drawArraysInstanced = (...a) => { c.__passes++; return real(...a); }; }
    let frames = 0, drew = 0, last = c ? c.__passes : 0, began = 0;
    const step = (t) => {
      if (!began) began = t; else { frames++; if (c && c.__passes !== last) drew++; }
      if (c) last = c.__passes;
      if (t - began >= 2000) return done({ rate: drew * 1000 / (t - began), frames: frames * 1000 / (t - began) });
      if (${!!pan}) cv.dispatchEvent(new WheelEvent('wheel', { deltaY: Math.floor(frames / 20) % 2 ? -6 : 6, shiftKey: true, bubbles: true, cancelable: true }));
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  })`);
const painting = (E) =>
  E(
    `(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(); return [...document.querySelectorAll('.ag-box .mascot.m-gl')].filter((m) => { const r = m.getBoundingClientRect(); return r.right > v.left && r.left < v.right && r.bottom > v.top && r.top < v.bottom; }).length; })()`,
  );

// The page's own rate, with the diagram not there to be painted.
async function emptyRate(E) {
  await E(`document.querySelector('.ag-cv').style.display = 'none'`);
  const { frames } = await drawn(E, false);
  await E(`document.querySelector('.ag-cv').style.display = ''`);
  await sleep(700);
  return frames;
}

async function many(c) {
  const { open, settled, E } = c;
  // Forty or fewer: every frame of the screen while the view moves, fewer at rest.
  await open();
  await settled();
  const few = await painting(E);
  await atRestNothingIsRead(c);
  await barCanvasKeepsItsPlace(c);
  await fewAtRest(c, few);
  await moreThanFifty(c);
}

async function atRestNothingIsRead(c) {
  const { h, E } = c;
  // At rest a frame sends one buffer and draws once for each canvas, and reads nothing of the page:
  // what is measured is measured a few times a second (look() in gl.js). The slime in the bar too.
  const atRest = () =>
    E(`(async () => {
      const el = Element.prototype.getBoundingClientRect, cs = window.getComputedStyle, n = { rects: 0, styles: 0, offsets: 0, canvas: 0, bar: 0, drew: 0 }, was = window.MascotGL.state();
      const bar = document.querySelector('.logo-slot > .m-gl-canvas'), gl = bar && bar.getContext('webgl2'), clear = gl && gl.clear;
      if (gl) gl.clear = function (...a) { n.drew++; return clear.apply(gl, a); };
      Element.prototype.getBoundingClientRect = function () { if (this.classList.contains('mascot')) n.rects++; else if (this === bar) n.bar++; else if (this.classList.contains('m-gl-canvas')) n.canvas++; return el.call(this); };
      const offsets = ['offsetWidth', 'offsetHeight', 'offsetLeft', 'offsetTop'].map((k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)]);
      for (const [k, d] of offsets) Object.defineProperty(HTMLElement.prototype, k, { ...d, get() { if (this.classList.contains('mascot')) n.offsets++; return d.get.call(this); } });
      window.getComputedStyle = function (...a) { if (a[0].closest('.mascot')) n.styles++; return cs.apply(window, a); };
      await new Promise((done) => setTimeout(done, 2000));
      Element.prototype.getBoundingClientRect = el; window.getComputedStyle = cs; if (gl) delete gl.clear;
      for (const [k, d] of offsets) Object.defineProperty(HTMLElement.prototype, k, d);
      const now = window.MascotGL.state(), per = (k) => +((now[k] - was[k]) / (now.passes - was.passes)).toFixed(2);
      return { passes: now.passes - was.passes, uploads: per('uploads'), draws: per('draws'), binds: per('binds'), rectsPerSlime: +(n.rects / now.slimes / 2).toFixed(1), styles: n.styles, canvasRects: n.canvas, bar: { drew: n.drew, rects: n.bar, offsets: n.offsets }, still: document.querySelectorAll('.ag-box .mascot.m-paused').length };
    })()`);
  // After a slime is painted it is read once more, on a hidden copy, for its picture in the other theme.
  h.check(
    'canvas: at rest every slime has its pictures of both themes and none is being read',
    await h.until(
      `(() => { const on = [...document.querySelectorAll('.mascot.m-gl:not([data-bench])')]; return on.length > 5 && on.every((m) => window.MascotGL.of(m).ahead) && !document.querySelector('[data-bench]'); })()`,
      15000,
    ),
  );
  const rest = await atRest();
  // (Two when there are more designs than textures at once.)
  h.check(
    'canvas: at rest a frame sends and draws the slimes together and reads nothing of the page',
    rest.passes > 20 &&
      rest.uploads <= 2 &&
      rest.draws <= 2 &&
      rest.rectsPerSlime < 8 &&
      rest.still > 0 &&
      rest.styles === 0 &&
      rest.canvasRects < 32,
    JSON.stringify(rest),
  );
  h.check(
    'canvas: at rest the slime in the bar is drawn without its place being read for it',
    rest.bar.drew > 12 && rest.bar.rects < 32 && rest.bar.offsets < 128,
    JSON.stringify(rest.bar),
  );
}

async function barCanvasKeepsItsPlace(c) {
  const { h, E } = c;
  // Placed elsewhere in its slot or with its slot, or of another size, its canvas is there in the frame that has it. Several
  // times, so that no look at the page can be in time by chance.
  const kept = await E(`(async () => {
      const slot = document.querySelector('.logo-slot'), bar = slot.querySelector('.m-gl-canvas'), m = slot.querySelector('.mascot'), size = m.style.getPropertyValue('--m-size'), top_ = document.getElementById('topbar'), out = { place: [], slot: [], size: [] };
      const frame = async () => {
        await new Promise((done) => requestAnimationFrame(done)); // laid out and shown after this
        await new Promise((done) => { const c = new MessageChannel(); c.port1.onmessage = done; c.port2.postMessage(0); });
      };
      const top = m.offsetTop, wide = m.offsetWidth;
      for (let i = 1; i <= 8; i++) { slot.style.paddingTop = 8 + i + 'px'; await frame(); out.place.push([m.offsetTop - top, parseFloat(bar.style.top) + 44 - m.offsetTop]); }
      slot.style.paddingTop = '';
      const left = m.offsetLeft, room = parseFloat(getComputedStyle(top_).paddingLeft);
      for (let i = 1; i <= 8; i++) { top_.style.paddingLeft = room + i + 'px'; await frame(); out.slot.push([m.offsetLeft - left, parseFloat(bar.style.left) + 44 - m.offsetLeft]); }
      top_.style.paddingLeft = '';
      for (let i = 1; i <= 8; i++) { m.style.setProperty('--m-size', wide - i + 'px'); await frame(); out.size.push([wide - m.offsetWidth, parseFloat(bar.style.width) - 88 - m.offsetWidth]); }
      m.style.setProperty('--m-size', size);
      return out;
    })()`);
  h.check(
    'canvas: the canvas of the slime in the bar goes with its place and its size in the same frame',
    Object.values(kept).every((l) => l.length === 8 && l.every(([went, off], i) => went === i + 1 && off === 0)),
    JSON.stringify(kept),
  );
}

// Frames of the slimes drawn and frames of the screen, over `ms`.
const counted = (E, ms) =>
  E(`new Promise((done) => {
    let frames = 0, began = 0, from = 0;
    const step = (t) => {
      if (!began) { began = t; from = window.MascotGL.state().frames; } else frames++;
      if (t - began >= ${ms}) return done({ drew: window.MascotGL.state().frames - from, frames });
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  })`);

// A page that rests draws a share of the screen's frames; a press brings every one at once.
async function restsUntilPressed(c, page, share) {
  const { h, E } = c;
  await sleep(1500);
  const rest = await counted(E, 3000);
  h.check(
    `canvas: at rest ${page} draws at most ${share * 100} % of the screen's frames`,
    rest.drew > 0 && rest.drew <= share * rest.frames,
    JSON.stringify(rest),
  );
  // (On the bar, where nothing answers a press.)
  await h.click(
    ...(await E(
      `(() => { const r = document.getElementById('topbar').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    )),
  );
  const pressed = await counted(E, 400);
  h.check(`canvas: a press on ${page} brings every frame at once`, pressed.drew >= 0.85 * pressed.frames, JSON.stringify(pressed));
}

async function fewAtRest(c, few) {
  const { h, E, open, settled } = c;
  const empty = await emptyRate(E);
  const got = await drawn(E, true);
  h.check(
    "canvas: with 40 slimes or fewer in view the canvas draws at the screen's full rate during a pan",
    few > 0 && few <= 40 && got.rate >= 0.9 * empty,
    few + ' slimes, ' + got.rate.toFixed(1) + ' a second, the empty page ' + empty.toFixed(1),
  );
  // What turns fast is drawn every other frame, a slime that only breathes less often still.
  await restsUntilPressed(c, 'Agents', 0.75);
  await c.go('#/usage');
  await restsUntilPressed(c, 'Usage', 0.3);
  await open();
  await settled();
}

async function moreThanFifty(c) {
  const { h, E, open } = c;
  // More than fifty: invented copies of the running jobs, added to the answer the diagram is drawn from.
  const { identifier } = await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => { const real = window.fetch; window.fetch = async (url, options) => {
      const answer = await real(url, options);
      if (!String(url).includes('/api/v3/pipeline')) return answer;
      const body = await answer.json();
      const tasks = body.lanes.filter((l) => l.kind !== 'orchestrator').flatMap((l) => l.tasks || []);
      const busy = tasks.filter((t) => (t.steps || []).some((s) => s.job && s.started && !s.ended));
      for (let i = 0; i < 60 && busy.length; i++) { const task = busy[i % busy.length], step = task.steps.find((s) => s.job && s.started && !s.ended); task.steps.push({ ...step, job: 'J-' + (9000 + i) }); }
      return new Response(JSON.stringify(body), { status: answer.status, headers: { 'content-type': 'application/json' } });
    }; })()`,
  });
  await open();
  await sleep(1500);
  await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
  await h.until(`document.querySelectorAll('.ag-box .mascot.m-gl').length > 50`, 15000);
  await sleep(1000);
  const lots = await painting(E);
  const empty = await emptyRate(E);
  const floor = 28 * Math.min(1, empty / 60);
  for (const [how, pan] of [
    ['at rest', false],
    ['during a pan', true],
  ]) {
    const got = await drawn(E, pan);
    h.check(
      'canvas: with more than 50 slimes in view the canvas draws at least 28 frames a second ' + how,
      lots > 50 && got.rate >= floor,
      lots + ' slimes, ' + got.rate.toFixed(1) + ' a second, the empty page ' + empty.toFixed(1),
    );
    if (!pan)
      h.check(
        'canvas: with more than 50 slimes in view it rests between frames when nothing moves',
        got.rate <= 0.7 * empty,
        got.rate.toFixed(1) + ' a second, the empty page ' + empty.toFixed(1),
      );
  }
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier });
}

// A slime whose build throws, while it is made or after (dressed, watched, handed to the canvas),
// leaves nothing behind, is tried again at the next change of its box, not every frame and not
// never; it says so once and holds up no other.
async function brokenBuild(c) {
  const { h, E, open, settled } = c;
  await open();
  await settled();
  for (const stage of ['create', 'dress', 'watch', 'tend']) {
    const got = await E(`(async () => {
        const skin = await import('/v3/slime-skin.js');
        const stage = '${stage}';
        let fails = true, tries = 0, logs = 0, last = null;
        const made = new Set();
        const trip = (at) => { if (fails && stage === at) throw new Error('made to fail'); };
        const M = Object.assign({}, window.Mascots, {
          create: (o) => { if (o.seed !== 'bad') return window.Mascots.create(o); tries++; trip('create'); last = window.Mascots.create(o); made.add(last); return last; },
          setMood: (el, v) => { if (made.has(el)) trip('dress'); return window.Mascots.setMood(el, v); }
        });
        const tend = window.MascotGL.tend, observe = IntersectionObserver.prototype.observe;
        window.MascotGL.tend = (el) => { const r = tend(el); if (made.has(el)) trip('tend'); return r; };
        const boxOf = (id, state) => ({ id, name: id, type: 'worker', role: 'fix', state, lane: 'North' });
        const real = console.error; console.error = () => { logs++; };
        const bad = skin.createSlime(M, boxOf('bad', 'running')), good = skin.createSlime(M, boxOf('good', 'running'));
        // (the watch of the picture, part of its build; a worker's spinner is watched apart from it)
        IntersectionObserver.prototype.observe = function (el) { if (el === bad.root.querySelector('.sl-pic')) trip('watch'); return observe.call(this, el); };
        const host = document.body.appendChild(document.createElement('div')); host.append(bad.root, good.root);
        const field = skin.createSlimeField(() => ({ x: 0, y: 0, w: 100, h: 100 }));
        const wait = () => new Promise((done) => setTimeout(done, 300));
        const change = async (box) => { bad.paint(box); field.look(); await wait(); };
        const before = window.MascotGL.state().slimes;
        field.place([[bad, { x: 0, y: 0, w: 10, h: 10 }], [good, { x: 20, y: 0, w: 10, h: 10 }]]);
        await wait();
        const out = { first: tries, other: good.built(), left: bad.root.querySelectorAll('.mascot').length, held: window.MascotGL.state().slimes - before - 1 };
        await change(boxOf('bad', 'running')); out.same = tries;
        await change(boxOf('bad', 'waiting')); out.changed = tries;
        fails = false; await change(boxOf('bad', 'idle')); out.mended = bad.built(); out.logs = logs;
        console.error = real; window.MascotGL.tend = tend; IntersectionObserver.prototype.observe = observe;
        bad.destroy(); good.destroy(); host.remove();
        return out;
      })()`);
    h.check(
      'broken: a build that throws at ' +
        stage +
        ' leaves nothing, is tried again only when its box changes, logs once and holds up no other',
      got.first === 1 && got.other && !got.left && !got.held && got.same === 1 && got.changed === 2 && got.mended && got.logs === 1,
      JSON.stringify(got),
    );
  }
}

// How steep a picture's edges are at the given places (shares of its width and height): the sum of
// the largest step between neighbouring pixels within 2 px of each.
const steepness = (E, png, places) =>
  E(`(async () => {
    const img = new Image(); img.src = 'data:image/png;base64,${png}'; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data, light = (i, j) => { const at = (j * c.width + i) * 4; return 0.2126 * d[at] + 0.7152 * d[at + 1] + 0.0722 * d[at + 2]; };
    let sum = 0;
    for (const [u, v] of ${JSON.stringify(places)}) {
      const px = Math.floor(u * c.width), py = Math.floor(v * c.height);
      let most = 0;
      for (let j = py - 2; j <= py + 2; j++) for (let i = px - 2; i <= px + 2; i++) if (i >= 0 && j >= 0 && i + 1 < c.width && j + 1 < c.height) most = Math.max(most, Math.abs(light(i + 1, j) - light(i, j)), Math.abs(light(i, j + 1) - light(i, j)));
      sum += most;
    }
    return sum;
  })()`);

// One still slime on the canvas and as its drawing, and the places of its edges.
async function picturesOf(c, one) {
  const { E, box, crop } = c;
  // Held at the same moment on the canvas and in the drawing; there a slime is stretched a little by its
  // breathing, so its edges fall between pixels.
  await E(`window.MascotGL.tune({ time: 0 })`);
  await sleep(400);
  const canvas = await crop(one.id);
  await E(`(() => { window.MascotGL.tune({ on: false }); window.__held = ${box(one.id)}.getAnimations({ subtree: true }); for (const a of window.__held) { a.pause(); a.currentTime = 0; }
        // Written out as plain styles: a paused movement is still a layer of its own, which the browser stretches as
        // a picture, and the drawing is to be judged as drawn.
        const pose = [...new Set(window.__held.map((a) => a.effect.target))].map((e) => [e, ['transform', 'translate', 'rotate', 'scale', 'opacity'].map((k) => [k, getComputedStyle(e)[k]])]);
        window.__posed = pose.map(([e]) => [e, e.getAttribute('style')]);
        for (const [e, styles] of pose) { e.style.setProperty('animation', 'none', 'important'); for (const [k, v] of styles) e.style[k] = v; }
      })()`);
  await sleep(400);
  const drawing = await crop(one.id);
  // Along the face, whose small shapes move with the breathing and show a soft picture first, and along the
  // body's outline: each is judged by itself.
  const places = await E(`(() => {
        const m = ${box(one.id)}, r = m.getBoundingClientRect();
        const along = (pick) => {
          const out = [];
          for (const n of m.querySelectorAll(pick)) {
            if (!(n instanceof SVGGeometryElement) || !n.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
            const length = n.getTotalLength(), to = n.getScreenCTM(), count = Math.max(8, Math.round(length * Math.hypot(to.a, to.b)));
            for (let i = 0; i < count; i++) { const at = n.getPointAtLength(length * i / count), p = new DOMPoint(at.x, at.y).matrixTransform(to); out.push([(p.x - r.left) / r.width, (p.y - r.top) / r.height]); }
          }
          return out;
        };
        return { face: along('[class*="m-face"] *'), outline: along('.m-jelly > .m-outline') };
      })()`);
  await E(
    `(() => { for (const [e, style] of window.__posed) style === null ? e.removeAttribute('style') : e.setAttribute('style', style); window.MascotGL.tune({ on: true, time: null }); })()`,
  );
  return { canvas, drawing, places };
}

// Adds to the sums how steep the edges of one slime are on the canvas and on its drawing.
async function addEdges(E, sums, one, { canvas, drawing, places }) {
  for (const [part, at] of Object.entries(places)) {
    const canvasHas = await steepness(E, canvas, at),
      drawingHas = await steepness(E, drawing, at);
    console.log(
      '  edges of the ' +
        part +
        ' of ' +
        one.design +
        ' on the canvas: ' +
        ((100 * canvasHas) / drawingHas).toFixed(1) +
        ' % as steep as on the drawing, at ' +
        at.length +
        ' places',
    );
    const sum = (sums[part] = sums[part] || { canvas: 0, drawing: 0, places: 0, least: 1, of: '' });
    sum.canvas += canvasHas;
    sum.drawing += drawingHas;
    sum.places += at.length;
    if (canvasHas / drawingHas < sum.least) {
      sum.least = canvasHas / drawingHas;
      sum.of = one.design;
    }
  }
}

async function sharp(c) {
  const { h, E, open, settled, inView } = c;
  await h.page('Emulation.setDeviceMetricsOverride', { width: 1512, height: 982, deviceScaleFactor: 2, mobile: false });
  await open();
  await E(`document.querySelector('.ag-zoomword').click()`);
  await sleep(500);
  await settled();
  // How steep an edge can be also depends on where it falls between two pixels, which every change of the
  // layout moves: the largest eight are judged together.
  const all = (await inView())
    .filter((x) => !x.paused && x.state === 'gl')
    .sort((a, b) => b.wants - a.wants)
    .slice(0, 8);
  if (!all.length) {
    h.check('canvas: a painted slime is in view to judge its edges by', false, 'none at 100 %');
    await h.viewport(1512, 982);
    return;
  }
  const sums = {};
  for (const one of all) {
    await addEdges(E, sums, one, await picturesOf(c, one));
    await sleep(300);
    await settled();
  }
  for (const [part, sum] of Object.entries(sums)) {
    const share = sum.canvas / sum.drawing;
    h.check(
      "canvas: the edges of the still slimes' " + part + ' are at least 85 % as steep as on their drawings, and none under 78 %',
      sum.places > 100 && share >= 0.85 && sum.least >= 0.78,
      (100 * share).toFixed(1) +
        ' % at ' +
        sum.places +
        ' places of ' +
        all.length +
        ' slimes, the least ' +
        (100 * sum.least).toFixed(1) +
        ' % (' +
        sum.of +
        ')',
    );
  }
  await h.viewport(1512, 982);
}

// The slimes that were painted anew both ways: one of each design.
async function checkRepainted(c, name, was) {
  const { h, E, inView, moves, settled, joy } = c;
  const now = await inView();
  const picked = [...new Map(now.filter((x) => was.some((w) => w.id === x.id)).map((x) => [x.design, x])).values()].slice(0, 4);
  const frozen = [];
  for (const x of picked) if (!(await moves(x.id))) frozen.push(x.id + ' ' + x.design);
  h.check(
    'canvas: ' + name + ', slimes of at least three designs still move as painted',
    picked.length >= 3 && !frozen.length,
    picked.length + ' designs, still: ' + JSON.stringify(frozen),
  );
  // A click is judged on the drawing: it must take over at the very moments the canvas paints.
  const off = await E(`(() => {
      const ids = ${JSON.stringify(picked.map((x) => x.id))}, of = (id) => document.querySelector('.ag-box[data-id="' + id + '"] .mascot');
      const painted = ids.map((id) => window.MascotGL.of(of(id)).clocks || []);
      window.MascotGL.tune({ on: false });
      const out = [];
      ids.forEach((id, i) => {
        const running = of(id).getAnimations({ subtree: true }).filter((a) => a.animationName && a.playState === 'running' && a.effect.getComputedTiming().iterations === Infinity);
        const apart = running.filter((a) => !painted[i].some(([name, paused, start]) => name === a.animationName && !paused && Math.abs(start - a.startTime) < 2));
        if (!running.length || apart.length) out.push(id + ': ' + apart.length + ' of ' + running.length);
      });
      window.MascotGL.tune({ on: true });
      return out;
    })()`);
  h.check('canvas: ' + name + ', the drawing takes over where the canvas had it', picked.length > 0 && !off.length, JSON.stringify(off));
  await settled();
  h.check('canvas: ' + name + ', a click on a painted slime counts for it', !!picked[0] && (await joy(picked[0].id)));
  await settled();
}

// The empty state of a page, taken off the document for longer than the canvas keeps a slime and shown again:
// it is painted again, not drawn as it was.
async function emptyBack(c) {
  const { h, E, open } = c;
  await open();
  await E(`(async () => {
    const { sadSlime } = await import('/app/shell.js');
    const holder = document.createElement('div');
    holder.id = 'eb-holder';
    holder.style.cssText = 'position:fixed;left:24px;bottom:24px;width:140px;height:140px;z-index:50';
    window.__ebMark = sadSlime({ seed: 'back', painted: true });
    holder.append(window.__ebMark);
    document.body.append(holder);
    window.__ebHolder = holder;
  })()`);
  const state = `(() => { const o = window.MascotGL.of(window.__ebMark); return { state: o ? o.state : 'none', gl: window.__ebMark.classList.contains('m-gl'), connected: window.__ebMark.isConnected }; })()`;
  const painted = await h.until(`(() => { const o = window.MascotGL.of(window.__ebMark); return !!o && o.state === 'gl'; })()`, 8000);
  h.check('canvas: an empty state of a page is painted on the canvas', !!painted, JSON.stringify(await E(state)));
  await E(`window.__ebHolder.remove()`);
  // The canvas looks after slimes that left the page every 2 s and lets go at the second look.
  await sleep(7000);
  const away = await E(state);
  await E(`document.body.append(window.__ebHolder)`);
  const back = await h.until(`(() => { const o = window.MascotGL.of(window.__ebMark); return !!o && o.state === 'gl'; })()`, 3000);
  const now = await E(state);
  h.check(
    'canvas: an empty state kept off the page for more than 4 s comes back painted on the canvas, not as the drawing',
    !!back && now.gl && now.connected,
    JSON.stringify({ away, now }),
  );
  await E(`window.__ebHolder.remove()`);
}

// How far a pose may be from the free-running one: the pose of the breath and of the tear sampled every 1/60 s
// over the whole cycle, and its largest step across 100 and across 400 ms.
const posesOf = (E) =>
  E(`(async () => {
    const { resting } = await import('/app/sad-rest.js');
    resting(false);
    await new Promise((done) => setTimeout(done, 300));
    const out = [];
    for (const m of document.querySelectorAll('#sr-holder .empty-slime.mascot')) {
      const held = m.getAnimations({ subtree: true }).filter((a) => a instanceof CSSAnimation);
      for (const a of held) a.pause();
      const body = m.querySelector('.m-jelly > path'), tear = m.querySelector('.m-tear');
      const ys = { body: [], tear: [], seen: [] };
      for (let t = 0; t < 8200; t += 1000 / 60) {
        for (const a of held) a.currentTime = t;
        ys.body.push(body.getBoundingClientRect().top * devicePixelRatio);
        ys.tear.push(tear.getBoundingClientRect().top * devicePixelRatio);
        ys.seen.push(+getComputedStyle(tear).opacity > 0.05);
      }
      // (the tear going back to its start is out of sight, at opacity 0: not a step)
      const step = (v, n, both) => Math.max(...v.map((y, i) => (i >= n && (!both || (ys.seen[i] && ys.seen[i - n])) ? Math.abs(y - v[i - n]) : 0)));
      out.push({ size: Math.round(m.getBoundingClientRect().width), body100: step(ys.body, 6), body400: step(ys.body, 24), tear100: step(ys.tear, 6, true) });
      for (const a of held) a.play();
    }
    resting(true);
    return out;
  })()`);

// Reads the breathing and tear animations of the small sad slimes inside `selector`.
const readSad = (selector) =>
  `(() => ({ at: performance.now(), slimes: [...document.querySelectorAll('${selector} .empty-slime.mascot')].map((m) => m.getAnimations({ subtree: true }).filter((a) => a instanceof CSSAnimation).filter((a) => /^m-(breathe|tear)/.test(a.animationName)).map((a) => ({ name: a.animationName, state: a.playState, t: Number(a.currentTime) }))) }))()`;

// Two readings apart, checking every expected animation stays paused and advances with the clock.
async function checkSadPaced(E, selector, expectCount, expectName) {
  await sleep(500);
  const first = await E(readSad(selector));
  // Longer than the tear's invisible gap (31 % of 3.4 s = 1.05 s) so every animation advances.
  await sleep(1200);
  const second = await E(readSad(selector));
  const a = first.slimes.flat(),
    b = second.slimes.flat();
  const ok =
    a.length === expectCount &&
    b.length === expectCount &&
    a.every((x) => x.state === 'paused') &&
    b.every((x, i) => x.state === 'paused' && x.t > a[i].t) &&
    (!expectName || b.some((x) => x.name === expectName));
  return { ok, first: first.slimes, second: second.slimes };
}

// Hidden-to-shown, hide-then-reshow (section switch), and battery-saver animation swap all stay held.
async function sadRestTransitions(c) {
  const { h, E } = c;
  await E(`(async () => {
    const { sadNote } = await import('/app/shell.js');
    const holder = document.createElement('div');
    holder.id = 'sr-hidden';
    holder.hidden = true;
    holder.style.cssText = 'position:fixed;left:24px;bottom:180px;width:360px;z-index:50';
    holder.append(sadNote(Object.assign(document.createElement('p'), { textContent: 'Started hidden' }), 24));
    document.body.append(holder);
  })()`);
  await sleep(400);
  await E(`document.getElementById('sr-hidden').hidden = false`);
  const shown = await checkSadPaced(E, '#sr-hidden', 2, 'm-tear');
  h.check('sad rest: a slime added while hidden is held and paced once shown', shown.ok, JSON.stringify(shown));
  await E(`document.getElementById('sr-hidden').remove()`);

  await E(`document.getElementById('sr-holder').hidden = true`);
  await sleep(400);
  await E(`document.getElementById('sr-holder').hidden = false`);
  const reshow = await checkSadPaced(E, '#sr-holder', 8, 'm-tear');
  h.check('sad rest: slimes hidden and shown again are re-held and paced', reshow.ok, JSON.stringify(reshow));

  const wasPower = await E(`document.documentElement.getAttribute('data-power')`);
  await E(`document.documentElement.setAttribute('data-power', 'saver')`);
  const saver = await checkSadPaced(E, '#sr-holder', 8, 'm-tear-stepped');
  h.check('sad rest: switching battery saver on holds and paces the stepped tear', saver.ok, JSON.stringify(saver));
  await E(
    wasPower
      ? `document.documentElement.setAttribute('data-power', ${JSON.stringify(wasPower)})`
      : `document.documentElement.removeAttribute('data-power')`,
  );
  const full = await checkSadPaced(E, '#sr-holder', 8, 'm-tear');
  h.check('sad rest: switching battery saver off holds and paces the tear again', full.ok, JSON.stringify(full));
}

// The small sad slimes of lines of text rest: the animations of their drawings are not left to run on every
// frame of the screen but are held and set to their time in the canvas's frames, as seldom as half a device
// pixel allows; a slime under the pointer runs free, and is held again once it is left.
async function sadRest(c) {
  const { h, E, open } = c;
  await open();
  await E(`(async () => {
    const { sadNote } = await import('/app/shell.js');
    const holder = document.createElement('div');
    holder.id = 'sr-holder';
    holder.style.cssText = 'position:fixed;left:24px;bottom:24px;width:360px;z-index:50;display:flex;flex-direction:column;gap:12px';
    for (let i = 0; i < 4; i++) holder.append(sadNote(Object.assign(document.createElement('p'), { textContent: 'Nothing is listed here ' + i }), i < 2 ? 24 : 28));
    document.body.append(holder);
  })()`);
  const read = readSad('#sr-holder');
  await sleep(1500);
  const a = await E(read);
  await sleep(1500);
  const b = await E(read);
  const real = b.at - a.at;
  const flat = (x) => x.slimes.flat();
  const lag = flat(b).map((x, i) => Math.abs(x.t - flat(a)[i].t - real));
  h.check(
    'sad rest: the four small sad slimes of lines of text hold their animations, none runs on every frame of the screen',
    a.slimes.length === 4 && flat(b).length === 8 && flat(b).every((x) => x.state === 'paused'),
    JSON.stringify(b.slimes),
  );
  h.check(
    'sad rest: and each is still set to the clock, to within 500 ms over 1.5 s',
    flat(b).length === 8 && Math.max(...lag) <= 500 && flat(b).every((x, i) => x.t > flat(a)[i].t),
    JSON.stringify({ real, lag }),
  );
  const far = await posesOf(E);
  h.check(
    'sad rest: the longest a pose of a small slime is left (400 ms the breath, 100 ms the tear) moves it half a device pixel at the most (24 and 28 px)',
    far.length === 4 && far.every((x) => x.body400 <= 0.5 && x.tear100 <= 0.5),
    JSON.stringify(far),
  );
  const at = await E(
    `(() => { const r = document.querySelector('#sr-holder .empty-slime.mascot').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.6]; })()`,
  );
  await h.move(at[0], at[1]);
  await sleep(600);
  const over = await E(read);
  h.check(
    'sad rest: a slime under the pointer runs on its own animations',
    over.slimes[0].length > 0 && over.slimes[0].every((x) => x.state === 'running'),
    JSON.stringify(over.slimes[0]),
  );
  await h.move(2, 2, 1);
  await sleep(1500);
  const after = await E(read);
  h.check(
    'sad rest: and is held again when the pointer has left it',
    after.slimes[0].length > 0 && after.slimes[0].every((x) => x.state === 'paused'),
    JSON.stringify(after.slimes[0]),
  );
  await sadRestTransitions(c);
  await E(`document.getElementById('sr-holder').remove()`);
}

async function zoomAndBack(c) {
  const { h, E, open, settled, inView, box, moves } = c;
  await h.viewport(1512, 982);
  await open();
  await E(`document.querySelector('.ag-zoomword').click()`);
  await sleep(500);
  h.check('canvas: the diagram settles at 100 %', await settled());
  const before = await inView();
  const still = before.find((x) => x.paused);
  // Turned about the point that keeps the most designs in view at 220 %. The point is on the canvas: a
  // wheel over the bar or over the canvas's buttons does not reach the diagram.
  const at = await E(`(() => {
    const v = document.querySelector('.ag-cv').getBoundingClientRect();
    const all = [...document.querySelectorAll('.ag-box .mascot:not(.m-paused)')].map((m) => { const r = m.getBoundingClientRect(); return { d: m.dataset.item, x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.width / 2 }; });
    const fits = (p, a) => { const x = p.x + (a.x - p.x) * 2.2, y = p.y + (a.y - p.y) * 2.2, k = a.h * 2.2; return x - k > v.left && x + k < v.right && y - k > v.top && y + k < v.bottom; };
    let best = null;
    for (const p of all.filter((p) => { const on = document.elementFromPoint(p.x, p.y); return !!on?.closest('.ag-cv') && !on.closest('.ag-controls'); })) { const n =new Set(all.filter((a) => fits(p, a)).map((a) => a.d)).size; if (!best || n > best.n) best = { x: p.x, y: p.y, n }; }
    return best;
  })()`);
  for (let i = 0; i < 4 && (await E(`document.querySelector('.ag-zoomword').textContent`)) !== '220%'; i++) {
    await h.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: -900, modifiers: 4 });
    await sleep(400);
  }
  h.check(
    'canvas: the diagram settles at 220 %',
    (await E(`document.querySelector('.ag-zoomword').textContent`)) === '220%' && (await settled()),
  );
  const near = (await inView()).filter((x) => !x.paused && before.some((b) => b.id === x.id && Math.abs(x.res / b.res - 1) > 0.5));
  await E(`document.querySelector('.ag-zoomword').click()`);
  await sleep(500);
  h.check('canvas: and settles again back at 100 %', await settled());

  await checkRepainted(c, 'after a zoom to 220 % and back', near);
  const stillState = still && (await E(`window.MascotGL.of(${box(still.id)}).state`));
  const stillMoves = still && (await moves(still.id));
  h.check(
    'canvas: after the zoom a paused slime is still the drawing and stands',
    !!still && stillState === 'svg' && !stillMoves,
    JSON.stringify({ ...still, now: stillState, moves: stillMoves }),
  );
}

async function anotherRatio(c) {
  const { h, E, open, settled, inView, crop, differs } = c;
  await open();
  await E(`document.querySelector('.ag-zoomword').click()`);
  await sleep(500);
  await settled();
  const flat = await inView();
  const paused = flat.find((x) => x.paused);
  const pausedBefore = paused && (await crop(paused.id));
  await h.page('Emulation.setDeviceMetricsOverride', { width: 1512, height: 982, deviceScaleFactor: 3, mobile: false });
  await sleep(500);
  h.check('canvas: the diagram settles at another pixel ratio', await settled());
  const dense = (await inView()).filter((x) => !x.paused && flat.some((b) => b.id === x.id && x.res / b.res > 1.3));
  await h.viewport(1512, 982);
  await sleep(500);
  await settled();
  h.check(
    'canvas: after the pixel ratio a paused slime looks as it did',
    !!paused && !(await differs(await crop(paused.id), pausedBefore)),
  );
  await checkRepainted(c, 'after another pixel ratio and back', dense);
}

async function slightZoom(c) {
  const { h, settled, inView, centre } = c;
  // A zoom of a percent or so.
  const [mx, my] = await centre();
  await h.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x: mx, y: my, deltaX: 0, deltaY: -8, modifiers: 4 });
  await sleep(500);
  await settled();
  const off = (await inView())
    .filter((x) => !x.paused && !(Math.abs(x.res / x.wants - 1) <= 0.001))
    .map((x) => x.id + ' ' + (x.res / x.wants).toFixed(4));
  h.check('canvas: after a slight zoom every painted slime has a texture of its exact size', !off.length, JSON.stringify(off));
}

async function nearView(c) {
  const { h, E, open, centre } = c;
  // A small window, so that some of the demo's boxes are more than a view away.
  await h.viewport(700, 500);
  await open();
  const [cx, cy] = await centre();
  for (let i = 0; i < 4; i++)
    await h.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: -900, modifiers: 4 });
  await h.until(
    `(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(); return [...document.querySelectorAll('.ag-box')].every((b) => { const r = b.getBoundingClientRect(); return r.right <= v.left || r.left >= v.right || r.bottom <= v.top || r.top >= v.bottom || !!b.querySelector('.mascot'); }); })()`,
    8000,
  );
  const built = await E(`(() => {
    const v = document.querySelector('.ag-cv').getBoundingClientRect();
    const out = { inView: 0, bare: [], far: 0, spare: [] };
    for (const b of document.querySelectorAll('.ag-box')) {
      const r = b.getBoundingClientRect(), has = !!b.querySelector('.mascot');
      if (r.right > v.left && r.left < v.right && r.bottom > v.top && r.top < v.bottom) { out.inView++; if (!has) out.bare.push(b.dataset.id); }
      else if (r.right < v.left - v.width || r.left > v.right + v.width || r.bottom < v.top - v.height || r.top > v.bottom + v.height) { out.far++; if (has) out.spare.push(b.dataset.id); }
    }
    return out;
  })()`);
  h.check(
    'canvas: every box in view has its slime, and none is built for a box far out of view',
    built.inView > 0 && built.far > 0 && !built.bare.length && !built.spare.length,
    JSON.stringify(built),
  );
  await h.viewport(1512, 982);
}

async function lostContext(c) {
  const { h, E, open, settled, inView, moves, box, crop, joy } = c;
  await open();
  await settled();
  const one = (await inView()).find((x) => !x.paused);
  h.check('canvas: a slime is in view to lose the context under', !!one);
  if (one) {
    await E(
      `(() => { window.__lose = document.querySelector('.ag-cv > .m-gl-canvas').getContext('webgl2').getExtension('WEBGL_lose_context'); window.__lose.loseContext(); })()`,
    );
    await sleep(700);
    h.check(
      'canvas: with the context lost the drawings show and move',
      (await E(`window.MascotGL.of(${box(one.id)}).state`)) === 'svg' && (await moves(one.id)),
    );
    await E(`window.__lose.restoreContext()`);
    await sleep(500);
    const back = await settled();
    const shown = await crop(one.id);
    await E(`document.querySelector('.ag-cv > .m-gl-canvas').style.visibility = 'hidden'`);
    const hidden = await crop(one.id);
    await E(`document.querySelector('.ag-cv > .m-gl-canvas').style.visibility = ''`);
    h.check(
      'canvas: with the context restored the canvas paints the slimes again, and they move',
      back && (await E(`window.MascotGL.of(${box(one.id)}).state`)) === 'gl' && shown !== hidden && (await moves(one.id)),
    );
    h.check('canvas: and a click on a restored slime counts for it', await joy(one.id));
  }
}

// A clip over what stands still.
// Invented parts put on a slime: a magenta bar that a paused movement holds halfway along its way,
// partly under a clip, and a cyan one that runs across below it, wholly under the clip.
const CLIP_STYLE =
  '.mascot .ck-still { animation: ck-still 4s linear -2s infinite paused; } .mascot .ck-side { animation: ck-side 4s linear -2s infinite paused; } .mascot .ck-run { animation: ck-run 2s linear infinite; } @keyframes ck-still { from { transform: translateY(0px); } to { transform: translateY(40px); } } @keyframes ck-side { from { transform: translateX(0px); } to { transform: translateX(20px); } } @keyframes ck-run { from { transform: translateX(0px); } to { transform: translateX(40px); } }';
const CLIPS =
  '<clipPath id="ck-half"><rect x="30" y="30" width="60" height="40"/></clipPath><clipPath id="ck-all"><rect width="120" height="120"/></clipPath>';
const HELD = '<rect class="ck-still" width="120" height="30" fill="#f0f"/>';
// Held on a way sideways: its number of pixels is the same all along, only its place tells the moment.
const HELD_SIDE = '<rect class="ck-side" x="35" y="20" width="20" height="30" fill="#f0f"/>';
const RUNS = '<rect class="ck-run" x="30" y="55" width="20" height="10" fill="#0ff"/>';
// A second clip inside the first: the canvas cannot cut with both and paints the whole as pictures.
const NESTED = ' clip-path="url(#ck-all)"';

// Puts the parts on a painted slime under a clip, in a group that may have its own; null when no slime is there.
async function underClip(c, inner, parts) {
  const { h, E, open, settled, inView, box } = c;
  await open();
  await settled();
  await E(
    `(() => { const s = new CSSStyleSheet(); s.replaceSync('${CLIP_STYLE}'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; })()`,
  );
  const one = (await inView()).find((x) => !x.paused && x.state === 'gl');
  if (!one) {
    h.check('still clip: a painted slime is in view to put the part on', false);
    return null;
  }
  await E(`(() => {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.innerHTML = '${CLIPS}<g clip-path="url(#ck-half)"><g${inner}>${parts}</g></g>';
    ${box(one.id)}.querySelector(':scope > svg.m-svg').append(g);
  })()`);
  const painted = (await settled()) && (await E(`window.MascotGL.of(${box(one.id)}).state`)) === 'gl';
  return { id: one.id, painted };
}

// The pixels of each bar in a picture of the slime: how many, and their left, top, right and bottom.
async function barsOf(c, id) {
  const { E, crop } = c;
  return E(`(async () => {
    const img = new Image(); img.src = 'data:image/png;base64,${await crop(id)}'; await img.decode();
    const x = new OffscreenCanvas(img.width, img.height).getContext('2d'); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, img.width, img.height).data;
    const held = { n: 0, at: [img.width, img.height, -1, -1] }, runs = { n: 0, at: [img.width, img.height, -1, -1] };
    for (let i = 0; i < d.length; i += 4) {
      const [r, g, b] = d.subarray(i, i + 3), u = (i / 4) % img.width, v = Math.floor(i / 4 / img.width);
      const bar = r > 200 && g < 60 && b > 200 ? held : r < 60 && g > 200 && b > 200 ? runs : null;
      if (!bar) continue;
      bar.n++;
      bar.at = [Math.min(bar.at[0], u), Math.min(bar.at[1], v), Math.max(bar.at[2], u), Math.max(bar.at[3], v)];
    }
    return { held, runs };
  })()`);
}

// Whether a bar stands at the same place in two pictures: the canvas may be a pixel off the drawing.
const samePlace = (a, b) => a.n > 0 && a.at.every((v, i) => Math.abs(v - b.at[i]) <= 2);
// And with about as many pixels there as the drawing has.
const sameBar = (a, drawing) => drawing.n > 100 && Math.abs(a.n - drawing.n) <= 0.2 * drawing.n && samePlace(a, drawing);

async function barsAsDrawn(c, id) {
  const { E } = c;
  await E(`window.MascotGL.tune({ on: false })`);
  await sleep(500);
  const bars = await barsOf(c, id);
  await E(`window.MascotGL.tune({ on: true })`);
  return bars;
}

// The strips of pictures one of the added movements leads, each with its number of pictures.
const stripsOf = (c, id, name) => c.E(`window.MascotGL.of(${c.box(id)}).strips.filter((s) => s[0] === '${name}')`);

// Only the held bar: the canvas cuts it with the clip itself, or (a clip inside a clip) pictures it once.
async function heldAlone(c, how, inner) {
  const { h } = c;
  const put = await underClip(c, inner, HELD);
  if (!put) return false;
  const canvas = (await barsOf(c, put.id)).held;
  const strips = await stripsOf(c, put.id, 'ck-still');
  const drawing = (await barsAsDrawn(c, put.id)).held;
  // Cut and held, the bar shows a third of what it would uncut, and nothing where its movement starts.
  h.check(
    'still clip: with ' + how + ' a part that stands still is cut on the canvas as in the drawing',
    put.painted && sameBar(canvas, drawing),
    JSON.stringify({ canvas, drawing, painted: put.painted }),
  );
  if (inner)
    h.check(
      'still clip: a clip inside a clip with all under it held still is painted as a strip of one picture',
      strips.length === 1 && strips[0][1] === 1,
      JSON.stringify(strips),
    );
  else
    h.check(
      'still clip: with one clip the canvas cuts with the clip itself, with no strip of pictures',
      put.painted && strips.length === 0,
      JSON.stringify(strips),
    );
  return true;
}

// The held bar and the running one under the same two clips: the pictures of the running one's
// movement leave the held one where it is.
async function heldBesideRunning(c) {
  const { h } = c;
  const put = await underClip(c, NESTED, HELD_SIDE + RUNS);
  if (!put) return;
  const seen = [];
  for (let i = 0; i < 4; i++) {
    seen.push(await barsOf(c, put.id));
    await sleep(350);
  }
  const strips = await stripsOf(c, put.id, 'ck-run');
  const drawing = (await barsAsDrawn(c, put.id)).held;
  h.check(
    'still clip: beside a running part under a clip inside a clip, a held one stays where the drawing has it',
    put.painted && seen.every((s) => sameBar(s.held, drawing)),
    JSON.stringify({ canvas: seen.map((s) => s.held), drawing, painted: put.painted }),
  );
  h.check(
    'still clip: and the running one moves, in the strip of pictures it leads',
    strips.length === 1 && strips[0][1] > 1 && seen.every((s) => s.runs.n > 0) && seen.some((s) => !samePlace(s.runs, seen[0].runs)),
    JSON.stringify({ canvas: seen.map((s) => s.runs), strips }),
  );
}

// A clip holds on the canvas also over what stands still.
async function stoppedClips(c) {
  // With no painted slime in view the first says so, and the others have nothing to add.
  if (!(await heldAlone(c, 'one clip', ''))) return;
  if (!(await heldAlone(c, 'a clip inside a clip', NESTED))) return;
  await heldBesideRunning(c);
}

async function changeOfTheme(c) {
  const { h, E, open, settled, ahead, otherTheme, choose } = c;
  // The drawings the canvas covers are most of the page: they are not styled with it in the frame
  // that changes its colours, and each comes back as its slime is handed back.
  await open();
  await settled();
  await ahead();
  const to = await otherTheme();
  const swapped = await E(`new Promise((done) => {
    const look = new MutationObserver(() => {
      look.disconnect();
      const on = [...document.querySelectorAll('.mascot.m-gl')];
      done({ on: on.length, styled: on.filter((m) => getComputedStyle(m.querySelector(':scope > svg')).display !== 'none').length });
    });
    look.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    ${choose(to)};
  })`);
  h.check(
    "canvas: a change of theme leaves the covered drawings out of the page's styling",
    swapped.on > 5 && !swapped.styled,
    JSON.stringify(swapped),
  );
  const again = await settled();
  const kept = await E(
    `({ resting: document.querySelectorAll('.m-gl-rest').length, hidden: [...document.querySelectorAll('.ag-box .mascot:not(.m-gl) > svg')].filter((s) => getComputedStyle(s).display === 'none').length })`,
  );
  h.check(
    'canvas: after a change of theme every slime is painted again and none is left without its drawing',
    again && !kept.resting && !kept.hidden,
    JSON.stringify(kept),
  );
  await E(`localStorage.removeItem('agent-monitor.theme')`);
}

async function reduceMotion(c) {
  const { h, E, open } = c;
  // Reduce Motion: on from the start, then off, on, off.
  const reduce = (on) =>
    h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: on ? 'reduce' : 'no-preference' }] });
  const painted = () => E(`window.MascotGL.state().painted`);
  await reduce(true);
  await open();
  await sleep(800);
  h.check('canvas: under Reduce Motion nothing is painted', (await painted()) === 0);
  await reduce(false);
  h.check(
    'canvas: slimes made under Reduce Motion are painted once it is off',
    await h.until(`window.MascotGL.state().painted > 5`, 8000),
    String(await painted()),
  );
  await reduce(true);
  h.check(
    'canvas: Reduce Motion on again takes the canvas away',
    await h.until(`window.MascotGL.state().painted === 0 && !document.querySelector('.ag-cv > .m-gl-canvas')`, 3000),
  );
  await reduce(false);
  h.check('canvas: and off again brings it back', await h.until(`window.MascotGL.state().painted > 5`, 8000), String(await painted()));
}

async function noWebgl(c) {
  const { h, E, open, inView, moves, joy } = c;
  const { identifier } = await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => { const real = HTMLCanvasElement.prototype.getContext; window.__asked = 0; HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { if (kind !== 'webgl2') return real.call(this, kind, ...rest); window.__asked++; return null; }; })()`,
  });
  await open();
  await sleep(1500);
  const none = await E(
    `(() => ({ asked: window.__asked, supported: window.MascotGL.state().supported, slimes: window.MascotGL.state().slimes }))()`,
  );
  h.check(
    'canvas: without WebGL2 it is asked for once and given up',
    none.asked === 1 && !none.supported && none.slimes === 0,
    JSON.stringify(none),
  );
  const plain = (await inView()).find((x) => !x.paused);
  h.check('canvas: without WebGL2 the slimes are drawings that move', !!plain && (await moves(plain.id)));
  h.check('canvas: and can be clicked', !!plain && (await joy(plain.id)));
  await heldBehind(h);
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier });
}

// What --only names runs alone; press-kinds and press-not are the two halves
// of press, to run side by side.
const PARTS = {
  back: wayBack,
  followers,
  'still-clip': stoppedClips,
  press: async (c) => {
    await presses(c);
    await unanswered(c);
  },
  'press-kinds': presses,
  'press-not': unanswered,
  'press-left': pressLeftOut,
  swap,
  many,
  'no-gl': noWebgl,
  'empty-back': emptyBack,
  'sad-rest': sadRest,
  away: async (c) => {
    await away(c);
    await reach(c);
    await resting(c);
  },
};

/**
 * Checks the canvas the Slimes are painted on: the part --only names, or all of its steps in order.
 * @param {import('./harness.mjs').Harness} h
 * @param {any} srv the check's server
 */
export async function canvasChecks(h, srv) {
  const c = canvasContext(h, srv);
  if (Object.hasOwn(PARTS, h.opts.only)) return PARTS[h.opts.only](c);
  const late = ['focus', 'broken', 'sharp'].includes(h.opts.only);
  if (!late) {
    await reach(c);
    await resting(c);
    await away(c);
  }
  if (h.opts.only === 'focus') return focusFar(c);
  if (!late) await focusFar(c);
  if (h.opts.only === 'broken') return brokenBuild(c);
  if (h.opts.only !== 'sharp') await brokenBuild(c);
  await sharp(c);
  // The sharpness alone: --only sharp.
  if (h.opts.only === 'sharp') return;
  // The zoom and the pixel ratio, in the order of the whole run: --only zoom.
  if (h.opts.only === 'zoom') {
    await zoomAndBack(c);
    return anotherRatio(c);
  }

  await zoomAndBack(c);
  await anotherRatio(c);
  await slightZoom(c);
  await nearView(c);
  await lostContext(c);
  await stoppedClips(c);
  await changeOfTheme(c);
  await swap(c);
  await presses(c);
  await unanswered(c);
  await pressLeftOut(c);
  await wayBack(c);
  await awayAndBack(c);
  await reduceMotion(c);
  await noWebgl(c);
  await many(c);
  await followers(c);
  await emptyBack(c);
  await sadRest(c);
}
