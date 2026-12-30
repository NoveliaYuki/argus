#!/usr/bin/env node
// Headless browser check of the zoomed Agents diagram on the program's invented
// demo data, in both looks: it is drawn anew at its zoom after every kind of zoom, once that
// rests, and nothing jumps when it is. Headless Chrome draws every picture
// afresh, so blurred layers cannot be seen here; what the app's window really
// gets is read by app/drive/scenarios/sharp.txt. This holds the rule on the page:
// the sheet undoes the zoom the drawing is painted at, no part of the drawing is a
// layer of its own (it would make the drawing one, kept at the size of 100 %),
// and what turns lies in its place on the card.
//
//   node test/browser/agents-sharp.mjs [--out DIR] [--chrome PATH] [--theme light] [--only professional|slimes|stills]

import { Harness, sleep, setAppearance } from './lib/harness.mjs';
import { checkCrowd, checkStills } from './lib/crowd-check.mjs';

const STATE = `(() => {
  const m = (s) => new DOMMatrix(document.querySelector(s).style.transform);
  const world = m('.ag-world'), sheet = m('.ag-sheet'), drawing = m('.ag-drawing'), d = devicePixelRatio;
  const mid = (n) => { const r = n.getBoundingClientRect(); return [(r.left + r.right) / 2, (r.top + r.bottom) / 2]; };
  const off = (v) => Math.abs(v * d - Math.round(v * d));
  const cards = [...document.querySelectorAll('.ag-box')].map((b) => { const r = b.getBoundingClientRect(); return [r.left, r.top, r.width]; });
  const spin = [...document.querySelectorAll('.ag-box [data-ico="spin"]')], turns = [...document.querySelectorAll('.ag-turns .pr-turn')];
  const running = document.querySelectorAll('.ag-box[data-type="worker"][data-state="running"]').length;
  // As wide as the mark's place, of which a Professional one takes twelve fourteenths.
  const part = document.querySelector('.ag-cv').dataset.skin === 'slimes' ? 1 : 12 / 14;
  // In the Slimes look the slimes' canvas paints them: where it says it does.
  const cv = document.querySelector('.ag-cv'), spun = window.MascotGL?.spun(cv), o = cv.getBoundingClientRect(), spots = [];
  for (let i = 0; spun && i < spun.spots.length; i += 3) spots.push([o.left + world.e + spun.spots[i] * world.a, o.top + world.f + spun.spots[i + 1] * world.a, spun.spots[i + 2] * world.a]);
  const strays = spin.filter((s) => {
    if (spun) { const a = mid(s), w = s.getBoundingClientRect().width; return spots.filter((b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.6 && Math.abs(b[2] - w) < 0.1).length !== 1; }
    const t = turns.filter((n) => n.dataset.of === s.closest('.ag-box').dataset.id), a = mid(s), b = t.length === 1 && mid(t[0]);
    return !b || Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.6 || Math.abs(parseFloat(getComputedStyle(t[0]).width) - s.getBoundingClientRect().width * part) > 0.1;
  }).length;
  const inside = document.querySelector('.ag-drawing');
  const layers = [...inside.querySelectorAll('*')].filter((n) => !(n instanceof SVGElement) && getComputedStyle(n).willChange !== 'auto').length
    + inside.getAnimations({ subtree: true }).filter((a) => !(a.effect.target instanceof SVGElement) && a.effect.getKeyframes().some((k) => ['transform', 'opacity', 'rotate', 'scale', 'translate', 'filter'].some((p) => p in k))).length;
  return { k: world.a, net: +(world.a * sheet.a).toFixed(6), painted: +(drawing.a / world.a).toFixed(6), onPixels: off(world.e) < 0.01 && off(world.f) < 0.01, cards, spinning: spin.length, running, turns: spun ? spots.length : turns.length, spun: !!spun, shown: turns.filter((n) => n.checkVisibility()).length, strays, layers };
})()`;

const WORLD = `document.querySelector('.ag-world').style.transform`;
const drawnAt = (s) => Math.abs(s.net - 1) < 1e-4 && Math.abs(s.painted - 1) < 1e-4 && s.onPixels;

// Every running worker has one spinner, and it lies in the place its card keeps free.
const inPlace = (s) => s.running > 0 && s.spinning === s.running && s.turns === s.running && !s.strays;

