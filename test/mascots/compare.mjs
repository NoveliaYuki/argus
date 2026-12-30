#!/usr/bin/env node
// Before/after comparison of two builds of the mascots: proves that a
// change of the engine (or a move of the art into a theme pack) changes
// nothing a person can see.
//
//   node test/mascots/compare.mjs --before BIN --before-config FILE
//        --after BIN --after-config FILE --looks FILE
//        [--parts statics,jump,hover,react,follow,spin,favicon,outfits]
//        [--logo-size PX] [--page PATH] [--out DIR] [--chrome PATH]
//
// Both programs run on free 127.0.0.1 ports with their configuration; one
// headless Chrome opens each program's monitor page (or the page --page
// names), holds its live stream so that nothing of the live data draws
// meanwhile, hides it and, on a stage of its own, draws the same mascots
// through the page's own Mascots and MascotOutfits. Time
// is virtual in both pages: animation frames, timers, performance.now()
// and every animation of the document (CSS animations and transitions and
// Web Animations) advance only when the comparison steps them, 1/60 s at a
// time, so the same moment is drawn in both, the companions' springs
// included. Each frame is captured at 2x and compared pixel by pixel:
// for every part it prints the share of pixels that differ at all, the
// share that differ clearly (more than 48 in a channel), the largest
// channel difference and the mean, per mascot (cell) where it helps.
//
// FILE (--looks) is a JSON file: { "looks": ["a", "b+c", ...],
//   "orbit": [{ "key": "k", "color": "#rrggbb" }, ...], "logo": "<item>",
//   "jump": ["a", ...], "follow": ["c", ...] }.
// "jump" names the looks of the jump and hover parts and "follow" those of
// the follow part; react and spin draw every look.
// Exit code 0 when everything is identical and 1 when something differs or
// FILE cannot be read. 2 means that nothing can be said about the two builds:
// an unknown option or part, refused before anything starts, or an error that
// broke the comparison off.

import { Guard, serverEnv, startGroup } from '../browser/lib/harness.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir, platform } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { packBundle } from './pack.mjs';

