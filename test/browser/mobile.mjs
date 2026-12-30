#!/usr/bin/env node
// The installable phone app: the manifest and install meta, the standalone
// mode with a notch, and the tailnet mode's refusals (docs/v2/MOBILE.md); and
// the diagram under fingers at two phone sizes: the first view, the pinch and
// the targets. The phone layouts of the other pages are checked by
// mobile-pages.mjs.
//
//   node test/browser/mobile.mjs [--out DIR] [--chrome PATH] [--audit]
//
// On invented demo data only. The tailnet part sends crafted requests (a
// Tailscale identity header, a served Host) to a second copy of the program
// started with the mode on: a stand-in for `tailscale serve`, which is not
// involved. Needs Node 22+ and Chrome.

import http from 'node:http';
import net from 'node:net';
import { writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep, setAppearance } from './lib/harness.mjs';
import { PHONES, phoneTab, fingers } from './lib/touch.mjs';
import { WORDS } from './lib/first-view-check.mjs';

// The zoom the diagram is painted at.
const PAINTED = `new DOMMatrix(document.querySelector('.ag-drawing').style.transform).a`;

// The diagram under fingers: at each phone size, what the first view shows,
// what two fingers do and what one does, and the zoom buttons.
async function diagram(h, base) {
  const E = (x) => h.evaluate(x);
  const view = () => E(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`).then(() => now());
  const now = () =>
    E(
      `(() => { const m = new DOMMatrix(document.querySelector('.ag-world').style.transform), r = document.querySelector('.ag-cv').getBoundingClientRect(); return { x: m.e, y: m.f, k: m.a, left: r.left, top: r.top, w: r.width, h: r.height }; })()`,
    );
  // The smallest card word on screen, in CSS px at this zoom.
  const smallest = (sel) =>
    E(`(() => {
    const k = new DOMMatrix(document.querySelector('.ag-world').style.transform).a, v = document.querySelector('.ag-cv').getBoundingClientRect();
    let min = 1e9, n = 0;
    for (const e of document.querySelectorAll(${JSON.stringify(sel)})) {
      const r = e.getBoundingClientRect();
      if (!e.textContent.trim() || r.width < 2 || r.height < 2 || r.right < v.left || r.left > v.right || r.bottom < v.top || r.top > v.bottom) continue;
      n++;
      min = Math.min(min, parseFloat(getComputedStyle(e).fontSize) * k);
    }
    return { min: Math.round(min * 100) / 100, n };
  })()`);
  const anchor = () =>
    E(`(() => {
    const box = document.querySelector('.ag-need')?.closest('.ag-box') || document.querySelector('.ag-box[data-type="orchestrator"]');
    const r = box.getBoundingClientRect(), v = document.querySelector('.ag-cv').getBoundingClientRect();
    return { needs: !!box.querySelector('.ag-need'), inside: r.left >= v.left - 1 && r.right <= v.right + 1 && r.top >= v.top - 1 && r.bottom <= v.bottom + 1, off: Math.round((r.left + r.right) / 2 - (v.left + v.right) / 2) };
  })()`);
  const still = () =>
    E(
      `({ hash: location.hash, selected: document.querySelectorAll('.ag-box.is-selected').length, jumped: document.querySelectorAll('.ag-box .mascot.m-joy').length, page: visualViewport.scale, drawer: document.querySelectorAll('.ag-drawer:not([hidden])').length })`,
    );
  const quiet = (s) => s.hash === '#/agents' && !s.selected && !s.jumped && s.page === 1 && !s.drawer;

  const c = { h, base, E, view, smallest, anchor, still, quiet };
  for (const size of PHONES) {
    const at = size.join('x');
    // What this Mac gives a page with nothing on it, just now.
    await h.viewport(...size);
    await h.page('Page.navigate', { url: 'about:blank' });
    await sleep(300);
    const empty = await E(
      `new Promise((done) => { const gaps = []; let last = 0; const step = (t) => { if (last) gaps.push(t - last); last = t; if (gaps.length < 60) requestAnimationFrame(step); else done(gaps.sort((a, b) => a - b)[30]); }; requestAnimationFrame(step); })`,
    );
    await phoneTab(h, base, size);
    const f = fingers(h);
    h.check(`${at}: a finger is what the page sees`, await E(`matchMedia('(pointer: coarse)').matches`));
    await theFirstView(c, size, at);

    const { cx, cy, along } = await twoFingers(c, at, f, empty);

    await oneFingerLifts(c, at, f, along, cx, cy);

    await twoFingersOnTwoSlimes(c, at, f);

    await oneFingerPans(c, at, f, cx, cy);

    await fitShowsTheTeam(c, size, at, f);

    await theProfessionalCards(c, size, at);
    await drawnAgainAtRest(c, size, at, cx, cy);
  }
}

// What a finger can aim at that is smaller than a finger: the needs-you badge
// and the chips of the connections. Each is reached in 44 px square of the
// screen about its middle, without taking a tap that lies on another control,
// on a slime or on the words of a card. A one-line Professional card is itself
// 44 px high under a finger, its words in its middle.
// The words of a card here are wherever text of it is drawn, not the parts the
// diagram itself takes for words: 'words' on the text, 'line' elsewhere on a
// one-line part that holds some (the dot before a status, say), where either
// outcome will do.
const WORDS_AT = `(box, x, y) => {
  const on = (r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  const k = new DOMMatrix(document.querySelector('.ag-world').style.transform).a;
  let line = '';
  for (const el of box.querySelectorAll('*')) {
    if (el.closest('svg, .mascot, .ag-need') || !el.textContent.trim() || getComputedStyle(el).visibility !== 'visible') continue;
    for (const text of [...el.childNodes].filter((n) => n.nodeType === 3 && n.nodeValue.trim())) {
      const range = document.createRange();
      range.selectNodeContents(text);
      if ([...range.getClientRects()].some(on)) return 'words';
    }
    const r = el.getBoundingClientRect();
    if (on(r) && r.height <= 2 * parseFloat(getComputedStyle(el).fontSize) * k) line = 'line';
  }
  return line;
}`;
// The same team with all but the first coordinator left without a task, which
// makes their Professional cards one line: the feed is changed in the page.
const IDLE_TEAM = `(() => { const real = window.fetch.bind(window); window.fetch = async (u, o) => { const r = await real(u, o); if (!String(u).includes('api/v3/pipeline') || !r.ok) return r; const d = await r.json(); d.lanes.filter((l) => l.kind !== 'orchestrator').slice(1).forEach((l) => { l.tasks = []; }); return new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } }); }; })();`;

// Puts the first chip's middle at a point of the screen (the diagram's own
// place for it is left).
const putChip = (x, y) =>
  `(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(), m = new DOMMatrix(document.querySelector('.ag-world').style.transform), chip = document.querySelector('.ag-llabel'); chip.style.left = (${x} - v.left - m.e) / m.a + 'px'; chip.style.top = (${y} - v.top - m.f) / m.a + 'px'; return chip.getAttribute('aria-label'); })()`;

const POKE = (x, y) =>
  `(() => { __hits.length = 0; const to = document.elementFromPoint(${x}, ${y}), at = { bubbles: true, cancelable: true, clientX: ${x}, clientY: ${y}, pointerType: 'touch', pointerId: 91, isPrimary: true, button: 0, detail: 1 }; to.dispatchEvent(new PointerEvent('pointerdown', at)); to.dispatchEvent(new PointerEvent('pointerup', at)); to.dispatchEvent(new MouseEvent('click', at)); return __hits.slice(); })()`;

// Points that must open nothing: just beyond the square of each badge and chip
// on bare canvas, and, for a mouse, inside it but beside what is drawn.
const BARE_SPOTS = `(() => {
  const cv = document.querySelector('.ag-cv'), v = cv.getBoundingClientRect();
  const all = [...cv.querySelectorAll('.ag-need, .ag-llabel')].map((c) => { const r = c.getBoundingClientRect(), mx = (r.left + r.right) / 2, my = (r.top + r.bottom) / 2; return { c, r, mx, my, hx: Math.max(22, r.width / 2), hy: Math.max(22, r.height / 2) }; });
  const bare = (x, y) => { const top = document.elementFromPoint(x, y); return x > v.left && x < v.right && y > v.top && y < v.bottom && !!top && cv.contains(top) && !top.closest('.ag-box, .ag-controls, .ag-need, .ag-llabel') && ![...cv.querySelectorAll('.ag-box .mascot')].some((m) => { const r = m.getBoundingClientRect(); return x > r.left - 12 && x < r.right + 12 && y > r.top - 12 && y < r.bottom + 12; }); };
  const reached = (x, y) => all.some((o) => Math.abs(x - o.mx) <= o.hx && Math.abs(y - o.my) <= o.hy);
  const beyond = [], beside = [];
  for (const t of all) {
    if (!t.c.contains(document.elementFromPoint(t.mx, t.my))) continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = t.mx + dx * (t.hx + 2), y = t.my + dy * (t.hy + 2);
      if (bare(x, y) && !reached(x, y)) beyond.push([x, y]);
      const bx = t.mx + dx * (t.r.width / 2 + 3), by = t.my + dy * (t.r.height / 2 + 3);
      if (bare(bx, by) && Math.abs(bx - t.mx) <= t.hx && Math.abs(by - t.my) <= t.hy) beside.push([bx, by]);
    }
  }
  return { beyond, beside };
})()`;

// Each badge and chip in view, with the points of its square of 44 px and what else lies at them.
const SQUARES = `(() => {
  const cv = document.querySelector('.ag-cv'), v = cv.getBoundingClientRect();
  const all = [...cv.querySelectorAll('.ag-need, .ag-llabel')];
  const inside = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  const away = (r, x, y) => Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
  const wordsAt = ${WORDS_AT};
  return all.map((c) => {
    const r = c.getBoundingClientRect(), mx = (r.left + r.right) / 2, my = (r.top + r.bottom) / 2;
    if (!inside(v, mx, my) || !c.contains(document.elementFromPoint(mx, my))) return null;
    const points = [];
    for (const dx of [-21, 0, 21]) for (const dy of [-21, -11, 0, 11, 21]) {
      const x = mx + dx, y = my + dy, top = document.elementFromPoint(x, y);
      if (!inside(v, x, y) || !top) continue;
      const box = top.closest('.ag-box');
      const other = top.closest('.ag-controls, .ag-need, .ag-llabel');
      const on = other && other !== c ? 'control'
        : (box && wordsAt(box, x, y))
        || ([...cv.querySelectorAll('.ag-box .mascot')].some((m) => inside(m.getBoundingClientRect(), x, y)) ? 'slime'
          : all.some((o) => o !== c && away(o.getBoundingClientRect(), x, y) < away(r, x, y)) ? 'nearer' : '');
      points.push({ x, y, dx, dy, on });
    }
    return { label: c.getAttribute('aria-label'), h: Math.round(r.height), points };
  }).filter(Boolean);
})()`;

async function reach(h, base) {
  const E = (x) => h.evaluate(x);
  // What the probes of all sizes and looks have met between them.
  const met = { words: 0, control: 0 };
  const c = { h, base, E };
  for (const size of PHONES) {
    for (const look of ['slimes', 'professional']) {
      const at = `${size.join('x')} ${look}`;
      await phoneTab(h, base, size, { look });
      const f = fingers(h);
      // Says what a tap came to and then keeps it from opening anything. (A
      // listener of the canvas itself, after the diagram's own.)
      await E(
        `(() => { window.__hits = []; document.querySelector('.ag-cv').addEventListener('click', (e) => { const c = e.target.closest('.ag-need, .ag-llabel'), b = e.target.closest('.ag-box'); __hits.push(c ? 'to:' + c.getAttribute('aria-label') : b ? 'box:' + b.dataset.id : 'canvas'); e.preventDefault(); e.stopPropagation(); }, true); return true; })()`,
      );
      const tap = async (x, y) => {
        await E(`__hits.length = 0`);
        await f.tap(x, y);
        return E(`__hits.slice()`);
      };
      // A finger exactly there: Chrome's own input moves a tap to a link near
      // it, which would say nothing of how far the diagram itself reaches.
      const poke = (x, y) => E(POKE(x, y));
      const targets = await E(SQUARES);
      const { missed, taken, free } = await tapsInEveryReach(c, targets, tap, met);
      h.check(
        `${at}: the badge and the chips are reached in 44 px square at the first view`,
        targets.length >= 3 && free >= targets.length * 6 && !missed.length,
        JSON.stringify({ n: targets.length, free, missed: missed.slice(0, 6) }),
      );
      h.check(`${at}: the reach takes no tap from another control or a card's words`, !taken.length, JSON.stringify(taken.slice(0, 6)));
      // A tap or a click that arrives on the canvas and opens nothing.
      const nothing = (hits) => hits.includes('canvas') && !hits.some((x) => x.startsWith('to:'));
      const spots = await tapsBeyondTheReach(c, at, poke, nothing);
      await clicksBesideAChip(c, at, poke, nothing, spots);
      await chipsUnderWhatCoversThem(c, at, poke, nothing);
      if (look !== 'slimes') continue;
      await aTapOnASlimeByAChip(c, at, tap);
    }
    await aTapUnderTheBadge(c, size);
    await theOneLineCards(c, size);
  }
  h.check('the probes of the reach met the words of a card and another control', met.words > 0 && met.control > 0, JSON.stringify(met));
}

