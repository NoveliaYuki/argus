#!/usr/bin/env node
// Every special click of web/slimes/README.md ("Special clicks"), with real
// mouse and keyboard input while the canvas paints the slime, as in the app:
// the body and everything worn jump with hearts and open nothing, the card
// beside the slime opens the details, each prop of the logo does its own
// thing (and Enter on it the same), the lamp and the candle change the light.
// The check fails when a design or a prop of a pack is not in that list.
// Then the whole picture of the slimes on the diagram: a click on a drawn
// pixel never opens the details, whatever is drawn there. Last, taps of a
// finger at two phone sizes.
//
//   node test/browser/clicks.mjs [--out DIR] [--chrome PATH] [--theme light]
//   (--logo, --designs, --again, --area, --far or --phone: that part alone)

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Harness, repo, sleep, classicTree } from './lib/harness.mjs';
import { writeMovingPack } from './lib/moving-pack.mjs';
import { pressCheck } from './lib/press-check.mjs';
import { checkFarClicks } from './lib/far-clicks-check.mjs';
import { PHONES, phoneTab, fingers } from './lib/touch.mjs';

const STORE = `const S = await import('/app/store.js');`;
const AT = { night: [23, 'clear'], rain: [12, 'rain'], cloudy: [12, 'cloudy'], sunny: [12, 'clear'] };

// The first column of the list: `pack/design` or `pack/outfit.part`.
const listed = new Set(
  [...readFileSync(path.join(repo, 'web/slimes/README.md'), 'utf8').matchAll(/^\| `([a-z]+\/[a-z.-]+)` \|/gm)].map((m) => m[1]),
);

// Page helpers: a point well inside some shapes, on top of everything if there is one.
const HELPERS = `window.__c = (() => {
  const shown = (n, stop) => { let o = 1; for (let x = n; x && x !== stop; x = x.parentElement) { const c = getComputedStyle(x); if (c.display === 'none' || c.visibility === 'hidden') return false; if (!x.classList.contains('mascot') && !x.matches('svg.m-svg')) o *= Number(c.opacity); } return o > 0.3; };
  const shapes = (root, m) => [...root.querySelectorAll('path,circle,ellipse,rect,polygon,polyline,line,image,use')].filter((n) => (n.matches('.m-pic-sheet') || !n.closest('[data-hit="no"]')) && !n.closest('defs,clipPath,mask,.m-hearts,.m-shadow') && shown(n, m));
  // Of a picture's sheet only the window of its own svg is painted.
  const windowOf = (n) => n.matches('.m-pic-sheet') ? n.ownerSVGElement.viewBox.baseVal : null;
  const rectOf = (n) => {
    const b = windowOf(n), t = b && n.getScreenCTM();
    if (!t) return n.getBoundingClientRect();
    const a = new DOMPoint(b.x, b.y).matrixTransform(t), z = new DOMPoint(b.x + b.width, b.y + b.height).matrixTransform(t);
    return new DOMRect(Math.min(a.x, z.x), Math.min(a.y, z.y), Math.abs(z.x - a.x), Math.abs(z.y - a.y));
  };
  const has = (n, x, y) => {
    const t = n.getScreenCTM && n.getScreenCTM();
    if (!t || !(t.a * t.d - t.b * t.c)) return false;
    const p = new DOMPoint(x, y).matrixTransform(t.inverse());
    if (!(n instanceof SVGGeometryElement)) { const b = windowOf(n) || n.getBBox(); return p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height; }
    const c = getComputedStyle(n);
    return (c.fill !== 'none' && n.isPointInFill(p)) || (c.stroke !== 'none' && n.isPointInStroke(p));
  };
  // \`but\`: a place that will not do.
  const pointIn = (list, m, but) => {
    const rs = list.map(rectOf).filter((r) => r.width && r.height);
    if (!rs.length) return null;
    const x0 = Math.min(...rs.map((r) => r.left)), x1 = Math.max(...rs.map((r) => r.right)), y0 = Math.min(...rs.map((r) => r.top)), y1 = Math.max(...rs.map((r) => r.bottom));
    let best = null;
    for (let i = 1; i < 20; i++) for (let j = 1; j < 20; j++) {
      const x = x0 + (x1 - x0) * i / 20, y = y0 + (y1 - y0) * j / 20;
      if (!list.some((n) => has(n, x, y)) || (but && but(x, y))) continue;
      const top = document.elementFromPoint(x, y);
      // On a card, what is painted past the slime's own box counts too.
      if (!top || !(m.closest('.ag-box') || m).contains(top)) continue;
      const deep = [[-3, 0], [3, 0], [0, -3], [0, 3]].filter(([a, b]) => list.some((n) => has(n, x + a, y + b))).length;
      const score = (m.contains(top) ? 1000 : 0) + deep * 100 - Math.hypot(i - 10, j - 10);
      if (!best || score > best.score) best = { x, y, score };
    }
    return best && [best.x, best.y];
  };
  let held = [], watch = null, go = null;
  // The speed at which a held movement all but stands.
  const SLOW = 0.001;
  // Stops what was held, and watches for nothing any longer.
  const release = () => {
    watch?.disconnect();
    if (go) removeEventListener('mousedown', go, true);
    // (play() would start over one that has ended.)
    for (const a of held) {
      if (a.playbackRate === SLOW) a.playbackRate = 1;
      if (a.playState !== 'finished') a.play();
    }
    held = [];
    watch = go = null;
  };
  // Held movements go on with the next press.
  const onPress = () => {
    if (go) return;
    go = release;
    addEventListener('mousedown', go, true);
  };
  const running = (m) => m.getAnimations({ subtree: true }).filter((a) => a.playState === 'running');
  return {
    release,
    // Holds every movement of the slime as the hover hop starts, in the same turn, so no load can miss it.
    holdHop: (m) => {
      release();
      watch = new MutationObserver(() => {
        if (!m.classList.contains('m-hop')) return;
        watch.disconnect();
        held = running(m);
        for (const a of held) a.pause();
      });
      watch.observe(m, { attributeFilter: ['class'] });
    },
    // The held hop at its highest; what was held goes on with the next press.
    hopTop: () => {
      const hop = held.find((a) => a.animationName === 'm-hop');
      if (!hop) return false;
      const t = 0.36809 * hop.effect.getComputedTiming().duration;
      for (const a of held) if (a.effect.target === hop.effect.target) a.currentTime = t;
      onPress();
      return true;
    },
    state: (m) => (window.MascotGL.of(m) || { state: 'none' }).state,
    // A point of the card right of a slime's picture, level with it.
    beside: (m) => { const n = [...m.querySelectorAll('.m-pic-sheet')].find((x) => shown(x, m)); if (!n) return null; const r = rectOf(n); return [Math.max(r.right, m.getBoundingClientRect().right) + 8, r.top + r.height / 2]; },
    body: (m) => pointIn([m.querySelector('.m-jelly > path')], m),
    // The groups a slime wears or holds, by name.
    groups: (m) => [...new Set([...m.querySelectorAll('[data-item],.m-float,.m-apart,.m-free')]
      .filter((g) => shapes(g, m).length).map((g) => (g.closest('[data-item]') || g).getAttribute('data-item') || g.getAttribute('data-part') || 'item'))],
    // \`off\`: a place of it that is not on the slime's resting shape.
    group: (m, name, off) => pointIn([...m.querySelectorAll('[data-item],.m-float,.m-apart,.m-free')]
      .filter((g) => ((g.closest('[data-item]') || g).getAttribute('data-item') || g.getAttribute('data-part') || 'item') === name).flatMap((g) => shapes(g, m)), m,
      off && ((x, y) => window.Mascots.hitTest(m, x, y))),
    // The highest place of a group off the resting shape that is the pointer's.
    highest: (m, name) => {
      const list = [...m.querySelectorAll('[data-item],.m-float,.m-apart,.m-free')]
        .filter((g) => ((g.closest('[data-item]') || g).getAttribute('data-item') || g.getAttribute('data-part') || 'item') === name).flatMap((g) => shapes(g, m));
      const r = m.getBoundingClientRect(), box = m.closest('.ag-box');
      for (let y = Math.ceil(r.top) - 40; y < r.bottom; y++) for (let x = Math.ceil(r.left) - 16; x < r.right + 16; x++)
        if (list.some((n) => has(n, x, y)) && !window.Mascots.hitTest(m, x, y) && box.contains(document.elementFromPoint(x, y))) return [x, y];
      return null;
    },
    // Takes the held movements to that time, where they all but stand; one that
    // is over by then is ended, so that the slime is as after it.
    hopAt: (ms) => {
      for (const a of held) {
        if (ms >= a.effect.getComputedTiming().endTime) a.finish();
        else {
          a.currentTime = ms;
          a.playbackRate = SLOW;
          a.play();
        }
      }
      return held.length > 0;
    },
    // A place of a part, off the resting shape, where it was when the held hop
    // set out and nothing is painted now or was in the half second before: what
    // the pointer's claim still counts there is the start of the hop.
    hopStart: (m, name) => {
      const list = [...m.querySelectorAll('[data-item],.m-float,.m-apart,.m-free')]
        .filter((g) => ((g.closest('[data-item]') || g).getAttribute('data-item') || g.getAttribute('data-part') || 'item') === name).flatMap((g) => shapes(g, m));
      const anims = m.getAnimations({ subtree: true }).filter((a) => a.playState === 'running');
      const was = anims.map((a) => a.currentTime), hop = anims.find((a) => a.animationName === 'm-hop');
      if (!hop) return null;
      const r = m.getBoundingClientRect(), box = m.closest('.ag-box'), claimed = ([x, y]) => window.Mascots.claims(m, x, y, false);
      let found = [];
      hop.currentTime = 0;
      for (let y = Math.ceil(r.top) - 40; y < r.bottom + 16; y += 2) for (let x = Math.ceil(r.left) - 16; x < r.right + 16; x += 2)
        if (list.some((n) => has(n, x, y)) && !window.Mascots.hitTest(m, x, y) && box.contains(document.elementFromPoint(x, y))) found.push([x, y]);
      // (A claim counts the start of a hop only while the hop runs.)
      hop.pause();
      for (const ms of [0, 100, 200, 300, 400, 500]) {
        anims.forEach((a, i) => { a.currentTime = was[i] - ms; });
        found = found.filter((p) => !claimed(p));
      }
      anims.forEach((a, i) => { a.currentTime = was[i]; });
      hop.play();
      return found.find(claimed) || null;
    },
    // A place beside what is painted there, past the pointer's own reach and
    // within that of a near miss, off the resting shape. On whole pixels: a
    // press is told of no finer ones.
    past: (m) => {
      const r = m.getBoundingClientRect();
      for (let y = Math.ceil(r.top) - 16; y < r.top + r.height * 0.6; y += 1) for (let x = Math.ceil(r.left) - 16; x < r.right + 16; x += 1) {
        if (window.Mascots.hitTest(m, x, y) || window.Mascots.claims(m, x, y, false) || !window.Mascots.claims(m, x, y, true)) continue;
        if (m.closest('.ag-box').contains(document.elementFromPoint(x, y))) return [x, y];
      }
      return null;
    },
    // (Every painted shape: a click counts on those the hover leaves out too.)
    part: (m, name) => pointIn([...m.querySelectorAll('.mo-worn [data-part="' + name + '"] :is(path,circle,ellipse,rect,polygon,polyline,line)')].filter((n) => !n.closest('defs,clipPath,mask')), m),
    // A point of a worn part that lies under its own prop's button.
    under: (m, name, btn) => { for (const n of m.querySelectorAll('.mo-worn [data-part="' + name + '"] path')) { if (!n.getTotalLength) continue; for (let i = 0; i < 40; i++) { const q = n.getPointAtLength(n.getTotalLength() * i / 40).matrixTransform(n.getScreenCTM()); if (document.elementFromPoint(q.x, q.y) === btn) return [q.x, q.y]; } } return null; },
    // What the click on the slime came to: the jump, the hearts, nothing opened.
    async jumped(m, hash) {
      const j = m.querySelector('.m-jump');
      let moved = false, hearts = false;
      for (let i = 0; i < 60 && !(moved && hearts); i++) {
        await new Promise((r) => requestAnimationFrame(r));
        const t = getComputedStyle(j).transform;
        if (t !== 'none' && t !== 'matrix(1, 0, 0, 1, 0, 0)') moved = true;
        if ([...m.querySelectorAll('.m-heart')].some((n) => Number(getComputedStyle(n).opacity) > 0.2)) hearts = true;
      }
      return { joy: m.classList.contains('m-joy'), moved, hearts, drawn: getComputedStyle(m.querySelector('svg')).opacity === '1', nothingOpened: location.hash === hash };
    }
  };
})(); true`;
const good = (r) => r.joy && r.moved && r.hearts && r.drawn && r.nothingOpened;