const RESERVED_PORTS = new Set([7842, 7850, 7851, 7861, 7862, 7871, 7872, 7873]);
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chromePath = opt(
  'chrome',
  process.env.CHROME || (platform() === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome'),
);
const outDir = opt('out', '');
const OPTIONS = 'before before-config before-theme after after-config after-theme looks parts logo-size page out chrome'.split(' ');
// in the order they are compared
const PART_NAMES = ['statics', 'favicon', 'react', 'spin', 'follow', 'jump', 'hover', 'outfits'];
const PARTS = new Set(opt('parts', PART_NAMES.join()).split(','));
// What is asked for and not done would pass for compared and identical.
const unknown = [
  ...args.filter((a) => a.startsWith('--') && !OPTIONS.includes(a.slice(2))),
  ...[...PARTS].filter((p) => !PART_NAMES.includes(p)).map((p) => 'part ' + p),
];
if (unknown.length) {
  console.error('error: unknown option or part: ' + unknown.join(', '));
  process.exit(2);
}
const spec = JSON.parse(readFileSync(opt('looks', ''), 'utf8'));
const work = mkdtempSync(path.join(tmpdir(), 'mascot-compare-'));
const guard = new Guard(work);
if (outDir) mkdirSync(outDir, { recursive: true });

// PNG decoding (8-bit RGB or RGBA, not interlaced: what Chrome writes).
function decodePNG(buf) {
  const { w, h, ct, idat } = readChunks(buf);
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : 0;
  if (!bpp) throw new Error('unsupported PNG colour type ' + ct);
  const raw = zlib.inflateSync(Buffer.concat(idat)),
    stride = w * bpp,
    out = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)],
      line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    unfilter(f, line, prev, bpp);
    for (let x = 0; x < w; x++) {
      out[(y * w + x) * 4] = line[x * bpp];
      out[(y * w + x) * 4 + 1] = line[x * bpp + 1];
      out[(y * w + x) * 4 + 2] = line[x * bpp + 2];
      out[(y * w + x) * 4 + 3] = bpp === 4 ? line[x * bpp + 3] : 255;
    }
    prev = line;
  }
  return { w, h, data: out };
}
// The size, colour type and compressed data of a PNG.
function readChunks(buf) {
  let p = 8,
    w = 0,
    h = 0,
    ct = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p),
      type = buf.toString('latin1', p + 4, p + 8),
      data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      ct = data[9];
      if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported PNG');
    } else if (type === 'IDAT') idat.push(data);
    p += 12 + len;
  }
  return { w, h, ct, idat };
}
// Undoes the filter f of one scan line in place; prev is the line above,
// already undone.
function unfilter(f, line, prev, bpp) {
  for (let x = 0; x < line.length; x++) {
    const a = x >= bpp ? line[x - bpp] : 0,
      b = prev[x],
      c = x >= bpp ? prev[x - bpp] : 0;
    line[x] = (line[x] + predicted(f, a, b, c)) & 255;
  }
}
// What filter f took from a byte, given its neighbours to the left (a),
// above (b) and above to the left (c).
function predicted(f, a, b, c) {
  if (f === 1) return a;
  if (f === 2) return b;
  if (f === 3) return (a + b) >> 1;
  if (f !== 4) return 0;
  const pp = a + b - c,
    pa = Math.abs(pp - a),
    pb = Math.abs(pp - b),
    pc = Math.abs(pp - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// Differences of two decoded pictures inside a rectangle (device px).
function diff(a, b, r) {
  r = r || { x: 0, y: 0, w: Math.min(a.w, b.w), h: Math.min(a.h, b.h) };
  let n = 0,
    any = 0,
    clear = 0,
    max = 0,
    sum = 0;
  for (let y = r.y; y < r.y + r.h; y++) {
    for (let x = r.x; x < r.x + r.w; x++) {
      const i = (y * a.w + x) * 4,
        j = (y * b.w + x) * 4;
      let m = 0;
      for (let k = 0; k < 3; k++) {
        const d = Math.abs(a.data[i + k] - b.data[j + k]);
        if (d > m) m = d;
        sum += d / 3;
      }
      n++;
      if (m > 0) any++;
      if (m > 48) clear++;
      if (m > max) max = m;
    }
  }
  return { n, any, clear, max, mean: n ? sum / n : 0 };
}

function waitForLine(stream, re, ms) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('timed out waiting for ' + re)), ms);
    const on = (d) => {
      buf += d.toString();
      const m = re.exec(buf);
      if (m) {
        clearTimeout(t);
        stream.off('data', on);
        resolve(m);
      }
    };
    stream.on('data', on);
  });
}

let serveCount = 0;
async function serve(bin, config) {
  const home = path.join(work, 'home-' + serveCount++);
  mkdirSync(home, { recursive: true });
  const env = serverEnv(home);
  const child = startGroup(
    bin,
    ['-config', path.resolve(config), '-port', '0', '-no-containers'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
    guard,
  );
  child.stderr.on('data', () => {});
  const m = await waitForLine(child.stdout, /running at (http:\/\/127\.0\.0\.1:(\d+)\/)/, 20000);
  if (RESERVED_PORTS.has(Number(m[2]))) throw new Error('refusing to use port ' + m[2]);
  return { child, base: m[1] };
}

class CDP {
  /** @type {WebSocket} */ ws;
  /** @type {number} */ id;
  /** @type {Map<number, { res: Function, rej: Function }>} */ pending;

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });
    const c = new CDP();
    c.ws = ws;
    c.id = 0;
    c.pending = new Map();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && c.pending.has(msg.id)) {
        const { res, rej } = /** @type {{ res: Function, rej: Function }} */ (c.pending.get(msg.id));
        c.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    };
    return c;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
}