// The facts of a box are for a pointer that rests on it or for the keyboard: a
// tap leaves none open, a held finger still shows them.
async function facts(h, base) {
  const E = (x) => h.evaluate(x);
  const tip = () =>
    E(
      `(() => { const t = document.querySelector('.ag-tip'); return !t.hidden && t.style.visibility !== 'hidden' ? t.textContent.slice(0, 60) : ''; })()`,
    );
  for (const size of PHONES) {
    const at = size.join('x');
    await phoneTab(h, base, size);
    const f = fingers(h);
    const spot = await E(
      `(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(); return [...document.querySelectorAll('.ag-box .mascot')].map((m) => m.getBoundingClientRect()).map((r) => [r.left + r.width / 2, r.top + r.height * 0.6]).find(([x, y]) => x > v.left + 10 && x < v.right - 10 && y > v.top + 10 && y < v.bottom - 70); })()`,
    );
    await f.tap(...spot);
    await sleep(400);
    let shown = await tip();
    h.check(`${at}: a tap on a slime leaves no facts open`, (await E(`location.hash`)) === '#/agents' && !shown, JSON.stringify({ shown }));

    await phoneTab(h, base, size);
    const g = fingers(h);
    await g.down(0, ...spot);
    await sleep(800);
    shown = await tip();
    await g.up();
    h.check(`${at}: a finger held on a slime shows its facts`, !!shown, JSON.stringify({ shown }));

    await phoneTab(h, base, size, { look: 'professional' });
    const card = await E(
      `(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(); return [...document.querySelectorAll('.ag-box .ag-name')].map((e) => e.getBoundingClientRect()).map((r) => [r.left + r.width / 2, r.top + r.height / 2]).find(([x, y]) => x > v.left + 10 && x < v.right - 10 && y > v.top + 30 && y < v.bottom - 70); })()`,
    );
    const k = fingers(h);
    await k.tap(...card);
    await sleep(700);
    shown = await tip();
    const opened = await E(`document.querySelectorAll('.ag-drawer:not([hidden])').length`);
    h.check(`${at}: a tap on a card opens its drawer and leaves no facts open`, opened === 1 && !shown, JSON.stringify({ opened, shown }));
    // The close gives the card the focus back: no facts then either.
    const close = await E(
      `(() => { const r = document.querySelector('.ag-drawer:not([hidden]) .ag-dr-close').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
    await k.tap(...close);
    await sleep(700);
    shown = await tip();
    h.check(
      `${at}: closing the drawer by a finger leaves no facts open`,
      !shown && (await E(`document.querySelectorAll('.ag-drawer:not([hidden])').length`)) === 0,
      JSON.stringify({ shown }),
    );
  }
  // The keyboard still gets them, on a touch screen too.
  await phoneTab(h, base, PHONES[0]);
  const f = fingers(h);
  const corner = await E(
    `(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(); return [v.right - 6, v.bottom - 6]; })()`,
  );
  await f.tap(...corner);
  let shown = '';
  for (let i = 0; i < 12 && !shown; i++) {
    await h.key('Tab');
    await sleep(400);
    if (await E(`!!document.activeElement.closest('.ag-box') && document.activeElement.classList.contains('ag-open')`)) shown = await tip();
  }
  h.check('after a finger, a card reached by the keyboard still shows its facts', !!shown, JSON.stringify({ shown }));
}

// With motion reduced a zoom by the buttons jumps, and is drawn again as sharp.
async function still(h, base) {
  const E = (x) => h.evaluate(x);
  for (const size of PHONES) {
    await phoneTab(h, base, size, { look: 'professional' });
    await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const plus = await E(
      `(() => { const r = document.querySelector('[aria-label="Zoom in"]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
    const k = () => E(`new DOMMatrix(document.querySelector('.ag-world').style.transform).a`);
    const before = await k();
    await fingers(h).tap(...plus);
    await sleep(300);
    const after = await k();
    h.check(
      `${size.join('x')}: with motion reduced, a finger's zoom by a button is drawn again too`,
      (await E(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) && after > before && Math.abs((await E(PAINTED)) - after) < 0.001,
      JSON.stringify({ before, after, painted: await E(PAINTED) }),
    );
  }
}

// In the page: the view, the cards in it, and where the diagram has the coordinators and the Orchestrator.
const VIEW_OF_ALL = `(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(), m = new DOMMatrix(document.querySelector('.ag-world').style.transform); const all = [...document.querySelectorAll('.ag-box')]; let min = 99; const leads = all.filter((e) => e.dataset.type !== 'worker'), zoom = document.querySelector('.ag-controls').getBoundingClientRect(); for (const n of document.querySelectorAll('.ag-box :is(${WORDS})')) if (n.textContent && n.getClientRects().length) min = Math.min(min, parseFloat(getComputedStyle(n).fontSize) * m.a); const world = document.querySelector('.ag-world').style, buttons = document.querySelector('.ag-controls'); const names = Math.min(...[...document.querySelectorAll(document.querySelector('.ag-cv').dataset.skin === 'slimes' ? '.ag-box .sl-name' : '.ag-box .ag-name')].map((n) => parseFloat(getComputedStyle(n).fontSize))); return { name: +(names * m.a).toFixed(2), drawn: [parseFloat(world.width), parseFloat(world.height)], leads: leads.map((e) => ['left', 'top', 'width', 'height'].map((at) => parseFloat(e.style[at]))), buttons: [buttons.offsetLeft + buttons.offsetWidth, buttons.offsetTop], room: [v.width, v.height], cut: leads.filter((e) => { const r = e.getBoundingClientRect(); return r.left < v.left - 1 || r.right > v.right + 1 || r.top < v.top - 1 || r.bottom > v.bottom + 1 || (r.left < zoom.right && r.right > zoom.left && r.top < zoom.bottom && r.bottom > zoom.top); }).length, min: +min.toFixed(2), coarse: matchMedia('(pointer: coarse)').matches, x: Math.round(m.e), y: Math.round(m.f), k: m.a, n: all.length, out: all.filter((e) => { const r = e.getBoundingClientRect(); return r.left < v.left - 1 || r.right > v.right + 1 || r.top < v.top - 1 || r.bottom > v.bottom + 1; }).length }; })()`;

// Screens with no place of their own for the first view: under a mouse, small or
// not, and under a finger when the screen is large. The first view is the whole
// team, as Fit shows it, where its words can be read at that zoom; else it is a
// view up to 15 % smaller where that shows every card with no word under 8.5 px
// (9.4 in a window 1440 px wide or more); else that zoom, unless it would cut a
// coordinator or the Orchestrator: then the Fit view, or, where its names would
// be under 5 px, the zoom that follows the width (canvas-fit.js). A second
// reading of the same team leaves that view as it is.
async function elsewhere(h, base) {
  const E = (x) => h.evaluate(x);
  let asFit = 0; // where Fit is shown only because a coordinator would be cut
  for (const [size, touch] of /** @type {[number[], boolean][]} */ ([
    [[1000, 700], false],
    [[700, 380], false],
    [[820, 1180], true],
    [[1440, 900], false],
    [[2560, 1440], false],
  ])) {
    for (const look of ['slimes', 'professional']) {
      await phoneTab(h, base, size, { look, touch, script: MARKED });
      const first = await E(VIEW_OF_ALL);
      await holds(h, `${size.join('x')} ${touch ? 'with touch' : 'with a mouse'}, ${look}`, size, first);
      await E(`(() => { document.querySelector('[aria-label="Fit all agents"]').click(); return true; })()`);
      await sleep(900);
      const fit = await E(VIEW_OF_ALL);
      asFit += Number(judgeFirstView(h, { size, touch, look }, first, fit));
    }
  }
  h.check('on some screen the first view is the Fit view because the words would be read with a coordinator cut', asFit > 0);
}

// The page's requests can be held back (window.__gate), and once asked to
// (window.__again) the pipeline is answered with every task title marked: the
// same team, read and drawn anew.
const MARKED = `(() => { window.__gate = Promise.resolve(); const real = window.fetch.bind(window); window.fetch = async (u, o) => { await window.__gate; const r = await real(u, o); if (!window.__again || !String(u).includes('api/v3/pipeline') || !r.ok) return r; const d = await r.json(); d.lanes.forEach((l) => (l.tasks || []).forEach((t) => { t.title += ' (again)'; })); return new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } }); }; })();`;

async function holds(h, at, /** @type {number[]} */ [width, height], first) {
  const E = (x) => h.evaluate(x);
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  // Nothing more is read or pushed for now. Then a window a px lower and back
  // has the view picked anew, as for a first reading.
  await E(
    `import('/app/store.js').then((s) => (s.holdForTest(true), (window.__gate = new Promise((open) => (window.__open = open))), true))`,
  );
  await sleep(600); // what was asked for before is answered
  await h.viewport(width, height - 1);
  await sleep(300);
  await h.viewport(width, height);
  await sleep(300);
  const picked = await E(VIEW_OF_ALL);
  await E(`(window.__again = true, window.__open(), import('/v3/data.js').then((d) => d.refresh()).then(() => true))`);
  await sleep(600);
  const drawn = await E(`document.querySelector('.ag-boxes').textContent.includes('(again)')`);
  const later = await E(VIEW_OF_ALL);
  h.check(
    `${at}: a second reading of the same team leaves the view as it is`,
    drawn && sameView(picked, later) && sameView(first, later),
    JSON.stringify({
      drawn,
      first: [first.x, first.y, first.k],
      picked: [picked.x, picked.y, picked.k],
      later: [later.x, later.y, later.k],
    }),
  );
}

// Says whether the first view of a screen rests where it should; true where it is
// the Fit view only because the reading zoom would cut a coordinator.
function judgeFirstView(h, { size, touch, look }, first, fit) {
  const { whole, cuts, rests } = whereTheFirstViewRests(size, look, first, fit);
  const seen = first.coarse === touch && first.n > 5 && (fit.out === 0 || fit.k === 0.25);
  h.check(
    `${size.join('x')} ${touch ? 'with touch' : 'with a mouse'}, ${look}: the first view is the whole team where its words can be read or their zoom would cut a coordinator, else at or near that zoom`,
    seen && rests && (whole || size[0] < 2560),
    JSON.stringify({ whole, cuts, first, fit }),
  );
  return !whole && cuts && sameView(first, fit);
}

// The kind of pointer changes while the page is open (a tablet's keyboard comes
// off, say): the cards are laid out again for it, one-line cards by their height.
async function swapped(h, base) {
  const E = (x) => h.evaluate(x);
  await phoneTab(h, base, [1000, 700], { look: 'professional', script: IDLE_TEAM, touch: false });
  // Nothing more is read or pushed, so that no new data lays the cards out again.
  await E(`import('/app/store.js').then((s) => (s.holdForTest(true), true))`);
  await E(`window.fetch = () => new Promise(() => {})`);
  await sleep(1500);
  const cards = () =>
    E(
      `(() => { const all = [...document.querySelectorAll('.ag-box')].map((b) => ({ solo: !!b.querySelector('.pr-solo'), x: parseFloat(b.style.left), y: parseFloat(b.style.top), w: parseFloat(b.style.width), h: parseFloat(b.style.height) })); return { coarse: matchMedia('(pointer: coarse)').matches, all, solo: [...new Set(all.filter((b) => b.solo).map((b) => b.h))], over: all.filter((a, i) => all.slice(i + 1).some((b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)).length }; })()`,
    );
  const to = async (touch) => {
    await h.page('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 1 });
    await sleep(600);
    return cards();
  };
  const mouse = await cards(),
    finger = await to(true),
    again = await to(false);
  const said = (c) => JSON.stringify({ coarse: c.coarse, solo: c.solo, over: c.over });
  h.check('a one-line card is 28 high for a mouse', !mouse.coarse && mouse.solo.join() === '28' && !mouse.over, said(mouse));
  h.check(
    'the pointer turns to a finger on the open page: one-line cards grow to 44, none over another',
    finger.coarse && finger.solo.join() === '44' && !finger.over,
    said(finger),
  );
  h.check(
    'and back to a mouse: every card is where and as high as before',
    !again.coarse && JSON.stringify(again.all) === JSON.stringify(mouse.all),
    said(again),
  );
}

// A touch that starts while a pinch still has a frame to draw drops that frame.
async function dropped(h, base) {
  const E = (x) => h.evaluate(x);
  await phoneTab(h, base, PHONES[0]);
  const errors = await E(`(async () => {
    const cv = document.querySelector('.ag-cv'), r = cv.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, errors = [];
    const note = (e) => errors.push(e.message);
    addEventListener('error', note);
    const send = (type, pointerId, isPrimary, dx) => cv.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch', button: type === 'pointermove' ? -1 : 0, pointerId, isPrimary, clientX: x + dx, clientY: y }));
    send('pointerdown', 71, true, -40);
    send('pointerdown', 72, false, 40);
    send('pointermove', 72, false, 60);
    send('pointerdown', 73, true, 0);
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    send('pointerup', 73, true, 0);
    removeEventListener('error', note);
    return errors;
  })()`);
  h.check('a touch that starts during a pinch drops the frame the pinch still owed', !errors.length, JSON.stringify(errors));
}

// A request with any Host and headers (fetch cannot set Host): what
// `tailscale serve` sends, written by hand.
function raw(port, method, urlPath, headers = {}, /** @type {string | null} */ body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      let data = '';
      res.on('data', (d) => (data += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    req.setTimeout(8000, () => req.destroy(new Error('timeout')));
    if (body) req.write(body);
    req.end();
  });
}

const png = (buf) => (buf.readUInt32BE(0) === 0x89504e47 ? [buf.readUInt32BE(16), buf.readUInt32BE(20)] : null);

async function theFirstView(c, size, at) {
  const { h, E, view, smallest, anchor } = c;
  const first = await view();
  const words = await smallest('.ag-box .sl-name, .ag-box .sl-line > *, .ag-box .sl-task, .ag-need span');
  h.check(
    `${at}: the first view reads: every card word on screen at least 11 px`,
    words.n > 3 && words.min >= 11,
    JSON.stringify({ words, k: first.k }),
  );
  const box = await anchor();
  h.check(
    `${at}: the first view is at the box that needs an answer`,
    box.needs && box.inside && Math.abs(box.off) <= 2,
    JSON.stringify(box),
  );
  const buttons = await E(`[...document.querySelectorAll('.ag-controls button')].map((b) => [b.offsetWidth, b.offsetHeight])`);
  h.check(
    `${at}: the zoom buttons are 44 px targets`,
    buttons.length === 5 && buttons.every(([w, t]) => w >= 44 && t >= 44),
    JSON.stringify(buttons),
  );
  for (const theme of ['dark', 'light']) {
    await E(setAppearance(theme));
    await sleep(900); // the cross-fade takes no touch
    await h.shot(`phone-first-${at}-${theme}`);
  }
  await E(setAppearance('dark'));
  await sleep(900);
}

async function twoFingers(c, at, f, empty) {
  const { h, E, view } = c;
  // Two fingers about a point of the canvas: apart, and along together.
  const v0 = await view();
  const cx = Math.round(v0.left + v0.w / 2),
    cy = Math.round(v0.top + v0.h / 2);
  await E(
    `(() => { window.__frames = []; let last = performance.now(); const step = (t) => { __frames.push(t - last); last = t; if (__frames.length < 400) requestAnimationFrame(step); }; requestAnimationFrame(step); return true; })()`,
  );
  await f.down(1, cx - 60, cy);
  await f.down(2, cx + 60, cy);
  await f.move({ 1: [cx - 30, cy], 2: [cx + 30, cy] }, 20);
  const small = await view();
  await f.move({ 1: [cx - 30 + 40, cy + 25], 2: [cx + 30 + 40, cy + 25] }, 20);
  const along = await view();
  const frames = await E(`__frames.slice(2)`);
  const point = (v, x, y) => [(x - v.left - v.x) / v.k, (y - v.top - v.y) / v.k];
  const p0 = point(v0, cx, cy),
    p1 = point(small, cx, cy),
    p2 = point(along, cx + 40, cy + 25);
  const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) * v0.k < 1.5;
  h.check(
    `${at}: two fingers drawn together zoom out by their distance, about the point between them`,
    Math.abs(small.k / v0.k - 0.5) < 0.01 && near(p0, p1),
    JSON.stringify({ k0: v0.k, k: small.k, p0, p1 }),
  );
  h.check(
    `${at}: two fingers moved together carry the diagram with them`,
    Math.abs(along.k - small.k) < 0.001 && near(p0, p2),
    JSON.stringify({ p0, p2 }),
  );
  const sorted = frames.slice().sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  // Half the rate of the empty page is a dropped frame on every other one.
  h.check(
    `${at}: the pinch keeps the frame rate of an empty page`,
    frames.length > 10 && median < Math.max(20, empty * 1.4),
    JSON.stringify({ n: frames.length, median, empty }),
  );
  return { cx, cy, along };
}

async function oneFingerLifts(c, at, f, along, cx, cy) {
  const { h, view, still, quiet } = c;
  // One finger lifts; the other goes on panning from there.
  await f.lift(2);
  const lifted = await view();
  h.check(
    `${at}: lifting one finger of the two moves nothing`,
    Math.abs(lifted.x - along.x) < 0.5 && Math.abs(lifted.y - along.y) < 0.5 && lifted.k === along.k,
    JSON.stringify({ along, lifted }),
  );
  await f.move({ 1: [cx + 10 + 35, cy + 25 - 30] }, 8);
  const panned = await view();
  h.check(
    `${at}: and the finger that stays pans on`,
    Math.abs(panned.x - lifted.x - 35) < 1.5 && Math.abs(panned.y - lifted.y + 30) < 1.5 && panned.k === lifted.k,
    JSON.stringify({ lifted, panned }),
  );
  await f.up();
  const s = await still();
  h.check(`${at}: the pinch opened nothing, selected nothing, made no slime jump and left the page its size`, quiet(s), JSON.stringify(s));
}

async function twoFingersOnTwoSlimes(c, at, f) {
  const { h, E, still, quiet } = c;
  // Two fingers put on two slimes and taken away again, moved or not.
  const pics = await E(
    `(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(); return [...document.querySelectorAll('.ag-box .mascot')].map((m) => m.getBoundingClientRect()).map((r) => ({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) })).filter((p) => p.x > v.left + 10 && p.x < v.right - 10 && p.y > v.top + 10 && p.y < v.bottom - 70); })()`,
  );
  if (pics.length >= 2) {
    await f.down(1, pics[0].x, pics[0].y);
    await f.down(2, pics[1].x, pics[1].y);
    await sleep(60);
    await f.lift(2);
    await f.up();
    await sleep(300);
    const s = await still();
    h.check(`${at}: two fingers on two slimes are no tap on either`, quiet(s), JSON.stringify(s));
  } else h.check(`${at}: two slimes to put fingers on`, false, JSON.stringify(pics));
}

async function oneFingerPans(c, at, f, cx, cy) {
  const { h, view, still, quiet } = c;
  // One finger pans as before.
  const a = await view();
  await f.down(0, cx, cy);
  await f.move({ 0: [cx - 50, cy + 40] });
  await f.up();
  const b = await view();
  const s = await still();
  h.check(
    `${at}: one finger pans`,
    Math.abs(b.x - a.x + 50) < 1.5 && Math.abs(b.y - a.y - 40) < 1.5 && b.k === a.k && quiet(s),
    JSON.stringify({ a, b, s }),
  );
}

async function fitShowsTheTeam(c, size, at, f) {
  const { h, E, view } = c;
  // Fit: the whole team, one tap away, and it stays.
  const fit = await E(
    `(() => { const r = document.querySelector('[aria-label="Fit all agents"]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await f.tap(...fit);
  await sleep(1500);
  const whole = await E(
    `(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(); const all = [...document.querySelectorAll('.ag-box')]; return { n: all.length, out: all.filter((e) => { const r = e.getBoundingClientRect(); return r.left < v.left - 1 || r.right > v.right + 1 || r.top < v.top - 1 || r.bottom > v.bottom + 1; }).length }; })()`,
  );
  const k = (await view()).k;
  // A change of the room (the keyboard, a turn of the phone) fits again.
  await h.viewport(size[0], size[1] - 40);
  await sleep(600);
  const kept = (await view()).k;
  await h.viewport(...size);
  h.check(
    `${at}: fit shows the whole team in one tap and keeps to it`,
    whole.n > 5 && (whole.out === 0 || k === 0.25) && kept <= k + 0.001,
    JSON.stringify({ whole, k, kept }),
  );
  await h.shot(`phone-fit-${at}`);
}

async function theProfessionalCards(c, size, at) {
  const { h, E, base, smallest } = c;
  // The Professional cards read too, and the diagram is sharp after a pinch.
  await phoneTab(h, base, size, { look: 'professional' });
  const pro = await smallest(
    '.ag-box .ag-name, .ag-box .pr-status > span, .ag-box .pr-tid, .ag-box .pr-tx, .ag-box .ag-time, .ag-box .ag-count-text, .ag-need span',
  );
  h.check(`${at}: the first view of the Professional cards reads too`, pro.n > 3 && pro.min >= 11, JSON.stringify(pro));
  for (const theme of ['dark', 'light']) {
    await E(setAppearance(theme));
    await sleep(900);
    await h.shot(`phone-pro-${at}-${theme}`);
  }
}

async function drawnAgainAtRest(c, size, at, cx, cy) {
  const { h, E, base, view } = c;
  // Once the fingers rest the diagram is drawn anew at its zoom (agents-sharp.mjs).
  const g = fingers(h);
  await g.down(1, cx - 25, cy);
  await g.down(2, cx + 25, cy);
  await g.move({ 1: [cx - 50, cy], 2: [cx + 50, cy] });
  await g.up();
  await sleep(700);
  const painted = await E(PAINTED);
  const zoomed = (await view()).k;
  h.check(
    `${at}: after a pinch the diagram at rest is drawn again at its zoom`,
    zoomed > 1.9 && Math.abs(painted - zoomed) < 0.001,
    JSON.stringify({ zoomed, painted }),
  );
  await h.shot(`phone-pro-pinched-${at}`);
  // A zoom by the buttons, the first thing touched, is drawn again too.
  await phoneTab(h, base, size, { look: 'professional' });
  const plus = await E(
    `(() => { const r = document.querySelector('[aria-label="Zoom in"]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  const before = (await view()).k;
  await fingers(h).tap(...plus);
  await sleep(900);
  const after = (await view()).k;
  h.check(
    `${at}: after a finger's zoom by a button the diagram is drawn again too`,
    after > before && Math.abs((await E(PAINTED)) - after) < 0.001,
    JSON.stringify({ before, after, painted: await E(PAINTED) }),
  );
}

async function tapsInEveryReach(c, targets, tap, met) {
  const missed = [],
    taken = [];
  let free = 0;
  for (const t of targets) {
    for (const p of t.points) {
      const hits = await tap(p.x, p.y);
      const got = hits.includes('to:' + t.label);
      if (!p.on) free++;
      if (p.on in met) met[p.on]++;
      if (!p.on && !got) missed.push([t.label.slice(0, 40), p.dx, p.dy, Math.round(p.x), Math.round(p.y), hits]);
      if ((p.on === 'words' || p.on === 'control') && got) taken.push([t.label.slice(0, 12), p.dx, p.dy, p.on]);
    }
  }
  return { missed, taken, free };
}

async function tapsBeyondTheReach(c, at, poke, nothing) {
  const { h, E } = c;
  const spots = await E(BARE_SPOTS);
  const opened = [];
  for (const [x, y] of spots.beyond) {
    const hits = await poke(x, y);
    if (!nothing(hits)) opened.push([Math.round(x), Math.round(y), hits]);
  }
  h.check(
    `${at}: a tap on bare canvas just beyond the square opens nothing`,
    spots.beyond.length > 0 && !opened.length,
    JSON.stringify({ n: spots.beyond.length, opened: opened.slice(0, 6) }),
  );
  return spots;
}

async function clicksBesideAChip(c, at, poke, nothing, spots) {
  const { h, E } = c;
  const clicked = [];
  for (const [x, y] of spots.beside) {
    // After a finger there, so that where it was is not taken for the mouse.
    await poke(x, y);
    await E(`__hits.length = 0`);
    await h.click(x, y);
    const hits = await E(`__hits.slice()`);
    if (!nothing(hits)) clicked.push([Math.round(x), Math.round(y), hits]);
  }
  h.check(
    `${at}: a mouse click beside a badge or a chip opens nothing`,
    spots.beside.length > 0 && !clicked.length,
    JSON.stringify({ n: spots.beside.length, clicked: clicked.slice(0, 6) }),
  );
}

async function chipsUnderWhatCoversThem(c, at, poke, nothing) {
  const { h, E } = c;
  // A chip whose middle lies under a card or under the zoom buttons is not
  // reached from the bare canvas next to it.
  for (const [under, sel] of [
    ['a card', '.ag-box'],
    ['the zoom buttons', '.ag-controls'],
  ]) {
    // Just inside and just outside a side of it, with the outside bare and past
    // the chip's own edge (inside its 22 px reach square, not on the chip itself).
    const spot = await E(`(() => {
          const v = document.querySelector('.ag-cv').getBoundingClientRect();
          const chip = document.querySelector('.ag-llabel'), cr = chip.getBoundingClientRect();
          const free = (x, y) => { const top = document.elementFromPoint(x, y); return x > v.left && x < v.right && y > v.top && y < v.bottom && !!top && !top.closest('.ag-box, .ag-controls, .ag-need, .ag-llabel'); };
          const others = [...document.querySelectorAll('.ag-need, .ag-llabel')].slice().filter((c) => c !== chip).map((c) => c.getBoundingClientRect());
          for (const n of document.querySelectorAll(${JSON.stringify(sel)})) {
            const r = n.getBoundingClientRect();
            for (const f of [0.5, 0.25, 0.75, 0.1, 0.9]) {
              for (const [x, y, dx, dy] of [[r.left + r.width * f, r.top, 0, -1], [r.left + r.width * f, r.bottom, 0, 1], [r.left, r.top + r.height * f, -1, 0], [r.right, r.top + r.height * f, 1, 0]]) {
                if ((dx ? cr.width : cr.height) / 2 >= 19) continue;
                const inX = x - dx * 4, inY = y - dy * 4, outX = x + dx * 16, outY = y + dy * 16;
                if (n.contains(document.elementFromPoint(inX, inY)) && free(outX, outY) && !others.some((q) => Math.abs(outX - (q.left + q.right) / 2) <= Math.max(22, q.width / 2) && Math.abs(outY - (q.top + q.bottom) / 2) <= Math.max(22, q.height / 2))) return { chip: [inX, inY], tap: [outX, outY] };
              }
            }
          }
          return null;
        })()`);
    if (!h.check(`${at}: room for a chip half under ${under}`, !!spot)) continue;
    const label = await E(putChip(...spot.chip));
    const hits = await poke(...spot.tap);
    h.check(`${at}: a chip whose middle is under ${under} is not reached`, nothing(hits), label + ' ' + JSON.stringify(hits));
  }
}

async function aTapOnASlimeByAChip(c, at, tap) {
  const { h, E } = c;
  // A chip moved to just under the middle of a slime: a tap there is the slime's.
  const spot = await E(`(() => {
        const v = document.querySelector('.ag-cv').getBoundingClientRect(), w = document.querySelector('.ag-world'), m = new DOMMatrix(w.style.transform);
        const at = [...document.querySelectorAll('.ag-box .mascot')].map((e) => e.getBoundingClientRect()).map((r) => [r.left + r.width / 2, r.top + r.height * 0.6]).find(([x, y]) => x > v.left + 10 && x < v.right - 10 && y > v.top + 10 && y < v.bottom - 70);
        const chip = document.querySelector('.ag-llabel');
        chip.style.left = (at[0] - v.left - m.e) / m.a + 'px';
        chip.style.top = (at[1] + 18 - v.top - m.f) / m.a + 'px';
        return at;
      })()`);
  const hits = await tap(...spot);
  h.check(
    `${at}: a tap on a slime within a chip's reach is the slime's`,
    !hits.some((x) => x.startsWith('to:')) && (await E(`!!document.querySelector('.ag-box .mascot.m-joy')`)),
    JSON.stringify(hits),
  );
}

async function aTapUnderTheBadge(c, size) {
  const { h, E, base } = c;
  // What a tap in the reach opens is what a tap on the badge opens.
  await phoneTab(h, base, size);
  const [x, y, tall] = await E(
    `(() => { const r = document.querySelector('.ag-need').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.height]; })()`,
  );
  const to = await E(`document.querySelector('.ag-need').getAttribute('href')`);
  // Just under the badge: lower down the card's words begin, and a tap on a word is the card's.
  await fingers(h).tap(x, y + 15);
  await sleep(300);
  const went = await E(`location.hash`);
  h.check(`${size.join('x')}: a tap under the badge opens its task`, tall < 36 && went === to, JSON.stringify({ tall, to, went }));
}

async function theOneLineCards(c, size) {
  const { h, E, base } = c;
  // One-line cards (here the coordinators with no task).
  await phoneTab(h, base, size, { look: 'professional', script: IDLE_TEAM });
  await E(
    `(() => { window.__hits = []; document.querySelector('.ag-cv').addEventListener('click', (e) => { const b = e.target.closest('.ag-box'); __hits.push(e.target.closest('.ag-need, .ag-llabel') ? 'small' : b ? 'box:' + b.dataset.id : 'canvas'); e.preventDefault(); e.stopPropagation(); }, true); return true; })()`,
  );
  const rows = await E(
    `(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(); return [...document.querySelectorAll('.ag-box')].filter((b) => b.querySelector('.pr-solo')).map((b) => ({ id: b.dataset.id, r: b.getBoundingClientRect() })).filter(({ r }) => r.left + 30 < v.right && r.right - 30 > v.left && r.top >= v.top && r.bottom <= v.bottom - 70).map(({ id, r }) => { const a = Math.max(r.left, v.left) + 6, b = Math.min(r.right, v.right) - 6; return { id, y: r.top + r.height / 2, xs: [a, (a + b) / 2, b] }; }); })()`,
  );
  // On screen, at the first view: the card, and how far the middle of each of
  // its words is from the card's own.
  const lows = await E(
    `[...document.querySelectorAll('.ag-box')].filter((b) => b.querySelector('.pr-solo')).map((b) => { const r = b.getBoundingClientRect(); return { id: b.dataset.id, h: Math.round(r.height * 10) / 10, off: Math.max(...[...b.querySelectorAll('.ag-name, .pr-status')].map((w) => { const q = w.getBoundingClientRect(); return Math.round(Math.abs(q.top + q.height / 2 - r.top - r.height / 2) * 10) / 10; })) }; })`,
  );
  h.check(
    `${size.join('x')}: a one-line card is 44 px high at the first view, its words centred`,
    lows.length > 0 && lows.every((c) => c.h >= 44 && c.off <= 1.5),
    JSON.stringify(lows),
  );
  await h.shot(`phone-pro-one-line-${size.join('x')}`);
  const lost = [];
  const g = fingers(h);
  for (const row of rows)
    for (const px of row.xs) {
      await E(`__hits.length = 0`);
      await g.tap(px, row.y);
      const hits = await E(`__hits.slice()`);
      if (hits.join() !== 'box:' + row.id) lost.push([row.id, Math.round(px), hits]);
    }
  h.check(
    `${size.join('x')}: a one-line card is tapped along the whole width of its row`,
    rows.length > 0 && !lost.length,
    JSON.stringify({ rows: rows.length, lost: lost.slice(0, 6) }),
  );
  // A chip just beside a row, within its reach of an empty edge of the row.
  const beside = await E(
    `(() => { const v = document.querySelector('.ag-cv').getBoundingClientRect(); for (const b of document.querySelectorAll('.ag-box')) { if (!b.querySelector('.pr-solo')) continue; const r = b.getBoundingClientRect(), y = r.top + r.height / 2; for (const [edge, out] of [[r.left, -1], [r.right, 1]]) { const top = document.elementFromPoint(edge + out * 12, y); if (edge + out * 12 > v.left && edge + out * 12 < v.right && top && !top.closest('.ag-box, .ag-controls') && b.contains(document.elementFromPoint(edge - out * 6, y))) return { chip: [edge + out * 12, y], tap: [edge - out * 6, y] }; } } return null; })()`,
  );
  if (!h.check(`${size.join('x')}: room for a chip beside a one-line card`, !!beside)) return;
  await E(putChip(...beside.chip));
  const near = await E(POKE(...beside.tap));
  h.check(
    `${size.join('x')}: a chip beside a one-line card is reached from the row, as from any card`,
    near.includes('small'),
    JSON.stringify(near),
  );
}

function whereTheFirstViewRests(size, look, first, fit) {
  // The zoom the smallest words reach 10 px at, 11 px in a wide Slimes window.
  const least = look === 'professional' ? 0.84 : size[0] >= 1440 ? 0.79 : 0.72;
  const whole = fit.k >= least;
  const cuts = cutsAt(first, least, look === 'professional');
  const rests = whole
    ? sameView(first, fit)
    : smaller(first, least, size[0]) || (cuts ? leadsWhole(first, fit, least) : reading(first, least));
  return { whole, cuts, rests };
}

const sameView = (a, b) => a.x === b.x && a.y === b.y && Math.abs(a.k - b.k) < 0.001;

// Whether the view at the reading zoom, the diagram in the middle sideways and
// hung from the top, would cut a coordinator or the Orchestrator, or lay one
// under the zoom buttons.
function cutsAt(view, k, pro) {
  const [w, h] = view.room;
  const x0 = (w - view.drawn[0] * k) / 2,
    y0 = pro ? 8 : Math.max(8, (h - view.drawn[1] * k) / 2);
  return view.leads.some(([left, top, wide, tall]) => {
    const x = x0 + left * k,
      y = y0 + top * k;
    return x < 0 || y < 0 || x + wide * k > w || y + tall * k > h || (x < view.buttons[0] && y + tall * k > view.buttons[1]);
  });
}

const widthZoom = (view, least) => Math.min(least, (view.room[0] - 56) / view.drawn[0]);

// The diagram in the middle and hung from the top, as wide as the window, or
// smaller by no more than keeps the coordinators and the Orchestrator whole.
const wide = (view, least) => {
  const cap = widthZoom(view, least);
  const fills = Math.abs(view.k - cap) < 0.001 || (view.k < cap && cutsAt(view, view.k / 0.99, true));
  return fills && view.y === 8 && Math.abs(view.x - (view.room[0] - view.drawn[0] * view.k) / 2) <= 1 && !view.cut;
};

// Where the reading zoom would cut: the Fit view; or, where its names would be
// under 5 px, the view that follows the width, where that is larger. The team as
// it stands alone decides: no room is kept for more workers in a first view.
function leadsWhole(first, fit, least) {
  return fit.name < 5 && widthZoom(first, least) > fit.k + 0.001 ? wide(first, least) : sameView(first, fit);
}

const reading = (view, least) => Math.abs(view.k - least) < 0.001 && view.min >= 10 && !view.cut;

// A little smaller than the reading zoom, every card whole.
const smaller = (view, least, width) =>
  view.k < least - 0.001 && view.k >= least * 0.85 - 0.001 && view.min >= (width >= 1440 ? 9.4 : 8.5) && !view.out && !view.cut;

async function theInstallMeta(c) {
  const { h, E, srv } = c;
  const html = await (await fetch(srv.base)).text();
  h.check('the page links the manifest', /<link rel="manifest" href="manifest\.webmanifest">/.test(html));
  h.check("the page's title is Argus", await E(`document.title === 'Argus'`));
  h.check(
    "the page has Apple's install meta (capable, status bar, title, touch icon)",
    /apple-mobile-web-app-capable" content="yes"/.test(html) &&
      /apple-mobile-web-app-status-bar-style" content="black-translucent"/.test(html) &&
      /apple-mobile-web-app-title/.test(html) &&
      /<link rel="apple-touch-icon" href="icons\/apple-touch-icon\.png">/.test(html),
  );
  h.check('the viewport covers the notch (viewport-fit=cover)', /viewport-fit=cover/.test(html));
  return html;
}

async function theManifest(c) {
  const { h, srv } = c;
  const mres = await fetch(srv.base + 'manifest.webmanifest');
  h.check(
    'the manifest is served as application/manifest+json',
    mres.status === 200 && /^application\/manifest\+json/.test(mres.headers.get('content-type') || ''),
    mres.headers.get('content-type'),
  );
  const app = await h.page('Page.getAppManifest');
  const man = JSON.parse(app.data || '{}');
  h.check('Chrome parses the manifest without a problem', (app.errors || []).length === 0 && !!app.data, JSON.stringify(app.errors));
  h.check(
    'manifest: name, short name, standalone, start_url is the landing page',
    man.name === 'Argus' &&
      man.short_name === 'Argus' &&
      man.display === 'standalone' &&
      new URL(man.start_url, srv.base).href === srv.base,
    `${man.name} ${man.short_name} ${man.display} ${man.start_url}`,
  );
  return man;
}

async function theIcons(c, man) {
  const { h, srv } = c;
  const icons = man.icons || [];
  const size = (i) => i.sizes;
  h.check(
    'manifest: icons at 192 and 512 px, and a maskable one',
    icons.some((i) => size(i) === '192x192' && /any/.test(i.purpose || 'any')) &&
      icons.some((i) => size(i) === '512x512' && /any/.test(i.purpose || 'any')) &&
      icons.some((i) => /maskable/.test(i.purpose || '')),
    JSON.stringify(icons),
  );
  for (const i of icons) {
    const r = await fetch(new URL(i.src, srv.base));
    const dims = png(Buffer.from(await r.arrayBuffer()));
    h.check(
      `icon ${i.src} is a PNG of the size it says`,
      r.status === 200 && !!dims && `${dims[0]}x${dims[1]}` === i.sizes,
      JSON.stringify(dims),
    );
  }
  const apple = await fetch(srv.base + 'icons/apple-touch-icon.png');
  h.check(
    'the touch icon is a 180 px PNG',
    apple.status === 200 && JSON.stringify(png(Buffer.from(await apple.arrayBuffer()))) === '[180,180]',
  );
}

async function nothingInTheWayOfInstalling(c, html) {
  const { h, E, srv } = c;
  const inst = await h.page('Page.getInstallabilityErrors');
  h.check(
    'Chrome finds nothing in the way of installing the page',
    (inst.installabilityErrors || []).length === 0,
    JSON.stringify(inst.installabilityErrors),
  );
  const sw = await E(
    `navigator.serviceWorker ? navigator.serviceWorker.getRegistrations().then((r) => r.length + ':' + !!navigator.serviceWorker.controller) : 'none'`,
  );
  h.check('no service worker: nothing is cached, the data is always live', sw === '0:false' || sw === 'none', sw);
  h.check(
    'the web folder has no service worker file and no code that registers one',
    !/serviceWorker\s*\.\s*register/.test(html) &&
      (await fetch(srv.base + 'sw.js')).status === 404 &&
      (await fetch(srv.base + 'service-worker.js')).status === 404,
  );
}

async function thePhonesBars(c) {
  const { h, E } = c;
  for (const theme of ['dark', 'light']) {
    await E(setAppearance(theme));
    const t = await E(
      `({ meta: document.querySelector('meta[name=theme-color]').content, bar: getComputedStyle(document.documentElement).getPropertyValue('--bar').trim(), n: document.querySelectorAll('#am-theme-color').length })`,
    );
    h.check(
      `the phone's bars follow the page's ${theme} theme (theme-color = the top bar's colour)`,
      t.meta === t.bar && t.n === 1,
      JSON.stringify(t),
    );
  }
}

async function standaloneWithANotch(c) {
  const { h, E, open } = c;
  await h.viewport(390, 844);
  // Chrome cannot emulate the display mode, so the page's own question is
  // answered "standalone" before its first script runs (theme-boot.js asks
  // matchMedia).
  const standaloneScript = await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => { const mm = window.matchMedia.bind(window); window.matchMedia = (q) => (/display-mode:\\s*standalone/.test(q) ? { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent() { return false; } } : mm(q)); })();`,
  });
  let insets = true;
  try {
    await h.page('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34 } });
  } catch (err) {
    insets = false;
    h.skip('safe-area insets', 'this Chrome cannot override them: ' + err.message);
  }
  await open('#/agents');
  h.check(
    'the page marks itself as an installed app (data-standalone)',
    await E(`document.documentElement.hasAttribute('data-standalone')`),
  );
  if (insets) {
    const g = await E(
      `(() => { const t = document.getElementById('topbar'); const m = document.getElementById('main'); return { top: t.getBoundingClientRect().height, padTop: parseFloat(getComputedStyle(t).paddingTop), mainTop: m.getBoundingClientRect().top, btn: document.getElementById('rail-toggle').getBoundingClientRect().top }; })()`,
    );
    h.check(
      'the notch: the top bar is 45 px plus the 47 px inset, its buttons sit below the inset, the page starts under it',
      g.top === 92 && g.padTop === 47 && g.mainTop === 92 && g.btn >= 47,
      JSON.stringify(g),
    );
    await E(setAppearance('light'));
    const bg = await E(`getComputedStyle(document.getElementById('topbar')).backgroundImage`);
    h.check(
      'light theme, standalone: the strip behind the status bar is dark (iOS draws white text there)',
      /linear-gradient/.test(bg),
      bg,
    );
  }
  await h.shot('now-standalone-light');
  await E(setAppearance('dark'));
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: standaloneScript.identifier });
  if (insets) await h.page('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0 } });
}

async function theRefusedRequests(c) {
  const { h, HOST, get, without, rp, LOGIN } = c;
  const refusals = [
    ['no identity header', raw(rp, 'GET', '/api/health', without('Tailscale-User-Login')), 403],
    ['a login that is not on the list', get({ 'Tailscale-User-Login': 'stranger@example.com' }), 403],
    ['tagged devices', get({ 'Tailscale-User-Login': 'tagged-devices' }), 403],
    ['another served host', get({ Host: 'other.example-tailnet.ts.net' }), 421],
    ['a public host', get({ Host: 'example.org' }), 421],
    ['the loopback host with no forwarded host', get({ Host: `127.0.0.1:${rp}` }), 421],
    ['a plain-http origin', get({ Origin: 'http://' + HOST }), 403],
    ['a foreign origin', get({ Origin: 'https://example.org' }), 403],
    ['a cross-site fetch', get({ 'Sec-Fetch-Site': 'cross-site' }), 403],
    [
      'an identity header on a request for the loopback address and no tailnet host',
      raw(rp, 'GET', '/api/health', { Host: `127.0.0.1:${rp}`, 'Tailscale-User-Login': LOGIN }),
      421,
    ],
  ];
  for (const [name, p, want] of refusals) {
    const r = await p;
    h.check(`tailnet refuses ${name} (${want})`, r.status === want, `${r.status} ${r.body.trim()}`);
  }
}

async function theRefusedAnswers(c) {
  const { h, post, ran } = c;
  const bad = [
    ['an answer without the token', post({}, ''), 403],
    ['an answer with a wrong token', post({}, 'wrong'), 403],
    ['an answer without an Origin', post({ Origin: '' }), 403],
    ['an answer from a foreign origin', post({ Origin: 'https://example.org' }), 403],
    ['an answer from another login', post({ 'Tailscale-User-Login': 'stranger@example.com' }), 403],
    ['an answer cross-site', post({ 'Sec-Fetch-Site': 'cross-site' }), 403],
    ['an answer for another host', post({ Host: 'other.example-tailnet.ts.net' }), 421],
  ];
  for (const [name, p, want] of bad) {
    const r = await p;
    h.check(`tailnet refuses ${name} (${want})`, r.status === want, `${r.status} ${r.body.trim()}`);
  }
  h.check('none of the refused answers ran the answer command', ran() === 0);
}

async function anAllowedAnswer(c) {
  const { h, post, ran } = c;
  const ok = await post();
  h.check(
    'tailnet: an answer with the token, the served origin and the allowed login runs the answer command',
    ok.status === 200 && JSON.parse(ok.body).ok === true && ran() === 1,
    `${ok.status} ${ok.body}`,
  );
}

async function theRestrictedSet(c) {
  const { h, HOST, tok, get, rp, tn, served } = c;
  const local = await raw(tn.port, 'GET', '/api/health', { Host: `127.0.0.1:${tn.port}` });
  h.check('with the mode on, the loopback address still works as before', local.status === 200);
  // The restricted set: the remote port refuses writes and log reads, the
  // main port refuses anything forwarded.
  const board = await raw(
    rp,
    'POST',
    '/api/board/action',
    Object.assign({}, served, { Origin: 'https://' + HOST, 'Content-Type': 'application/json', 'X-Agent-Monitor-Token': tok }),
    '{}',
  );
  h.check(
    'tailnet: a board action is refused on the remote port (403)',
    board.status === 403 && /not available/.test(board.body),
    `${board.status} ${board.body.trim()}`,
  );
  const logRead = await get({}, '/api/suites/log?id=x');
  h.check('tailnet: a log read is refused on the remote port (403)', logRead.status === 403, String(logRead.status));
  const onMain = await raw(tn.port, 'GET', '/api/health', served);
  h.check(
    'tailnet: a forwarded request on the main port is refused',
    onMain.status === 403 || onMain.status === 421,
    String(onMain.status),
  );
}

async function theModeOff(c) {
  const { h, bin, served, LOGIN } = c;
  // The same crafted requests against a program with the mode off.
  const off = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const r1 = await raw(off.port, 'GET', '/api/health', served);
  const r2 = await raw(off.port, 'GET', '/api/health', { Host: `127.0.0.1:${off.port}`, 'Tailscale-User-Login': LOGIN });
  h.check('mode off (the default): a request for the served host is refused', r1.status === 421 || r1.status === 403, String(r1.status));
  h.check('mode off: an identity header is not believed, even on the loopback address', r2.status === 403, String(r2.status));
}

async function thePageWithTheModeOn(c) {
  const { h, settled, tn } = c;
  // The page itself on the loopback address with the mode on (a browser).
  await h.viewport(390, 844);
  await h.page('Page.navigate', { url: tn.base + '#/agents' });
  h.check(
    'with the mode on, the page opens on the loopback address',
    await h.until(`${settled} && document.body.dataset.section === 'agents'`, 20000),
  );
}

// A phone with touch on the demo's program, the Agents view kept Professional.
async function openThePhone(c) {
  const { h } = c;
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false, ignoreLog: (t) => t.includes('ERR_CONNECTION_REFUSED') });
  await h.page('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('agent-monitor.agents.view', '"professional"'); } catch (e) {}`,
  });
  const settled = `!document.documentElement.hasAttribute('data-veil')`;
  const open = async (hash) => {
    // A new document each time (a change of the hash alone would keep the old one).
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url: srv.base + hash });
    await sleep(300);
    await h.until(`${settled} && !!document.querySelector('.section.is-current .section-body > *, .ag-page')`, 20000);
    await sleep(500);
  };

  Object.assign(c, { E, bin, srv, settled, open });
}

async function aProgramWithTheModeOn(c) {
  const { h, bin, srv } = c;
  // A copy of the program with the mode on; crafted requests stand in for
  // `tailscale serve` (Tailscale itself is not involved).
  const HOST = 'studio.example-tailnet.ts.net';
  const LOGIN = 'owner@example.com';
  const snapshot = await (await fetch(srv.base + 'api/work')).json();
  const stateFile = path.join(h.work, 'tailnet-state.json');
  writeFileSync(stateFile, JSON.stringify(Object.assign({}, snapshot, { generated_at: new Date().toISOString() })));
  const marker = path.join(h.work, 'answered.txt');
  const fake = path.join(h.work, 'fake-answer.sh');
  writeFileSync(fake, `#!/bin/sh\necho "$1 $2" >> ${marker}\nexit 0\n`, { mode: 0o755 });
  const task = snapshot.needs_owner[0].task;
  const option = snapshot.needs_owner[0].options[0];
  // The remote listener's own port (the one `tailscale serve` points at).
  const rp = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = /** @type {import('node:net').AddressInfo} */ (s.address()).port;
      s.close(() => resolve(p));
    });
  });
  const cfg = h.writeConfig('tailnet', {
    version: 1,
    source: { kind: 'demo', seed: 4 },
    theme: { builtin: 'example' },
    work: { file: stateFile, interval: 30, answer_command: [fake, '{task}', '{option}'] },
    access: { tailnet: true, tailnet_logins: [LOGIN], tailnet_host: HOST, tailnet_port: rp },
    bots: [{ id: 'a', name: 'A', role: 'coordinator' }],
  });
  const tn = await h.serve(bin, ['-config', cfg, '-no-containers']);
  const served = {
    Host: HOST,
    'Tailscale-User-Login': LOGIN,
    'Tailscale-User-Name': 'Owner',
    'X-Forwarded-For': '100.64.0.7',
    'X-Forwarded-Proto': 'https',
    'Sec-Fetch-Site': 'same-origin',
  };
  Object.assign(c, { HOST, LOGIN, task, option, marker, rp, tn, served });
}