// At any zoom: every card keeps all its elements visible (no semantic zoom),
// nothing extra appears, and cards keep identical diagram coordinates.
const ZOOM_LOOK = `(() => {
  const k = new DOMMatrix(document.querySelector('.ag-world').style.transform).a, cv = document.querySelector('.ag-cv');
  const shown = (n) => !!n && n.checkVisibility() && n.getBoundingClientRect().width > 0;
  const bad = [], slimes = cv.dataset.skin === 'slimes';
  if (cv.dataset.zoom) bad.push('data-zoom=' + cv.dataset.zoom);
  for (const b of document.querySelectorAll('.ag-box')) {
    const id = b.dataset.id;
    const req = slimes
      ? ['.sl-name', '.sl-when', ...(b.dataset.type === 'worker' ? ['.sl-rn'] : ['.sl-task'])]
      : ['.pr-ico', '.ag-name', '.pr-status > span:last-child', ...(b.querySelector('.pr-body') ? ['.pr-tx'] : []), ...(b.dataset.type === 'orchestrator' ? ['.ag-extra-orch'] : [])];
    for (const s of req) {
      const n = b.querySelector(s);
      if (n && n.textContent.trim() && !shown(n)) bad.push(id + ' hid ' + s);
      if (!n && !s.includes('tx')) bad.push(id + ' missing ' + s);
    }
    for (const extra of b.querySelectorAll('.ag-note, .ag-role')) if (shown(extra)) bad.push(id + ' revealed ' + extra.className);
    const need = b.querySelector('.ag-need');
    if (need && !shown(need.querySelector('span'))) bad.push(id + ' hid badge text');
  }
  for (const p of document.querySelectorAll('.ag-llabel')) if (!shown(p.querySelector('span'))) bad.push('hid pill text');
  return { k: +k.toFixed(3), bad, cards: [...document.querySelectorAll('.ag-box')].map((b) => { const r = b.getBoundingClientRect(), o = document.querySelector('.ag-drawing').getBoundingClientRect(); return [(r.left - o.left) / k, (r.top - o.top) / k, r.width / k, r.height / k].map((v) => Math.round(v * 10) / 10).join(); }).join(' ') };
})()`;

const READY = `!document.documentElement.hasAttribute('data-veil') && document.body.dataset.section === 'agents' && document.querySelectorAll('.ag-box').length > 3`;

