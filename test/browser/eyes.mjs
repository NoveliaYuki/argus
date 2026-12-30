#!/usr/bin/env node
// Headless browser check of the slimes' eyes following the pointer: every slime with open eyes outside the
// agents canvas turns its eyes to the pointer within about 150 ms, smoothly (no step back, no overshoot);
// the slimes drawn on the agents canvas keep their eyes still; shut or undrawn eyes do not follow; under
// reduced motion the eyes face the pointer without animated travel.
//
//   node test/browser/eyes.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It runs on the slimes library page (a dozen of slimes of every face, drawn by the engine) and on the
// Agents canvas in its Slimes look (the canvas slimes and the logo of the top bar), with a real mouse and
// the real clock: the page samples the eyes' offset (--m-lx / --m-ly on the .m-look group) on every frame.

import { Harness, sleep } from './lib/harness.mjs';

const MAX_90_MS = 150; // nine tenths of the way, counted from the pointer's move
const SLACK_MS = 10; // the page's sampling grain; the measured follow is about 101 ms, so a follow past about 150 ms fails

// In the page: the offset of one slime's eyes, and a recorder of it frame by frame from the next move.
const PROBE = `(() => {
  window.__eyes = {
    of(m) {
      const g = m.querySelector('.m-look');
      if (!g) return null;
      return [parseFloat(g.style.getPropertyValue('--m-lx')) || 0, parseFloat(g.style.getPropertyValue('--m-ly')) || 0];
    },
    record(m, ms) {
      const rec = { t0: 0, samples: [] };
      const first = (e) => { if (!rec.t0) rec.t0 = performance.now(); };
      document.addEventListener('pointermove', first, { capture: true, once: true });
      const end = performance.now() + ms;
      window.__eyes.rec = rec;
      const tick = () => {
        rec.samples.push([performance.now(), ...(window.__eyes.of(m) || [0, 0])]);
        if (performance.now() < end) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      return rec;
    }
  };
})()`;

// From the move: when 90 % of the way to the final offset is done, the furthest and the step back.
function trace(rec) {
  const s = rec.samples.filter((p) => p[0] >= rec.t0);
  const a = rec.samples.filter((p) => p[0] < rec.t0).pop() || [0, 0, 0];
  const f = s[s.length - 1];
  const dx = f[1] - a[1],
    dy = f[2] - a[2],
    len2 = dx * dx + dy * dy || 1;
  const prog = s.map((p) => ((p[1] - a[1]) * dx + (p[2] - a[2]) * dy) / len2);
  const i90 = prog.findIndex((q) => q >= 0.9);
  let back = 0,
    top = 0;
  prog.forEach((q) => {
    top = Math.max(top, q);
  });
  for (let i = 1; i < prog.length; i++) back = Math.max(back, prog[i - 1] - prog[i]);
  return {
    travel: Math.sqrt(len2),
    ms90: i90 < 0 ? Infinity : s[i90][0] - rec.t0,
    over: (top - 1) * Math.sqrt(len2),
    back: back * Math.sqrt(len2),
    from: a.slice(1),
    to: f.slice(1),
    frames: s.length,
  };
}

