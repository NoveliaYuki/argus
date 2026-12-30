// The slimes' canvas (web/slimes/engine/gl-draw.js and what it loads after) on a context that only
// keeps count: what it asks of the graphics processor, not what is painted
// (the browser checks judge that). Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// A WebGL2 context without pictures. `calls` holds each call by name.
function fakeGL() {
  const calls = {};
  const note = (name, args) => {
    (calls[name] ||= []).push(args);
  };
  return new Proxy(
    { calls },
    {
      get(own, key) {
        const name = String(key);
        if (name in own) return own[name];
        if (/^[A-Z0-9_]+$/.test(name)) return name;
        return (...args) => {
          note(name, args);
          if (/^create/.test(name)) return { made: name };
          if (name === 'getUniformLocation') return args[1];
          if (name === 'isContextLost') return false;
          return name === 'getProgramParameter' ? true : null;
        };
      },
    },
  );
}

function engine() {
  const window = { document: {}, devicePixelRatio: 2 };
  for (const file of ['gl-sample.js', 'gl-shaders.js', 'gl-compose.js', 'gl-draw.js']) {
    // Named by its address, so that coverage is counted for the file.
    const url = new URL('../../web/slimes/engine/' + file, import.meta.url);
    vm.runInNewContext(readFileSync(url, 'utf8'), { window }, { filename: url.href });
  }
  return window.MascotGLParts;
}

// WebKit draws WebGL with Metal, which takes a `flat` value from the other end
// of a triangle: each such draw is rewritten first, and that holds 64 MB more in
// the graphics process of the app. No browser of these checks shows it.
test('no shader of the canvas has a flat input', () => {
  const gl = fakeGL();
  assert.equal(engine().setup({ gl }), true);
  const sources = gl.calls.shaderSource.map((a) => a[1]);
  assert.ok(sources.length >= 6);
  for (const s of sources) assert.doesNotMatch(s, /\bflat\b/);
});

// A slime of one still part, its drawing where `box` says.
function slime(P, surface, tex, x) {
  const T = { tex, fine: 2, places: [{ rect: [0, 0, 120, 120], uv: [[0, 0, 1, 1]] }], surface };
  const el = {
    isConnected: true,
    getBoundingClientRect: () => (P.reads++, { left: x, top: 0, right: x + 60, bottom: 60, width: 60, height: 60 }),
  };
  const R = { nodes: [{ parent: 0 }], parts: [{ node: 0, clip: -1 }] };
  P.actors.set(el, {
    el,
    surface,
    state: 'gl',
    R,
    T,
    world: [P.ID.slice()],
    alpha: [1],
    local: [P.ID.slice()],
    clocks: [],
    els: [null],
    shown: [],
  });
}

/**
 * @param {ReturnType<typeof engine>} P
 * @param {ReturnType<typeof fakeGL>} gl
 * @param {{ reads: number } | null} [around] the slot of the bar, for a slime outside a diagram
 */