async function logoBody(t, outfit) {
  const { h, M, pack, painted, slime } = t;
  const took = await painted();
  const body = await slime('the body', `window.__c.body(${M})`);
  h.check(
    `${pack}/${outfit}: a click on the body, painted by the canvas, jumps with hearts and opens nothing`,
    took && body.was === 'gl' && good(body) && body.ev === 'jump',
    JSON.stringify(body),
  );
}

async function wornPart(t, outfit, q) {
  const { h, M, pack, painted, slime } = t;
  const name = outfit + '.' + q.name;
  await sleep(1600);
  await painted();
  const r = await slime(name, `window.__c.part(${M}, '${name}')`);
  h.check(
    `${pack}/${name}: a click on it jumps with hearts and opens nothing (it has no click of its own)`,
    r.was === 'gl' && good(r) && r.ev === 'jump',
    JSON.stringify(r),
  );
}

// A worn part that shows with its switch turned: under the prop's button, and the prop's.
async function switchedPart(t, outfit, q) {
  const { h, E, M, pack, painted } = t;
  const name = outfit + '.' + q.name;
  const btn = `document.querySelector('.mo-btn-${q.switch}')`;
  const press = async (at) => {
    await h.click(at[0], at[1]);
    await sleep(1200);
  };
  await sleep(1600);
  await painted();
  await press(await E(`(() => { const b = ${btn}.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`));
  await painted();
  const at = await E(`window.__c.under(${M}, '${name}', ${btn})`);
  await E(`window.__ev.splice(0); true`);
  if (at) await press(at);
  const r = await E(
    `({ ev: window.__ev.splice(0).join(), sw: ${M}.getAttribute('data-switch-${q.switch}'), joy: ${M}.classList.contains('m-joy') })`,
  );
  h.check(
    `${pack}/${name}: a click on it, once open, is the ${q.switch}'s: it folds, no jump`,
    !!at && r.ev === 'prop:' + q.switch && r.sw === q.when.replace(/^on$|^off$/, (w) => (w === 'on' ? 'off' : 'on')) && !r.joy,
    JSON.stringify({ at, r }),
  );
}

async function logoProp(t, outfit, q) {
  const { h, E, M, def, painted } = t;
  const prop = q.name,
    p = def.props[prop],
    name = outfit + '.' + prop;
  await sleep(1600);
  const hash = await E(`location.hash`);
  const sw = `(${M}.getAttribute('data-switch-${prop}') || '${p.initial === 'off' ? 'off' : 'on'}')`;
  // What is seen of the prop's own thing, at its click.
  const doing = `(async () => {
        const m = ${M}, L = document.querySelector('.mo-props');
        let playing = false, drinking = false, moving = 0, drawn = false;
        for (let i = 0; i < 90; i++) {
          await new Promise((r) => requestAnimationFrame(r));
          playing = playing || L.getAttribute('data-prop-playing') === '${prop}';
          drinking = drinking || Mascots.sipping(m);
          const n = [...L.querySelectorAll('*'), ...m.querySelectorAll('.mo-worn *')].flatMap((e) => e.getAnimations()).filter((a) => !(a instanceof CSSAnimation) && a.playState === 'running').length;
          moving = Math.max(moving, n);
          if (n && window.__c.state(m) !== 'gl') drawn = true;
        }
        return { playing, drinking, moving, drawn, joy: m.classList.contains('m-joy'), nothingOpened: location.hash === '${hash}' };
      })()`;
  const did = (r, ev) =>
    r.nothingOpened && !r.joy && ev === 'prop:' + prop && (p.switch || (r.playing && r.moving > 0 && r.drawn)) && (!p.drink || r.drinking);
  const trigger = async (how) => {
    await painted();
    const was = await E(`window.__c.state(${M})`),
      before = await E(sw);
    await E(`window.__ev.splice(0); true`);
    const at = await E(
      `(() => { const b = document.querySelector('.mo-btn-${prop}').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`,
    );
    if (how === 'click') await h.click(at[0], at[1]);
    else {
      await E(`document.querySelector('.mo-btn-${prop}').focus(); true`);
      await h.key('Enter');
    }
    const r = await E(doing);
    const ev = (await E(`window.__ev.splice(0)`)).join();
    await sleep((p.ms || 0) + 400);
    return Object.assign(r, { was, ev, before, after: await E(sw) });
  };
  const one = { name, prop, p, trigger, did };
  if (p.switch) await switchProp(t, one);
  else await plainProp(t, one);
}

async function switchProp({ h, pack, painted, light }, { name, prop, trigger, did }) {
  await painted();
  const l0 = await light(prop);
  const c1 = await trigger('click');
  await painted();
  const l1 = await light(prop);
  const c2 = await trigger('Enter');
  await painted();
  const l2 = await light(prop);
  h.check(
    `${pack}/${name}: a click turns it ${c1.after} and Enter turns it back ${c2.after}; no jump, nothing opens`,
    c1.was === 'gl' && did(c1, c1.ev) && did(c2, c2.ev) && c1.after !== c1.before && c2.after === c1.before,
    JSON.stringify({ c1, c2 }),
  );
  h.check(
    `${pack}/${name}: the picture round it changes its light with the switch and comes back (${l0}, ${l1}, ${l2})`,
    Math.abs(l1 - l0) > 0.8 && Math.abs(l2 - l0) < Math.abs(l1 - l0) / 2,
    JSON.stringify([l0, l1, l2]),
  );
}

async function plainProp({ h, pack }, { name, prop, p, trigger, did }) {
  const c1 = await trigger('click');
  h.check(
    `${pack}/${name}: a click plays the ${prop} alone${p.drink ? ' (the sip)' : ''}: no jump, nothing opens`,
    c1.was === 'gl' && did(c1, c1.ev),
    JSON.stringify(c1),
  );
  const c2 = await trigger('Enter');
  h.check(`${pack}/${name}: Enter on it does the same as the click`, did(c2, c2.ev), JSON.stringify(c2));
}

// What the checks of one logo share: its outfits, the canvas that paints it, its light and a click on it.
function logoTools(h, M) {
  const E = (x) => h.evaluate(x);
  const wear = (o) =>
    E(`(async () => { ${STORE}
    const d = new Date(); d.setHours(${AT[o][0]}, 0, 0, 0); window.__amFrozen = d.getTime();
    const st = JSON.parse(JSON.stringify(S.store.state));
    st.weather = { label: 'Harbourtown', condition: '${AT[o][1]}', mood: '', day: true, at: new Date().toISOString() };
    S.inject('state', st); document.dispatchEvent(new Event('visibilitychange')); MascotOutfits.finish(${M}); return true; })()`);
  // The pointer away, the slime handed to the canvas: every click starts from there.
  const painted = async () => {
    await h.move(700, 600, 3);
    await E(`document.activeElement && document.activeElement.blur(); true`);
    return h.until(`window.__c.state(${M}) === 'gl'`, 12000, 50);
  };
  // How light the picture is round a prop, as it is on the screen.
  const light = async (prop) => {
    const r = await E(
      `(() => { const b = document.querySelector('.mo-btn-${prop}').getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; })()`,
    );
    const shot = await h.page('Page.captureScreenshot', { format: 'png', clip: Object.assign(r, { scale: 1 }) });
    return E(`(async () => { const b = await createImageBitmap(new Blob([Uint8Array.from(atob('${shot.data}'), (c) => c.charCodeAt(0))], { type: 'image/png' }));
      const c = new OffscreenCanvas(b.width, b.height).getContext('2d'); c.drawImage(b, 0, 0);
      const d = c.getImageData(0, 0, b.width, b.height).data; let s = 0;
      for (let i = 0; i < d.length; i += 4) s += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      return Math.round(s / (d.length / 4) * 100) / 100; })()`);
  };
  const slime = async (name, at) => {
    const hash = await E(`location.hash`);
    const was = await E(`window.__c.state(${M})`);
    const p = await E(at);
    if (!p) return { was, no: 'no point to click on ' + name };
    await E(`window.__ev.splice(0); true`);
    await h.click(p[0], p[1]);
    const r = await E(`window.__c.jumped(${M}, '${hash}')`);
    return Object.assign(r, { was, ev: (await E(`window.__ev.splice(0)`)).join() });
  };
  return { wear, painted, light, slime };
}

// The page of a pack's logo, its clicks noted and its data held.
async function openLogo(h, pack, theme) {
  const E = (x) => h.evaluate(x);
  const cfg = path.join(h.work, 'clicks-' + pack + '.json');
  writeFileSync(
    cfg,
    JSON.stringify(
      Object.assign(
        { version: 1, source: { kind: 'demo' }, logo: { outfits: true }, bots: [{ id: 'keeper', name: 'Keeper' }] },
        theme ? { theme } : {},
      ),
    ),
  );
  const srv = await h.serve(h.bin, ['-config', cfg, '-no-containers']);
  await h.viewport(1470, 900);
  await h.load(srv.base);
  await E(HELPERS);
  await E(
    `(async () => { ${STORE} S.holdForTest(true); window.__ev = []; document.addEventListener('mascotclick', () => window.__ev.push('jump')); document.addEventListener('outfitprop', (e) => window.__ev.push('prop:' + e.detail.prop)); return true; })()`,
  );
  return srv;
}

// Every part the logo wears and every prop is in the list of special clicks.
function listedParts(h, pack, def) {
  const want = Object.entries(def.outfits).flatMap(([o, x]) =>
    [...(x.worn || []), ...(x.props || []).filter((q) => def.props[q.name])].map((q) => pack + '/' + o + '.' + q.name),
  );
  h.check(
    `${pack} pack: every part the logo wears and every prop is in the list of special clicks`,
    want.every((k) => listed.has(k)),
    want.filter((k) => !listed.has(k)).join(' '),
  );
}