async function theServedPageOpens(c) {
  const { h, HOST, task, option, marker, rp, served } = c;
  const get = (extra = {}, p = '/api/health') => raw(rp, 'GET', p, Object.assign({}, served, extra));
  const without = (k) => {
    const x = Object.assign({}, served);
    delete x[k];
    return x;
  };
  const page = await get({}, '/');
  h.check('tailnet: the served page opens for the allowed login', page.status === 200 && /manifest\.webmanifest/.test(page.body));
  const mani = await get({}, '/manifest.webmanifest');
  h.check(
    'tailnet: the manifest and an icon are served to it too',
    mani.status === 200 && (await get({}, '/icons/icon-192.png')).status === 200,
  );
  const tok = JSON.parse((await get({}, '/api/session')).body).token;
  const post = (extra = {}, token = tok, hdr = served) =>
    raw(
      rp,
      'POST',
      '/api/work/answer',
      Object.assign({}, hdr, { Origin: 'https://' + HOST, 'Content-Type': 'application/json', 'X-Agent-Monitor-Token': token }, extra),
      JSON.stringify({ task, option }),
    );
  const ran = () => (existsSync(marker) ? 1 : 0);

  Object.assign(c, { tok, post, ran, get, without });
}

Harness.main(async (h) => {
  const c = { h };
  await openThePhone(c);
  await h.viewport(390, 844);
  await c.open('#/agents');
  const html = await theInstallMeta(c);
  const man = await theManifest(c);
  await theIcons(c, man);
  await nothingInTheWayOfInstalling(c, html);
  await thePhonesBars(c);

  await standaloneWithANotch(c);
  await aProgramWithTheModeOn(c);
  await theServedPageOpens(c);
  await theRefusedRequests(c);
  await theRefusedAnswers(c);
  await anAllowedAnswer(c);
  await theRestrictedSet(c);
  await theModeOff(c);
  await thePageWithTheModeOn(c);
  const { srv } = c;
  await diagram(h, srv.base);
  await reach(h, srv.base);
  await facts(h, srv.base);
  await still(h, srv.base);
  await elsewhere(h, srv.base);
  await swapped(h, srv.base);
  await dropped(h, srv.base);
  h.check('no console error', h.problems.length === 0, JSON.stringify(h.problems));
});