// Virtual time, installed before the page's own scripts. Off until the
// comparison turns it on; then animation frames and timers wait in a
// queue, performance.now() stands still, and __vtStep(ms) moves all of
// it on: it advances the clock, runs the timers that are due, then the
// frame callbacks, and sets every animation of the document to its time
// (each paused and moved by hand by its playback rate; a CSS animation
// whose play state is paused stays where it is).
const VT_SCRIPT = `(() => {
  const realRAF = window.requestAnimationFrame.bind(window), realCAF = window.cancelAnimationFrame.bind(window);
  const realST = window.setTimeout.bind(window), realCT = window.clearTimeout.bind(window);
  const realNow = performance.now.bind(performance);
  const vt = window.__vt = { on: false, now: 0, frames: [], timers: [], seq: 0, seen: new WeakMap(), list: new Set() };
  performance.now = () => (vt.on ? vt.now : realNow());
  window.requestAnimationFrame = (cb) => {
    if (!vt.on) return realRAF(cb);
    const id = 1e6 + (++vt.seq);
    vt.frames.push({ id, cb });
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    if (id >= 1e6) vt.frames = vt.frames.filter((f) => f.id !== id);
    else realCAF(id);
  };
  window.setTimeout = (cb, ms, ...a) => {
    if (!vt.on || typeof cb !== 'function') return realST(cb, ms, ...a);
    const id = 1e6 + (++vt.seq);
    vt.timers.push({ id, at: vt.now + Math.max(0, Number(ms) || 0), cb: () => cb(...a) });
    return id;
  };
  window.clearTimeout = (id) => {
    if (id >= 1e6) vt.timers = vt.timers.filter((t) => t.id !== id);
    else realCT(id);
  };
  // Animations made with new Animation() may have no element (a timer):
  // they are held too. Their finish (and every other animation's) is
  // told by the comparison when the virtual clock passes it, at once.
  const RealAnimation = window.Animation;
  vt.extra = new Set();
  window.Animation = class extends RealAnimation {
    constructor(...a) {
      super(...a);
      vt.extra.add(this);
    }
  };
  Object.defineProperty(RealAnimation.prototype, 'onfinish', { configurable: true, get() { return this.__vtFinish || null; }, set(fn) { this.__vtFinish = fn; } });
  const finishing = (a) => {
    if (!a.__vtFinish || a.__vtFired || a.playState === 'idle') return;
    const t = a.effect && a.effect.getComputedTiming();
    const end = t ? t.endTime : 0;
    if ((a.playbackRate >= 0 && (a.currentTime || 0) >= end) || (a.playbackRate < 0 && (a.currentTime || 0) <= 0)) {
      a.__vtFired = true;
      a.__vtFinish.call(a, new Event('finish'));
    }
  };
  // Every animation of the document is held and set by hand.
  vt.sweep = (ms) => {
    const all = document.getAnimations();
    for (const a of vt.extra) if (all.indexOf(a) < 0) all.push(a);
    const moved = [];
    for (const a of all) {
      if (!vt.seen.has(a)) {
        vt.seen.set(a, true);
        vt.list.add(a);
        // A start the page set itself (a face's fade that starts at once)
        // counts on the virtual clock, which runs far ahead of the real
        // one, so the page's choice is the same in every run.
        const t = a.startTime != null && a.playState === 'running' ? (vt.now - a.startTime) * (a.playbackRate || 1) : a.currentTime == null ? 0 : a.currentTime;
        a.pause();
        a.currentTime = t;
      } else if (ms) {
        if (a.playState === 'idle') continue;
        const css = a.animationName != null && a.effect && a.effect.target;
        if (css && getComputedStyle(a.effect.target).animationPlayState.split(',')[0].trim() === 'paused') continue;
        if (a.__heldByPage) continue;
        a.currentTime = (a.currentTime || 0) + ms * (a.playbackRate || 0);
        moved.push(a);
      }
    }
    moved.forEach(finishing);
  };
  // Input is handled between the comparison's steps: whatever the page's
  // handlers started is held in the same task, before a frame is drawn.
  ['pointermove', 'mousemove', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'pointerout', 'mouseout'].forEach((t) => {
    window.addEventListener(t, () => { if (vt.on) vt.sweep(0); });
  });
  vt.start = () => {
    vt.on = true;
    vt.now = Math.round(realNow()) + 1e7;
    vt.sweep(0);
  };
  vt.step = (ms) => {
    vt.now += ms;
    vt.sweep(0);
    for (;;) {
      const due = vt.timers.filter((t) => t.at <= vt.now).sort((a, b) => a.at - b.at);
      if (!due.length) break;
      vt.timers = vt.timers.filter((t) => due.indexOf(t) < 0);
      due.forEach((t) => t.cb());
    }
    vt.sweep(ms);
    const f = vt.frames.splice(0);
    f.forEach((x) => x.cb(vt.now));
    vt.sweep(0);
  };
})();`;