// A press on the logo, and one on a link of the bar, with something happening before the release.
async function logoPresses(h, pack, M) {
  const E = (x) => h.evaluate(x);
  await E(
    `window.__presses = { jump: 0, open: 0 }; document.addEventListener('mascotclick', () => window.__presses.jump++); document.querySelector('.rail-link[href="#/usage"]').addEventListener('click', (e) => { e.preventDefault(); window.__presses.open++; }); true`,
  );
  await pressCheck(h, pack + "'s logo", {
    el: M,
    at: `window.__c.body(${M})`,
    count: `window.__presses.jump`,
    anew: `const was = n.dataset.item; Mascots.setItem(n, was === 'plain' ? 'none' : 'plain'); Mascots.setItem(n, was)`,
  });
  const link = `document.querySelector('.rail-link[href="#/usage"]')`;
  await pressCheck(h, 'a link of the bar', {
    el: link,
    at: `(() => { const r = ${link}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    count: `window.__presses.open`,
  });
}

// The logo and its outfits, with the given pack.
async function logo(h, pack, theme) {
  const E = (x) => h.evaluate(x);
  const M = `document.querySelector('.logo')`;
  const srv = await openLogo(h, pack, theme);
  const { wear, painted, light, slime } = logoTools(h, M);

  const def = await E(`Mascots.themeData().logo`);
  listedParts(h, pack, def);
  await logoPresses(h, pack, M);

  const t = { h, E, M, pack, def, painted, slime, light };
  for (const [outfit, x] of Object.entries(def.outfits)) {
    await wear(outfit);
    await sleep(400);
    await logoBody(t, outfit);
    for (const q of (x.worn || []).filter((w) => !w.switch)) await wornPart(t, outfit, q);
    for (const q of (x.worn || []).filter((w) => w.switch)) await switchedPart(t, outfit, q);
    for (const q of (x.props || []).filter((n) => def.props[n.name])) await logoProp(t, outfit, q);
  }
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.stopChild(srv.child);
}

// A part on the move may have no free point at one moment.
async function findPoint(E, at) {
  let p = await E(at);
  for (let i = 0; !p && i < 10; i++) {
    await sleep(150);
    p = await E(at);
  }
  return p;
}

async function onePart(d, part, dress, pictures) {
  const { h, E, M, back } = d;
  // A slime that still jumps from the click before takes no hop.
  await h.until(`!${M}.classList.contains('m-joy')`, 5000, 50);
  const took = await dress();
  const at = part ? `window.__c.group(${M}, '${part}')` : `window.__c.body(${M})`;
  // The canvas may hand a slime back for a moment to read it again.
  // Asked and answered in one step: between two it may be handed back again.
  const was = !pictures && (await h.until(`window.__c.state(${M}) === 'gl'`, 8000, 30)) ? 'gl' : await E(`window.__c.state(${M})`);
  // The pointer follows the hover hop, held at its highest: the part is aimed at
  // and pressed where it then stays, however late the press comes.
  try {
    const no = await raise(d, at, pictures);
    if (no) return { part, no };
    const p = await findPoint(E, at);
    if (!p) return { part, no: 'no point at the top' };
    await h.click(p[0], p[1]);
  } finally {
    await E(`window.__c.release()`);
  }
  const came = Object.assign({ part: part || 'body', took, was }, await E(`window.__c.jumped(${M}, '#/agents')`));
  if (!(await E(`location.hash === '#/agents'`))) await back();
  return came;
}

// The designs with a part the hover hop carries off the slime's resting shape.
// Those of the others stay on it: there is nothing to follow.
const RISES = new Set(['beret', 'fins', 'gear', 'glasses', 'glowfin', 'hardhat', 'moons', 'pinwheel', 'sprig', 'star']);

// The pointer comes onto a part and its hover hop is held at its highest; says
// what stopped that, if anything did. A picture starts no hover: the pointer
// comes to it from the body.
async function raise({ h, E, M }, at, pictures) {
  const from = await findPoint(E, pictures ? `window.__c.body(${M})` : at);
  if (!from) return 'no point';
  await E(`window.__c.holdHop(${M})`);
  await h.move(from[0], from[1], 2);
  if (!(await h.until(`window.__c.hopTop()`, 2000, 20))) return 'no hop';
  // A part on a spring follows the body up.
  await sleep(300);
  return '';
}

const hovered = ({ E, M }) => E(`${M}.classList.contains('m-over')`);

// The pointer on a part follows it up the hover hop, off the slime's resting
// shape: the slime stays hovered, so the part stays up, and the click on it
// there jumps.
async function followed(d, part, dress, pictures) {
  const { h, E, M, back } = d;
  // A slime that still jumps from the click before takes no hop.
  await h.until(`!${M}.classList.contains('m-joy')`, 5000, 50);
  await dress();
  try {
    const no = await raise(d, `window.__c.group(${M}, '${part}')`, pictures);
    if (no) return { part, no };
    // (A tip a pixel wide is between the places group() tries.)
    const up = await findPoint(E, `window.__c.group(${M}, '${part}', true) || window.__c.highest(${M}, '${part}')`);
    if (!up) return { part, no: 'it did not leave the resting shape' };
    // In one step: a held hop was nowhere a moment ago.
    await h.move(up[0], up[1], 1);
    const stayed = await hovered(d);
    await h.click(up[0], up[1]);
    const came = Object.assign({ part, stayed }, await E(`window.__c.jumped(${M}, '#/agents')`));
    if (!(await E(`location.hash === '#/agents'`))) await back();
    return came;
  } finally {
    await E(`window.__c.release()`);
  }
}

// Where the highest painted place of a part is that the hover hop, held at its
// highest, has off the resting shape; null when all of it stays on it.
async function stayedOn(d, part, dress, pictures) {
  const { h, E, M } = d;
  await h.until(`!${M}.classList.contains('m-joy')`, 5000, 50);
  await dress();
  try {
    const no = await raise(d, `window.__c.group(${M}, '${part}')`, pictures);
    return no ? { part, no } : { part, off: await E(`window.__c.highest(${M}, '${part}')`) };
  } finally {
    await E(`window.__c.release()`);
  }
}

async function followedParts(d, pack, design, worn, dress, pictures) {
  const parts = worn.filter((part) => RISES.has(part));
  const others = worn.filter((part) => !RISES.has(part));
  const stays = [];
  for (const part of others) stays.push(await stayedOn(d, part, dress, pictures));
  if (stays.length)
    d.h.check(
      `${pack}/${design}: the hover hop keeps ${others.join(', ')} on the resting shape`,
      stays.every((r) => !r.no && !r.off),
      JSON.stringify(stays.filter((r) => r.no || r.off)),
    );
  parts.forEach((part) => d.met.add(part));
  if (!parts.length) return;
  const rows = [];
  for (const part of parts) rows.push(await followed(d, part, dress, pictures));
  d.h.check(
    `${pack}/${design}: the pointer that follows ${parts.join(', ')} up the hover hop, off the resting shape, keeps the hover, and its click jumps`,
    rows.every((r) => !r.no && r.stayed && good(r)),
    JSON.stringify(rows.filter((r) => r.no || !(r.stayed && good(r)))),
  );
}

// The page's clock, stopped and going again.
const STOP_CLOCK = `(() => { const at = performance.now(); performance.now = () => at; return true; })()`;
const START_CLOCK = `(delete performance.now, true)`;

// From the raised part the pointer goes to a place beside it that only a near
// miss would give the slime: `lay` may put something of the card there first.
// A press 'at once' comes with the page's clock stopped from before the hover
// ends: however long the run takes, no time has passed for the slime.
async function leftFrom(d, part, dress, lay, press) {
  const { h, E, M } = d;
  await h.until(`!${M}.classList.contains('m-joy')`, 5000, 50);
  await dress();
  try {
    const no = await raise(d, `window.__c.group(${M}, '${part}')`);
    if (no) return { no };
    const up = await findPoint(E, `window.__c.group(${M}, '${part}', true)`);
    if (!up) return { no: 'it did not leave the resting shape' };
    await h.move(up[0], up[1], 1);
    const on = await hovered(d);
    const to = await E(`window.__c.past(${M})`);
    if (!to) return { no: 'no such place' };
    const laid = !lay || (await E(lay(to)));
    if (press === 'at once') await E(STOP_CLOCK);
    await h.move(to[0], to[1], 1);
    const left = { on, laid, after: await hovered(d) };
    if (!press) return left;
    // Late: the slime back down, and its raised place forgotten.
    if (press === 'late') await sleep(800);
    await h.click(to[0], to[1]);
    await E(START_CLOCK);
    const came = Object.assign(left, await E(`window.__c.jumped(${M}, '#/agents')`));
    came.opened = !(await E(`location.hash === '#/agents'`));
    if (came.opened) await d.back();
    return came;
  } finally {
    await E(START_CLOCK);
    await E(`document.querySelectorAll('.sl-text').forEach((t) => { t.style.cssText = ''; }); window.__c.release()`);
  }
}

// Without the happy bounce a part does not come back up once it is down.
const hopOnly = (s) => `.mascot.m-hover .m-bob { animation: none } .mascot.m-hover.m-hop .m-bob { animation: m-hop ${s}s linear }`;
const NO_BOUNCE = hopOnly(0.633);
// A hop that sets out well above the resting shape and is held lower down, so
// that where it set out is clear of the slime, and slow, so that half a second
// before is still near there. (The real one sets out from the resting shape,
// which holds the hover by itself.) It stays within the quarter of a width that
// a move of the pointer looks round.
const HIGH_HOP = `${hopOnly(10)} @keyframes m-hop { 0%, 100% { transform: translateY(-32px) } 36.809% { transform: translateY(-9px) } }`;

// The pointer goes to a place the raised part is at, off the resting shape
// (`find` names the helper that picks it), and `then` says what comes of it.
async function onRaised(d, part, dress, then, { sheet = NO_BOUNCE, find = 'group' } = {}) {
  const { h, E, M } = d;
  await h.until(`!${M}.classList.contains('m-joy')`, 5000, 50);
  await dress();
  try {
    await E(
      `(() => { const s = new CSSStyleSheet(); s.replaceSync('${sheet}'); window.__sheet = s; document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; return true; })()`,
    );
    const no = await raise(d, `window.__c.group(${M}, '${part}')`);
    if (no) return { no };
    const up = await findPoint(E, `window.__c.${find}(${M}, '${part}', true)`);
    if (!up) return { no: 'it did not leave the resting shape' };
    await h.move(up[0], up[1], 1);
    return await then(up, await hovered(d));
  } finally {
    await E(
      `window.__c.release(); document.adoptedStyleSheets = document.adoptedStyleSheets.filter((x) => x !== window.__sheet); delete window.__sheet; true`,
    );
  }
}

// The part goes back down from under a resting pointer: the hover ends by
// itself, with no move of the pointer.
const leftResting = (d, part, dress, how) =>
  onRaised(
    d,
    part,
    dress,
    async (up, on) => {
      // The hop goes on and takes the part back down; the pointer stays.
      await d.E(`window.__c.release()`);
      return { on, after: !(await d.h.until(`!${d.M}.classList.contains('m-over')`, 3000, 50)) };
    },
    how,
  );

// The hop has just taken the part from under a resting pointer: the hover holds
// for where the part was, and ends once that is long enough ago.
const justGone = (d, part, dress) =>
  onRaised(d, part, dress, async (up, on) => {
    const { h, E, M } = d;
    // Late in the hop, the part back down.
    await E(`window.__c.hopAt(560)`);
    const gone = !(await E(`window.Mascots.claims(${M}, ${up[0]}, ${up[1]}, false)`));
    await sleep(350);
    const held = await hovered(d);
    // Long past the hop.
    await E(`window.__c.hopAt(2000)`);
    return { on, gone, held, after: !(await h.until(`!${M}.classList.contains('m-over')`, 3000, 50)) };
  });

// The hop has long taken the part from where it set out: the pointer that comes
// there, off the resting shape, finds the hover held, for as long as the hop
// lasts, since the person aimed at it.
const atStart = (d, part, dress) =>
  onRaised(
    d,
    part,
    dress,
    async (up, on) => {
      const { h, E, M } = d;
      await E(`window.__c.hopAt(3700)`);
      // What follows the body on a spring comes to rest.
      await sleep(700);
      const at = await E(`window.__c.hopStart(${M}, '${part}')`);
      if (!at) return { on, at };
      await h.move(at[0], at[1], 1);
      // Several of the looks that a hover off the resting shape is given.
      await sleep(400);
      return { on, at, held: await hovered(d) };
    },
    { sheet: HIGH_HOP },
  );

// A finger that moves elsewhere on the page does not move the place where the
// mouse's hover is judged again, and lifting it, there or on the slime, does not
// end that hover.
const fingerElsewhere = (d, part, dress) =>
  onRaised(d, part, dress, async (up, on) => {
    await d.E(
      `document.body.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'touch', pointerId: 9, clientX: 3, clientY: 3 })), true`,
    );
    // Several of the looks that a hover off the resting shape is given.
    await sleep(400);
    const moved = await hovered(d);
    const lifted = [];
    for (const where of ['document.documentElement', d.M]) {
      await d.E(`${where}.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'touch', pointerId: 9 })), true`);
      lifted.push(await hovered(d));
    }
    return { on, after: moved, lifted };
  });

// The hover off the resting shape lasts only where something of the slime is
// painted under the pointer.
async function hoverEnds(d, pack, design, part, dress) {
  const words = (to) =>
    `(() => { const t = ${d.B}.querySelector('.sl-text'), k = new DOMMatrix(document.querySelector('.ag-world').style.transform).a, r = t.getBoundingClientRect();
      t.style.position = 'relative';
      t.style.left = ((${to[0]} - 4 - r.left) / k) + 'px';
      t.style.top = ((${to[1]} - 4 - r.top) / k) + 'px';
      return !!document.elementFromPoint(${to[0]}, ${to[1]})?.closest('.sl-text'); })()`;
  const judged = (name, r) =>
    d.h.check(`${pack}/${design}: the hover ends ${name}`, !r.no && r.on && r.laid !== false && !r.after, JSON.stringify(r));
  judged('just past the reach beside the raised part', await leftFrom(d, part, dress));
  judged("on the card's words beside it", await leftFrom(d, part, dress, words));
  judged('under a resting pointer once the part has gone', await leftResting(d, part, dress));
  judged(
    'under a resting pointer at the top of the hop, the happy bounce going on',
    await leftResting(d, part, dress, { sheet: '', find: 'highest' }),
  );
  await holdsAndLets(d, pack, design, part, dress);
  const r = await leftFrom(d, part, dress, null, 'at once');
  d.h.check(
    `${pack}/${design}: a press close beside the raised part, where the hover has ended, still jumps`,
    !r.no && r.on && !r.after && good(r),
    JSON.stringify(r),
  );
  const late = await leftFrom(d, part, dress, null, 'late');
  d.h.check(
    `${pack}/${design}: the same press more than half a second later does not jump`,
    !late.no && late.on && !late.after && !late.joy && late.opened,
    JSON.stringify(late),
  );
}

function judgeStart(d, name, r) {
  d.h.check(`${name}: the hover holds where the part set out on the hop, long after`, !r.no && r.on && !!r.at && r.held, JSON.stringify(r));
}

// What the hover off the resting shape still holds to: where the hop started,
// where the part was a moment ago, and the mouse's place whatever a finger does.
async function holdsAndLets(d, pack, design, part, dress) {
  const start = await atStart(d, part, dress);
  judgeStart(d, `${pack}/${design}`, start);
  const gone = await justGone(d, part, dress);
  d.h.check(
    `${pack}/${design}: the hover holds where the part was a moment ago, then ends`,
    !gone.no && gone.on && gone.gone && gone.held && !gone.after,
    JSON.stringify(gone),
  );
  const finger = await fingerElsewhere(d, part, dress);
  d.h.check(
    `${pack}/${design}: a finger moving elsewhere or lifting leaves the mouse's hover`,
    !finger.no && finger.on && finger.after && finger.lifted.every(Boolean),
    JSON.stringify(finger),
  );
}

