// Resting of small sad slimes (web/app/sad-rest.js): hidden-to-shown slimes,
// hide-then-reshow transitions, animation swaps under battery saver, and full
// teardown of intervals and frame listeners once all slimes disconnect.
// Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';

class FakeCSSAnimation {
  constructor(name, duration = 3400, currentTime = 0) {
    this.animationName = name;
    this.playState = 'running';
    this.currentTime = currentTime;
    this.effect = { getTiming: () => ({ duration }) };
  }
  pause() {
    if (this.playState === 'running') this.playState = 'paused';
  }
  play() {
    if (this.playState === 'paused') this.playState = 'running';
  }
}

let seq = 0;

/**
 * Installs minimal browser stand-ins and imports a fresh instance of web/app/sad-rest.js.
 */
async function freshHarness() {
  let clock = 1000;
  let nextTimerId = 1;
  const intervals = new Map();
  const framers = new Set();
  const observed = new Set();
  /** @type {((entries: any[]) => void) | null} */
  let onIntersect = null;
  const g = /** @type {any} */ (globalThis);
  g.CSSAnimation = FakeCSSAnimation;
  g.IntersectionObserver = class {
    constructor(cb) {
      onIntersect = cb;
    }
    observe(el) {
      observed.add(el);
    }
    unobserve(el) {
      observed.delete(el);
    }
  };
  g.document = { visibilityState: 'visible', addEventListener() {} };
  g.window = {
    MascotGL: {
      frames(fn) {
        framers.add(fn);
        return () => framers.delete(fn);
      },
    },
    setInterval(fn) {
      const id = nextTimerId++;
      intervals.set(id, fn);
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
  };
  const realNow = performance.now.bind(performance);
  performance.now = () => clock;
  const mod = await import(String(new URL(`../../web/app/sad-rest.js?case=${++seq}`, import.meta.url)));
  return {
    mod,
    intervals,
    framers,
    observed,
    stepFrame: (ms) => {
      clock += ms;
      for (const fn of [...framers]) fn(clock);
    },
    stepTimer: (ms) => {
      clock += ms;
      for (const fn of [...intervals.values()]) fn();
    },
    emit: (entries) => onIntersect && onIntersect(entries),
    restore: () => {
      performance.now = realNow;
    },
  };
}

function fakeSlime(anims) {
  const classes = new Set();
  return /** @type {any} */ ({
    isConnected: true,
    offsetWidth: 28,
    classList: { contains: (c) => classes.has(c), add: (c) => classes.add(c), remove: (c) => classes.delete(c) },
    anims,
    getAnimations() {
      return this.anims;
    },
  });
}

test('a sad slime added while hidden is not cached empty and is held once shown', async (t) => {
  const h = await freshHarness();
  t.after(h.restore);

  const slime = fakeSlime([]);
  h.mod.restSad(slime);
  h.emit([{ target: slime, isIntersecting: false }]);
  h.stepFrame(120);

  // Now the slime becomes visible and gains its CSS animations.
  const breath = new FakeCSSAnimation('m-breathe', 4200, 1000);
  const tear = new FakeCSSAnimation('m-tear', 3400, 1000);
  slime.anims = [breath, tear];
  h.emit([{ target: slime, isIntersecting: true }]);
  h.stepFrame(120);

  assert.equal(breath.playState, 'paused');
  assert.equal(tear.playState, 'paused');

  const t0 = [breath.currentTime, tear.currentTime];
  h.stepFrame(500);
  assert.ok(breath.currentTime > t0[0], 'breath advances');
  assert.ok(tear.currentTime > t0[1], 'tear advances');
});

test('a sad slime hidden and reshown (section switch) drops cancelled animations and holds the new ones', async (t) => {
  const h = await freshHarness();
  t.after(h.restore);

  const breath1 = new FakeCSSAnimation('m-breathe', 4200, 1000);
  const tear1 = new FakeCSSAnimation('m-tear', 3400, 1000);
  const slime = fakeSlime([breath1, tear1]);
  h.mod.restSad(slime);
  h.emit([{ target: slime, isIntersecting: true }]);
  h.stepFrame(120);
  assert.equal(breath1.playState, 'paused');
  assert.equal(tear1.playState, 'paused');

  // Section hides: browser cancels animations (playState becomes idle, getAnimations returns []).
  breath1.playState = 'idle';
  tear1.playState = 'idle';
  slime.anims = [];
  h.emit([{ target: slime, isIntersecting: false }]);
  h.stepFrame(120);

  // Section shows again: fresh CSS animations start running.
  const breath2 = new FakeCSSAnimation('m-breathe', 4200, 1000);
  const tear2 = new FakeCSSAnimation('m-tear', 3400, 1000);
  slime.anims = [breath2, tear2];
  h.emit([{ target: slime, isIntersecting: true }]);
  h.stepFrame(120);

  assert.equal(breath2.playState, 'paused');
  assert.equal(tear2.playState, 'paused');
  const t0 = [breath2.currentTime, tear2.currentTime];
  h.stepFrame(500);
  assert.ok(breath2.currentTime > t0[0]);
  assert.ok(tear2.currentTime > t0[1]);

  // Hide and reshow between ticks (without an empty tick in between) also replaces stale animations.
  breath2.playState = 'idle';
  tear2.playState = 'idle';
  const breath3 = new FakeCSSAnimation('m-breathe', 4200, 1000);
  const tear3 = new FakeCSSAnimation('m-tear', 3400, 1000);
  slime.anims = [breath3, tear3];
  h.stepFrame(120);
  assert.equal(breath3.playState, 'paused');
  assert.equal(tear3.playState, 'paused');
});

test('toggling battery saver swaps m-tear and m-tear-stepped without leaving either running free', async (t) => {
  const h = await freshHarness();
  t.after(h.restore);

  const breath = new FakeCSSAnimation('m-breathe', 4200, 1000);
  const tear = new FakeCSSAnimation('m-tear', 3400, 1000);
  const slime = fakeSlime([breath, tear]);
  h.mod.restSad(slime);
  h.emit([{ target: slime, isIntersecting: true }]);
  h.stepFrame(120);
  assert.equal(breath.playState, 'paused');
  assert.equal(tear.playState, 'paused');

  // data-power="saver" cancels m-tear and creates m-tear-stepped while m-breathe stays paused.
  tear.playState = 'idle';
  const tearStepped = new FakeCSSAnimation('m-tear-stepped', 3400, 1000);
  slime.anims = [breath, tearStepped];
  h.stepFrame(120);

  assert.equal(breath.playState, 'paused');
  assert.equal(tearStepped.playState, 'paused');
  const t0 = [breath.currentTime, tearStepped.currentTime];
  h.stepFrame(500);
  assert.ok(breath.currentTime > t0[0], 'breath keeps advancing');
  assert.ok(tearStepped.currentTime > t0[1], 'stepped tear advances');

  // Turning battery saver off swaps m-tear-stepped back to m-tear.
  tearStepped.playState = 'idle';
  const tearBack = new FakeCSSAnimation('m-tear', 3400, 1000);
  slime.anims = [breath, tearBack];
  h.stepFrame(120);

  assert.equal(breath.playState, 'paused');
  assert.equal(tearBack.playState, 'paused');
  const t1 = tearBack.currentTime;
  h.stepFrame(500);
  assert.ok(tearBack.currentTime > t1, 'restored tear advances');
});

test('disconnecting all observed sad slimes unobserves them and stops intervals and frame listeners', async (t) => {
  const h = await freshHarness();
  t.after(h.restore);

  const a = fakeSlime([new FakeCSSAnimation('m-breathe', 4200, 1000), new FakeCSSAnimation('m-tear', 3400, 1000)]);
  const b = fakeSlime([new FakeCSSAnimation('m-breathe', 4200, 1000), new FakeCSSAnimation('m-tear', 3400, 1000)]);
  h.mod.restSad(a);
  h.mod.restSad(b);
  h.emit([
    { target: a, isIntersecting: true },
    { target: b, isIntersecting: true },
  ]);
  assert.equal(h.intervals.size, 1);
  assert.equal(h.framers.size, 1);

  a.isConnected = false;
  h.stepTimer(120);
  assert.equal(h.observed.has(a), false, 'first disconnected slime is unobserved');
  assert.equal(h.intervals.size, 1, 'interval stays while second slime is connected');
  assert.equal(h.framers.size, 1, 'frame listener stays while second slime is connected');

  b.isConnected = false;
  h.stepTimer(120);
  assert.equal(h.observed.has(b), false, 'second disconnected slime is unobserved');
  assert.equal(h.intervals.size, 0, 'no setInterval remains after all slimes disconnect');
  assert.equal(h.framers.size, 0, 'no MascotGL.frames listener remains after all slimes disconnect');

  // A late IntersectionObserver callback for a disconnected element does not re-add it or restart timers.
  h.emit([{ target: b, isIntersecting: false }]);
  assert.equal(h.intervals.size, 0);
  assert.equal(h.framers.size, 0);
});