let cdp;
async function openPage(url) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = (m, p) => cdp.send(m, p, sessionId);
  await page('Runtime.enable');
  await page('Page.enable');
  await page('Page.addScriptToEvaluateOnNewDocument', { source: VT_SCRIPT });
  await page('Emulation.setDeviceMetricsOverride', { width: 1470, height: 1300, deviceScaleFactor: 2, mobile: false });
  await page('Page.navigate', { url });
  const ev = async (expr) => {
    const r = await page('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails)
      throw new Error('page: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  };
  for (let i = 0; i < 150; i++) {
    if (await ev(`!!(window.Mascots && document.readyState === 'complete')`).catch(() => false)) break;
    await sleep(100);
  }
  // A themed engine loads its pack first.
  await ev(`(async () => { if (window.Mascots && Mascots.ready) await Mascots.ready; return true; })()`);
  // The monitor page: its live stream held, so no new data draws anything
  // while the mascots are compared (the stage hides the page anyway).
  await ev(
    `(async () => { if (!document.getElementById('logo-slot')) return false; const S = await import('/app/store.js'); if (S.holdForTest) S.holdForTest(true); return true; })()`,
  );
  await sleep(500);
  // From here on time is virtual for the whole run: every frame, timer and
  // animation of the mascots drawn later starts on the virtual clock.
  await ev(`__vt.start(), true`);
  return { page, ev, sessionId, targetId };
}

// For trying an engine before the program serves packs: a pack folder
// made into the bundle the program would serve (its drawings unchecked,
// test/mascots/pack.mjs) and taken into use in the page, with its
// stylesheet.
async function injectTheme(p, dir) {
  const { bundle: b, css } = packBundle(dir);
  b.stylesheet = false;
  await p.ev(`(() => {
    const s = new CSSStyleSheet();
    s.replaceSync(${JSON.stringify(css)});
    document.adoptedStyleSheets = [s].concat(document.adoptedStyleSheets);
    return Mascots.useTheme(${JSON.stringify(b)});
  })()`);
}

async function capture(p, clip) {
  const r = await p.page('Page.captureScreenshot', {
    format: 'png',
    clip: Object.assign({ scale: 1 }, clip),
    captureBeyondViewport: false,
    fromSurface: true,
  });
  return Buffer.from(r.data, 'base64');
}

// Scenes, built the same way in both pages.
const STAGE = `(() => {
  let s = document.getElementById('cmp-stage');
  if (s) s.remove();
  for (const n of document.body.children) n.setAttribute('hidden', '');
  s = document.createElement('div');
  s.id = 'cmp-stage';
  s.style.setProperty('position', 'fixed');
  s.style.setProperty('left', '0');
  s.style.setProperty('top', '0');
  s.style.setProperty('width', '1470px');
  s.style.setProperty('height', '1300px');
  s.style.setProperty('background', '#161b22');
  s.style.setProperty('z-index', '1000');
  s.style.setProperty('overflow', 'visible');
  document.body.appendChild(s);
  return true;
})()`;

// Cells of CW x CH CSS px, the mascot box (SIZE px) centred low in each.
const CW = 140,
  CH = 190,
  SIZE = 78,
  COLS = 10;
function cellOf(i) {
  return { x: (i % COLS) * CW, y: Math.floor(i / COLS) * CH, w: CW, h: CH };
}
function gridExpr(looks, mood, extra) {
  return `(() => {
    const s = document.getElementById('cmp-stage');
    s.innerHTML = '';
    window.__cmp = [];
    ${JSON.stringify(looks)}.forEach((look, i) => {
      const cell = document.createElement('div');
      cell.style.setProperty('position', 'absolute');
      cell.style.setProperty('left', (i % ${COLS}) * ${CW} + 'px');
      cell.style.setProperty('top', Math.floor(i / ${COLS}) * ${CH} + 'px');
      cell.style.setProperty('width', '${CW}px');
      cell.style.setProperty('height', '${CH}px');
      const m = Mascots.create(Object.assign({ item: look, mood: ${JSON.stringify(mood)}, size: ${SIZE}, seed: 'cmp-' + i, label: '', orbit: ${JSON.stringify(spec.orbit || [])} }, ${JSON.stringify(extra || {})}));
      m.style.setProperty('position', 'absolute');
      m.style.setProperty('left', '${(CW - SIZE) / 2}px');
      m.style.setProperty('top', '${CH - SIZE - 18}px');
      cell.appendChild(m);
      s.appendChild(cell);
      window.__cmp.push(m);
    });
    __vt.sweep(0);
    return true;
  })()`;
}

const results = [];
let total = 0,
  bad = 0;
function report(part, name, d, extra = '') {
  total++;
  const same = d.any === 0;
  if (!same) bad++;
  results.push({ part, name, d });
  const pct = (v) => ((100 * v) / (d.n || 1)).toFixed(3) + '%';
  if (!same || process.env.CMP_VERBOSE)
    console.log(
      `${same ? 'same' : 'DIFF'}  ${part}: ${name}: ${pct(d.any)} differ, ${pct(d.clear)} clearly, max ${d.max}, mean ${d.mean.toFixed(4)}${extra}`,
    );
}

async function both(fn) {
  return Promise.all([fn(A), fn(B)]);
}
// Captures the same clip in both pages and returns a function that gives
// the differences inside a rectangle (device px; the whole clip without
// one). A software-drawn page is drawn the same way every time, with one
// exception seen in practice (a few pixels of a scaled, fading shape that
// can come out one way or the other): so when the two captures differ,
// each page is captured once more and the closest pair counts; the
// picture of a page that changed between its two captures is "unstable"
// and said so.
let unstable = 0;
async function shotDiff(clip, label) {
  const [a, b] = process.env.CMP_SELF ? [await capture(A, clip), await capture(A, clip)] : await both((p) => capture(p, clip));
  if (a.equals(b)) return () => ({ n: 1, any: 0, clear: 0, max: 0, mean: 0 });
  const [a2, b2] = process.env.CMP_SELF ? [await capture(A, clip), await capture(A, clip)] : await both((p) => capture(p, clip));
  if (outDir) {
    writeFileSync(path.join(outDir, label + '.before.png'), a);
    writeFileSync(path.join(outDir, label + '.after.png'), b);
  }
  const pics = [
    [a, b],
    [a, b2],
    [a2, b],
    [a2, b2],
  ].map(([x, y]) => [x, y, x.equals(y)]);
  if (pics.some((q) => q[2])) {
    unstable++;
    return () => ({ n: 1, any: 0, clear: 0, max: 0, mean: 0 });
  }
  if (!a.equals(a2) || !b.equals(b2)) unstable++;
  const dec = pics.map(([x, y]) => [decodePNG(x), decodePNG(y)]);
  return (r) => dec.map(([x, y]) => diff(x, y, r)).sort((p, q) => p.any - q.any || p.max - q.max)[0];
}
// Compares a grid frame cell by cell.
async function compareGrid(part, label, looks, rows) {
  const clip = { x: 0, y: 0, width: CW * COLS, height: CH * rows };
  const d = await shotDiff(clip, part + '-' + label);
  looks.forEach((l, i) => {
    const c = cellOf(i);
    report(part, label + ' ' + l, d({ x: c.x * 2, y: c.y * 2, w: c.w * 2, h: c.h * 2 }));
  });
}
// Runs an expression and holds every animation it started, in the same task.
function act(expr) {
  return both((p) => p.ev(`(() => { const r = (${expr}); __vt.sweep(0); return r; })()`));
}
async function step(ms, n = 1) {
  for (let i = 0; i < n; i++) await both((p) => p.ev(`__vt.step(${ms}), true`));
}

const looks = spec.looks;
const rowsOf = (n) => Math.ceil(n / COLS);
const MOODS = ['working', 'sleeping', 'waiting', 'calm', 'happy', 'unknown'];
const FRAME = 1000 / 60;

async function freshGrid(list, mood, extra) {
  await both((p) => p.ev(STAGE));
  await both((p) => p.ev(gridExpr(list, mood, extra)));
  // Let the springs and the first face settle in virtual time.
  await step(FRAME, 90);
}

async function statics() {
  for (const mood of MOODS) {
    await freshGrid(looks, mood);
    await compareGrid('statics', mood + ' t0', looks, rowsOf(looks.length));
    await step(FRAME, 101);
    await compareGrid('statics', mood + ' t1.7s', looks, rowsOf(looks.length));
  }
}

async function jump() {
  const list = spec.jump || looks;
  for (const look of list) {
    await freshGrid([look], 'working');
    await act(`Mascots.celebrate(__cmp[0])`);
    for (let t = 0; t <= 1300; t += 25) {
      // Five frames of 5 ms make 25 ms, so the springs see small steps.
      await compareGrid('jump', look + ' ' + t + 'ms', [look], 1);
      await step(5, 5);
    }
  }
}

async function pointerAt(x, y) {
  await both((p) => p.page('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', pointerType: 'mouse' }));
}

async function hover() {
  const list = spec.jump || looks;
  for (const look of list) {
    await freshGrid([look], 'working');
    await pointerAt(1400, 880);
    await step(FRAME, 10);
    // Over the middle of the body.
    const c = cellOf(0);
    await pointerAt(c.x + CW / 2, c.y + CH - 18 - SIZE * 0.35);
    for (let t = 0; t <= 1600; t += 25) {
      await compareGrid('hover', look + ' ' + t + 'ms', [look], 1);
      await step(5, 5);
    }
    await pointerAt(1400, 880);
    for (let t = 0; t <= 600; t += 50) {
      await compareGrid('hover', look + ' leave ' + t + 'ms', [look], 1);
      await step(10, 5);
    }
  }
}

// Mood changes (the cross-fades, the turning parts' speed ramps).
async function react() {
  const seq = ['sleeping', 'working', 'waiting', 'calm', 'working', 'sleeping'];
  await freshGrid(looks, 'calm');
  for (const mood of seq) {
    await act(`__cmp.forEach((m) => Mascots.setMood(m, ${JSON.stringify(mood)}))`);
    for (let t = 0; t <= 900; t += 50) {
      await compareGrid('react', 'to ' + mood + ' ' + t + 'ms', looks, rowsOf(looks.length));
      await step(10, 5);
    }
  }
}

async function follow() {
  const list = spec.follow || looks;
  await freshGrid(list, 'working');
  const spots = [
    [700, 20],
    [5, 450],
    [1460, 890],
    [300, 400],
    [5, 5],
  ];
  for (const [x, y] of spots) {
    await pointerAt(x, y);
    for (let t = 0; t <= 600; t += 100) {
      await compareGrid('follow', `pointer ${x},${y} ${t}ms`, list, rowsOf(list.length));
      await step(20, 5);
    }
  }
  // The pointer leaves the window.
  await both((p) => p.page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: -10, y: -10, button: 'none', pointerType: 'mouse' }));
  await both((p) =>
    p.ev(
      `document.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null })), document.documentElement.dispatchEvent(new PointerEvent('pointerleave')), true`,
    ),
  );
  for (let t = 0; t <= 4000; t += 250) {
    await compareGrid('follow', `away ${t}ms`, list, rowsOf(list.length));
    await step(25, 10);
  }
  for (const mood of ['sleeping', 'waiting', 'calm']) {
    await act(`__cmp.forEach((m) => Mascots.setMood(m, ${JSON.stringify(mood)}))`);
    await step(20, 30);
    await compareGrid('follow', `mood ${mood}`, list, rowsOf(list.length));
  }
}