async function cardClicks({ h, E, B, M, park, opens, back }, pack, design, pictures) {
  await h.until(`!${M}.classList.contains('m-joy')`, 5000, 50);
  await park();
  const t = await E(
    `(() => { const r = ${B}.querySelector('.sl-text').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await h.click(t[0], t[1]);
  h.check(`${pack}/${design}: a click on the card beside the slime opens the details`, await opens(), await E(`location.hash`));
  await back();
  if (pictures) {
    await park();
    const q = await E(`window.__c.beside(${M})`);
    if (q) await h.click(q[0], q[1]);
    h.check(
      `${pack}/${design}: a click on the card level with the picture, past the slime, opens the details`,
      !!q && (await opens()),
      JSON.stringify(q),
    );
    await back();
  }
}

async function oneDesign(d, pack, design) {
  const { h, E, M, park } = d;
  const dress = async () => {
    await park();
    await E(`window.__dress('${design}'); true`);
    // The canvas may still hold the drawing before this one.
    await sleep(250);
    return h.until(`window.__c.state(${M}) === 'gl'`, 8000, 50);
  };
  await dress();
  // A design made of pictures stays a drawing (engine/gl.js): no canvas to wait for.
  const pictures = await E(`!!${M}.querySelector('svg.m-pic')`);
  const onCanvas = (r) => pictures || (r.took && r.was === 'gl');
  const parts = ['', ...(await E(`window.__c.groups(${M})`))];
  // The slime wears the design under test, and what that design adds is among what is clicked.
  const worn = await E(`${M}.getAttribute('data-item')`);
  /** @type {{ no?: string, worn?: unknown, parts?: unknown[], part?: string, took?: boolean, was?: string }[]} */
  const rows =
    worn === design && (design === 'plain' || parts.includes(design)) ? [] : [{ no: 'the design is not on the slime', worn, parts }];
  for (const part of parts) rows.push(await onePart(d, part, dress, pictures));
  h.check(
    `${pack}/${design}: a click on the body${parts.length > 1 ? ' and on ' + parts.slice(1).join(', ') : ''}, ${pictures ? 'drawn from pictures' : 'painted by the canvas'}, jumps with hearts and opens nothing`,
    rows.every((r) => !r.no && onCanvas(r) && good(r)),
    JSON.stringify(rows.filter((r) => r.no || !(onCanvas(r) && good(r)))),
  );
  await followedParts(d, pack, design, parts.slice(1), dress, pictures);
  if (pack === 'default' && design === 'sprig') await hoverEnds(d, pack, design, design, dress);
  await cardClicks(d, pack, design, pictures);
}

async function packDesigns(d, pack, plain) {
  const { h, E, B, centre, opens, back } = d;
  // The page fetches its own server's pack again when it sees another one in use: not here.
  if (pack === 'default')
    await E(`window.Mascots.loadTheme = () => Promise.resolve(false); window.Mascots.useTheme(${JSON.stringify(plain)})`);
  const items = await E(`Object.keys(window.Mascots.themeData().items)`);
  h.check(
    `${pack} pack: every design is in the list of special clicks`,
    items.every((d) => listed.has(pack + '/' + d)),
    items.filter((d) => !listed.has(pack + '/' + d)).join(' '),
  );
  await centre();
  for (const design of items) await oneDesign(d, pack, design);
  // The slime takes no focus of its own: Enter on its focused card opens the details.
  await E(`${B}.querySelector('.ag-open').focus({ preventScroll: true }); true`);
  await h.key('Enter');
  h.check(`${pack} pack: Enter on the focused card opens the details`, await opens(), await E(`location.hash`));
  await back();
}

// Every design on a worker's slime of the diagram.
async function designs(h) {
  const E = (x) => h.evaluate(x);
  const other = await h.serve(h.bin, ['-config', h.writeConfig('plain-pack', classicTree(15))]);
  const plain = await (await fetch(other.base + 'theme/bundle.json')).json();
  const srv = await h.serve(h.bin, ['-example', 'studio', '-no-containers']);
  await h.viewport(1512, 982);
  await h.load(srv.base);
  await h.until(`document.querySelectorAll('.ag-box .mascot').length > 20`, 8000);
  await sleep(600);
  await E(HELPERS);
  await E(`(() => {
    const M = window.Mascots, keep = { setItem: M.setItem, setMood: M.setMood };
    // The page repaints its slimes every second: the one under test keeps what the check gave it.
    M.setItem = (el, v) => { if (!el.dataset.probe) keep.setItem(el, v); };
    M.setMood = (el, v) => { if (!el.dataset.probe) keep.setMood(el, v); };
    const box = document.querySelector('.ag-box[data-type="worker"][data-state="running"]');
    window.__box = box.dataset.id;
    box.querySelector('.mascot').dataset.probe = '1';
    window.__dress = (d) => { const m = box.querySelector('.mascot'); keep.setItem(m, d === 'plain' ? 'none' : 'plain'); keep.setItem(m, d); keep.setMood(m, 'working'); m.classList.remove('m-joy'); };
    return true;
  })()`);
  const B = `document.querySelector('.ag-box[data-id="' + window.__box + '"]')`;
  const M = `${B}.querySelector('.mascot')`;
  const centre = async () => {
    await E(`document.querySelector('.ag-zoomword').click(); true`);
    await sleep(400);
    for (let i = 0; i < 5; i++) {
      const d = await E(
        `(() => { const r = ${M}.getBoundingClientRect(), v = document.querySelector('.ag-cv').getBoundingClientRect(); return { x: v.left + v.width / 2, y: v.top + v.height / 2, dx: r.left + r.width / 2 - (v.left + v.width / 2), dy: r.top + r.height / 2 - (v.top + v.height / 2) }; })()`,
      );
      if (Math.abs(d.dx) < 40 && Math.abs(d.dy) < 40) break;
      // With Alt the wheel pans.
      await h.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x: d.x, y: d.y, deltaX: d.dx || 0.01, deltaY: d.dy, modifiers: 1 });
      await sleep(300);
    }
  };
  const park = async () => {
    const p = await E(
      `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); for (let y = r.top + 8; y < r.bottom; y += 20) for (let x = r.left + 8; x < r.right; x += 20) { const t = document.elementFromPoint(x, y); if (t && t.closest('.ag-cv') && !t.closest('.ag-box, .ag-controls, .ag-llabel')) return [x, y]; } return [r.left + 2, r.top + 2]; })()`,
    );
    await h.move(p[0], p[1], 2);
  };
  const back = async () => {
    await E(`location.hash = '#/agents'`);
    await h.until(`!document.querySelector('.ag-canvas').hidden && ${M}.getBoundingClientRect().width > 0`, 8000, 50);
    await sleep(300);
  };
  const opens = () =>
    h.until(
      `location.hash.startsWith('#/agents/') && !!document.querySelector('.ag-doc') && !document.querySelector('.ag-doc').hidden`,
      8000,
      50,
    );

  const d = { h, E, B, M, centre, park, back, opens, met: new Set() };
  for (const pack of ['example', 'default']) await packDesigns(d, pack, plain);
  const unmet = [...RISES].filter((part) => !d.met.has(part));
  h.check('every part said to leave the resting shape is worn by a design', !unmet.length, unmet.join(' '));
}

// Whether the second click counted and left a fresh run of the animation.
const startedOver = (r) => r.clicks === 2 && r.jumping && r.joy && r.face === 'joyful' && r.first && r.over;

// A second click while the jump runs, on every design: an animation a sheet
// plays once with the click's face starts over with the jump.
async function again(h) {
  const E = (x) => h.evaluate(x);
  const other = await h.serve(h.bin, ['-config', h.writeConfig('again-pack', classicTree(15))]);
  const plain = await (await fetch(other.base + 'theme/bundle.json')).json();
  const srv = await h.serve(h.bin, ['-example', 'studio', '-no-containers']);
  await h.viewport(1512, 982);
  await h.load(srv.base);
  await h.until(`document.querySelectorAll('.ag-box .mascot').length > 5`, 8000);
  await E(HELPERS);
  await E(`(() => {
    window.Mascots.loadTheme = () => Promise.resolve(false);
    const once = new CSSStyleSheet();
    once.replaceSync('@keyframes check-once { from { outline-offset: 0 } to { outline-offset: 1px } } .mascot[data-face="joyful"] .m-face-joyful { animation: check-once 5s linear 1 both }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, once];
    document.body.insertAdjacentHTML('beforeend', '<div id="again" style="position:fixed;inset:0;z-index:99999;display:grid;place-items:center"></div>');
    const played = () => window.__m.getAnimations({ subtree: true }).filter((a) => a.animationName);
    window.__once = () => played().find((a) => a.animationName === 'check-once');
    window.__packOnce = () => played().filter((a) => a.animationName.startsWith('t-') && a.effect.getComputedTiming().iterations !== Infinity).map((a) => a.animationName);
    window.__make = (item) => {
      if (window.__m) window.Mascots.destroy(window.__m);
      window.__clicks = 0;
      window.__m = window.Mascots.create({ item, size: 160 });
      window.__m.addEventListener('mascotclick', () => window.__clicks++);
      document.getElementById('again').replaceChildren(window.__m);
    };
    return true;
  })()`);
  const click = async () => {
    const at = await E(`window.__c.body(__m)`);
    if (at) await h.click(at[0], at[1]);
  };
  for (const pack of ['example', 'default']) {
    if (pack === 'default') await E(`window.Mascots.useTheme(${JSON.stringify(plain)})`);
    const items = await E(`Object.keys(window.Mascots.themeData().items)`);
    const bad = [];
    const own = [];
    for (const item of items) {
      await h.move(3, 3, 1);
      await E(`window.__make('${item}'); true`);
      await sleep(100);
      await click();
      await h.until(`!!__once()`, 2000, 20);
      await sleep(250);
      // The second click is only a test while the first one's jump still runs.
      await E(`window.__first = __once(); window.__jumping = __m.classList.contains('m-joy'); true`);
      await click();
      const r = await E(
        `(() => { const a = __once(); return { clicks: __clicks, jumping: __jumping, joy: __m.classList.contains('m-joy'), face: __m.dataset.face, first: !!__first, over: !!a && a !== __first && a.playState === 'running', own: __packOnce() }; })()`,
      );
      if (!startedOver(r)) bad.push({ item, ...r });
      own.push(...r.own.map((name) => `${item} ${name}`));
    }
    h.check(
      `${pack} pack: a second click during the jump starts the click's one-shot animations over on each of its ${items.length} designs (its own: ${own.join(', ') || 'none'})`,
      items.length > 0 && !bad.length,
      JSON.stringify(bad),
    );
  }
  await h.stopChild(srv.child);
  await h.stopChild(other.child);
}