// The spinners as the slimes' canvas paints them: a ring open by a quarter about
// the middle of each place, in the screen's own picture and at every zoom; they
// turn, nothing of the page does, and they stand still while the server is away.
async function checkSpun(h) {
  const E = (x) => h.evaluate(x);
  const zoomTo = (k) =>
    E(`(async () => { const cv = document.querySelector('.ag-cv'), r = cv.getBoundingClientRect(), now = new DOMMatrix(document.querySelector('.ag-world').style.transform).a, b = document.querySelector('.ag-box[data-type="worker"][data-state="running"]').getBoundingClientRect();
    cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2, deltaY: -Math.log(${k} / now) / 0.01 }));
    await new Promise((done) => setTimeout(done, 700)); return true; })()`);
  const bad = [],
    seen = [];
  for (const k of [0.3, 1, 2.2, 0.8]) {
    await zoomTo(k);
    const at = await E(
      `(() => { const cv = document.querySelector('.ag-cv').getBoundingClientRect(); return [...document.querySelectorAll('.ag-box [data-ico="spin"]')].map((n) => n.getBoundingClientRect()).filter((r) => r.left > cv.left + 20 && r.right < cv.right - 20 && r.top > cv.top + 20 && r.bottom < cv.bottom - 100).slice(0, 4).map((r) => [(r.left + r.right) / 2, (r.top + r.bottom) / 2, r.width]); })()`,
    );
    if (!at.length) bad.push([k, 'none in view']);
    const png = (await h.page('Page.captureScreenshot', { format: 'png' })).data;
    const got = await E(`(async () => {
      const img = new Image(); img.src = 'data:image/png;base64,${png}'; await img.decode();
      const c = new OffscreenCanvas(img.width, img.height).getContext('2d'); c.drawImage(img, 0, 0);
      const d = img.width / innerWidth, px = (x, y) => c.getImageData(Math.floor(x * d), Math.floor(y * d), 1, 1).data;
      return ${JSON.stringify(at)}.map(([x, y, w]) => {
        const ground = px(x, y), off = (p) => Math.max(...[0, 1, 2].map((i) => Math.abs(p[i] - ground[i])));
        const ring = [...Array(72)].map((_, i) => off(px(x + Math.cos(i * Math.PI / 36) * w * 0.35, y + Math.sin(i * Math.PI / 36) * w * 0.35)));
        const top = Math.max(...ring);
        return { drawn: +(ring.filter((v) => v > top / 2).length / 72).toFixed(2), strong: top };
      });
    })()`);
    seen.push([k, ...got.map((g) => g.drawn)]);
    // 19 of the ring's 26.4, and its round ends
    for (const g of got) if (g.drawn < 0.7 || g.drawn > 0.88 || g.strong < 40) bad.push([k, g]);
  }
  h.check(
    'slimes: the canvas paints each spinner in its place, an open ring, at 30, 100, 220 and 80 %',
    !bad.length,
    JSON.stringify({ bad, seen }),
  );
  // From one painting to a later one, each at the frame that shows it: how often it paints does not count.
  const turn = () =>
    E(`(async () => {
      const cv = document.querySelector('.ag-cv'), angle = () => window.MascotGL.spun(cv)?.angle;
      const frame = () => new Promise(requestAnimationFrame), start = performance.now();
      const painted = async () => { const was = angle(); while (angle() === was && performance.now() - start < 3000) await frame(); return { angle: angle(), t: performance.now() }; };
      const a = await painted();
      while (performance.now() - a.t < 400) await frame();
      const b = await painted(), whole = 2 * Math.PI;
      if (a.angle === undefined || b.angle === undefined) return null;
      return { by: +(((b.angle - a.angle + whole) % whole) / whole).toFixed(2), in: +((b.t - a.t) / 1000).toFixed(2), page: document.getAnimations().filter((x) => x.playState === 'running' && x.effect.target?.matches?.('.pr-turn')).length };
    })()`);
  const on = await turn();
  h.check(
    'slimes: they turn once a second and no spinner of the page runs',
    !!on && Math.abs(on.by - on.in) < 0.12 && on.page === 0,
    JSON.stringify(on),
  );
  const colour = await E(
    `(() => { const c = getComputedStyle(document.querySelector('.ag-turns')).color.match(/[\\d.]+/g).slice(0, 3).map((v) => +(v / 255).toFixed(2)); return [c.join(), window.MascotGL.spun(document.querySelector('.ag-cv')).tint.slice(0, 3).map((v) => +v.toFixed(2)).join()]; })()`,
  );
  h.check("slimes: they have the colour of the page's", colour[0] === colour[1], JSON.stringify(colour));
}

// A slow zoom in from half size, two turns of the wheel in every frame: how far what is painted is
// enlarged at most, and how often it is drawn anew in one frame and in all.
async function checkWay(h, look, many) {
  const got = await h.evaluate(`(async () => {
    const cv = document.querySelector('.ag-cv'), r = cv.getBoundingClientRect(), of = (s) => new DOMMatrix(document.querySelector(s).style.transform).a;
    const turn = (d) => cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, deltaY: d }));
    turn(-Math.log(0.5 / of('.ag-world')) / 0.01);
    await new Promise((done) => setTimeout(done, 700));
    const got = { cards: document.querySelectorAll('.ag-box').length, enlarged: 1, inOne: 0, drawn: 0 };
    let was = of('.ag-drawing');
    for (let i = 0; i < 40; i++) {
      await new Promise(requestAnimationFrame);
      let n = 0;
      for (const d of [-1.5, -1.5]) { turn(d); const now = of('.ag-drawing'); if (now !== was) n++; was = now; }
      got.inOne = Math.max(got.inOne, n); got.drawn += n;
      got.enlarged = Math.max(got.enlarged, of('.ag-world') / was);
    }
    got.enlarged = +got.enlarged.toFixed(2);
    // A turn that goes far, and another in the same frame: one drawing.
    await new Promise(requestAnimationFrame);
    let jumps = 0;
    for (const d of [30, 30]) { turn(d); if (of('.ag-drawing') !== was) jumps++; was = of('.ag-drawing'); }
    got.jumps = jumps;
    await new Promise((done) => setTimeout(done, 700));
    return got; })()`);
  // Each drawing of many costs a long frame, a Professional one the longest: the
  // way is drawn only as often as their largest enlargement asks.
  const [who, most, least, atMost, words] = !many
    ? ['few', 1.31, 4, Infinity, 'drawn anew before they are enlarged by more than a quarter']
    : look === 'slimes'
      ? ['many', 1.4, 3, 4, 'drawn anew before they are enlarged by more than two fifths']
      : ['many', 1.7, 2, 2, 'drawn anew before they are enlarged by more than seven tenths, twice in all'];
  const often = Math.max(got.inOne, got.jumps) <= 1 && got.drawn >= least && got.drawn <= atMost;
  h.check(
    `${look}: ${who} cards on the way in are ${words}, once a frame at most`,
    got.cards > 40 === many && got.enlarged <= most && often,
    JSON.stringify(got),
  );
}