function diagram(P, gl, around = null) {
  const surface = {
    gl,
    diagram: !around,
    around,
    moved: true,
    badges: [],
    badgesAt: 0,
    host: { clientWidth: 800, clientHeight: 600, hasAttribute: () => false, querySelectorAll: () => [] },
    canvas: {
      style: {},
      width: 0,
      height: 0,
      getBoundingClientRect: () => (P.reads++, { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
    },
  };
  Object.assign(P, {
    reads: 0,
    actors: new Map(),
    spins: new Map(),
    set: { time: null, turns: true },
    stats: { passes: 0, draws: 0, uploads: 0, binds: 0 },
  });
  P.setup(surface);
  return surface;
}

test('slimes are sent and drawn together, in their order, and their textures stay bound', () => {
  const P = engine(),
    gl = fakeGL(),
    s = diagram(P, gl);
  for (let i = 0; i < 40; i++) slime(P, s, 'texture ' + (i % 12), i * 10);
  P.draw(s, 1000, 0);
  assert.equal(gl.calls.drawArraysInstanced.length, 1);
  assert.equal(gl.calls.drawArraysInstanced[0][3], 40);
  const sent = gl.calls.bufferData.at(-1)[1],
    stride = sent.length / 40;
  assert.deepEqual(
    Array.from({ length: 40 }, (_, i) => sent[i * stride + 4]),
    Array.from({ length: 40 }, (_, i) => i * 20),
  );
  assert.equal(gl.calls.bindTexture.length, 12);
  P.draw(s, 1016, 0.016);
  assert.equal(P.stats.draws, 2);
  assert.equal(P.stats.uploads, 2);
  assert.equal(gl.calls.bindTexture.length, 12, 'no texture is bound again');
});

test('more textures than fit are drawn in as few goes as they need', () => {
  const P = engine(),
    gl = fakeGL(),
    s = diagram(P, gl);
  for (let i = 0; i < 40; i++) slime(P, s, 'texture ' + i, i * 10);
  P.draw(s, 1000, 0);
  assert.equal(P.stats.draws, 3);
  assert.equal(
    gl.calls.drawArraysInstanced.reduce((n, a) => n + a[3], 0),
    40,
  );
});

test('a frame reads nothing of the page until something in it was placed anew', () => {
  const P = engine(),
    gl = fakeGL(),
    s = diagram(P, gl);
  for (let i = 0; i < 20; i++) slime(P, s, 'texture', i * 10);
  P.draw(s, 1000, 0);
  assert.equal(P.reads, 21);
  for (let i = 1; i < 6; i++) P.draw(s, 1000 + 16 * i, 0.016);
  assert.equal(P.reads, 21);
  s.moved = true;
  P.draw(s, 1100, 0.016);
  assert.equal(P.reads, 42);
});

test('nor does one of the slime in the bar, outside a diagram', () => {
  const P = engine(),
    gl = fakeGL();
  const around = { reads: 0 };
  for (const [name, value] of [
    ['offsetWidth', 60],
    ['offsetHeight', 60],
    ['offsetLeft', 10],
    ['offsetTop', 8],
  ])
    Object.defineProperty(around, name, { get: () => (around.reads++, value) });
  const s = diagram(P, gl, around);
  slime(P, s, 'texture', 44);
  assert.equal(P.draw(s, 1000, 0), true);
  assert.equal(s.canvas.style.left, '-34px');
  const placed = around.reads;
  assert.ok(placed > 0);
  assert.equal(P.reads, 2);
  for (let i = 1; i < 6; i++) assert.equal(P.draw(s, 1000 + 16 * i, 0.016), true);
  assert.deepEqual([P.reads, around.reads], [2, placed]);
  s.moved = true;
  P.draw(s, 1100, 0.016);
  assert.equal(P.reads, 4);
  // In its drawing's hands: the canvas is cleared once, then nothing is read, not even of a slot that moved.
  const [el, a] = [...P.actors][0];
  a.state = 'svg';
  P.draw(s, 1116, 0.016);
  const cleared = [P.reads, around.reads];
  for (let i = 1; i < 6; i++) {
    s.moved = true;
    assert.equal(P.draw(s, 1116 + 16 * i, 0.016), false);
  }
  assert.deepEqual([P.reads, around.reads], cleared);
  // Back on the canvas it is where the slot is by then.
  a.state = 'gl';
  el.getBoundingClientRect = () => (P.reads++, { left: 104, top: 0, right: 164, bottom: 60, width: 60, height: 60 });
  assert.equal(P.draw(s, 1300, 0.016), true);
  assert.equal(a.left, 104);
});

test('nor one of a diagram with nothing on its canvas', () => {
  const P = engine(),
    gl = fakeGL(),
    s = diagram(P, gl);
  assert.equal(P.draw(s, 1000, 0), false);
  assert.equal(P.reads, 1);
  for (let i = 1; i < 6; i++) assert.equal(P.draw(s, 1000 + 16 * i, 0.016), false);
  assert.equal(P.reads, 1);
});

function fakeParts() {
  const noop = () => {};
  return {
    supported: true,
    surfaces: new Map(),
    readings: new Map(),
    sampleCache: new Map(),
    SLICE: 8,
    propsOf: () => null,
    away: () => false,
    draw: () => false,
    stopReading: noop,
    releaseAll: noop,
    removeAll: noop,
    prune: noop,
    sweep: noop,
    letGo: noop,
    tidy: noop,
    cssAnimations: () => [],
    rootsOf: () => [],
    themeNow: () => 'dark',
    reading: () => false,
    work: noop,
  };
}

function fakeObserverClass(observers) {
  return class {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.options = null;
      this.disconnected = false;
      observers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
      this.disconnected = false;
    }
    disconnect() {
      this.disconnected = true;
    }
  };
}

// Loads web/slimes/engine/gl.js with minimal DOM and observer stand-ins.
function lifecycleEngine() {
  const observers = [];
  const intervals = new Map();
  let nextInterval = 1;
  const docEl = { getAttribute: () => null };
  const P = fakeParts();
  const window = {
    document: { documentElement: docEl, hidden: false, timeline: { currentTime: 0 }, adoptedStyleSheets: [], addEventListener() {} },
    CSSStyleSheet: class {
      replaceSync() {}
    },
    MascotGLParts: P,
    Mascots: { paint: () => ({ give() {} }) },
    addEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  };
  const url = new URL('../../web/slimes/engine/gl.js', import.meta.url);
  vm.runInNewContext(
    readFileSync(url, 'utf8'),
    {
      window,
      MutationObserver: fakeObserverClass(observers),
      setInterval: (fn) => {
        const id = nextInterval++;
        intervals.set(id, fn);
        return id;
      },
      clearInterval: (id) => intervals.delete(id),
      setTimeout: () => 1,
      clearTimeout() {},
      performance: { now: () => 1000 },
    },
    { filename: url.href },
  );
  const runCollect = () => {
    for (const fn of [...intervals.values()]) fn();
  };
  const returningObservers = () => observers.filter((o) => o.target === docEl && o.options && o.options.childList);
  return { GL: window.MascotGL, P, runCollect, returningObservers };
}

function fakeSlimeEl() {
  const classes = new Set();
  return /** @type {any} */ ({
    isConnected: true,
    classList: {
      contains: (c) => classes.has(c),
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    },
    addEventListener() {},
    closest: () => null,
    hasAttribute: () => false,
    querySelector: () => null,
  });
}

test('release disconnects the returning observer and forgets parked slimes', () => {
  const { GL, P, runCollect, returningObservers } = lifecycleEngine();
  const el = fakeSlimeEl();
  GL.tend(el, { returns: true });
  assert.equal(P.actors.get(el).returns, true);

  // Detach and run two collection passes so the slime is parked and watched.
  el.isConnected = false;
  runCollect();
  runCollect();
  assert.equal(P.actors.has(el), false);
  const obs = returningObservers();
  assert.equal(obs.length, 1);
  assert.equal(obs[0].disconnected, false);

  GL.release();
  assert.equal(obs[0].disconnected, true, 'release disconnects the returning MutationObserver');

  // Even if the old callback were invoked after reconnecting, parked was cleared.
  el.isConnected = true;
  obs[0].cb();
  assert.equal(P.actors.has(el), false);
});

test('forget removes a parked slime and disconnects returning when empty', () => {
  const { GL, P, runCollect, returningObservers } = lifecycleEngine();
  const a = fakeSlimeEl();
  const b = fakeSlimeEl();
  GL.tend(a, { returns: true });
  GL.tend(b, { returns: true });

  // Detach both and run two collection passes so both are parked.
  a.isConnected = false;
  b.isConnected = false;
  runCollect();
  runCollect();
  assert.equal(P.actors.size, 0);
  const obs = returningObservers();
  assert.equal(obs.length, 1);
  assert.equal(obs[0].disconnected, false);

  // Forgetting one removes it from parked while keeping returning active for the other.
  GL.forget(a);
  assert.equal(obs[0].disconnected, false);
  a.isConnected = true;
  obs[0].cb();
  assert.equal(P.actors.has(a), false);

  // Forgetting the last parked slime disconnects returning.
  GL.forget(b);
  assert.equal(obs[0].disconnected, true);
  b.isConnected = true;
  obs[0].cb();
  assert.equal(P.actors.has(b), false);
});

test('resting slimes keep returns across tune off/on and when tended while off', () => {
  const { GL, P, runCollect, returningObservers } = lifecycleEngine();
  const liveReturning = fakeSlimeEl();
  const livePlain = fakeSlimeEl();
  GL.tend(liveReturning, { returns: true });
  GL.tend(livePlain);

  // Switch off: existing actors move to resting, and slimes tended while off also go to resting.
  GL.tune({ on: false });
  const offReturning = fakeSlimeEl();
  const offPlain = fakeSlimeEl();
  GL.tend(offReturning, { returns: true });
  GL.tend(offPlain);
  assert.equal(P.actors.size, 0);

  // Switch back on: every slime keeps its returns flag.
  GL.tune({ on: true });
  assert.equal(P.actors.get(liveReturning).returns, true);
  assert.equal(P.actors.get(livePlain).returns, false);
  assert.equal(P.actors.get(offReturning).returns, true);
  assert.equal(P.actors.get(offPlain).returns, false);

  // Detaching a restored returning slime still parks it and re-tends it when reconnected.
  offReturning.isConnected = false;
  runCollect();
  runCollect();
  assert.equal(P.actors.has(offReturning), false);
  const obs = returningObservers();
  assert.equal(obs.length, 1);
  assert.equal(obs[0].disconnected, false);
  offReturning.isConnected = true;
  obs[0].cb();
  assert.equal(P.actors.get(offReturning).returns, true);
  assert.equal(obs[0].disconnected, true);
});