function neighbourChecks(h, { ready, stayed, took, r, some, kept }) {
  h.check(
    'a part under a later card leaves the click to that card, and a near miss on its words does too',
    ready && stayed && r.under > 0 && !r.lost && r.near > 0 && !r.nearTaken,
    JSON.stringify({ ready, stayed, under: r.under, lost: r.lost, near: r.near, nearTaken: r.nearTaken }),
  );
  h.check(
    'the same part painted over that card takes the click',
    ready && stayed && took && some.length > 0 && kept === some.length,
    JSON.stringify({ ready, stayed, took, tried: some.length, kept }),
  );
}

function nearMissCheck(h, past) {
  h.check(
    "a point where a moving part was 250 ms ago is the slime's with a near miss, and not without one",
    !!past && past.withNear && !past.without && !past.held,
    past ? JSON.stringify(past) : 'no such point came in 40 looks',
  );
}

// A design whose flier can leave it shows it at rest too: flying drawing or
// curled one, some of the drawn points are that item's.
function flierSeen(defs, r, design) {
  return !(defs[design] && defs[design].roam) || (r.parts['roam ' + design] || 0) + (r.parts[design] || 0) > 0;
}

// The words beside the slime are still the box's, and no drawn point is.
const leftAlone = (r) => r.words > 0 && !r.still && !r.later && !r.taken;

function drawnCheck(h, [zoom, type, design, painted], r, flier, moves) {
  h.check(
    `${design} on the ${type} at ${zoom} %${painted ? ', painted by the canvas' : ''}: none of its ${r.drawn} drawn points (${
      Object.entries(r.parts)
        .map(([n, k]) => n + ' ' + k)
        .join(', ') || 'body'
    }) opens the box, still or moved on, and the words beside it still do`,
    r.item === design && r.painted === !!painted && Math.abs(r.zoom - zoom) <= 1 && r.drawn > 20 && flier && moves && leftAlone(r),
    JSON.stringify(r),
  );
}

// No new data from here on: a reading of the diagram lays its cards out
// again, and would take back one a check has moved.
const HOLD_DATA = `(async () => { ${STORE} S.holdForTest(true); const ask = window.fetch.bind(window);
  window.fetch = (u, o) => String(u.url || u).includes('/api/') ? new Promise(() => {}) : ask(u, o);
  // For the pictures: everything but the slime of the card marked data-bare
  // is left out. A card's edge falls between two pixels and is not drawn the
  // same shade in every capture, so it must not be in any of them.
  const bare = new CSSStyleSheet();
  bare.replaceSync('.ag-cv * { transition: none !important } .ag-cv .ag-box:not([data-bare]), .ag-cv .ag-link, .ag-cv .ag-linkdot, .ag-cv .ag-llabel, .ag-cv .ag-need, .ag-cv [data-bare] .sl-text { opacity: 0 !important } .ag-cv [data-bare], .ag-cv [data-bare] .ag-open { background: transparent !important; border-color: transparent !important; box-shadow: none !important } .ag-cv [data-bare]::after { content: none !important }');
  window.__bare = (on) => { document.querySelectorAll('[data-bare]').forEach((n) => n.removeAttribute('data-bare')); if (on) on.setAttribute('data-bare', ''); const others = [...document.adoptedStyleSheets].filter((x) => x !== bare); document.adoptedStyleSheets = on ? [...others, bare] : others; };
  return true; })()`;

// The slimes under test keep what a check gave them, and a click is only asked about.
const ASK_ONLY = `(() => {
  const M = window.Mascots, keep = { setItem: M.setItem, setMood: M.setMood };
  window.__keep = keep;
  M.setItem = (el, v) => { if (!el.dataset.probe) keep.setItem(el, v); };
  M.setMood = (el, v) => { if (!el.dataset.probe) keep.setMood(el, v); };
  M.loadTheme = () => Promise.resolve(false);
  // Asked, not done: the slime says whether the click is its own.
  M.press = (el, e, near) => M.claims(el, e.clientX, e.clientY, near);
  // A click nothing took would open the box: noted, and kept from doing it.
  addEventListener('click', (e) => { window.__through = true; e.preventDefault(); });
  return true;
})()`;

// The theme a server of its own answers with, for that theme's settings.
async function themeBundle(h, name, theme) {
  const s = await h.serve(h.bin, [
    '-config',
    h.writeConfig(name, { version: 1, source: { kind: 'demo' }, theme, bots: [{ id: 'keeper', name: 'Keeper' }] }),
    '-no-containers',
  ]);
  const b = await (await fetch(s.base + 'theme/bundle.json')).json();
  await h.stopChild(s.child);
  return b;
}

// The view of one card's slime: its zoom, its place, and the slime brought to the middle.
function areaView(h) {
  const E = (x) => h.evaluate(x);
  const zoomed = () => E(`parseInt(document.querySelector('.ag-zoomword').textContent, 10)`);
  const middle = () =>
    E(
      `(() => { const r = __box.querySelector('.sl-pic').getBoundingClientRect(), v = document.querySelector('.ag-cv').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, cx: v.left + v.width / 2, cy: v.top + v.height / 2 }; })()`,
    );
  // The slime to the middle of the view at that zoom.
  const look = async (zoom) => {
    await E(`document.querySelector('.ag-zoomword').click(); true`);
    await sleep(300);
    const c = await middle();
    await h.page('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: c.cx,
      y: c.cy,
      deltaX: c.x - c.cx || 0.01,
      deltaY: c.y - c.cy,
      modifiers: 1,
    });
    await sleep(200);
    for (let i = 0; i < 40; i++) {
      const k = await zoomed();
      if (Math.abs(k - zoom) <= 1) break;
      const m = await middle();
      await h.page('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: m.x,
        y: m.y,
        deltaX: 0,
        deltaY: Math.log(k / zoom) / 0.0016,
        modifiers: 4,
      });
      await sleep(60);
    }
    await h.move(3, 3, 1);
  };
  const shot = async (clip) => (await h.page('Page.captureScreenshot', { format: 'png', clip })).data;
  return { h, E, middle, look, shot };
}

// One slime in view at that zoom, wearing the design, every movement stopped.
async function standStill({ h, E, look }, type, design, zoom) {
  const sel = `.ag-box[data-type="${type}"]` + (type === 'worker' ? '[data-state="running"]' : '');
  await E(`(() => {
      document.getAnimations().forEach((a) => a.play());
      window.__box = document.querySelector('${sel}');
      window.MascotGL.tune({ on: false });
      return true;
    })()`);
  // In view first: a slime far out of it is not built.
  await look(zoom);
  await h.until(`!!__box.querySelector('.mascot')`, 8000, 50);
  await E(`(() => {
      window.__m = __box.querySelector('.mascot');
      __m.dataset.probe = '1';
      __keep.setItem(__m, '${design}'); __keep.setMood(__m, 'working'); __m.classList.remove('m-joy');
      return true;
    })()`);
  await sleep(400);
  await E(`document.getAnimations().forEach((a) => a.pause()); true`);
  await sleep(250); // the followers come to rest
  // What a script moves (a flier, the frames of a sheet) stands still too.
  await E(
    `(async () => { window.__raf = requestAnimationFrame; window.__held = []; window.requestAnimationFrame = (f) => __held.push(f); await new Promise((r) => __raf(() => __raf(r))); return true; })()`,
  );
}

// Pictures of it: with the slime, without it and without each of its parts; then, if
// asked, it is handed to the canvas for the clicks.
async function takePictures({ h, E, shot }, name, painted) {
  const clip = await E(
    `(() => { const r = __box.getBoundingClientRect(), v = document.querySelector('.ag-cv').getBoundingClientRect(); const x = Math.round(Math.max(v.left, r.left - 130)), y = Math.round(Math.max(v.top, r.top - 130)); return { x, y, width: Math.round(Math.min(v.right, r.right + 40)) - x, height: Math.round(Math.min(v.bottom, r.bottom + 100)) - y, scale: 1 }; })()`,
  );
  await E(`window.__bare(__box); true`);
  const shown = await shot(clip);
  await E(`__m.style.opacity = '0'; true`);
  const hidden = await shot(clip);
  await E(`__m.style.opacity = ''; true`);
  // And once with each part taken out: what only it showed is that part's.
  const names = await E(
    `(() => { const all = '.m-item, .m-item-back, .m-float, .m-apart, .m-free'; window.__parts = [...__m.querySelectorAll(all)].filter((g) => g.matches('.m-roam') || !g.parentElement.closest(all)); return __parts.map((g) => (g.matches('.m-roam') ? 'roam ' : '') + (g.getAttribute('data-part') || g.closest('[data-item]')?.getAttribute('data-item') || 'item')); })()`,
  );
  const less = [];
  for (let i = 0; i < names.length; i++) {
    await E(`__parts[${i}].style.display = 'none'; true`);
    less.push(await shot(clip));
    await E(`__parts[${i}].style.display = ''; true`);
  }
  await E(`window.__bare(null); window.requestAnimationFrame = __raf; __held.splice(0).forEach((f) => __raf(f)); true`);
  // As in the app, for the clicks: the canvas paints the slime. (The pictures
  // are of its own drawing, which hiding it takes away.)
  const gl =
    painted &&
    (await E(`__m.style.opacity = ''; window.MascotGL.tune({ on: true }); true`)) &&
    (await h.until(`window.MascotGL.of(__m)?.state === 'gl'`, 8000, 30));
  if (h.opts.out) writeFileSync(path.join(h.opts.out, name), Buffer.from(shown, 'base64'));
  return { clip, shown, hidden, names, less, gl };
}