// Opens the slimes library page at a local hour about noon, with the eyes' recorder in it.
async function openLibrary(h, srv) {
  // The logo sleeps at night (21:00 to 08:00) with its eyes shut: the page's time zone is chosen so that it
  // is about noon there whenever the check runs. Only the local hour moves, not the clock itself.
  const off = 12 - new Date().getUTCHours();
  await h.page('Emulation.setTimezoneOverride', { timezoneId: 'Etc/GMT' + (off > 0 ? '-' : '+') + Math.abs(off) });

  await h.page('Page.addScriptToEvaluateOnNewDocument', { source: PROBE });

  await h.page('Page.navigate', { url: srv.base + '#/slimes-catalogue' });
  h.check(
    'the library page opens',
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && document.body.dataset.section === 'slimes-catalogue' && document.querySelectorAll('.cat-tile .mascot').length > 20 && !!window.__eyes`,
      25000,
    ),
  );
  await sleep(800);
}

// What the checks on the library page share: one slime with open eyes and the moves of the pointer to it.
function context(h) {
  const E = (x) => h.evaluate(x);
  // The slimes on show: the ones with open eyes (a face with an eye group) and the others.
  const pick = (open) =>
    E(`(() => {
    const m = [...document.querySelectorAll('.cat-tile .mascot')].find((n) => {
      const f = n.dataset.face;
      const has = ['bright', 'calm', 'sad'].includes(f) && !!n.querySelector('.m-look') && !n.classList.contains('m-flat');
      return ${open ? 'has' : "['sleep', 'happy'].includes(f)"} && n.getClientRects().length;
    });
    if (!m) return null;
    m.setAttribute('data-eyes-probe', '1');
    m.scrollIntoView({ block: 'center' });
    return true;
  })()`);
  const S = `document.querySelector('[data-eyes-probe]')`;
  const geo = () =>
    E(`(() => { const r = ${S}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.67, r.width]; })()`);

  // Moves the pointer to (x, y) in one event and returns the eyes' offsets frame by frame from that move.
  const jump = async (x, y, ms = 700) => {
    await E(`window.__eyes.record(${S}, ${ms})`);
    await sleep(40);
    await h.mouse('mouseMoved', x, y, { button: 'none' });
    h.pointer = [x, y];
    await sleep(ms);
    return E(`window.__eyes.rec`);
  };
  return { h, E, pick, geo, jump };
}

// A pointer that jumps: the eyes move to it in time, smoothly, and face it.
async function eyesFollow({ h, geo, jump }) {
  const [cx, cy, w] = await geo();
  await jump(cx - 0.9 * w, cy - 0.2 * w, 600);
  const t1 = trace(await jump(cx + 0.9 * w, cy + 0.5 * w));
  const note = JSON.stringify({
    ms90: Math.round(t1.ms90),
    travel: +t1.travel.toFixed(2),
    over: +t1.over.toFixed(3),
    back: +t1.back.toFixed(3),
    frames: t1.frames,
  });
  console.log('measured: ' + note);
  h.check('the eyes of a slime with open eyes move to a pointer that jumped', t1.travel > 2, note);
  h.check('they are nine tenths of the way within ' + MAX_90_MS + ' ms of the move', t1.ms90 <= MAX_90_MS + SLACK_MS, note);
  h.check('they do not overshoot the pointer, nor step back (smooth)', t1.over < 0.06 && t1.back < 0.06, note);
  const face = t1.to;
  const ex = cx + 0.9 * w - cx,
    ey = cy + 0.5 * w - cy;
  const ang = (Math.abs(Math.atan2(face[1], face[0]) - Math.atan2(ey, ex)) * 180) / Math.PI;
  h.check('the eyes face the pointer (within 15 degrees)', ang < 15, ang.toFixed(1) + ' degrees');
}

// Every slime on show: the ones with open eyes face the pointer, the others keep still.
function survey(E, px, py) {
  return E(`(() => {
  const out = { open: [], shut: [] };
  for (const m of document.querySelectorAll('.cat-tile .mascot')) {
    const r = m.getBoundingClientRect();
    if (!r.width || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
    const o = window.__eyes.of(m), f = m.dataset.face;
    const open = ['bright', 'calm', 'sad'].includes(f) && !!o && !m.classList.contains('m-hover');
    const dx = ${px} - (r.left + r.width / 2), dy = ${py} - (r.top + r.height * 0.67);
    const len = o ? Math.hypot(o[0], o[1]) : 0;
    const ang = o && len ? Math.abs(Math.atan2(o[1], o[0]) - Math.atan2(dy, dx)) * 180 / Math.PI : 180;
    (open ? out.open : out.shut).push({ face: f, item: m.dataset.item, len: +len.toFixed(2), ang: +Math.min(ang, 360 - ang).toFixed(1) });
  }
  return out;
})()`);
}

// A pointer at rest on a free spot, looked at by all of them; returns the spot and what was seen.
async function everyEye({ h, E }) {
  const free = await E(`(() => {
    const rs = [...document.querySelectorAll('.cat-tile .mascot')].map((m) => m.getBoundingClientRect());
    for (let y = 60; y < innerHeight; y += 40) for (let x = 300; x < innerWidth; x += 40) {
      if (!rs.some((r) => x > r.left - 6 && x < r.right + 6 && y > r.top - 6 && y < r.bottom + 6)) return [x, y];
    }
    return null;
  })()`);
  await h.move(free[0], free[1], 1);
  await sleep(700);
  const sv = await survey(E, free[0], free[1]);
  const bad = sv.open.filter((s) => s.len < 0.5 || s.ang > 15);
  h.check(
    'every visible slime with open eyes faces the pointer (' + sv.open.length + ' of them)',
    sv.open.length >= 6 && bad.length === 0,
    JSON.stringify(bad.slice(0, 4)),
  );
  const stir = sv.shut.filter((s) => s.len > 0.05);
  h.check(
    'slimes with shut eyes or none keep still (' + sv.shut.length + ' of them)',
    sv.shut.length >= 3 && stir.length === 0,
    JSON.stringify(stir.slice(0, 4)),
  );
  return { free, sv };
}

// Reduced motion: the eyes face the pointer at once, with no travel between.
async function reducedMotion({ h, geo, jump }) {
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(300);

  const [rx, ry, rw] = await geo();
  await jump(rx - 0.9 * rw, ry, 400);
  const rm = await jump(rx + 0.9 * rw, ry + 0.4 * rw, 400);
  const rt = trace(rm);
  const mid = rm.samples
    .filter((p) => p[0] >= rm.t0)
    .filter((p) => Math.abs(p[1] - rt.to[0]) > 0.15 * rt.travel && Math.abs(p[1] - rt.from[0]) > 0.15 * rt.travel).length;
  const rnote = JSON.stringify({ ms90: Math.round(rt.ms90), travel: +rt.travel.toFixed(2), between: mid });
  h.check('under reduced motion the eyes still face the pointer', rt.travel > 2, rnote);
  h.check('under reduced motion they get there without animated travel (no frame between)', rt.ms90 <= 60 && mid === 0, rnote);
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
}

// Left alone, the pointer is still looked at.
async function stillLookedAt({ h, E }, { free, sv }) {
  await h.move(free[0], free[1], 1);
  await sleep(4000);
  const rest = await survey(E, free[0], free[1]);
  h.check(
    'a pointer at rest is still looked at after 4 s',
    rest.open.length === sv.open.length && rest.open.every((s) => s.len >= 0.5 && s.ang <= 15),
    JSON.stringify(rest.open.filter((s) => s.len < 0.5 || s.ang > 15).slice(0, 4)),
  );
}

// The Agents canvas in its Slimes look: the canvas slimes keep their eyes still, the logo's follow.
async function canvasEyes(h, srv) {
  const E = (x) => h.evaluate(x);
  await E(`localStorage.setItem('agent-monitor.look', '"slimes"')`);
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.page('Page.navigate', { url: srv.base });
  h.check(
    'the Agents canvas opens in the Slimes look',
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && document.body.dataset.section === 'agents' && !!document.querySelector('.ag-cv[data-skin="slimes"]') && document.querySelectorAll('.ag-box .mascot').length > 5 && !!window.__eyes`,
      25000,
    ),
  );
  await sleep(1500);
  const spot = await E(`(() => {
    const rs = [...document.querySelectorAll('.mascot')].map((m) => m.getBoundingClientRect());
    for (let y = 300; y < innerHeight; y += 30) for (let x = 400; x < innerWidth; x += 30) {
      if (!rs.some((r) => x > r.left - 8 && x < r.right + 8 && y > r.top - 8 && y < r.bottom + 8)) return [x, y];
    }
    return null;
  })()`);
  h.check('a free spot for the pointer is on the canvas', !!spot);
  await h.move(spot[0], spot[1], 3);
  await sleep(900);
  const cv = await E(`(() => {
    const row = (m) => { const o = window.__eyes.of(m), r = m.getBoundingClientRect(); return { face: m.dataset.face, len: o ? Math.hypot(o[0], o[1]) : 0, on: r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth }; };
    const logo = document.querySelector('#logo-slot .mascot');
    return { canvas: [...document.querySelectorAll('.ag-box .mascot')].map(row).filter((r) => r.on), logo: logo ? row(logo) : null };
  })()`);
  const openCv = cv.canvas.filter((r) => ['bright', 'calm', 'sad'].includes(r.face));
  h.check(
    'canvas slimes with open eyes are on show (' + openCv.length + ')',
    openCv.length >= 3,
    JSON.stringify(cv.canvas.map((r) => r.face)),
  );
  h.check(
    'their eyes stay still: no canvas slime follows the pointer',
    cv.canvas.every((r) => r.len < 0.05),
    JSON.stringify(cv.canvas.filter((r) => r.len >= 0.05)),
  );
  h.check("the top bar's logo (not a canvas slime) does follow", !!cv.logo && cv.logo.len > 0.5, JSON.stringify(cv.logo));
}

Harness.main(async (h) => {
  const bin = h.build();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false, ignoreLog: (t) => t.includes('/api/v3/memory/graph') || t.includes('/api/stacks') });
  await h.viewport(1512, 982);
  await openLibrary(h, srv);

  const c = context(h);
  h.check('a slime with open eyes is on the page', (await c.pick(true)) === true);
  await sleep(300);
  await eyesFollow(c);
  const seen = await everyEye(c);
  await reducedMotion(c);
  await stillLookedAt(c, seen);
  await canvasEyes(h, srv);

  h.check('no console error', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
});