async function spin() {
  await freshGrid(looks, 'sleeping');
  for (const mood of ['working', 'waiting', 'sleeping', 'working', 'calm']) {
    await act(`__cmp.forEach((m) => Mascots.setMood(m, ${JSON.stringify(mood)}))`);
    for (let t = 0; t <= 2000; t += 100) {
      await compareGrid('spin', mood + ' ' + t + 'ms', looks, rowsOf(looks.length));
      await step(20, 5);
    }
  }
}

async function favicon() {
  const logo = spec.logo || 'plain';
  for (const mood of MOODS.concat(['joyful', 'delighted'])) {
    const [a, b] = await both((p) => p.ev(`Mascots.svg(${JSON.stringify(logo)}, ${JSON.stringify(mood)})`));
    // Drawn as images (the tab's icon), at 64 px.
    for (const p of [A, B]) {
      await p.ev(STAGE);
      await p.ev(
        `(() => { const i = new Image(); i.width = 128; i.height = 128; i.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(${JSON.stringify(p === A ? a : b)}); document.getElementById('cmp-stage').appendChild(i); return new Promise((r) => { i.onload = () => r(true); i.onerror = () => r(false); }); })()`,
      );
    }
    report('favicon', mood, (await shotDiff({ x: 0, y: 0, width: 140, height: 140 }, 'favicon-' + mood))());
  }
}