// What a click on each drawn point, and on the words beside them, comes to.
function clickPoints({ E }, { clip, shown, hidden, names, less, gl }) {
  return E(`(async () => {
      const load = async (d) => { const i = await createImageBitmap(new Blob([Uint8Array.from(atob(d), (c) => c.charCodeAt(0))], { type: 'image/png' })); const c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); return c.getImageData(0, 0, i.width, i.height); };
      const a = await load('${shown}'), b = await load('${hidden}'), dsf = a.width / ${clip.width};
      const drawn = [], rest = [];
      const words = __box.querySelector('.sl-text').getBoundingClientRect();
      for (let y = 2; y < ${clip.height}; y += 4) for (let x = 2; x < ${clip.width}; x += 4) {
        const i = (Math.round(y * dsf) * a.width + Math.round(x * dsf)) * 4, px = x + ${clip.x}, py = y + ${clip.y};
        const differs = Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) >= 30;
        const top = document.elementFromPoint(px, py);
        if (!top || !top.closest('.ag-cv') || top.closest('.ag-controls, .ag-llabel, .ag-need')) continue;
        if (differs) drawn.push([px, py]);
        else if (px > words.left && px < words.right && py > words.top && py < words.bottom) rest.push([px, py]);
      }
      const parts = {}, names = ${JSON.stringify(names)}, less = ${JSON.stringify(less)};
      for (let n = 0; n < names.length; n++) {
        const d = await load(less[n]);
        parts[names[n]] = (parts[names[n]] || 0) + drawn.filter(([px, py]) => {
          const i = (Math.round((py - ${clip.y}) * dsf) * a.width + Math.round((px - ${clip.x}) * dsf)) * 4;
          return Math.abs(a.data[i] - d.data[i]) + Math.abs(a.data[i + 1] - d.data[i + 1]) + Math.abs(a.data[i + 2] - d.data[i + 2]) >= 30;
        }).length;
      }
      const claimed = ([px, py]) => {
        window.__through = false;
        document.elementFromPoint(px, py).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: px, clientY: py, detail: 1 }));
        return !window.__through;
      };
      const mr = __m.getBoundingClientRect();
      const at = ([px, py]) => [Math.round((px - mr.left) / mr.width * 120), Math.round((py - mr.top) / mr.height * 120)];
      const still = drawn.filter((p) => !claimed(p));
      // Words with nothing drawn within 8 px of them.
      const far = rest.filter((p) => !drawn.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= 8));
      const taken = far.filter(claimed);
      // Pressed a moment after aiming, at and between the reach's own moments.
      const aimed = document.getAnimations().map((x) => [x, x.currentTime]);
      const later = [250, 300, 350].flatMap((ms) => {
        aimed.forEach(([x, t]) => { x.currentTime = t + ms; x.play(); });
        return drawn.filter((p) => !claimed(p));
      });
      return { painted: ${JSON.stringify(!!gl)}, item: __m.getAttribute('data-item'), zoom: parseInt(document.querySelector('.ag-zoomword').textContent, 10), drawn: drawn.length, parts, words: far.length,
        still: still.length, later: later.length, taken: taken.length, ex: [...still.slice(0, 3), ...later.slice(0, 3)].map(at) };
    })()`);
}

// The drawn points of one slime, each clicked.
async function drawnPoints(c, type, design, zoom, painted) {
  await standStill(c, type, design, zoom);
  return clickPoints(c, await takePictures(c, `area-${zoom}-${type}-${design}.png`, painted));
}

// Enter on a focused card while its slime lies over the window's corner, the
// place a click from the keyboard is told to be at.
async function enterOnCorner({ h, E, middle, look }) {
  await E(`window.__box = document.querySelector('.ag-box[data-type="orchestrator"]'); true`);
  await look(100);
  await E(`__box.querySelector('.ag-open').focus({ preventScroll: true }); true`);
  await sleep(500);
  // Panned (the wheel with Alt) until the picture's middle is on the corner.
  for (let i = 0; i < 8; i++) {
    const c = await middle();
    if (Math.abs(c.x) < 20 && Math.abs(c.y) < 20) break;
    await h.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x: c.cx, y: c.cy, deltaX: c.x || 0.01, deltaY: c.y, modifiers: 1 });
    await sleep(150);
  }
  await h.until(`!!__box.querySelector('.mascot')`, 8000, 50);
  await sleep(300);
  const r = await E(
    `(() => { const m = __box.querySelector('.mascot'); window.__through = false; return { at: __box.querySelector('.sl-pic').getBoundingClientRect().toJSON(), claims: Mascots.claims(m, 0, 0, true), focused: __box.contains(document.activeElement) }; })()`,
  );
  await h.key('Enter');
  r.through = await E(`window.__through`);
  h.check(
    'Enter on a focused card follows its link, with its slime over the corner of the window',
    r.claims && r.focused && r.through,
    JSON.stringify(r),
  );
}

// A neighbour's words laid over a moving part; says where its card is and whether
// some of the part lies under the words.
async function layNeighbour({ h, E, look }, moving) {
  await E(`window.Mascots.useTheme(${JSON.stringify(moving)}); true`);
  await E(`window.__box = document.querySelector('.ag-box[data-type="orchestrator"]'); true`);
  await look(100);
  await h.until(`!!__box.querySelector('.mascot')`, 8000, 50);
  await E(
    `window.__m = __box.querySelector('.mascot'); __m.dataset.probe = '1'; __keep.setItem(__m, 'orbiter'); __keep.setMood(__m, 'working'); __m.classList.remove('m-joy'); window.MascotGL.tune({ on: false }); true`,
  );
  await sleep(900);
  await E(`document.getAnimations().forEach((a) => a.pause()); true`);
  await sleep(250);
  const clip = await E(`(() => {
      const other = document.querySelector('.ag-box[data-type="coordinator"]');
      window.__other = other;
      window.__was = [other.style.left, other.style.top];
      const pic = __box.querySelector('.sl-pic').getBoundingClientRect(), text = other.querySelector('.sl-text').getBoundingClientRect();
      const k = new DOMMatrix(document.querySelector('.ag-world').style.transform).a;
      // Its words end just left of the picture's middle height, over the ring.
      other.style.left = (parseFloat(other.style.left) + (pic.left + 8 - text.right) / k) + 'px';
      other.style.top = (parseFloat(other.style.top) + (pic.top + pic.height / 2 - (text.top + text.height / 2)) / k) + 'px';
      window.__tap = (x, y) => { window.__through = false; document.elementFromPoint(x, y).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 })); return window.__through; };
      window.__set = [other.style.left, other.style.top];
      const c = other.querySelector('.sl-body').getBoundingClientRect();
      return { x: Math.floor(c.left), y: Math.floor(c.top), width: Math.ceil(c.width), height: Math.ceil(c.height), scale: 1 };
    })()`);
  // Nothing is measured until the ball's ring is on the slime and some of it
  // lies under the neighbour's words.
  const ready = await h.until(
    `__m.getAttribute('data-item') === 'orbiter' && (() => {
      const w = __other.querySelector('.sl-text').getBoundingClientRect(), c = __other.querySelector('.sl-body').getBoundingClientRect();
      for (let y = Math.ceil(c.top) + 1; y < c.bottom - 1; y += 2) for (let x = Math.ceil(w.left) + 1; x < c.right - 1; x += 2) if (Mascots.claims(__m, x, y, false)) return true;
      return false;
    })()`,
    8000,
    100,
  );
  return { clip, ready };
}

// The points of the part under the words that the canvas shows and the drawing does not, each clicked.
async function clickUnderCard({ h, E, shot }, clip) {
  const gl = () => h.until(`window.MascotGL.of(__m)?.state === 'gl'`, 8000, 30);
  const drawn = await shot(clip);
  await E(`__m.style.opacity = '0'; true`);
  const without = await shot(clip);
  await E(`__m.style.opacity = ''; window.MascotGL.tune({ on: true }); true`);
  const took = await gl();
  const painted = await shot(clip);
  await E(`window.MascotGL.tune({ on: false }); true`);
  const r = await E(`(async () => {
      const load = async (d) => { const i = await createImageBitmap(new Blob([Uint8Array.from(atob(d), (c) => c.charCodeAt(0))], { type: 'image/png' })); const c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); return c.getImageData(0, 0, i.width, i.height); };
      const a = await load('${drawn}'), b = await load('${without}'), p = await load('${painted}'), dsf = a.width / ${clip.width};
      const w = __other.querySelector('.sl-text').getBoundingClientRect(), c = __other.querySelector('.sl-body').getBoundingClientRect();
      const out = { seen: [], under: 0, lost: 0, near: 0, nearTaken: 0 };
      // Whole pixels: a click made here keeps no more.
      for (let y = Math.ceil(c.top) + 1; y < c.bottom - 1; y += 2) for (let x = Math.ceil(w.left) + 1; x < c.right - 1; x += 2) {
        const on = Mascots.claims(__m, x, y, false), close = Mascots.claims(__m, x, y, true);
        if (!on) {
          if (close) { out.near++; if (!__tap(x, y)) out.nearTaken++; }
          continue;
        }
        const i = (Math.round((y - ${clip.y}) * dsf) * a.width + Math.round((x - ${clip.x}) * dsf)) * 4;
        const off = (q) => Math.abs(q.data[i] - b.data[i]) + Math.abs(q.data[i + 1] - b.data[i + 1]) + Math.abs(q.data[i + 2] - b.data[i + 2]) >= 30;
        // Seen on the canvas and not in the drawing: under the card.
        if (!off(p) || off(a)) continue;
        out.seen.push([x, y]);
        out.under++;
        if (!__tap(x, y)) out.lost++;
      }
      return out;
    })()`);
  return { gl, took, r };
}

// A neighbour's words laid over a moving part. Drawn, the part is under that
// later card: the click is the card's. Painted by the canvas, over every
// card, it is seen there and the click is the slime's.
async function neighbourOverPart(c, moving) {
  const { h, E } = c;
  const { clip, ready } = await layNeighbour(c, moving);
  const { gl, took, r } = await clickUnderCard(c, clip);
  // The same points, painted: each click hands the slime back, so each waits.
  await E(`window.MascotGL.tune({ on: true }); true`);
  const some = r.seen.filter((_, i) => i % Math.max(1, Math.floor(r.seen.length / 4)) === 0).slice(0, 4);
  let kept = 0;
  for (const [x, y] of some) if ((await gl()) && !(await E(`__tap(${x}, ${y})`))) kept++;
  // The neighbour is still where it was put.
  const stayed = await E(`__other.style.left === __set[0] && __other.style.top === __set[1]`);
  await E(`[__other.style.left, __other.style.top] = __was; document.getAnimations().forEach((a) => a.play()); true`);
  neighbourChecks(h, { ready, stayed, took, r, some, kept });
}