async function asItOpens(c, look) {
  const { h, E } = c;
  const opened = await E(STATE);
  h.check(
    `${look}: as it opens, before any zoom, each spinner is in its place`,
    drawnAt(opened) && inPlace(opened) && !opened.layers,
    JSON.stringify({ ...opened, cards: opened.cards.length }),
  );
}

async function theZoomsTogether(c, look, wrong, jumps, still) {
  const { h } = c;
  h.check(
    `${look}: after every kind of zoom the diagram is drawn anew at its zoom, on whole pixels, with no layer inside and each spinner in its place`,
    !wrong.length && !still,
    JSON.stringify({ wrong, still }),
  );
  h.check(`${look}: nothing jumps when it is drawn anew`, !jumps.length, JSON.stringify(jumps));
}

async function everyKindOfZoom(c, look, wheel, key) {
  const { h, E, press } = c;
  const ways = [
    ['the wheel with Command', wheel(-60, 4, 6)],
    ['a trackpad pinch', wheel(-12, 2, 6)],
    ['the - button', () => press('.ag-btn[aria-label="Zoom out"]')],
    ['the + button', () => press('.ag-btn[aria-label="Zoom in"]')],
    ['the percent button', () => press('.ag-zoomword')],
    ['the + key', key('+')],
    ['the - key', key('-')],
    ['the 0 key', key('0')],
    ['a pinch all the way in', wheel(-60, 2, 8)],
    ['a pinch all the way out', wheel(60, 2, 12)],
    ['the f key', key('f')],
    [
      'a zoom, then another size of the window',
      async () => {
        await wheel(-60, 4, 5)();
        await h.viewport(1301, 811);
      },
    ],
  ];
  const wrong = [],
    jumps = [];
  let still = 0,
    was = (await E(STATE)).k;
  for (const [name, way] of /** @type {[string, () => Promise<unknown>][]} */ (ways)) {
    const before = await E(WORLD);
    await way();
    // The first moment it no longer moves (a button's zoom glides), and well after it was drawn anew.
    await E(`(async () => { const t = () => ${WORLD}, end = performance.now() + 1500; let last = ${JSON.stringify(before)}, same = 0;
        while (same < 3 && performance.now() < end) { await new Promise(requestAnimationFrame); same = t() === last && t() !== ${JSON.stringify(before)} ? same + 1 : 0; last = t(); } return true; })()`);
    const first = await E(STATE);
    await sleep(400);
    const s = await E(STATE);
    if (s.k === was && name !== 'the 0 key') still++;
    was = s.k;
    if (!drawnAt(s) || s.strays || s.layers || !inPlace(s)) wrong.push([name, { ...s, cards: s.cards.length }]);
    const by = Math.max(0, ...first.cards.map((c, i) => Math.max(...c.map((v, j) => Math.abs(v - s.cards[i][j])))));
    if (first.k === s.k && by > 0.51) jumps.push([name, by]);
  }
  await theZoomsTogether(c, look, wrong, jumps, still);
}

async function aViewRestored(c, look, wheel) {
  const { h, E, load } = c;
  await wheel(-60, 2, 4)();
  await sleep(700); // it is remembered
  const left = await E(STATE);
  await load();
  const back = await E(STATE);
  h.check(
    `${look}: a view restored at start is drawn at its zoom`,
    Math.abs(back.k - left.k) < 0.001 && drawnAt(back) && inPlace(back) && !back.layers,
    JSON.stringify({ left: left.k, ...back, cards: back.cards.length }),
  );
  return back;
}