const OUTFITS = ['none', 'night', 'rain', 'cloudy', 'sunny'];
// The logo's size in the outfits part (--logo-size; 54 is the top bar's).
const LOGO_SIZE = Number(opt('logo-size', '216')) || 216;
async function logoStage() {
  await both((p) => p.ev(STAGE));
  await both((p) =>
    p.ev(`(() => {
    const s = document.getElementById('cmp-stage');
    const slot = document.createElement('div');
    slot.style.setProperty('position', 'absolute');
    slot.style.setProperty('left', '60px');
    slot.style.setProperty('top', '60px');
    slot.style.setProperty('width', '${LOGO_SIZE}px');
    slot.style.setProperty('height', '${LOGO_SIZE}px');
    s.appendChild(slot);
    const logo = Mascots.create({ item: ${JSON.stringify(spec.logo || 'plain')}, mood: 'calm', size: ${LOGO_SIZE}, seed: 'logo', label: '', lean: true, shape: 'flat', jump: 'logo' });
    logo.style.setProperty('position', 'absolute');
    logo.style.setProperty('left', '0');
    logo.style.setProperty('top', '0');
    slot.appendChild(logo);
    MascotOutfits.attach(logo, { tips: 'data' });
    window.__logo = logo;
    __vt.sweep(0);
    return true;
  })()`),
  );
}
const LOGO_CLIP = { x: 0, y: 0, width: 400, height: 360 };
const MOOD_OF = { none: 'calm', night: 'sleeping', rain: 'sad', cloudy: 'awake', sunny: 'happy' };
// Puts the logo of both pages into an outfit at once, in that outfit's mood.
const wear = (o) => act(`MascotOutfits.wear(__logo, ${JSON.stringify(o)}, { animate: false, mood: ${JSON.stringify(MOOD_OF[o])} })`);
async function outfits() {
  await logoStage();
  await restingOutfits();
  await outfitChanges();
  await propClicks();
  await outfitJumps();
}
async function restingOutfits() {
  for (const o of OUTFITS) {
    await wear(o);
    await step(FRAME, 60);
    report('outfits', 'rest ' + o, (await shotDiff(LOGO_CLIP, 'outfit-' + o))());
  }
}
async function outfitChanges() {
  for (const from of OUTFITS) {
    for (const to of OUTFITS) {
      if (from === to) continue;
      await wear(from);
      await step(FRAME, 40);
      const info = await act(
        `(() => { const r = MascotOutfits.play(__logo, ${JSON.stringify(from)}, ${JSON.stringify(to)}, { mood: ${JSON.stringify(MOOD_OF[to])} }); return r ? { ms: r.ms, name: r.name } : null; })()`,
      );
      if (JSON.stringify(info[0]) !== JSON.stringify(info[1]))
        report(
          'outfits',
          `${from}>${to} scene`,
          { n: 1, any: 1, clear: 1, max: 255, mean: 1 },
          ` before ${JSON.stringify(info[0])} after ${JSON.stringify(info[1])}`,
        );
      const ms = (info[0] && info[0].ms) || 1600;
      for (let t = 0; t <= ms + 400; t += 50) {
        report('outfits', `${from}>${to} ${t}ms`, (await shotDiff(LOGO_CLIP, `transition-${from}-${to}-${t}`))());
        await step(10, 5);
      }
    }
  }
}
async function propClicks() {
  // The props as sets (their order in the pack is not a difference).
  const props = (await A.ev(`MascotOutfits.props.map((p) => [p.outfit, p.name])`)).sort((x, y) => (x[1] < y[1] ? -1 : 1));
  const propsB = (await B.ev(`MascotOutfits.props.map((p) => [p.outfit, p.name])`)).sort((x, y) => (x[1] < y[1] ? -1 : 1));
  if (JSON.stringify(props) !== JSON.stringify(propsB))
    report(
      'outfits',
      'the props',
      { n: 1, any: 1, clear: 1, max: 255, mean: 1 },
      ` before ${JSON.stringify(props)} after ${JSON.stringify(propsB)}`,
    );
  // Each prop clicked twice (a switch turns off, then on again).
  for (const [o, prop] of props.flatMap((x) => [x, x])) {
    await wear(o);
    await step(FRAME, 20);
    const got = await act(`MascotOutfits.poke(__logo, ${JSON.stringify(prop)})`);
    if (got[0] !== got[1]) report('outfits', `poke ${prop} returns`, { n: 1, any: 1, clear: 1, max: 255, mean: 1 });
    for (let t = 0; t <= 1700; t += 50) {
      report('outfits', `poke ${prop} ${t}ms`, (await shotDiff(LOGO_CLIP, `prop-${prop}-${t}`))());
      await step(10, 5);
    }
  }
}
// The logo's jump in each outfit.
async function outfitJumps() {
  for (const o of OUTFITS) {
    await wear(o);
    await step(FRAME, 30);
    await act(`Mascots.celebrate(__logo)`);
    for (let t = 0; t <= 1100; t += 50) {
      report('outfits', `jump in ${o} ${t}ms`, (await shotDiff(LOGO_CLIP, `logojump-${o}-${t}`))());
      await step(10, 5);
    }
  }
}