// A movement held when the canvas took the slime and set going while it is
// there comes back running, from the moment the canvas showed.
async function releasedOnCanvas({ h, E, look }) {
  await E(`window.__box = document.querySelector('.ag-box[data-type="orchestrator"]'); true`);
  await look(100);
  await h.until(`!!__box.querySelector('.mascot')`, 8000, 50);
  await E(
    `window.__m = __box.querySelector('.mascot'); __m.dataset.probe = '1'; __keep.setMood(__m, 'working'); __m.classList.remove('m-joy'); window.MascotGL.tune({ on: false }); true`,
  );
  // New movements: one that a script has played or paused, as the checks
  // before do, takes its play state from no sheet any more.
  await E(
    `(() => { const none = new CSSStyleSheet(); none.replaceSync('.ag-cv .mascot, .ag-cv .mascot * { animation: none !important }'); const others = [...document.adoptedStyleSheets]; document.adoptedStyleSheets = [...others, none]; __m.getAnimations({ subtree: true }); document.adoptedStyleSheets = others; return true; })()`,
  );
  await sleep(600);
  // Held by a rule of the page's sheets, at a set moment.
  await E(`const stop = new CSSStyleSheet(); stop.replaceSync('[data-held] .mascot * { animation-play-state: paused !important }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, stop];
      window.__going = () => __m.getAnimations({ subtree: true }).filter((a) => a.animationName && a.effect.getComputedTiming().iterations === Infinity);
      window.__names = __going().filter((a) => a.playState === 'running').map((a) => a.animationName);
      __box.setAttribute('data-held', ''); __going().forEach((a) => { a.currentTime = 500; }); window.MascotGL.tune({ on: true }); true`);
  const took = await h.until(`window.MascotGL.of(__m)?.state === 'gl'`, 8000, 30);
  // Set going again while the canvas has it.
  await E(`__box.removeAttribute('data-held'); true`);
  await sleep(700);
  const r = await E(`(() => { const on = window.MascotGL.of(__m).state; window.MascotGL.tune({ on: false });
      return { on, at: __going().filter((a) => __names.includes(a.animationName)).map((a) => [a.animationName, a.playState, Math.round(a.currentTime)]) }; })()`);
  await E(`window.MascotGL.tune({ on: true }); true`);
  h.check(
    'a movement held at the hand-over and set going on the canvas comes back running, from where the canvas showed it',
    took && r.on === 'gl' && r.at.length > 0 && r.at.every(([, state, at]) => state === 'running' && Math.abs(at - 500) < 100),
    JSON.stringify(r),
  );
}

// In the page: the words of the worker cards at their longest, then 200 cards of
// their own for what a card shows and what a near miss costs and moves.
const CARD_PROBE = `(async () => {
  const cut = [], few = [];
  for (const card of document.querySelectorAll('.ag-cv .sl-body[data-type="worker"]')) {
    const line = card.querySelector('.sl-line'), rn = line.querySelector('.sl-rn'), when = line.querySelector('.sl-when');
    const was = [rn.textContent, when.textContent];
    for (const role of ['build', 'researcher-of-things']) for (const t of ['Running · 59m', 'Waiting · 23h', 'Finished · 12d ago']) {
      rn.textContent = role; when.textContent = t;
      if (when.scrollWidth > when.clientWidth || when.getBoundingClientRect().right > line.getBoundingClientRect().right + 0.5) cut.push(t);
      const seen = rn.getBoundingClientRect().top < line.getBoundingClientRect().bottom - 1;
      const letters = Math.floor(role.length * rn.clientWidth / Math.max(1, rn.scrollWidth));
      if (seen && letters < Math.min(5, role.length)) few.push(role + ' ' + t + ' ' + letters);
    }
    [rn.textContent, when.textContent] = was;
  }
  const { factsOf } = await import('/v3/slime-skin.js');
  const { createCanvas } = await import('/v3/canvas.js');
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:99';
  document.body.append(host);
  const cv = createCanvas({ host });
  cv.setSkin('slimes');
  // The second box has open tasks and no current one.
  const many = Array.from({ length: 200 }, (_, i) => ({ id: 'n' + i, type: i ? 'coordinator' : 'orchestrator', name: 'N-' + i, role: 'coordinator', projects: [], avatars: [], stack: {}, openTasks: i === 1 ? 3 : 1, state: 'running', href: 'job/N-' + i, task: i === 1 ? '' : 'T-1 x', lane: 'x' }));
  cv.setData({ links: [], boxes: many });
  cv.setView({ x: 0, y: 0, k: 1 });
  await new Promise((r) => setTimeout(r, 900));
  const m = host.querySelector('.ag-box .mascot'), p = m.getBoundingClientRect();
  // Just off the body: every step of a near miss is looked at.
  const x = Math.round(p.left - 3), y = Math.round(p.top + p.height / 2);
  // Not the slime's by what is painted now or within the reach, and on no
  // card's words: a near miss that winds the movements back to look.
  const miss = !Mascots.claims(m, x, y, false) && !Mascots.claims(m, x, y, true) && ![...host.querySelectorAll('.sl-text')].some((t) => { const w = t.getBoundingClientRect(); return x >= w.left && x <= w.right && y >= w.top && y <= w.bottom; });
  const times = () => host.getAnimations({ subtree: true }).map((a) => [a, a.currentTime]);
  const running = m.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length;
  const before = times(), t0 = performance.now();
  (document.elementFromPoint(x, y)).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 }));
  const ms = performance.now() - t0;
  const moved = before.filter(([a, t]) => Math.abs(a.currentTime - t) > 0.5).length;
  const boxes = host.querySelectorAll('.ag-box').length;
  // What the card shows and what the pointer is told, of the same box.
  const line = host.querySelector('.ag-box[data-id="n1"] .sl-task');
  const card = line.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ? line.innerText.trim() : '';
  const tip = (factsOf(many[1]).lines.join(' ').match(/\\d+ open tasks?|No open task/) || [''])[0];
  // A part that a CSS movement carries fast: a point it covered 250 ms
  // ago (and still 200 ms ago, one of the moments looked at) with nothing
  // painted near it now. All in one task, so no movement goes on between.
  window.MascotGL.tune({ on: false });
  window.Mascots.setItem(m, 'dart');
  window.Mascots.setMood(m, 'working');
  await new Promise((r) => setTimeout(r, 800));
  const aimed = () => {
    const all = m.getAnimations({ subtree: true }).filter((a) => a.playState === 'running'), was = all.map((a) => a.currentTime);
    const float = all.find((a) => /^m-float-dart/.test(a.animationName));
    if (!float) return null;
    const at = (ms) => all.forEach((a, i) => { a.currentTime = was[i] - ms; });
    const shapes = [...float.effect.target.querySelectorAll('path, circle')];
    const on = ([px, py]) => shapes.some((n) => n.isPointInFill(new DOMPoint(px, py).matrixTransform(n.getScreenCTM().inverse())));
    at(250);
    const r = float.effect.target.getBoundingClientRect(), then = [];
    for (let py = Math.ceil(r.top); py < r.bottom; py += 2) for (let px = Math.ceil(r.left); px < r.right; px += 2) if (on([px, py])) then.push([px, py]);
    at(200);
    const both = then.filter(on);
    at(0);
    const point = both.find(([px, py]) => [-4, 0, 4].every((a) => [-4, 0, 4].every((b) => !Mascots.claims(m, px + a, py + b, false))));
    if (!point) return null;
    const without = Mascots.claims(m, point[0], point[1], false), withNear = Mascots.claims(m, point[0], point[1], true);
    // Held, there is no moment ago: the claim above is the movement's.
    all.forEach((a) => a.pause());
    const held = Mascots.claims(m, point[0], point[1], true);
    all.forEach((a) => a.play());
    return { without, withNear, held };
  };
  let past = null;
  for (let i = 0; !past && i < 40; i++) { past = aimed(); if (!past) await new Promise((r) => setTimeout(r, 55)); }
  window.MascotGL.tune({ on: true });
  host.remove();
  return { cut, few, card, tip, miss, ms, moved, running, boxes, past };
})()`;

// The cards' words with every role long and short and the longest times: the
// state and time whole, a role from five letters or not at all. Then the open
// tasks of a card, and what a click costs and moves among 200 cards.
async function cardWords({ h, E }) {
  const r = await E(CARD_PROBE);
  nearMissCheck(h, r.past);
  h.check(
    'a Slimes card keeps state and time whole, and shows a role from five letters or none of it',
    !r.cut.length && !r.few.length,
    JSON.stringify([r.cut, r.few.slice(0, 5)]),
  );
  h.check(
    'a card with open tasks and no current one shows the words the pointer is told',
    r.tip === '3 open tasks' && r.card === r.tip,
    JSON.stringify([r.card, r.tip]),
  );
  h.check(
    'a click among 200 cards takes under 50 ms and leaves every running movement at its time',
    r.boxes === 200 && r.miss && r.running > 0 && r.ms < 50 && !r.moved,
    JSON.stringify({ miss: r.miss, ms: r.ms, moved: r.moved, running: r.running, boxes: r.boxes }),
  );
}

// The designs of a pack at these zooms and cards, each with its drawn points clicked.
async function drawnDesigns(c, pack, list) {
  const { h, E } = c;
  // The designs of the invented pack with a part that moves (on a spring or on
  // a path of its own): some of the drawn points must be that part's.
  const MOVES = ['orbiter', 'flyer', 'dart'];
  const defs = (pack.theme || pack).items || {};
  await E(`window.Mascots.useTheme(${JSON.stringify(pack)}); true`);
  for (const [zoom, type, design, painted] of list) {
    const r = await drawnPoints(c, type, design, zoom, painted);
    const moves = !MOVES.includes(design) || r.parts[design] > 0;
    drawnCheck(h, [zoom, type, design, painted], r, flierSeen(defs, r, design), moves);
  }
}

// The invented pack's moving designs at three zooms on each kind of card.
function movingList() {
  const types = ['orchestrator', 'coordinator', 'worker'];
  const list = [];
  for (const zoom of [64, 100, 220])
    for (const type of types) for (const design of ['orbiter', 'flyer', 'ring', 'spire']) list.push([zoom, type, design]);
  for (const type of types) list.push([100, type, 'dart']);
  for (const design of ['orbiter', 'flyer', 'dart']) list.push([100, 'orchestrator', design, true]);
  return list;
}

// The drawn pixels of a slime on a grid of 4 px, found by taking the slime
// out of the picture, each clicked through the diagram's own handling: once
// as it was pictured and once with its movements 300 ms on, as for a person
// who aims and then presses. The words beside it stay the box's.
async function area(h) {
  const E = (x) => h.evaluate(x);
  const moving = await themeBundle(h, 'area-moving', { dir: writeMovingPack(path.join(h.work, 'moving')) });
  const example = await themeBundle(h, 'area-example', { builtin: 'example' });
  const srv = await h.serve(h.bin, ['-example', 'studio', '-no-containers']);
  await h.viewport(1512, 982);
  await h.load(srv.base);
  await h.until(`document.querySelectorAll('.ag-box .mascot').length > 5`, 8000);
  await E(HOLD_DATA);
  await E(ASK_ONLY);
  const c = areaView(h);
  await drawnDesigns(c, moving, movingList());
  const items = Object.keys(example.theme ? example.theme.items : example.items);
  await enterOnCorner(c);
  await cardWords(c);
  await neighbourOverPart(c, moving);
  await releasedOnCanvas(c);
  await drawnDesigns(c, example, [
    ...items.map((d) => [100, 'worker', d]),
    ...[64, 100, 220].map((z) => [z, 'orchestrator', 'cloud+moons']),
  ]);
  await E(`document.getAnimations().forEach((a) => a.play()); window.MascotGL.tune({ on: true }); true`);
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.stopChild(srv.child);
}