async function cardsComeAndGo(c, look, back) {
  const { h, E, answer } = c;
  // A card that comes moves those after it; one that ends loses its spinner.
  const places = `Object.fromEntries([...document.querySelectorAll('.ag-box')].map((b) => [b.dataset.id, b.style.left + b.style.top]))`;
  const here = await E(places);
  await answer(`(busy) => { const { t, step } = busy[0]; t.steps.unshift({ ...step, job: 'J-1' }, { ...step, job: 'J-2' }); }`);
  await sleep(700);
  const there = await E(places),
    more = await E(STATE);
  const went = Object.keys(here).filter((id) => there[id] && there[id] !== here[id]).length;
  h.check(
    `${look}: when cards come and others move, each spinner is in its place`,
    went > 0 && more.running === back.running + 2 && inPlace(more) && drawnAt(more) && !more.layers,
    JSON.stringify({ went, was: back.running, ...more, cards: more.cards.length }),
  );
  await answer(
    `(busy) => { for (const { step } of busy.slice(0, 2)) Object.assign(step, { state: 'finished', status: 'succeeded', ended: new Date().toISOString() }); }`,
  );
  await sleep(700);
  const less = await E(STATE);
  h.check(
    `${look}: a worker that ends has no spinner, the others keep theirs`,
    less.running < back.running && inPlace(less) && !less.layers,
    JSON.stringify({ was: back.running, ...less, cards: less.cards.length }),
  );
}

async function manyCards(c, look, wheel) {
  const { h, E, load, answer } = c;
  // Many cards: a zoom out paints them once on its way, at life size, and at its own zoom once it rests.
  await answer(
    `(busy) => { const { t, step } = busy[0]; for (let i = 0; i < 45; i++) t.steps.push({ ...step, job: 'J-' + (9000 + i) }); }`,
  );
  await sleep(500);
  await checkWay(h, look, true);
  await wheel(-60, 2, 8)();
  await sleep(500);
  const way =
    await E(`(() => { const cv = document.querySelector('.ag-cv'), r = cv.getBoundingClientRect(), painted = () => new DOMMatrix(document.querySelector('.ag-drawing').style.transform).a, seen = [painted()];
      for (let i = 0; i < 30; i++) { cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, deltaY: 8 })); if (painted() !== seen.at(-1)) seen.push(painted()); }
      return seen.map((k) => +k.toFixed(2)); })()`);
  await sleep(700);
  const far = await E(STATE);
  h.check(
    `${look}: with many cards a zoom out paints them once on its way, at life size, and at its own zoom at rest`,
    way.join() === '2.2,1' && far.running > 60 && drawnAt(far) && inPlace(far),
    JSON.stringify({ way, ...far, cards: far.cards.length }),
  );
  await load();
}

async function aFarZoom(c, look, w, k, zoomTo) {
  const { h, E, theme } = c;
  await zoomTo(k);
  const s = await E(ZOOM_LOOK),
    all = await E(STATE);
  if (w === 1440)
    h.check(
      `${look}: at ${Math.round(k * 100)} % every element stays visible and sharp with no semantic zoom switch`,
      s.bad.length === 0 && inPlace(all) && drawnAt(all),
      JSON.stringify({ k: s.k, bad: s.bad.slice(0, 6), strays: all.strays }),
    );
  if (w === 1440 || k === 0.45) await h.shot(`far-${look}-${theme}-${w}-${Math.round(k * 100)}`);
}