let A, B;
const beforeBin = opt('before', ''),
  afterBin = opt('after', '');
async function main() {
  const sa = await serve(beforeBin, opt('before-config', ''));
  const sb = await serve(afterBin, opt('after-config', ''));
  const chrome = startGroup(
    chromePath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--user-data-dir=' + path.join(work, 'chrome'),
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--disable-component-update',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--hide-scrollbars',
      '--mute-audio',
      // Software drawing in one thread, so the same page is drawn the same way every time.
      '--disable-gpu',
      '--disable-gpu-compositing',
      '--disable-gpu-rasterization',
      '--disable-partial-raster',
      '--num-raster-threads=1',
      '--disable-lcd-text',
      '--force-color-profile=srgb',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
    guard,
  );
  const dm = await waitForLine(chrome.stderr, /DevTools listening on (ws:\/\/\S+)/, 20000);
  cdp = await CDP.connect(dm[1]);
  const page = opt('page', '');
  A = await openPage(sa.base + page);
  B = await openPage(sb.base + page);
  if (opt('before-theme', '')) await injectTheme(A, opt('before-theme', ''));
  if (opt('after-theme', '')) await injectTheme(B, opt('after-theme', ''));
  const fns = { statics, jump, hover, react, follow, spin, favicon, outfits };
  for (const name of PART_NAMES) {
    if (!PARTS.has(name)) continue;
    const before = bad,
      all = total,
      t0 = Date.now();
    await fns[name]();
    console.log(`-- ${name}: ${total - all} compared, ${bad - before} different (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  }
}

main()
  .then(
    () => {
      console.log(
        `\n${total} compared, ${total - bad} identical, ${bad} different (${unstable} frames drawn unsteadily by Chrome itself, compared by their closest captures)`,
      );
      if (outDir) writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results));
      return bad ? 1 : 0;
    },
    (err) => {
      console.error('error: ' + ((err && err.stack) || err));
      return 2;
    },
  )
  .then(async (code) => {
    try {
      if (cdp) await Promise.race([cdp.send('Browser.close'), sleep(1500)]);
    } catch {
      /* closing anyway */
    }
    await guard.close();
    process.exit(code);
  });