// Under a finger at both phone sizes, on a web view whose isPointInFill and
// isPointInStroke take only an SVGPoint (a stand-in refuses a DOMPoint, and
// with __broken everything): taps on six slimes jump and open nothing, taps
// beside them open the box, a near miss reaches farther than a mouse's but
// never over words, and two fingers make no slime jump.
const OLD_VIEW = `for (const n of ['isPointInFill', 'isPointInStroke']) {
  const real = SVGGeometryElement.prototype[n];
  SVGGeometryElement.prototype[n] = function (p) {
    if (window.__broken || !(p instanceof SVGPoint)) throw new TypeError("parameter 1 is not of type 'SVGPoint'");
    window.__asked = (window.__asked || 0) + 1;
    return real.call(this, p);
  };
}`;
async function nearMiss({ h, E, at, slimes, back }) {
  // A near miss: left of the first slime, where only a finger's reach finds
  // it. Then a card's words are drawn over the very place.
  // The slimes stand still meanwhile.
  const hold = () => E(`document.getAnimations().forEach((a) => a.pause()); true`);
  await sleep(1500);
  await hold();
  const miss = await E(`(() => {
      const box = document.querySelector('.ag-box[data-id="' + ${JSON.stringify(slimes[0] ? slimes[0].id : '')} + '"]'), m = box.querySelector('.mascot'), r = m.getBoundingClientRect();
      for (let y = Math.round(r.top + r.height * 0.7); y > r.top; y -= 3) for (let x = Math.round(r.left - 14); x < r.left + r.width / 2; x++) {
        if (!Mascots.claims(m, x, y, false) && Mascots.claims(m, x, y, 'finger')) {
          return Mascots.claims(m, x, y, true) ? null : { x, y, under: document.elementFromPoint(x, y)?.closest('.ag-box')?.dataset.id || '' };
        }
        if (Mascots.claims(m, x, y, true)) break;
      }
      return null;
    })()`);
  if (miss) {
    // A click at exactly that place, after a pointer of that kind went down
    // there (Chrome moves a real tap's click towards what can be clicked):
    // whether it goes on to the box.
    await E(`window.__press = (x, y, pointerType) => {
        const n = document.elementFromPoint(x, y), o = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerId: 77, isPrimary: true, pointerType };
        n.dispatchEvent(new PointerEvent('pointerdown', o));
        n.dispatchEvent(new PointerEvent('pointerup', o));
        let through = false;
        const note = (e) => { through = true; e.preventDefault(); };
        addEventListener('click', note);
        n.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 }));
        removeEventListener('click', note);
        return through;
      }; true`);
    const press = (type, at = miss) => E(`__press(${at.x}, ${at.y}, '${type}')`);
    const by = { finger: await press('touch') };
    await sleep(1500);
    await hold();
    by.mouse = await press('mouse');
    h.check(
      `${at}: a near miss by a finger is the slime's where a mouse's is the box's`,
      !by.finger && by.mouse,
      JSON.stringify({ miss, by }),
    );
    await back();
    await hold();
    return onTheWords({ h, E, at, slimes, back }, miss, press);
  }
  h.check(`${at}: a place only a finger's reach finds`, false);
  return false;
}

// On the card's words a finger's reach has ended: on the name as it stands, and
// with the words laid over the very place of the near miss. Says whether there
// was a place on the name to try.
async function onTheWords({ h, E, at, slimes, back }, miss, press) {
  const hold = () => E(`document.getAnimations().forEach((a) => a.pause()); true`);
  // A place on the name itself that only a finger's reach would find.
  const named = await E(`(() => {
      const box = document.querySelector('.ag-box[data-id="${slimes[0].id}"]'), m = box.querySelector('.mascot'), r = box.querySelector('.sl-name').getBoundingClientRect();
      for (let y = Math.ceil(r.top); y < r.bottom; y++) for (let x = Math.ceil(r.left); x < r.right; x++)
        if (!Mascots.claims(m, x, y, false) && Mascots.claims(m, x, y, 'finger')) return { x, y };
      return null;
    })()`);
  // (beside the slime there may be none; one size at least has it: see phone.)
  if (named) {
    h.check(`${at}: a finger's reach ends where the name begins`, await press('touch', named), JSON.stringify({ named }));
    await back();
  }
  await hold();
  // The words go over the very place: beside the slime, or up from under it.
  const words = await E(`(() => {
      const box = document.querySelector('.ag-box[data-id="${slimes[0].id}"]'), t = box.querySelector('.sl-text');
      const k = new DOMMatrix(document.querySelector('.ag-world').style.transform).a;
      t.style.position = 'relative';
      t.style.left = ((${miss.x} - 4 - t.getBoundingClientRect().left) / k) + 'px';
      t.style.minWidth = '80px';
      const r = t.getBoundingClientRect();
      if (${miss.y} < r.top || ${miss.y} > r.bottom) t.style.top = ((${miss.y} - 4 - r.top) / k) + 'px';
      const now = t.getBoundingClientRect();
      return [now.left, now.top, now.right, now.bottom].map(Math.round);
    })()`);
  const onWords = await press('touch');
  h.check(`${at}: a finger's reach never takes a place on a card's words`, onWords, JSON.stringify({ miss, words }));
  await back();
  await E(
    `document.querySelectorAll('.sl-text').forEach((t) => { t.style.cssText = ''; }); document.getAnimations().forEach((a) => a.play()); true`,
  );
  return !!named;
}

async function twoFingers({ h, E, at, slimes, f }) {
  // Two fingers on two slimes, pinched: no slime jumps, no box opens.
  await sleep(1200);
  if (slimes.length > 1) {
    const [a, b] = [slimes[0].on, slimes[1].on];
    await f.down(1, ...a);
    await f.down(2, ...b);
    await f.move({ 1: [a[0] - 10, a[1] - 10], 2: [b[0] + 10, b[1] + 10] });
    await f.up();
    await sleep(400);
    const s = await E(`({ hash: location.hash, joy: document.querySelectorAll('.ag-box .mascot.m-joy').length })`);
    h.check(`${at}: a pinch on two slimes makes neither jump and opens nothing`, s.hash === '#/agents' && !s.joy, JSON.stringify(s));
  }
}

async function failingHitTest({ h, E, at }, base, size) {
  // A hit test that fails altogether: the slime's picture is still its own.
  await phoneTab(h, base, size, { script: OLD_VIEW });
  await E(`window.__broken = true; true`);
  const one = await E(`(() => {
      const box = document.querySelector('.ag-need')?.closest('.ag-box') || document.querySelector('.ag-box');
      const p = box.querySelector('.sl-pic').getBoundingClientRect(), t = box.querySelector('.sl-text').getBoundingClientRect(), v = document.querySelector('.ag-cv').getBoundingClientRect();
      return { id: box.dataset.id, on: [p.left + p.width / 2, p.top + p.height / 2], beside: [Math.min(t.right - 3, v.right - 6), t.top + t.height / 2] };
    })()`);
  const before = h.problems.length;
  const g = fingers(h);
  await g.tap(...one.on);
  await sleep(500);
  const onIt = await E(`location.hash`);
  const said = h.problems.splice(before);
  await g.tap(...one.beside);
  await sleep(500);
  h.check(
    `${at}: a hit test that fails never lets a tap on a slime through to the box, and a tap beside it still opens it`,
    onIt === '#/agents' &&
      said.length > 0 &&
      said.every((x) => x.includes('SVGPoint')) &&
      (await E(`location.hash`)).startsWith('#/agents/'),
    JSON.stringify({ onIt, said: said.slice(0, 2) }),
  );
  h.problems.splice(before);
}

// In the page: up to six cards with a slime's middle and a place on their words, clear of the controls.
const SIX = `(() => {
    const v = document.querySelector('.ag-cv').getBoundingClientRect(), c = document.querySelector('.ag-controls').getBoundingClientRect();
    const free = (x, y) => x > v.left + 4 && x < v.right - 4 && y > v.top + 4 && y < v.bottom - 4 && !(x < c.right + 4 && y > c.top - 4);
    return [...document.querySelectorAll('.ag-box')].map((box) => {
      const m = box.querySelector('.mascot');
      if (!m) return null;
      const p = box.querySelector('.sl-pic').getBoundingClientRect(), t = box.querySelector('.sl-text').getBoundingClientRect();
      // (with the words out of view the place beside would be held back onto the slime: such a card is left out)
      const on = [p.left + p.width / 2, p.top + p.height * 0.6], beside = [Math.min(t.right - 3, v.right - 6), t.top + t.height / 2];
      return free(...on) && free(...beside) && beside[0] > t.left && document.elementFromPoint(...beside)?.closest('.ag-box') === box ? { id: box.dataset.id, on, beside } : null;
    }).filter(Boolean).slice(0, 6);
  })()`;

// Taps on the six slimes jump and open nothing; taps beside two of them open the box.
async function tapSlimes({ h, E, at, slimes, back, f }) {
  const after = (id) =>
    E(
      `(() => { const box = document.querySelector('.ag-box[data-id=${JSON.stringify('${id}')}]'); return { hash: location.hash, joy: !!box.querySelector('.mascot.m-joy') }; })()`.replace(
        '${id}',
        id,
      ),
    );
  const taps = async (name, expr) => {
    const got = [];
    for (const s of slimes) {
      await sleep(100);
      await f.tap(...s.on);
      await sleep(250);
      const r = await after(s.id);
      got.push(r);
      if (r.hash !== '#/agents') await back();
    }
    h.check(`${at}: ${name}`, slimes.length === 6 && got.every(expr), JSON.stringify({ n: slimes.length, got }));
  };
  await taps('taps on six slimes jump and open nothing', (r) => r.hash === '#/agents' && r.joy);
  h.check(`${at}: the shapes were asked with an SVGPoint`, await E(`window.__asked > 0`));
  await h.shot(`phone-taps-${at}`);
  const opened = [];
  for (const s of slimes.slice(0, 2)) {
    await f.tap(...s.beside);
    await sleep(500);
    opened.push(await E(`location.hash`));
    await back();
  }
  h.check(
    `${at}: taps beside them open the box`,
    opened.length === 2 && opened.every((x) => x.startsWith('#/agents/')),
    JSON.stringify(opened),
  );
}

async function phoneSize(h, base, size) {
  const E = (x) => h.evaluate(x);
  const at = size.join('x');
  await phoneTab(h, base, size, { script: OLD_VIEW });
  const f = fingers(h);
  // Zoomed out far enough for six slimes and more.
  const minus = await E(
    `(() => { const r = document.querySelector('[aria-label="Zoom out"]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  // A slime's middle, and a place on its card's words, both clear of the
  // controls.
  let slimes = [];
  for (let i = 0; i < 4 && slimes.length < 6; i++) {
    await f.tap(...minus);
    await sleep(1500);
    slimes = await E(SIX);
  }
  const back = async () => {
    await E(`location.hash = '#/agents'; true`);
    await h.until(`!document.querySelector('.ag-cv').closest('[hidden]')`, 8000);
    await sleep(900);
  };
  const t = { h, E, at, slimes, back, f };
  await tapSlimes(t);
  const named = await nearMiss(t);
  await twoFingers(t);
  await failingHitTest(t, base, size);
  return named;
}

async function phone(h) {
  const srv = await h.serve(h.bin, ['-example', 'studio', '-no-containers']);
  const named = [];
  for (const size of PHONES) named.push(await phoneSize(h, srv.base, size));
  h.check(
    'phones: a finger is tried on a name, at a place beside the slime that only its reach finds',
    named.some(Boolean),
    JSON.stringify({ sizes: PHONES, named }),
  );
  await h.stopChild(srv.child);
}

Harness.main(async (h) => {
  h.bin = h.build();
  await h.browser({
    ignoreLog: (t) => t.includes('ERR_CONNECTION_REFUSED') || t.includes('/api/stacks') || t.includes('/api/v3/memory/graph'),
  });
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('agent-monitor.look', '"slimes"'); localStorage.setItem('agent-monitor.agents.mode', '"slimes"'); } catch (e) {}`,
  });
  const only = ['--logo', '--designs', '--again', '--area', '--far', '--phone'].filter((f) => process.argv.includes(f));
  const does = (f) => !only.length || only.includes(f);
  if (does('--logo')) {
    await logo(h, 'default', null);
    await logo(h, 'example', { builtin: 'example' });
  }
  if (does('--designs')) await designs(h);
  if (does('--again')) await again(h);
  if (does('--area')) await area(h);
  if (does('--far')) await checkFarClicks(h, (await h.serve(h.bin, ['-example', 'studio', '-no-containers'])).base);
  // Last: it goes on in tabs of its own.
  if (does('--phone')) await phone(h);
});