async function farOut(c, look) {
  const { h, E } = c;
  const zoomTo = (k) =>
    E(`(async () => { const cv = document.querySelector('.ag-cv'), r = cv.getBoundingClientRect(), now = new DOMMatrix(document.querySelector('.ag-world').style.transform).a;
      cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, deltaY: -Math.log(${k} / now) / 0.01 }));
      await new Promise((done) => setTimeout(done, 700)); return true; })()`);
  await zoomTo(1);
  const mid = await E(ZOOM_LOOK);
  await zoomTo(0.45);
  const out = await E(ZOOM_LOOK);
  await zoomTo(1.5);
  const close = await E(ZOOM_LOOK);
  h.check(
    `${look}: no card moves, resizes, hides or reveals elements across 45 %, 100 % and 150 %`,
    !mid.bad.length && !out.bad.length && !close.bad.length && mid.cards === out.cards && mid.cards === close.cards,
    JSON.stringify({ mid: mid.bad.slice(0, 4), out: out.bad.slice(0, 4), close: close.bad.slice(0, 4) }),
  );
  for (const w of [1440, 1100, 800, 412]) {
    await h.viewport(w, 900);
    for (const k of [0.35, 0.45, 1, 1.5]) {
      await aFarZoom(c, look, w, k, zoomTo);
    }
  }
}

async function atTheSizesOfAWindow(c, look, key) {
  const { h, theme } = c;
  // How it looks, whole and close, at the sizes of a window.
  for (const [w, tall] of [
    [1440, 900],
    [1100, 720],
    [800, 700],
    [412, 839],
  ]) {
    await h.viewport(w, tall);
    await sleep(400);
    await key('f')();
    await sleep(700);
    await h.shot(`sharp-${look}-${theme}-${w}-whole`);
    for (let i = 0; i < 4; i++) {
      await key('+')();
      await sleep(350);
    }
    await sleep(400);
    await h.shot(`sharp-${look}-${theme}-${w}-close`);
  }
  await h.viewport(1512, 982);
}

async function aLook(c, look) {
  const { h, E, theme, load } = c;
  await E(`(localStorage.clear(), localStorage.setItem('agent-monitor.look', '"${look}"'))`);
  await E(setAppearance(theme));
  await load();
  await asItOpens(c, look);
  const at = await h.center('.ag-cv');
  const wheel = (deltaY, modifiers, n) => async () => {
    for (let i = 0; i < n; i++) {
      await h.mouse('mouseWheel', at[0], at[1], { deltaX: 0, deltaY, modifiers });
      await sleep(16);
    }
  };
  const key = (k) => () =>
    E(`document.querySelector('.ag-cv').dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true }))`);
  await everyKindOfZoom(c, look, wheel, key);
  await checkWay(h, look, false);
  const back = await aViewRestored(c, look, wheel);
  await cardsComeAndGo(c, look, back);
  await manyCards(c, look, wheel);
  if (look === 'slimes') await checkCrowd(c);
  if (look === 'slimes') await checkSpun(h);
  await farOut(c, look);
  await atTheSizesOfAWindow(c, look, key);
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const theme = h.opts.theme || 'dark';
  const srv = await h.serve(h.build(), ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false, ignoreLog: (t) => t.includes('/api/v3/memory/graph') });
  await h.viewport(1512, 982);
  const load = async () => {
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url: srv.base });
    await h.until(READY, 25000);
    await sleep(1200);
  };
  await load();
  const press = async (sel) => {
    const p = await h.center(sel);
    await h.click(p[0], p[1]);
  };
  // In the page: the answer for the diagram as `change` makes it, read at once.
  const answer = (change) =>
    E(`(async () => {
    const real = window.realFetch ||= window.fetch, data = await import('/v3/data.js');
    window.fetch = async (url, options) => {
      const got = await real(url, options);
      if (!String(url).includes('/api/v3/pipeline')) return got;
      const body = await got.json(), lanes = body.lanes.filter((l) => l.kind !== 'orchestrator');
      const all = lanes.flatMap((l) => l.tasks || []).flatMap((t) => (t.steps || []).map((step) => ({ t, step })));
      const busy = all.filter(({ step }) => step.job && step.started && !step.ended);
      (${change})(busy);
      return new Response(JSON.stringify(body), { status: got.status, headers: { 'content-type': 'application/json' } });
    };
    await data.refresh(); await data.refresh();
    return true;
  })()`);
  const c = { h, E, theme, load, press, answer };
  for (const look of ['professional', 'slimes'].filter((l) => !h.opts.only || h.opts.only === l)) {
    await aLook(c, look);
  }
  // The stills of a crowd alone, which the whole Slimes look ends with.
  if (h.opts.only === 'stills') {
    await E(`(localStorage.clear(), localStorage.setItem('agent-monitor.look', '"slimes"'))`);
    await E(setAppearance(theme));
    await checkStills(c);
  }
  h.check('no console error', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
});
