#!/usr/bin/env node
// Headless browser check of the v3 Agents page (the landing page) on the
// program's INVENTED demo data: a box for each running agent and its
// connections, a calm stable layout, pan / zoom / fit, the highlight of a
// box's connections, the needs-the-owner badge, the slim strip, the
// full-screen documents (a worker shows its task's Markdown with the job
// beside it), Esc returning to the same canvas position, the Answer box, the
// old addresses, the safe renderer, no console error, no request to any host
// but the app. Dark and light.
//
//   node test/browser/agents3.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// With --out it also writes the screenshots (dimmed dark and light, 1512x982
// and 2560x1440, plus 1280x800 and a worker document). Needs Node 22+ and Chrome.

import { checkFullscreen, checkFullscreenAway, checkFullscreenLeft, LISTENED } from './lib/fullscreen-check.mjs';
import { Harness, sleep, setAppearance } from './lib/harness.mjs';
import { checkCards } from './lib/card-check.mjs';
import { checkDrag } from './lib/drag-check.mjs';
import { checkTip } from './lib/tip-check.mjs';
import { checkAway } from './lib/away-check.mjs';
import { checkDotGrid } from './lib/dot-grid-check.mjs';
import { checkControlTips } from './lib/control-tips-check.mjs';
import { checkCounts } from './lib/counts-check.mjs';

// How many cards show the word Running, read from what each look draws: the
// Professional card has a status line (.pr-status); the Slimes card has
// "state · time" (.sl-when).
const shownRunningJs = `[...document.querySelectorAll('.ag-box')].filter((b) => {
  const p = b.querySelector('.pr-status');
  if (p) return p.textContent.trim() === 'Running';
  const s = b.querySelector('.sl-when');
  return !!s && s.textContent.split(' · ').includes('Running');
}).length`;

async function whoIsRunning(ctx) {
  const { pipeline } = ctx;
  const running = [];
  for (const l of pipeline.lanes)
    for (const t of l.tasks)
      for (const s of t.steps) if (s.status === 'running') running.push({ job: s.job, lane: l.name, kind: l.kind, task: t.task });
  const coords = pipeline.lanes.filter((l) => l.kind === 'coordinator').map((l) => l.name);
  Object.assign(ctx, { running, coords });
}

async function orderGiven(ctx, t, c, orders) {
  const { pipeline } = ctx;
  const owner = pipeline.lanes.find((x) => x.tasks.some((y) => y.task === c));
  const ct = owner && owner.tasks.find((y) => y.task === c);
  if (owner && owner.kind !== 'orchestrator' && ct && !['done', 'cancelled'].includes(ct.state) && !['done', 'cancelled'].includes(t.state))
    orders.add(owner.name);
}

async function whoIsLinked(ctx) {
  const { pipeline, work, coords } = ctx;
  const orders = new Set();
  for (const l of pipeline.lanes.filter((x) => x.kind === 'orchestrator')) {
    for (const t of l.tasks)
      for (const c of t.children || []) {
        await orderGiven(ctx, t, c, orders);
      }
  }
  const askers = new Set((work.vault.pending || []).map((v) => v.requester).filter((n) => coords.includes(n)));
  const needLanes = pipeline.lanes.filter((l) => l.tasks.some((t) => t.needs_owner)).map((l) => l.name);
  Object.assign(ctx, { orders, askers, needLanes });
}

async function canvasReaders(ctx) {
  const { E } = ctx;
  const settled = `!document.documentElement.hasAttribute('data-veil')`;
  const canvasReady = `${settled} && document.body.dataset.section === 'agents' && document.querySelectorAll('.ag-box').length > 3`;
  const boxIds = () => E(`[...document.querySelectorAll('.ag-box')].map((b) => b.dataset.id)`);
  const rects = () =>
    E(
      `Object.fromEntries([...document.querySelectorAll('.ag-box')].map((b) => [b.dataset.id, [b.style.left, b.style.top, b.style.width, b.style.height].join(',')]))`,
    );
  const view = () => E(`(() => { const w = document.querySelector('.ag-world'); return w ? w.style.transform : ''; })()`);

  Object.assign(ctx, { canvasReady, boxIds, rects, view });
}

// The fitted view worked out from the room and the diagram, beside the one drawn.
const FIT_STATE = `(() => { const r = document.querySelector('.ag-cv'), d = document.querySelector('.ag-world'); const m = new DOMMatrix(d.style.transform); const w = r.clientWidth, hh = r.clientHeight, lw = parseFloat(d.style.width), lh = parseFloat(d.style.height); const k = Math.max(0.25, Math.min((w - 56) / lw, (hh - 56) / lh, 1.5)); return { fitted: Math.abs(m.a - k) < 0.001 && Math.abs(m.e - (w - lw * k) / 2) < 1 && Math.abs(m.f - 8) < 1, inside: m.e >= 0 && m.e + lw * m.a <= w && m.f + lh * m.a <= hh, k: m.a, cx: (w / 2 - m.e) / m.a, cy: (hh / 2 - m.f) / m.a, w, h: hh, t: d.style.transform }; })()`;

// Ways to change the window's size, to press Fit and to read the view that is drawn.
function resizeTools(h) {
  const E = (x) => h.evaluate(x);
  const frames = () => E(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
  const size = async (w, hh) => {
    await h.viewport(w, hh);
    await frames();
  };
  const fit = async () => {
    await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
    await sleep(600);
  };
  const state = () => E(FIT_STATE);
  const sizes = [
    [1100, 720],
    [1440, 900],
    [1920, 1080],
    [1440, 900],
    [1100, 720],
  ];
  const walk = async (shot) => {
    const seen = [];
    for (const [i, [w, hh]] of sizes.entries()) {
      await size(w, hh);
      seen.push(await state());
      if (shot && h.opts.out) await h.shot(`${shot}-${i + 1}-${w}x${hh}-${h.opts.theme || 'dark'}`);
    }
    return seen;
  };
  return { frames, size, fit, state, walk };
}

/** A diagram nobody moved fits its room again after every change of size. */
async function anUntouchedDiagramFits({ h }, { size, fit, state, walk }) {
  await size(700, 500);
  await fit();
  const small = await state();
  await size(1920, 1080);
  const large = await state();
  h.check(
    'a diagram fitted in a small window fits again when the window is made large',
    small.fitted && large.fitted && large.k > small.k,
    JSON.stringify([small, large]),
  );
  const free = await walk('agents-resize-fitted');
  h.check(
    'an untouched diagram fits its room after every change of size',
    free.every((s) => s.fitted && s.inside),
    JSON.stringify(free),
  );
  h.check(
    'the same size gives the same view again',
    free[0].t === free[4].t && free[1].t === free[3].t,
    JSON.stringify(free.map((s) => s.t)),
  );
}

/** It follows a dragged edge of its own room, with no resize of the window. */
async function itFollowsADraggedEdge({ h, E }) {
  // Only the canvas changes, as when something beside it takes room: no window resize.
  const drag =
    await E(`(async () => { const p = document.querySelector('.ag-canvas'); const frame = () => new Promise((r) => requestAnimationFrame(r)); let writes = 0; const mo = new MutationObserver((l) => { writes += l.length; }); mo.observe(document.querySelector('.ag-world'), { attributes: true, attributeFilter: ['style'] }); const out = { steps: [] }; await frame(); await frame();
      for (let i = 1; i <= 8; i++) { p.style.right = i * 60 + 'px'; await frame(); await frame(); out.steps.push(${FIT_STATE}.fitted); }
      out.dragWrites = writes; writes = 0;
      for (let i = 1; i <= 10; i++) { p.style.right = i * 20 + 'px'; void p.offsetWidth; }
      await frame(); await frame(); out.burstWrites = writes; writes = 0;
      p.style.right = '200px'; p.hidden = true; await frame(); await frame(); p.hidden = false; window.dispatchEvent(new Event('resize')); await frame(); await frame(); out.idleWrites = writes;
      mo.disconnect(); p.style.right = ''; await frame(); await frame(); out.back = ${FIT_STATE}.fitted; return out; })()`);
  h.check(
    'the diagram follows a dragged edge of its own room, fitted at every step',
    drag.steps.every(Boolean) && drag.back,
    JSON.stringify(drag),
  );
  h.check(
    'at most one fit for each frame, none when the size did not change',
    drag.dragWrites > 0 && drag.dragWrites <= 8 && drag.burstWrites <= 1 && drag.idleWrites === 0,
    JSON.stringify(drag),
  );
}

/** A view zoomed and moved by hand keeps its zoom and middle until Fit is pressed. */
async function aMovedViewStays({ h }, { frames, size, fit, state, walk }) {
  await size(1440, 900);
  const at = await h.center('.ag-cv');
  await h.mouse('mouseWheel', at[0], at[1], { deltaX: 0, deltaY: -250, modifiers: 4 });
  await frames();
  const y = at[1] * 1.7;
  await h.move(at[0], y);
  await h.mouse('mousePressed', at[0], y);
  await h.move(at[0] + 90, y - 50, 6);
  await h.mouse('mouseReleased', at[0] + 90, y - 50);
  // Just let go, the diagram still waits with a change of size (agents-view, held).
  await sleep(700);
  const mine = await state();
  const kept = await walk('agents-resize-moved');
  const same = (s) => Math.abs(s.k - mine.k) < 1e-6 && Math.abs(s.cx - mine.cx) < 0.5 && Math.abs(s.cy - mine.cy) < 0.5;
  h.check(
    'a moved and zoomed view keeps its zoom and its middle through every change of size',
    !mine.fitted && kept.every(same),
    JSON.stringify([mine, kept]),
  );
  await size(1440, 900);
  await fit();
  await size(1100, 720);
  const again = await state();
  h.check('after the Fit button the diagram follows the size again', again.fitted, JSON.stringify(again));
  await size(1512, 982);
  await fit();
}

async function checkResize(ctx) {
  // A change of size: a diagram nobody moved fits the new room at once, a moved
  // one keeps its zoom and its middle. Read two frames after the change, so a
  // late refit (by a data refresh or a timer) does not pass.
  const tools = resizeTools(ctx.h);
  await anUntouchedDiagramFits(ctx, tools);
  await itFollowsADraggedEdge(ctx);
  await aMovedViewStays(ctx, tools);
}

async function landing(ctx) {
  const { h, E, srv, canvasReady } = ctx;
  await h.page('Page.navigate', { url: srv.base });
  h.check(
    'the page opens on the Agents canvas',
    await h.until(canvasReady, 25000),
    JSON.stringify(await E(`[document.body.dataset.section, location.hash, document.querySelectorAll('.ag-box').length]`)),
  );
  const rail = await E(`[...document.querySelectorAll('.rail-link')].map((a) => a.getAttribute('href') || a.id)`);
  h.check('Agents is the first entry of the left bar', rail[0] === '#/agents', JSON.stringify(rail));
  for (const old of ['now', 'foryou', 'tasks', 'workers', 'reviews', 'vault', 'pipeline']) {
    h.check('the left bar has no ' + old + ' tab', !rail.includes('#/' + old), JSON.stringify(rail));
  }
  const noPipelineLook = await E(`!document.querySelector('.ag-lane, .lane, .stage, .pipeline, [class*="step-chain"]')`);
  h.check('no lanes, stages or step chains on the canvas', noPipelineLook);
}

async function boxesForAgents(ctx) {
  const { h, E, pipeline, running, coords, boxIds } = ctx;
  const ids = await boxIds();
  h.check('the Orchestrator has a box', ids.includes('orchestrator'), JSON.stringify(ids));
  for (const c of coords) h.check('coordinator ' + c + ' has a box', ids.includes('c:' + c));
  const missing = running.filter((r) => !ids.includes('w:' + r.job));
  h.check('every running job has a box (' + running.length + ')', missing.length === 0, JSON.stringify(missing));
  const states = await E(
    `[...document.querySelectorAll('.ag-box[data-type="worker"]')].filter((b) => b.dataset.state === 'running').length`,
  );
  h.check(
    'the running worker boxes say running',
    states === running.filter((r) => r.kind !== 'orchestrator').length + running.filter((r) => r.kind === 'orchestrator').length,
    String(states),
  );
  const perCoord = {};
  for (const r of running) perCoord[r.lane] = (perCoord[r.lane] || 0) + 1;
  h.check(
    'three to six running workers under each coordinator',
    coords.every((c) => perCoord[c] >= 3 && perCoord[c] <= 6),
    JSON.stringify(perCoord),
  );
  const models = [...new Set(pipeline.lanes.flatMap((l) => l.tasks.flatMap((t) => t.steps.map((s) => s.model))).filter(Boolean))];
  h.check(
    'workers of mixed kinds and models',
    models.length >= 4 && new Set(models.map((m) => m.split(' · ')[0])).size >= 3,
    JSON.stringify(models),
  );
  Object.assign(ctx, { perCoord });
}

async function workerBoxFacts(ctx) {
  const { h, E } = ctx;
  const box = await E(
    `(() => { const b = document.querySelector('.ag-box[data-id="w:J-91"]'); return b && { name: b.querySelector('.ag-name').textContent, role: b.querySelector('.ag-open').getAttribute('aria-label').split(', ')[1], state: (b.querySelector('.pr-status') || b.querySelector('.ag-state')).textContent, task: b.querySelector('.ag-task').textContent, note: b.querySelector('.ag-note').textContent, time: b.querySelector('.ag-time').textContent }; })()`,
  );
  h.check(
    'a worker box shows its id, role, state, task, time and last note',
    box &&
      box.name === 'J-91' &&
      box.role &&
      box.state === 'Running' &&
      /^T-\d+/.test(box.task) &&
      /\d/.test(box.time) &&
      box.note.length > 3,
    JSON.stringify(box),
  );
}

async function connections(ctx) {
  const { h, E, running, orders, askers } = ctx;
  const links = await E(`[...document.querySelectorAll('.ag-link')].map((p) => p.dataset.type)`);
  const nW = links.filter((t) => t === 'worker').length;
  h.check(
    'a connection from each coordinator to each worker it started',
    nW >= running.length - 0,
    nW + ' worker links for ' + running.length + ' running jobs',
  );
  h.check(
    'connections from the Orchestrator to the coordinators it gave an order',
    links.filter((t) => t === 'order').length === orders.size && orders.size >= 1,
    links.filter((t) => t === 'order').length + ' vs ' + orders.size,
  );
  h.check(
    'connections from the coordinators with an open vault request to the Orchestrator',
    links.filter((t) => t === 'vault').length === askers.size && askers.size >= 1,
    links.filter((t) => t === 'vault').length + ' vs ' + askers.size,
  );
  const labels = await E(
    `[...document.querySelectorAll('.ag-llabel')].map((n) => n.dataset.type + ':' + n.textContent + ':' + n.getAttribute('aria-label'))`,
  );
  h.check(
    'the order and vault lines carry a flag and a key chip that say what they are',
    labels.some((l) => /^order:T-\d+:Order T-\d+ given to \w+\.$/.test(l)) &&
      labels.some((l) => /^vault:[\w-]+:\w+ asks for access: [\w-]+, waiting for an answer\.$/.test(l)),
    JSON.stringify(labels),
  );
}

async function whereTheBoxesStand(ctx) {
  const { h, E } = ctx;
  // geometry: the Orchestrator on top, coordinators below it, workers under their coordinator
  const geo = await E(
    `(() => { const r = (id) => { const b = document.querySelector('.ag-box[data-id="' + id + '"]'); return b && { x: parseFloat(b.style.left), y: parseFloat(b.style.top), w: parseFloat(b.style.width), h: parseFloat(b.style.height) }; }; return { o: r('orchestrator'), n: r('c:North'), h: r('c:Harbor'), q: r('c:Quill'), j: r('w:J-91'), k: r('w:J-90') }; })()`,
  );
  h.check(
    'the Orchestrator is above the coordinators',
    geo.o && geo.n && geo.o.y + geo.o.h < geo.n.y && geo.n.y === geo.h.y && geo.h.y === geo.q.y,
  );
  h.check(
    'each coordinator’s workers are grouped under it',
    geo.j.y > geo.n.y + geo.n.h &&
      geo.j.x >= geo.n.x &&
      geo.j.x < geo.n.x + geo.n.w &&
      geo.k.y > geo.h.y + geo.h.h &&
      geo.k.x >= geo.h.x &&
      geo.k.x < geo.h.x + geo.h.w,
  );
  await checkCards(h, 'the Professional cards', { needIdle: false });
}

async function needsBadges(ctx) {
  const { h, E, needLanes } = ctx;
  const badges = await E(`[...document.querySelectorAll('.ag-need')].map((a) => a.closest('.ag-box').dataset.id)`);
  h.check(
    'the needs-you badge is on the agents whose task needs the owner, and only there',
    JSON.stringify(badges.sort()) === JSON.stringify(needLanes.map((n) => (n === 'Orchestrator' ? 'orchestrator' : 'c:' + n)).sort()),
    JSON.stringify(badges) + ' vs ' + JSON.stringify(needLanes),
  );
}

async function slimHeader(ctx) {
  const { h, E } = ctx;
  const strip = await E(
    `(() => ({ count: document.querySelector('.ag-count').textContent, title: document.querySelector('.ag-title').textContent, detail: !!document.querySelector('.ag-detail'), roles: /orchestrator|coordinator|worker/i.test(document.querySelector('[data-page="agents"]').innerText), seg: [...document.querySelectorAll('.ag-seg, .topbar .seg-btn')].length, extras: [...document.querySelectorAll('[data-page="agents"] > :not([hidden])')].map((n) => n.classList[0]).join(' '), heads: document.querySelectorAll('.ag-doc h1, .ag-page h1, .ag-strip').length }))()`,
  );
  h.check(
    'the slim header: the page name and one quiet "N running", no role breakdown, no Professional | Slimes toggle (it is a preference now; freshness is in the top bar)',
    strip.title === 'Agents' &&
      /^\d+ running$/.test(strip.count) &&
      !strip.detail &&
      !strip.roles &&
      strip.extras === 'section-title section-extra section-actions' &&
      strip.heads === 0 &&
      strip.seg === 0,
    JSON.stringify(strip),
  );
  h.check(
    'the bar holds nothing else for this page (no filters, no search)',
    !(await E(`!!document.querySelector('.topbar input, .topbar select, .ps-chip, .ps-search')`)),
  );
  const shownRunning = await E(shownRunningJs);
  const dataRunning = await E(`document.querySelectorAll('.ag-box[data-state="running"]').length`);
  h.check(
    'the header number is the count of cards that show Running, any role',
    shownRunning > 0 && shownRunning === dataRunning && strip.count === shownRunning + ' running',
    JSON.stringify([strip.count, shownRunning, dataRunning]),
  );
  h.check('the canvas has no Legend button or panel', !(await E(`!!document.querySelector('.ag-legend, .lg-toggle, .lg-body')`)));
}

async function stableLayout(ctx) {
  const { h, E, rects } = ctx;
  const before = await rects();
  await E(`import('/v3/data.js').then((m) => m.refresh())`);
  await sleep(1500);
  await E(`import('/v3/work-store.js').then((m) => m.refresh())`);
  await sleep(1200);
  const after = await rects();
  h.check('boxes do not move when the data refreshes', JSON.stringify(before) === JSON.stringify(after));
}

async function panZoomFit(ctx) {
  const { h, E, view } = ctx;
  const v0 = await view();
  const at = await E(
    `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + r.width * 0.5, r.top + r.height * 0.85]; })()`,
  );
  await h.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at[0], y: at[1], deltaX: 0, deltaY: -300, modifiers: 4 });
  await sleep(150);
  const v1 = await view();
  h.check('the wheel with Command zooms', v1 !== v0, v0 + ' -> ' + v1);
  await h.move(at[0], at[1]);
  await h.mouse('mousePressed', at[0], at[1]);
  await h.move(at[0] + 120, at[1] - 60, 6);
  await h.mouse('mouseReleased', at[0] + 120, at[1] - 60);
  await sleep(100);
  const v2 = await view();
  h.check('dragging pans the canvas', v2 !== v1, v1 + ' -> ' + v2);
  await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
  await sleep(600);
  const v3 = await view();
  h.check('Fit brings the whole team back in view', v3 === v0 || /scale\(0?\.\d+\)|scale\(1\)/.test(v3), v0 + ' / ' + v3);
}

async function gridTipsAndFullscreen(ctx) {
  const { h, E } = ctx;
  await checkDotGrid(h);
  await checkControlTips(h);
  await checkFullscreen(h, E, sleep, {
    name: 'Agents canvas',
    rootSel: '.ag-cv',
    btnSel: '.ag-btn[data-fullscreen]',
    read: `document.querySelector('.ag-world').style.transform`,
    sharp: `Math.abs(new DOMMatrix(document.querySelector('.ag-world').style.transform).a - new DOMMatrix(document.querySelector('.ag-drawing').style.transform).a) < 0.002`,
  });
  await checkFullscreenLeft(h, E, sleep, {
    name: 'Agents canvas',
    rootSel: '.ag-cv',
    btnSel: '.ag-btn[data-fullscreen]',
    linkSel: '.ag-llabel',
  });
  await checkFullscreenAway(h, E, sleep, {
    name: 'Agents canvas',
    hash: '#/agents',
    rootSel: '.ag-cv',
    btnSel: '.ag-btn[data-fullscreen]',
  });
}

async function hoverHighlights(ctx) {
  const { h, E } = ctx;
  const hot = await E(
    `(async () => { const b = document.querySelector('.ag-box[data-id="c:North"]'); b.dispatchEvent(new PointerEvent('pointerenter')); await new Promise((r) => setTimeout(r, 50)); return { on: document.querySelectorAll('.ag-link.on').length, rel: document.querySelectorAll('.ag-box.is-related').length, north: document.querySelectorAll('.ag-box[data-type="worker"][data-id]').length }; })()`,
  );
  h.check('hovering a box highlights its own connections', hot.on >= 4 && hot.rel >= 4, JSON.stringify(hot));
  await E(`document.querySelector('.ag-box[data-id="c:North"]').dispatchEvent(new PointerEvent('pointerleave'))`);
}

async function hoverCards(ctx) {
  const { h, E, pipeline, coords, perCoord } = ctx;
  // the model and a coordinator's worker count are not on the card: the hover card says them
  const hoverText = (id) =>
    E(
      `(async () => { const b = document.querySelector('.ag-box[data-id="${id}"]'); b.dispatchEvent(new PointerEvent('pointerenter')); await new Promise((r) => setTimeout(r, 80)); const t = document.querySelector('.ag-tip'); const s = t && !t.hidden ? t.textContent : ''; b.dispatchEvent(new PointerEvent('pointerleave')); return s; })()`,
    );
  const jobModel = pipeline.lanes
    .flatMap((l) => l.tasks.flatMap((t) => t.steps))
    .filter((s) => String(s.job) === 'J-91')
    .map((s) => s.model)
    .find(Boolean);
  const workerTip = await hoverText('w:J-91');
  h.check(
    'the hover card of a worker shows its model (it is not on the card)',
    !!jobModel && workerTip.includes(jobModel),
    JSON.stringify([jobModel, workerTip]),
  );
  for (const c of coords) {
    const tip = await hoverText('c:' + c);
    h.check(
      'the hover card of coordinator ' + c + ' shows its worker count (' + perCoord[c] + ')',
      new RegExp('(^|\\D)' + perCoord[c] + ' workers?(\\D|$)').test(tip),
      tip,
    );
  }

  Object.assign(ctx, { jobModel });
}

async function badgeQuestion(ctx) {
  const { h, E } = ctx;
  // the badge's question on hover
  const needText = await E(
    `(async () => { const a = document.querySelector('.ag-box[data-id="c:North"] .ag-need'); a.dispatchEvent(new PointerEvent('pointerenter')); await new Promise((r) => setTimeout(r, 80)); const t = document.querySelector('.ag-tip'); return t && !t.hidden ? t.textContent : ''; })()`,
  );
  h.check('the badge shows the question on hover', /needs you/i.test(needText) && needText.length > 30, needText);
  await E(`document.querySelector('.ag-box[data-id="c:North"] .ag-need').dispatchEvent(new PointerEvent('pointerleave'))`);
}

async function badgeCoversNothing(ctx) {
  const { h, E } = ctx;
  // the badge covers nothing: not the status word, not the role, not the name
  const cover = await E(
    `(() => { const out = []; for (const box of document.querySelectorAll('.ag-box:has(.ag-need)')) { const n = box.querySelector('.ag-need').getBoundingClientRect(); for (const sel of ['.pr-status', '.ag-name', '.pr-task', '.pr-meta']) { const t = box.querySelector(sel); if (!t) continue; const r = t.getBoundingClientRect(); if (n.left < r.right && n.right > r.left && n.top < r.bottom && n.bottom > r.top) out.push(box.dataset.id + ' ' + sel); } } return out; })()`,
  );
  h.check(
    'the Needs you tag covers no text of its card (status, role, name, task, facts)',
    cover.length === 0 && (await E(`document.querySelectorAll('.ag-box:has(.ag-need)').length`)) > 0,
    JSON.stringify(cover),
  );
  if (h.opts.out) await h.shot('agents-needs-tag-' + (h.opts.theme || 'dark'));
}

async function coordinatorDrawer(ctx) {
  const { h, E } = ctx;
  // a coordinator card: what it needs from the owner, its tasks, orders, vault requests
  const cbox = await E(
    `(() => { const r = document.querySelector('.ag-box[data-id="c:North"] .ag-open').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await h.click(cbox[0], cbox[1]);
  h.check(
    'clicking a coordinator opens its drawer with the open questions and their options',
    await h.until(
      `!document.querySelector('.ag-drawer').hidden && document.querySelectorAll('.ag-drawer .ag-dr-q').length >= 1 && document.querySelectorAll('.ag-drawer .ag-dr-q input[type=radio]').length >= 2`,
      8000,
    ),
  );
  const cd = await E(`document.querySelector('.ag-drawer').textContent`);
  h.check(
    'the coordinator drawer lists its open tasks, orders and vault requests',
    /Open tasks \(\d+\)/.test(cd) && /Orders it was given/.test(cd) && /Vault requests/.test(cd),
    cd.slice(0, 200),
  );
  h.check(
    'the Answer button of a drawer question waits for an option',
    await E(`document.querySelector('.ag-drawer .ag-dr-send').disabled`),
  );
  if (h.opts.out) await h.shot('agents-drawer-coordinator-' + (h.opts.theme || 'dark'));
  Object.assign(ctx, { cbox });
}

async function drawerAnswerStub(ctx) {
  const { h, E } = ctx;
  // Double-click on an option row of the drawer's question answers at once, like its Answer button.
  // The answer request is stubbed (slow, then ok) so nothing reaches the server.
  const dq = '.ag-drawer .ag-dr-q';
  // The feed with answer_words false (the answer command has no place for words): the work
  // feed answer is rewritten on its way to the page, then the page reads it again. Nested over
  // any other stub, put back with feedWords(true). The stream is held meanwhile: it brings
  // the work feed whole, past fetch, and the program's own would take the made-up one's place.
  const holdStream = (on) => E(`import('/app/store.js').then((s) => (s.holdForTest(${on}), true))`);
  const feedWords = async (on) => {
    if (on) {
      await E(`(() => { window.fetch = window.__wfPrior; })()`);
      await holdStream(false);
    } else {
      await holdStream(true);
      await E(
        `(() => { const prior = window.fetch; window.__wfPrior = prior; window.fetch = (u, o) => (/\\/api\\/work(\\?|$)/.test(String(u)) && !(o && o.method === 'POST') ? prior.call(window, u, o).then(async (r) => new Response(JSON.stringify({ ...(await r.json()), answer_words: false }), { status: 200, headers: { 'Content-Type': 'application/json' } })) : prior.call(window, u, o)); })()`,
      );
    }
    await E(`import('/v3/work-store.js').then((m) => m.refresh())`);
    await h.until(`import('/v3/work-store.js').then((m) => (m.workStore.data.answer_words === false) === ${!on})`, 8000);
  };
  const dqState = `(() => { const q = document.querySelector('${dq}'); const r = q.querySelector('.ag-dr-result'); return JSON.stringify({ radios: [...q.querySelectorAll('input[type=radio]')].map((i) => i.disabled), send: q.querySelector('.ag-dr-send').disabled, text: r.textContent }); })()`;
  const dqRow = (i) =>
    E(
      `(() => { const l = document.querySelectorAll('${dq} .ag-dr-opt')[${i}]; l.scrollIntoView({ block: 'center' }); const r = l.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
  await E(
    `(() => { window.__dans = []; const real = window.fetch; window.fetch = (u, o) => { if (String(u).includes('/api/work/answer') && o && o.method === 'POST') { window.__dans.push(JSON.parse(o.body)); return new Promise((res) => setTimeout(() => res(new Response(JSON.stringify({ ok: true, message: 'Answered.' }), { status: 200, headers: { 'Content-Type': 'application/json' } })), 900)); } return real.call(window, u, o); }; window.__drealFetch = real; })()`,
  );
  // A question whose answer was stubbed stays asked: a reading later than a
  // run of the agent system may take lets it be answered again.
  const askedAgain = () =>
    E(
      `(async () => { const { refresh } = await import('/v3/data.js'); const real = Date.now; Date.now = () => real() + 130000; try { await refresh(); } finally { Date.now = real; } })()`,
    );
  const dTask = await E(`document.querySelector('${dq}').dataset.task`);
  Object.assign(ctx, { dq, feedWords, dqState, dqRow, askedAgain, dTask });
}

/** The drawer's own Answer button sends and shows what its double click did. */
async function theSameByTheButton(ctx, dAfterDbl) {
  const { h, E, cbox, dq, dqState, askedAgain } = ctx;
  await h.key('Escape');
  await h.click(cbox[0], cbox[1]);
  await h.until(
    `!document.querySelector('.ag-drawer').hidden && !!document.querySelector('${dq} input[type=radio]') && !document.querySelector('${dq} input:disabled')`,
    8000,
  );
  await E(`document.querySelectorAll('${dq} input[type=radio]')[0].click()`);
  await E(`document.querySelector('${dq} .ag-dr-send').click()`);
  await h.until(`document.querySelector('${dq} .ag-dr-result').textContent === 'Answered.'`, 8000);
  const dAfterBtn = await E(dqState);
  h.check(
    'a drawer double-click and the drawer Answer button send the same request',
    await E(
      `window.__dans.length === 2 && window.__dans[0].task === window.__dans[1].task && window.__dans[0].option === window.__dans[1].option`,
    ),
    await E(`JSON.stringify(window.__dans)`),
  );
  h.check(
    'after a double-click the drawer shows the same sent state as after its Answer button',
    dAfterDbl === dAfterBtn &&
      JSON.parse(dAfterBtn).send === true &&
      JSON.parse(dAfterBtn).text === 'Answered.' &&
      JSON.parse(dAfterBtn).radios.every((x) => x === true),
    dAfterDbl + ' vs ' + dAfterBtn,
  );
  await askedAgain();
}

async function drawerDoubleClick(ctx) {
  const { h, E, dq, dqState, dqRow, askedAgain, dTask } = ctx;
  const dOpt = (i) => E(`document.querySelectorAll('${dq} input[type=radio]')[${i}].value`);
  const drow1 = await dqRow(1);
  await h.click(drow1[0], drow1[1]);
  await sleep(500);
  h.check(
    'a single click on a drawer option row only selects it',
    await E(
      `window.__dans.length === 0 && document.querySelectorAll('${dq} input[type=radio]')[1].checked && !document.querySelector('${dq} .ag-dr-send').disabled`,
    ),
    await E(`JSON.stringify(window.__dans)`),
  );
  const drow0 = await dqRow(0);
  await h.dblclick(drow0[0], drow0[1]);
  await sleep(200);
  h.check(
    'a double-click on a drawer option row sends one request with that option',
    await E(
      `window.__dans.length === 1 && window.__dans[0].task === ${JSON.stringify(dTask)} && window.__dans[0].option === ${JSON.stringify(await dOpt(0))} && document.querySelector('${dq} .ag-dr-send').disabled`,
    ),
    await E(`JSON.stringify(window.__dans)`),
  );
  await h.dblclick(drow0[0], drow0[1]);
  await sleep(300);
  await h.dblclick(drow0[0], drow0[1]);
  await sleep(1500);
  h.check(
    'a second double-click on the drawer while sending, or after it, sends nothing more',
    await E(`window.__dans.length === 1`),
    await E(`JSON.stringify(window.__dans)`),
  );
  const dAfterDbl = await E(dqState);
  await askedAgain();
  await theSameByTheButton(ctx, dAfterDbl);
}

async function drawerWordsAlone(ctx) {
  const { h, E, cbox, dq, askedAgain, dTask } = ctx;
  // Words alone in the drawer: Answer follows the words box and sends once with no option (still stubbed).
  await h.key('Escape');
  await h.click(cbox[0], cbox[1]);
  await h.until(
    `!document.querySelector('.ag-drawer').hidden && !!document.querySelector('${dq} input[type=radio]') && !document.querySelector('${dq} input:disabled')`,
    8000,
  );
  const dWords = (t) =>
    E(
      `(() => { const w = document.querySelector('${dq} .ag-dr-words'); w.value = ${JSON.stringify(t)}; w.dispatchEvent(new Event('input', { bubbles: true })); })()`,
    );
  h.check(
    'the drawer card has a words box and its Answer button is off with nothing entered',
    await E(
      `!!document.querySelector('${dq} .ag-dr-words') && !document.querySelector('${dq} input:checked') && document.querySelector('${dq} .ag-dr-send').disabled`,
    ),
  );
  await dWords('  ');
  h.check('blanks in the drawer words box do not turn Answer on', await E(`document.querySelector('${dq} .ag-dr-send').disabled`));
  await dWords('Drawer words, no option.');
  h.check(
    'words alone turn the drawer Answer button on with no option chosen',
    await E(`!document.querySelector('${dq} input:checked') && !document.querySelector('${dq} .ag-dr-send').disabled`),
  );
  await dWords('');
  h.check('emptying the drawer words box turns Answer off again', await E(`document.querySelector('${dq} .ag-dr-send').disabled`));
  await dWords('Drawer words, no option.');
  await E(`document.querySelector('${dq} .ag-dr-send').click()`);
  await sleep(200);
  await E(`document.querySelector('${dq} .ag-dr-send').click()`);
  // Read the state in the same step that sees "Answered.", before the drawer refreshes itself.
  await E(`window.__dWordsState = null`);
  await h.until(
    `(() => { if (window.__dWordsState) return true; const r = document.querySelector('${dq} .ag-dr-result'); if (r && r.textContent === 'Answered.') { const q = document.querySelector('${dq}'); window.__dWordsState = { radios: [...q.querySelectorAll('input[type=radio]')].map((i) => i.disabled), send: q.querySelector('.ag-dr-send').disabled, text: r.textContent, words: q.querySelector('.ag-dr-words').disabled }; return true; } return false; })()`,
    8000,
  );
  const dAfterWords = JSON.parse(await E(`JSON.stringify(window.__dWordsState)`));
  h.check(
    'drawer words alone are sent once, with the task and the words and no option',
    await E(
      `window.__dans.length === 3 && window.__dans[2].task === ${JSON.stringify(dTask)} && window.__dans[2].words === 'Drawer words, no option.' && !('option' in window.__dans[2])`,
    ),
    await E(`JSON.stringify(window.__dans)`),
  );
  h.check(
    'the drawer shows the words-only answer as sent, like an option answer',
    dAfterWords.send === true &&
      dAfterWords.text === 'Answered.' &&
      dAfterWords.radios.every((x) => x === true) &&
      dAfterWords.words === true,
    JSON.stringify(dAfterWords),
  );
  await askedAgain();
}

async function drawerWithoutWords(ctx) {
  const { h, E, cbox, dq, feedWords } = ctx;
  // The feed says the command takes no words: the drawer question has no words box, and Answer
  // follows the options alone.
  await feedWords(false);
  await h.key('Escape');
  await h.click(cbox[0], cbox[1]);
  await h.until(
    `!document.querySelector('.ag-drawer').hidden && !!document.querySelector('${dq} input[type=radio]') && !document.querySelector('${dq} input:disabled')`,
    8000,
  );
  h.check(
    'with answer_words false the drawer question has no words box',
    await E(`!document.querySelector('${dq} .ag-dr-words') && !!document.querySelector('${dq} .ag-dr-send')`),
  );
  h.check(
    'with answer_words false the drawer Answer button is off until an option is chosen',
    await E(
      `document.querySelector('${dq} .ag-dr-send').disabled && (document.querySelectorAll('${dq} input[type=radio]')[0].click(), !document.querySelector('${dq} .ag-dr-send').disabled)`,
    ),
  );
  await feedWords(true);
  await E(`(() => { window.fetch = window.__drealFetch; })()`);
  // What was chosen is kept for the question's own page, which starts empty below.
  await E(`Object.keys(localStorage).filter((k) => k.includes('agents.draft.')).forEach((k) => localStorage.removeItem(k))`);
}

async function topBoxDrawer(ctx) {
  const { h, E } = ctx;
  await h.key('Escape');
  const obox = await E(
    `(() => { const r = document.querySelector('.ag-box[data-id="orchestrator"] .ag-open').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await h.click(obox[0], obox[1]);
  h.check(
    'clicking the top box opens its open tasks and the orders it gave',
    await h.until(
      `!document.querySelector('.ag-drawer').hidden && /Open tasks/.test(document.querySelector('.ag-drawer').textContent) && /Orders it gave/.test(document.querySelector('.ag-drawer').textContent) && /Vault requests/.test(document.querySelector('.ag-drawer').textContent)`,
      8000,
    ),
  );
  if (h.opts.out) await h.shot('agents-drawer-top-' + (h.opts.theme || 'dark'));
  await h.key('Escape');
  await sleep(200);
}

// Two questions of one task that names no coordinator: both are on the top
// card, whose panel answers either.
async function topBoxQuestions(ctx) {
  const { h, E } = ctx;
  const lamps = 'Which of the two lamps?';
  const hooks = 'Which of the two hooks?';
  const readFeed = `import('/v3/work-store.js').then((m) => m.refresh()).then(() => true)`;
  await E(`import('/app/store.js').then((s) => (s.holdForTest(true), true))`);
  await E(`(() => { const real = window.fetch; window.__topFetch = real; window.__tops = []; window.fetch = async (u, o) => {
    const json = { headers: { 'Content-Type': 'application/json' } };
    if (o && o.method === 'POST' && String(u).includes('/api/work/answer')) { window.__tops.push(JSON.parse(o.body)); return new Response('{"ok":true,"message":"Answered."}', json); }
    const r = await real.call(window, u, o);
    if (!/\\/api\\/work(\\?|$)/.test(String(u))) return r;
    const d = await r.json();
    const asks = (question, options) => ({ task: 'T-901', coordinator: null, question, options, since: '2026-01-02T03:04:05Z' });
    d.needs_owner.push(asks('${lamps}', ['Brass', 'Tin']), asks('${hooks}', ['Iron', 'Oak']));
    return new Response(JSON.stringify(d), json); }; })()`);
  await E(readFeed);
  const boxes = `[...document.querySelectorAll('.ag-drawer .ag-dr-q[data-task="T-901"]')]`;
  await h.until(`!!document.querySelector('.ag-box[data-id="orchestrator"] .ag-need')`, 8000);
  await E(`document.querySelector('.ag-box[data-id="orchestrator"] .ag-open').click()`);
  h.check(
    'the top card’s panel shows its questions, each with its own answer box',
    await h.until(
      `${boxes}.length === 2 && ${boxes}.every((q) => q.querySelector('input[type=radio]') && q.querySelector('.ag-dr-send')) && new Set(${boxes}.map((q) => q.querySelector('input').name)).size === 2`,
      8000,
    ),
    await E(`document.querySelector('.ag-drawer').textContent.slice(0, 300)`),
  );
  if (h.opts.out) await h.shot('agents-drawer-top-questions-' + (h.opts.theme || 'dark'));
  const state = `JSON.stringify(${boxes}.map((q) => ({ chosen: [...q.querySelectorAll('input:checked')].map((i) => i.value), sent: q.dataset.sent || '' })))`;
  await E(`${boxes}[1].querySelectorAll('.ag-dr-opt span')[1].click()`);
  const chosen = await E(state);
  h.check(
    'a click on the second question’s option chooses it there and leaves the first alone',
    chosen ===
      JSON.stringify([
        { chosen: [], sent: '' },
        { chosen: ['Oak'], sent: '' },
      ]),
    chosen,
  );
  await E(`${boxes}[1].querySelector('.ag-dr-send').click()`);
  await h.until(`${boxes}[1].dataset.sent === '1'`, 8000);
  const posted = await E(`JSON.stringify(window.__tops)`);
  h.check(
    'it is sent with its own question and taken, and the first still waits',
    posted === JSON.stringify([{ task: 'T-901', question: hooks, option: 'Oak' }]) &&
      (await E(state)) ===
        JSON.stringify([
          { chosen: [], sent: '' },
          { chosen: ['Oak'], sent: '1' },
        ]),
    posted + ' ' + (await E(state)),
  );
  await h.key('Escape');
  await E(`window.fetch = window.__topFetch`);
  await E(`import('/app/store.js').then((s) => (s.holdForTest(false), true))`);
  await E(readFeed);
}

async function dragPans(ctx) {
  const { h, E } = ctx;
  const setLook = async (look) => {
    await E(`import('/app/look.js').then((m) => m.setLook('${look}'))`);
    await sleep(900);
  };
  await checkDrag(h, setLook);
  await setLook('professional');
  await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
  await sleep(600);
}

async function canvasPictures(ctx) {
  const { h, E } = ctx;
  if (h.opts.out) {
    for (const theme of ['dark', 'light']) {
      await E(setAppearance(theme));
      for (const [w, hh] of [
        [1280, 800],
        [1512, 982],
        [2560, 1440],
      ]) {
        await h.viewport(w, hh);
        await sleep(500);
        await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
        await sleep(600);
        await h.shot(`agents-${theme}-${w}x${hh}`);
      }
    }
    await E(setAppearance(h.opts.theme === 'light' ? 'light' : 'dark'));
    await h.viewport(1512, 982);
    await sleep(300);
  }
}

async function workerDrawerOpens(ctx) {
  const { h, E, view } = ctx;
  await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
  await sleep(500);
  await h.mouse('mouseWheel', 700, 500, { deltaX: 0, deltaY: -200, modifiers: 4 });
  await sleep(250);
  const beforeOpen = await view();
  const wbox = await E(
    `(() => { const r = document.querySelector('.ag-box[data-id="w:J-91"] .ag-open').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await h.click(wbox[0], wbox[1]);
  h.check(
    'clicking a worker card opens its details drawer (and does not leave the canvas)',
    (await h.until(
      `!document.querySelector('.ag-drawer').hidden && /Task/.test(document.querySelector('.ag-drawer').textContent) && !/Loading/.test(document.querySelector('.ag-drawer').textContent)`,
      8000,
    )) && (await E(`location.hash`)) === '#/agents',
  );
  h.check(
    'opening the drawer moves focus into it',
    await E(`document.querySelector('.ag-drawer').contains(document.activeElement)`),
    await E(`document.activeElement.className`),
  );
  Object.assign(ctx, { beforeOpen, wbox });
}

async function drawerSaysOnce({ h, E }, wd) {
  const head = await E(
    `(() => { const d = document.querySelector('.ag-drawer'); const at = (s) => getComputedStyle(d.querySelector(s)).color; return { word: d.querySelector('.ag-dr-state').textContent, colour: at('.ag-dr-state'), plain: at('.ag-dr-role'), rows: [...d.querySelectorAll('.ag-dr-k')].map((n) => n.textContent) }; })()`,
  );
  h.check(
    'the worker drawer says its state once, in no colour of its own',
    head.word === 'Running' && !head.rows.includes('State') && head.colour === head.plain,
    JSON.stringify(head),
  );
  h.check('the worker drawer counts the goals of its task that are met', /\d+ of \d+ goals? met/.test(wd), wd.slice(0, 300));
}

async function workerDrawerFacts(ctx) {
  const { h, E, jobModel } = ctx;
  const wd = await E(`document.querySelector('.ag-drawer').textContent`);
  const drawerModel = await E(
    `(() => { const r = [...document.querySelectorAll('.ag-drawer .ag-dr-row')].find((n) => n.querySelector('.ag-dr-k').textContent === 'Model'); return r ? r.querySelector('.ag-dr-v').textContent.trim() : ''; })()`,
  );
  h.check(
    'the worker drawer shows its model (the one the hover card shows)',
    !!jobModel && drawerModel === jobModel,
    JSON.stringify([jobModel, drawerModel]),
  );
  await drawerSaysOnce(ctx, wd);
  h.check(
    'the worker drawer shows its task id and title, job kind, state, running time, model and latest note',
    /T-\d+/.test(wd) &&
      /Kind/.test(wd) &&
      /Running/.test(wd) &&
      /Running time/.test(wd) &&
      /Model/.test(wd) &&
      /Latest note/.test(wd) &&
      !!(await E(`document.querySelector('.ag-drawer .ag-dr-task span').textContent.length > 3`)),
    wd.slice(0, 300),
  );
  if (h.opts.out) await h.shot('agents-drawer-worker-' + (h.opts.theme || 'dark'));
}

async function escapeHidesTooltip(ctx) {
  const { h, E } = ctx;
  const tipShown = `!!document.getElementById('tooltip') && !document.getElementById('tooltip').hidden`;
  await h.move(...(await h.center('.rail [data-tip]')));
  const tipped = await h.until(tipShown, 3000);
  await h.key('Escape');
  await sleep(300);
  h.check(
    'Escape with a tooltip shown hides the tooltip and keeps the drawer',
    tipped && !(await E(tipShown)) && !(await E(`document.querySelector('.ag-drawer').hidden`)),
    String(tipped),
  );
  await h.move(700, 500, 2);
}

async function escapeAndClose(ctx) {
  const { h, E, wbox } = ctx;
  // pinned from the page, with no press of the pointer
  const pinned = () => E(`document.querySelector('.live-box').classList.contains('pinned')`);
  await E(`document.querySelector('.live').click()`);
  const wasPinned = await pinned();
  await h.key('Escape');
  await sleep(300);
  h.check(
    'Escape with the freshness popover pinned closes the popover and keeps the drawer',
    wasPinned && !(await pinned()) && !(await E(`document.querySelector('.ag-drawer').hidden`)),
    String(wasPinned),
  );
  await h.key('Escape');
  h.check('Escape closes the drawer', await h.until(`document.querySelector('.ag-drawer').hidden && location.hash === '#/agents'`, 4000));
  const onCard = `document.activeElement === document.querySelector('.ag-box[data-id="w:J-91"] .ag-open')`;
  h.check('Escape gives focus back to the card that opened the drawer', await E(onCard), await E(`document.activeElement.className`));
  await h.click(wbox[0], wbox[1]);
  await h.until(`!document.querySelector('.ag-drawer').hidden`, 4000);
  await E(`document.querySelector('.ag-dr-close').click()`);
  h.check('the close button closes the drawer', await E(`document.querySelector('.ag-drawer').hidden`));
  h.check('the close button gives focus back to the card', await E(onCard), await E(`document.activeElement.className`));
}

async function drawerLinksToDocument(ctx) {
  const { h, E, wbox } = ctx;
  await h.click(wbox[0], wbox[1]);
  await h.until(`!document.querySelector('.ag-drawer').hidden`, 4000);
  await E(`document.querySelector('.ag-drawer .ag-dr-doc').click()`);
  h.check(
    'the drawer links to the full document',
    await h.until(`location.hash === '#/agents/job/J-91' && !!document.querySelector('.ag-doc .dc-md')`, 12000),
    await E(`location.hash`),
  );
}

async function theJobDocument(ctx) {
  const { h, E } = ctx;
  const doc = await E(
    `(() => ({ title: document.querySelector('[data-page="agents"] .section-title').textContent, md: document.querySelectorAll('.dc-md h2, .dc-md h3, .dc-md li').length, pane: !!document.querySelector('.dc-jobpane'), paneText: document.querySelector('.dc-jobpane') ? document.querySelector('.dc-jobpane').textContent : '', sections: [...document.querySelectorAll('.dc-jobpane .dc-sech')].map((n) => n.textContent), current: !!document.querySelector('.dc-step[aria-current="true"]'), worker: !!document.querySelector('.dc-worker'), canvasHidden: document.querySelector('.ag-canvas').hidden, strip: document.querySelector('.ag-count').hidden }))()`,
  );
  h.check(
    'the worker’s document is its task’s Markdown with the job beside it',
    doc.md > 3 && doc.pane && doc.worker && doc.canvasHidden,
    JSON.stringify(doc),
  );
  h.check(
    'the job’s spec, journal, result and log tail sit alongside',
    ['Spec', 'Result', 'Log tail', 'Journal'].every((s) => doc.sections.includes(s)),
    JSON.stringify(doc.sections),
  );
  (await h.shot) && h.opts.out && (await h.shot('agents-worker-doc-' + (h.opts.theme || 'dark')));
}

async function rawToggle(ctx) {
  const { h, E } = ctx;
  // Raw toggle
  await E(`document.querySelector('.dc-raw').click()`);
  await sleep(200);
  h.check(
    'Raw shows the Markdown source',
    await E(
      `!!document.querySelector('.dc-md pre.dc-rawtext') && document.querySelector('.dc-md pre.dc-rawtext').textContent.startsWith('---')`,
    ),
  );
  await E(`document.querySelector('.dc-raw').click()`);
}

async function escReturns(ctx) {
  const { h, E, view, beforeOpen } = ctx;
  await h.key('Escape');
  h.check(
    'Esc returns to the canvas',
    await h.until(`location.hash === '#/agents' && !document.querySelector('.ag-canvas').hidden`, 8000),
    await E(`location.hash`),
  );
  await sleep(300);
  const afterBack = await view();
  h.check('the canvas is at the same position after Esc', afterBack === beforeOpen, beforeOpen + ' / ' + afterBack);
  h.check(
    'the opened box stays selected',
    await E(`document.querySelector('.ag-box[data-id="w:J-91"]').classList.contains('is-selected')`),
  );
}

async function backButton(ctx) {
  const { h, E, wbox } = ctx;
  // the Back button too
  await h.click(wbox[0], wbox[1]);
  await h.until(`!document.querySelector('.ag-drawer').hidden`, 4000);
  await E(`document.querySelector('.ag-drawer .ag-dr-doc').click()`);
  await h.until(`location.hash === '#/agents/job/J-91'`, 8000);
  await sleep(600);
  await E(`document.querySelector('.dc-back').click()`);
  h.check('the Back button returns too', await h.until(`location.hash === '#/agents'`, 8000));
}

async function failedJobFetch(ctx) {
  const { h, E, wbox } = ctx;
  // a failed job fetch shows one clear error line, not a half-empty panel
  await h.click(wbox[0], wbox[1]);
  await h.until(`!document.querySelector('.ag-drawer').hidden`, 4000);
  await E(`document.querySelector('.ag-dr-close').click()`);
  await E(
    `(() => { window.__fetch = window.fetch; window.fetch = (u, o) => String(u).includes('/api/v3/job/') ? Promise.resolve(new Response('{"error":"gone"}', { status: 500 })) : window.__fetch(u, o); })()`,
  );
  await h.click(wbox[0], wbox[1]);
  h.check(
    'a failed job fetch shows a clear error line in the drawer, not a half-empty panel',
    await h.until(
      `!document.querySelector('.ag-drawer').hidden && /Could not load the job J-91/.test((document.querySelector('.ag-drawer .ag-dr-error') || {}).textContent || '') && !/Loading/.test(document.querySelector('.ag-drawer').textContent) && !document.querySelector('.ag-drawer .ag-dr-sec')`,
      8000,
    ),
    await E(`document.querySelector('.ag-drawer').textContent`),
  );
  await E(`window.fetch = window.__fetch`);
  await E(`document.querySelector('.ag-dr-close').click()`);
}

async function lookSwitchClosesDrawer(ctx) {
  const { h, E, canvasReady } = ctx;
  // an open drawer closes when the look switches to Slimes (that view opens documents directly)
  await E(`location.hash = '#/agents'`);
  await h.until(canvasReady, 8000);
  await sleep(500);
  const wbox2 = await E(
    `(() => { const r = document.querySelector('.ag-box[data-id="w:J-91"] .ag-open').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await h.click(wbox2[0], wbox2[1]);
  await h.until(`!document.querySelector('.ag-drawer').hidden`, 4000);
  await E(
    `(localStorage.setItem('agent-monitor.look', '"slimes"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  h.check(
    'switching the look to Slimes closes an open drawer',
    await h.until(`document.querySelector('.ag-cv').dataset.skin === 'slimes' && document.querySelector('.ag-drawer').hidden`, 8000),
  );
  await E(
    `(localStorage.setItem('agent-monitor.look', '"professional"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  await h.until(`document.querySelector('.ag-cv').dataset.skin === 'professional'`, 8000);
}

async function coordinatorDocument(ctx) {
  const { h, E } = ctx;
  // Their "nothing to show" lines draw the sad slime, which only the Slimes look has (Professional: a plain icon).
  await E(
    `(localStorage.setItem('agent-monitor.look', '"slimes"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  await E(`location.hash = '#/agents/coordinator/North'`);
  h.check(
    'a coordinator’s document: projects, tasks and running workers',
    (await h.until(
      `!!document.querySelector('[data-page="agents"] .section-title') && document.querySelector('[data-page="agents"] .section-title').textContent === 'North' && document.querySelectorAll('.ag-doc .dc-taskrow').length > 5`,
      8000,
    )) &&
      /Projects/.test(await E(`document.querySelector('.ag-doc').textContent`)) &&
      /Running workers/.test(await E(`document.querySelector('.ag-doc').textContent`)),
  );
  // Every "nothing to show" line of a document draws the sad slime, the lessons box (memory is not served here) included.
  // North has a lesson in the example; the first coordinator without one shows the note.
  for (const c of ['Harbor', 'Quill', 'Ember']) {
    await E(`location.hash = '#/agents/coordinator/${c}'`);
    await h.until(
      `document.querySelector('[data-page="agents"] .section-title') && document.querySelector('[data-page="agents"] .section-title').textContent === ${JSON.stringify(c)} && !!document.querySelector('.dc-lessons') && !/Reading memory/.test(document.querySelector('.dc-lessons').textContent)`,
      8000,
    );
    if (await E(`!!document.querySelector('.dc-lessons .dc-none')`)) break;
  }
  const lessonsSad = await h.sadSlimes('.dc-lessons');
  h.check(
    'the lessons box of a coordinator draws the sad face, at rest, under the pointer and after a click',
    lessonsSad.ok,
    lessonsSad.detail + ' ' + (await E(`document.querySelector('.dc-lessons').outerHTML.slice(0, 400)`)),
  );
  const bare1 = await E(
    `[...document.querySelectorAll('.ag-doc .dc-none')].filter((n) => !n.querySelector('.empty-slime')).map((n) => n.textContent)`,
  );
  h.check('every "nothing to show" line of the coordinator document has the sad slime', bare1.length === 0, JSON.stringify(bare1));
}

async function orchestratorDocument(ctx) {
  const { h, E } = ctx;
  await E(`location.hash = '#/agents/orchestrator'`);
  const orch = await h.until(
    `document.querySelector('[data-page="agents"] .section-title') && document.querySelector('[data-page="agents"] .section-title').textContent === 'Orchestrator' && /Open vault requests/.test(document.querySelector('.ag-doc').textContent)`,
    8000,
  );
  const orchText = await E(`document.querySelector('.ag-doc').textContent`);
  h.check(
    'the Orchestrator’s document: its vault requests and the orders it gave',
    orch && /V-12/.test(orchText) && /Orders it gave/.test(orchText) && /T-70/.test(orchText),
    orchText.slice(0, 200),
  );
  const bare2 = await E(
    `[...document.querySelectorAll('.ag-doc .dc-none')].filter((n) => !n.querySelector('.empty-slime')).map((n) => n.textContent)`,
  );
  h.check('every "nothing to show" line of the Orchestrator document has the sad slime', bare2.length === 0, JSON.stringify(bare2));
  await E(
    `(localStorage.setItem('agent-monitor.look', '"professional"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
}

async function plainWords(ctx) {
  const { h, E } = ctx;
  await E(`(() => { const real = window.fetch; window.__plainFetch = real; window.fetch = async (u, o) => { const r = await real.call(window, u, o);
    if (!String(u).includes('/api/v3/task/T-41')) return r;
    const d = await r.json();
    d.needs_owner = { reason: 'owner-yes', about: 'delete-unnamed-data: the old invented branch', question: 'May it go?', options: ['Yes', 'No'], since: d.needs_owner && d.needs_owner.since };
    d.review_receipt = { verdict: 'APPROVE', counts: { must_fix: 0, nit: 0, should_fix: 2 } };
    d.md = '# T\\n\\n## Needs you\\n- why you are asked: owner-yes (your yes for: delete-unnamed-data: the old invented branch)\\n- a line the box does not show, so the section stays\\n';
    return new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } }); }; })()`);
  await E(`location.hash = '#/agents/task/T-41'`);
  await h.until(`!!document.querySelector('.dc-receipt') && !!document.querySelector('.dc-quote')`, 8000);
  const plain = await E(
    `({ reason: document.querySelector('.dc-needs-reason').textContent, quote: document.querySelector('.dc-quote').textContent, md: document.querySelector('.dc-md').textContent, receipt: document.querySelector('.dc-receipt').textContent })`,
  );
  h.check(
    'a question’s reason and kind of yes read in plain words, in its box and in the task’s file',
    plain.reason === 'Your yes is needed' &&
      plain.quote === 'Deleting data: the old invented branch' &&
      /asked: Your yes is needed \(your yes for: Deleting data: the old/.test(plain.md) &&
      !/owner-yes|delete-unnamed/.test(plain.md),
    JSON.stringify(plain),
  );
  h.check(
    'a review’s findings read in plain words without the zeros',
    /Findings2 should fix/.test(plain.receipt) && !/_|0 /.test(plain.receipt),
    plain.receipt,
  );
  const words = await E(
    `import('/v3/common.js').then((c) => [c.reasonWords('ambiguous'), c.reasonWords('unspecified'), c.reasonWords('some-new-code'), ...['first-public-push', 'major-version', 'money-legal', 'orca-click'].map((k) => c.yesText(k + ': x', 'owner-yes')), c.yesText('a-new-kind: x', 'owner-yes'), c.yesText('follow-up: x', 'unspecified'), c.findingWords({ must_fix: 0, nit: 0 }), c.findingWords({ nit: 1 }), c.findingWords({ must_fix: 1, nit: 2 })])`,
  );
  h.check(
    'every reason and kind of yes has words; an unknown one is spaced',
    words.join('|') ===
      'Your words can be read two ways|Something was left unspecified|some new code|First public push: x|Major version: x|Money or legal: x|A click in Orca: x|a new kind: x|follow-up: x|Nothing found|1 nit|1 must fix, 2 nits',
    words.join('|'),
  );
  await E(`(() => { window.fetch = window.__plainFetch; location.hash = '#/agents/task/T-99'; })()`);
  await h.until(`!!document.querySelector('.dc-md h2, .dc-md p')`, 8000);
}

async function kindOfYesOnCanvas(ctx) {
  const { h, E, canvasReady } = ctx;
  await E(`location.hash = '#/agents'`);
  await h.until(canvasReady, 8000);
  // The cards take the feed's questions, so it asks the same kind of yes; the
  // stream, which brings the feed past fetch, is held meanwhile.
  await E(`import('/app/store.js').then((s) => (s.holdForTest(true), true))`);
  await E(`(() => { const real = window.fetch; window.__yesFetch = real; window.fetch = async (u, o) => { const r = await real.call(window, u, o);
    const url = String(u);
    if (!/\\/api\\/(v3\\/pipeline|work)(\\?|$)/.test(url)) return r;
    const d = await r.json();
    const asks = url.includes('pipeline') ? d.lanes.find((l) => l.name === 'North').tasks.map((t) => t.needs_owner) : d.needs_owner.filter((q) => q.coordinator === 'North');
    for (const q of asks) if (q) Object.assign(q, { reason: 'owner-yes', question: 'major-version: May the invented number go up?' });
    return new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } }); }; })()`);
  const readBoth = `Promise.all([import('/v3/work-store.js'), import('/v3/data.js')]).then((ms) => Promise.all(ms.map((m) => m.refresh()))).then(() => true)`;
  await E(readBoth);
  const badge = `.ag-box[data-id="c:North"] .ag-need`;
  const said = 'Major version: May the invented number go up?';
  h.check(
    'the "needs you" label says a kind of yes in plain words',
    await h.until(`((document.querySelector('${badge}') || {}).getAttribute?.('aria-label') || '').endsWith('${said}')`, 8000),
    await E(`document.querySelector('${badge}')?.getAttribute('aria-label') || ''`),
  );
  await E(`document.querySelector('.ag-box[data-id="c:North"] .ag-open').click()`);
  h.check(
    'the drawer says a kind of yes in plain words',
    await h.until(`[...document.querySelectorAll('.ag-drawer .ag-dr-question')].some((n) => n.textContent === '${said}')`, 8000),
    await E(`[...document.querySelectorAll('.ag-drawer .ag-dr-question')].map((n) => n.textContent).join(' | ')`),
  );
  await h.key('Escape');
  await E(`window.fetch = window.__yesFetch`);
  await E(`import('/app/store.js').then((s) => (s.holdForTest(false), true))`);
  await E(readBoth);
}

const Q_CODE = 'git fetch origin\ngit checkout feat/question-md-long-branch-name-to-scroll-cleanly\ngit rebase origin/main\ngit status -s';
const Q_MD = [
  'Run these **four commands** (`zsh`) and see [docs](https://example.org/guide):',
  '',
  '```bash',
  Q_CODE,
  '```',
  '',
  '- confirm `clean` tree',
  '- ignore <img src=x onerror="window.__xss=1">',
].join('\n');

const drawerOk = (dr, copied, got) =>
  [dr.xss === 0, dr.imgs === 0, dr.pre, dr.btn, dr.type === 'button', dr.label === 'Copy code', dr.overflow, dr.scrolls, copied].every(
    Boolean,
  ) && got === Q_CODE;

async function checkDrawerMarkdown(ctx) {
  const { h, E } = ctx;
  const badge = `.ag-box[data-id="c:North"] .ag-need`;
  h.check(
    'the canvas badge aria-label strips markdown fences and bold markers',
    await h.until(
      `(() => { const s = (document.querySelector('${badge}') || {}).getAttribute?.('aria-label') || ''; return s.includes('four commands') && !s.includes('\`\`\`') && !s.includes('**'); })()`,
      8000,
    ),
    await E(`document.querySelector('${badge}')?.getAttribute('aria-label') || ''`),
  );
  await E(`document.querySelector('.ag-box[data-id="c:North"] .ag-open').click()`);
  await h.until(`!!document.querySelector('.ag-drawer .ag-dr-question.md .md-copy')`, 8000);
  const dr = await E(`(() => {
    const q = document.querySelector('.ag-drawer .ag-dr-question.md');
    const pre = q.querySelector('pre.md-code');
    const btn = q.querySelector('button.md-copy');
    const drawer = document.querySelector('.ag-drawer');
    return { xss: window.__xss || 0, imgs: q.querySelectorAll('img,script').length, pre: !!pre, btn: !!btn, type: btn.type, label: btn.getAttribute('aria-label'), overflow: drawer.scrollWidth <= drawer.clientWidth + 1, scrolls: pre.scrollWidth >= pre.clientWidth, copiedText: null };
  })()`);
  await E(`document.querySelector('.ag-drawer .ag-dr-question.md .md-copy').click()`);
  const copied = await h.until(`document.querySelector('.ag-drawer .ag-dr-question.md .md-copy').dataset.copied === '1'`, 4000);
  const got = await E(`window.__mdCopied.at(-1)`);
  h.check(
    'the drawer renders safe markdown code blocks with a copy button that copies exact code',
    drawerOk(dr, copied, got),
    JSON.stringify({ dr, copied, got }),
  );
  if (h.opts.out) await h.shot('question-md-drawer-' + (h.opts.theme || 'dark'));
  await h.key('Escape');
}

async function checkTaskMarkdown(ctx) {
  const { h, E } = ctx;
  await E(`location.hash = '#/agents/task/T-41'`);
  await h.until(
    `!!document.querySelector('.dc-needs .dc-question.md .md-copy') && !!document.querySelector('.dc-needs .dc-quote.md')`,
    8000,
  );
  const info = await E(`(() => {
    const q = document.querySelector('.dc-needs .dc-question.md');
    const qt = document.querySelector('.dc-needs .dc-quote.md');
    return { xss: window.__xss || 0, imgs: q.querySelectorAll('img,script').length, strong: q.querySelectorAll('strong').length, items: q.querySelectorAll('li').length, quoteStrong: qt.querySelectorAll('strong').length, quoteCode: qt.querySelectorAll('code').length };
  })()`);
  await E(`document.querySelector('.dc-needs .dc-question.md .md-copy').click()`);
  const copied = await h.until(`document.querySelector('.dc-needs .dc-question.md .md-copy').dataset.copied === '1'`, 4000);
  const got = await E(`window.__mdCopied.at(-1)`);
  h.check(
    'the task Needs you panel renders safe markdown, quote markdown, and copies exact code',
    info.xss === 0 &&
      info.imgs === 0 &&
      info.strong === 1 &&
      info.items === 2 &&
      info.quoteStrong === 1 &&
      info.quoteCode === 1 &&
      copied &&
      got === Q_CODE,
    JSON.stringify({ info, copied, got }),
  );
  if (h.opts.out) await h.shot('question-md-task-' + (h.opts.theme || 'dark'));
}

async function questionMarkdown(ctx) {
  const { h, E, canvasReady } = ctx;
  await E(`location.hash = '#/agents'`);
  await h.until(canvasReady, 8000);
  await E(`import('/app/store.js').then((s) => (s.holdForTest(true), true))`);
  await E(`(() => {
    const real = window.fetch;
    window.__mdFetch = real;
    window.__mdCopied = [];
    window.__mdClip = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => window.__mdCopied.push(t) } });
    const qText = ${JSON.stringify(Q_MD)};
    const quote = 'Context from **previous run** (\`check-1\`)';
    window.fetch = async (u, o) => {
      const r = await real.call(window, u, o);
      const url = String(u);
      if (!/\\/api\\/(v3\\/pipeline|v3\\/task\\/T-41|work)(\\?|$)/.test(url)) return r;
      const d = await r.json();
      if (url.includes('/api/v3/task/T-41')) {
        if (d.needs_owner) Object.assign(d.needs_owner, { question: qText, quote });
      } else if (url.includes('pipeline')) {
        for (const t of d.lanes.find((l) => l.name === 'North').tasks) {
          if (t.needs_owner) Object.assign(t.needs_owner, { question: qText, quote });
        }
      } else {
        for (const q of d.needs_owner) {
          if (q.coordinator === 'North') Object.assign(q, { question: qText, quote });
        }
      }
      return new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
  })()`);
  const readBoth = `Promise.all([import('/v3/work-store.js'), import('/v3/data.js')]).then((ms) => Promise.all(ms.map((m) => m.refresh()))).then(() => true)`;
  await E(readBoth);
  try {
    await checkDrawerMarkdown(ctx);
    await checkTaskMarkdown(ctx);
  } finally {
    await E(`(() => {
      window.fetch = window.__mdFetch;
      if (window.__mdClip) Object.defineProperty(navigator, 'clipboard', window.__mdClip);
      else delete navigator.clipboard;
    })()`);
    await E(`import('/app/store.js').then((s) => (s.holdForTest(false), true))`);
    await E(`location.hash = '#/agents'`);
    await h.until(canvasReady, 8000);
    await E(readBoth);
  }
}

async function taskShowsQuestion(ctx) {
  const { h, E } = ctx;
  await E(`location.hash = '#/agents/task/T-41'`);
  h.check(
    'a task that needs the owner shows its question',
    await h.until(
      `!!document.querySelector('.dc-needs .dc-question') && document.querySelectorAll('.dc-needs input[type=radio]').length >= 2`,
      8000,
    ),
  );
  const rec = await E(`!!document.querySelector('.dc-option[data-rec="1"]')`);
  h.check('the options show the recommendation', rec);
  const sendDisabled = await E(`document.querySelector('.dc-send').disabled`);
  h.check('the Answer button waits for an option', sendDisabled === true);
}

async function documentDoubleClick(ctx) {
  const { h, E, askedAgain } = ctx;
  // Double-click on an option row answers at once. The answer request is stubbed
  // here (slow, then ok) so the real answer stays for the Answer button below.
  const sentState = `(() => { const n = document.querySelector('.dc-needs'); const r = n.querySelector('.dc-result'); return JSON.stringify({ sent: n.dataset.sent || '', radios: [...n.querySelectorAll('input[type=radio]')].map((i) => i.disabled), words: n.querySelector('.dc-words').disabled, send: n.querySelector('.dc-send').disabled, tone: r.dataset.tone || '', text: r.textContent ? 'has text' : '' }); })()`;
  const rowAt = (i) =>
    E(
      `(() => { const l = document.querySelectorAll('.dc-needs .dc-option')[${i}]; l.scrollIntoView({ block: 'center' }); const r = l.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
  const typeWords = (t) =>
    E(
      `(() => { const w = document.querySelector('.dc-words'); w.value = ${JSON.stringify(t)}; w.dispatchEvent(new Event('input', { bubbles: true })); })()`,
    );
  await E(
    `(() => { window.__ans = []; const real = window.fetch; window.fetch = (u, o) => { if (String(u).includes('/api/work/answer') && o && o.method === 'POST') { window.__ans.push(JSON.parse(o.body)); return new Promise((res) => setTimeout(() => res(new Response(JSON.stringify({ ok: true, message: 'Answered.' }), { status: 200, headers: { 'Content-Type': 'application/json' } })), 900)); } return real.call(window, u, o); }; window.__realFetch = real; })()`,
  );
  await typeWords('Double-click words.');
  const row1 = await rowAt(1);
  await h.click(row1[0], row1[1]);
  await sleep(500);
  h.check(
    'a single click on an option row only selects it',
    await E(
      `window.__ans.length === 0 && document.querySelectorAll('.dc-needs input[type=radio]')[1].checked && !document.querySelector('.dc-send').disabled`,
    ),
    await E(`JSON.stringify(window.__ans)`),
  );
  const row2 = await rowAt(0);
  await h.dblclick(row2[0], row2[1]);
  await sleep(200);
  h.check(
    'a double-click on an option row sends at once, with that option and the typed words',
    await E(
      `window.__ans.length === 1 && window.__ans[0].task === 'T-41' && window.__ans[0].option === 'Provider A' && window.__ans[0].words === 'Double-click words.' && document.querySelector('.dc-send').disabled`,
    ),
    await E(`JSON.stringify(window.__ans)`),
  );
  await h.dblclick(row2[0], row2[1]);
  await sleep(300);
  await h.dblclick(row2[0], row2[1]);
  await sleep(1500);
  h.check(
    'a second double-click while sending, or after it, sends nothing more',
    await E(`window.__ans.length === 1`),
    await E(`JSON.stringify(window.__ans)`),
  );
  const afterDbl = await E(sentState);
  await askedAgain();
  Object.assign(ctx, { sentState, typeWords, afterDbl });
}

async function documentWordsAlone(ctx) {
  const { h, E, askedAgain, sentState, typeWords, afterDbl } = ctx;
  // Words alone: no option chosen, the Answer button follows the words box and sends once
  // with no option. The stub is still on, so the question stays for the real answer below.
  await E(`location.hash = '#/agents/task/T-99'`);
  await h.until(`!!document.querySelector('.dc-md h2, .dc-md p')`, 8000);
  await E(`location.hash = '#/agents/task/T-41'`);
  await h.until(`!!document.querySelector('.dc-needs .dc-question') && !document.querySelector('.dc-needs[data-sent]')`, 8000);
  const noOpt = `!document.querySelector('.dc-needs input:checked')`;
  h.check(
    'the document Answer button is off with no option and no words',
    await E(`${noOpt} && document.querySelector('.dc-send').disabled`),
  );
  await typeWords('   ');
  h.check('blanks in the words box do not turn the document Answer button on', await E(`document.querySelector('.dc-send').disabled`));
  await typeWords('My own answer, no option.');
  h.check(
    'words alone turn the document Answer button on with no option chosen',
    await E(`${noOpt} && !document.querySelector('.dc-send').disabled`),
  );
  await typeWords('');
  h.check('emptying the words box turns it off again', await E(`document.querySelector('.dc-send').disabled`));
  await typeWords('My own answer, no option.');
  await E(`document.querySelector('.dc-send').click()`);
  await sleep(200);
  await E(`document.querySelector('.dc-send').click()`);
  await h.until(`document.querySelector('.dc-result[data-tone="ok"]')`, 8000);
  const wordsDoc = await E(sentState);
  h.check(
    'words alone are sent once, with the task and the words and no option',
    await E(
      `window.__ans.length === 2 && window.__ans[1].task === 'T-41' && window.__ans[1].words === 'My own answer, no option.' && !('option' in window.__ans[1])`,
    ),
    await E(`JSON.stringify(window.__ans)`),
  );
  h.check(
    'the document card shows the words-only answer as sent, like an option answer',
    afterDbl === wordsDoc && JSON.parse(wordsDoc).sent === '1' && JSON.parse(wordsDoc).words === true,
    afterDbl + ' vs ' + wordsDoc,
  );
  await E(`(() => { window.fetch = window.__realFetch; })()`);
  await askedAgain();
  await E(`location.hash = '#/agents/task/T-99'`);
  await h.until(`!!document.querySelector('.dc-md h2, .dc-md p')`, 8000);
  await E(`location.hash = '#/agents/task/T-41'`);
  h.check(
    'the question is back after leaving the page',
    await h.until(`!!document.querySelector('.dc-needs .dc-question') && !document.querySelector('.dc-needs[data-sent]')`, 8000),
  );
}

async function documentWithoutWords(ctx) {
  const { h, E, feedWords } = ctx;
  // The feed says the command takes no words: no words box on the document card either.
  await feedWords(false);
  await E(`location.hash = '#/agents/task/T-99'`);
  await h.until(`!!document.querySelector('.dc-md h2, .dc-md p')`, 8000);
  await E(`location.hash = '#/agents/task/T-41'`);
  await h.until(`!!document.querySelector('.dc-needs .dc-question') && !document.querySelector('.dc-needs[data-sent]')`, 8000);
  h.check(
    'with answer_words false the document card has no words box',
    await h.until(`!document.querySelector('.dc-needs .dc-words') && !!document.querySelector('.dc-send')`, 8000),
  );
  h.check(
    'with answer_words false the document Answer button is off until an option is chosen',
    await E(
      `document.querySelector('.dc-send').disabled && (document.querySelectorAll('.dc-needs input[type=radio]')[0].click(), !document.querySelector('.dc-send').disabled)`,
    ),
  );
  await feedWords(true);
  await E(`location.hash = '#/agents/task/T-99'`);
  await h.until(`!!document.querySelector('.dc-md h2, .dc-md p')`, 8000);
  await E(`location.hash = '#/agents/task/T-41'`);
  h.check(
    'with answer_words true again the document card has its words box back',
    await h.until(`!!document.querySelector('.dc-needs .dc-words') && !document.querySelector('.dc-needs[data-sent]')`, 8000),
  );
}

async function answerSent(ctx) {
  const { h, E, posts, canvasReady, sentState, afterDbl } = ctx;
  await E(`document.querySelectorAll('.dc-needs input[type=radio]')[0].click()`);
  await E(
    `(() => { const w = document.querySelector('.dc-words'); w.value = 'Checked the fees myself.'; w.dispatchEvent(new Event('input', { bubbles: true })); })()`,
  );
  // Read in the frame that says it was sent: the page reads the task again at once, and the question goes.
  await E(
    `(() => { window.__sent = ''; const look = () => { if (document.querySelector('.dc-result[data-tone="ok"]')) window.__sent = ${sentState}; else requestAnimationFrame(look); }; look(); document.querySelector('.dc-send').click(); })()`,
  );
  h.check(
    'the Answer box sends the answer',
    await h.until(`!!window.__sent`, 8000),
    await E(`document.querySelector('.dc-result')?.textContent || ''`),
  );
  h.check(
    'the answer was posted with the task, the option and the words',
    posts.length === 1 && posts[0].task === 'T-41' && posts[0].option && posts[0].words === 'Checked the fees myself.',
    JSON.stringify(posts),
  );
  const afterBtn = await E(`window.__sent`);
  h.check(
    'after a double-click the box shows the same sent state as after the Answer button',
    afterDbl === afterBtn && JSON.parse(afterBtn).sent === '1' && JSON.parse(afterBtn).tone === 'ok',
    afterDbl + ' vs ' + afterBtn,
  );
  await sleep(1500);
  await E(`location.hash = '#/agents'`);
  await h.until(canvasReady, 8000);
  await sleep(2500);
  h.check(
    'the answered task no longer needs the owner on the canvas',
    await E(
      `!!document.querySelector('.ag-box[data-id="c:North"] .ag-need') ? document.querySelector('.ag-box[data-id="c:North"] .ag-need').textContent.indexOf('2') < 0 : true`,
    ),
  );
}

async function safeRenderer(ctx) {
  const { h, E } = ctx;
  await E(`location.hash = '#/agents/task/T-99'`);
  await h.until(`!!document.querySelector('.dc-md h2, .dc-md p')`, 8000);
  const safe = await E(
    `(() => { const md = document.querySelector('.dc-md'); return { bad: md.querySelectorAll('script, iframe, img, object, embed, style, form, svg, link, [onerror], [onclick], [style]').length, links: [...md.querySelectorAll('a')].map((a) => a.getAttribute('href')).filter((x) => !(x.startsWith('#/') || x.startsWith('https://'))), executed: !!window.__xss }; })()`,
  );
  h.check(
    'the Markdown renderer allows no raw HTML and links only to app routes or https',
    safe.bad === 0 && safe.links.length === 0 && !safe.executed,
    JSON.stringify(safe),
  );
}

async function oldAddresses(ctx) {
  const { h, E } = ctx;
  for (const [from, to] of [
    ['#/pipeline/task/T-41', '#/agents/task/T-41'],
    ['#/pipeline', '#/agents'],
    ['#/now', '#/agents'],
    ['#/foryou', '#/agents'],
    ['#/tasks', '#/agents'],
    ['#/workers', '#/agents'],
    ['#/reviews', '#/agents'],
    ['#/vault', '#/agents'],
    ['#/bots', '#/agents'],
  ]) {
    await E(`location.hash = ${JSON.stringify(from)}`);
    h.check(from + ' leads to ' + to, await h.until(`location.hash === ${JSON.stringify(to)}`, 5000), await E(`location.hash`));
  }
}

async function slimesSkinCount(ctx) {
  const { h, E, canvasReady } = ctx;
  // The slime view is a skin of the same canvas (details in slimes.mjs).
  await E(`location.hash = '#/agents'`);
  await h.until(canvasReady, 8000);
  await E(
    `(localStorage.setItem('agent-monitor.look', '"slimes"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  h.check(
    'the Slimes toggle draws the same canvas as slimes',
    await h.until(
      `document.querySelector('.ag-cv').dataset.skin === 'slimes' && !document.querySelector('.ag-canvas').hidden && document.querySelectorAll('.ag-box .mascot').length > 10`,
      12000,
    ),
  );
  const slimeShown = await E(shownRunningJs);
  const slimeData = await E(`document.querySelectorAll('.ag-box[data-state="running"]').length`);
  const slimeCount = await E(`document.querySelector('.ag-count').textContent`);
  h.check(
    'in the Slimes look the header number is also the count of cards that show Running',
    slimeShown > 0 && slimeShown === slimeData && slimeCount === slimeShown + ' running',
    JSON.stringify([slimeCount, slimeShown, slimeData]),
  );
  if (h.opts.out) {
    await sleep(1500);
    await h.shot('agents-slimes-' + (h.opts.theme || 'dark'));
  }
}

async function slimesBoxClick(ctx) {
  const { h, E } = ctx;
  // in the Slimes skin a click on a box (off its slime) opens the document directly, no drawer
  // (fitted first: a view zoomed by hand keeps its zoom, and the card may stand below the window)
  await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
  await sleep(1800);
  const [stx, sty] = await E(
    `(() => { const r = document.querySelector('.ag-box[data-id="w:J-91"] .sl-text').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await h.click(stx, sty);
  h.check(
    'in the Slimes skin a box click opens the document directly (no drawer)',
    (await h.until(`location.hash === '#/agents/job/J-91' && !!document.querySelector('.ag-doc .dc-md')`, 12000)) &&
      (await E(`document.querySelector('.ag-drawer').hidden`)),
    await E(`location.hash`),
  );
  await h.key('Escape');
  await h.until(`location.hash === '#/agents' && !document.querySelector('.ag-canvas').hidden`, 8000);
  await E(
    `(localStorage.setItem('agent-monitor.look', '"professional"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  h.check(
    'Professional brings the boxes back',
    await h.until(`document.querySelector('.ag-cv').dataset.skin === 'professional' && !document.querySelector('.ag-canvas').hidden`, 8000),
  );
}

async function tipGoesWithCard(ctx) {
  const { h, E } = ctx;
  await E("import('/app/look.js').then((m) => m.setLook('professional'))");
  await sleep(800);
  await checkTip(h);
}

async function serverAway(ctx) {
  const { h, bin, srv } = ctx;
  let live = srv;
  await checkAway(h, {
    stop: () => h.stopChild(live.child),
    start: async () => {
      live = await h.serve(bin, ['-example', 'studio', '-no-containers'], srv.port);
    },
    hang: (on) => live.child.kill(on ? 'SIGSTOP' : 'SIGCONT'),
  });
}

async function hygiene(ctx) {
  const { h, requests, srv } = ctx;
  const foreign = requests.filter((u) => !u.startsWith(srv.base) && !u.startsWith('data:') && !u.startsWith('blob:'));
  h.check('no request to any host but the app', foreign.length === 0, JSON.stringify(foreign.slice(0, 5)));
  h.check('no console error', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
}

// The browser on the Professional look, with what the page asks for noted.
async function openTheBrowser(h, msgHook) {
  await h.browser({
    ready: false,
    onMessage: msgHook,
    ignoreLog: (t) => t.includes('ERR_CONNECTION_REFUSED') || t.includes('/api/v3/memory/graph'),
  });
  await h.page('Network.enable');
  // The page opens on the Agents canvas (the slime view is the toggle).
  await h.page('Page.addScriptToEvaluateOnNewDocument', { source: LISTENED });
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.removeItem('agent-monitor.agents.mode'); localStorage.setItem('agent-monitor.look', '"professional"'); localStorage.setItem('agent-monitor.slimes.system', 'false'); } catch (e) {}`,
  });
  await h.viewport(1512, 982);
}

// Where the diagram lies and how large, and a bare place of it that a smaller window has too.
const VIEW = `(() => { const m = new DOMMatrix(document.querySelector('.ag-world').style.transform); return { x: m.e, y: m.f, k: m.a }; })()`;
const BARE_PLACE = `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect();
  for (let y = r.top + 40; y < 600; y += 20) for (let x = r.left + 12; x < 700; x += 20) { const n = document.elementFromPoint(x, y); if (n.closest('.ag-cv') && !n.closest('.ag-box, .ag-llabel, .ag-hit, .ag-controls')) return [x, y]; }
  return null; })()`;

/**
 * A step out before a change of the window is made up for, a card open beside its
 * panel: the step is the owner's own, and nothing moves the diagram after it.
 */
async function aStepOutBeforeAWaitingChange({ h, E }) {
  const fit = async () => {
    await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
    await sleep(700);
  };
  await h.viewport(1440, 900);
  await fit();
  const fitted = await E(VIEW);
  await E(`[...document.querySelectorAll('.ag-open')].at(-1).click()`);
  await sleep(900);
  const [x, y] = await E(BARE_PLACE);
  await h.move(x, y, 2);
  await h.mouse('mousePressed', x, y);
  await h.viewport(1100, 720);
  const changed = await h.until(`document.querySelector('.ag-cv').clientWidth < 1100`, 3000);
  await sleep(100);
  const held = await E(VIEW);
  const [mx, my] = await E(`(() => { const n = document.querySelector('.ag-cv'); return [n.clientWidth / 2, n.clientHeight / 2]; })()`);
  // The key is sent by the page as the release reaches it: inside the wait, whatever the load.
  await E(`(() => { window.__stepped = false; addEventListener('pointerup', () => {
    document.querySelector('.ag-cv').dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true, cancelable: true }));
    window.__stepped = true;
  }, { once: true }); })()`);
  await h.mouse('mouseReleased', x, y);
  await h.until(`window.__stepped`, 5000);
  await sleep(1500);
  const last = await E(VIEW);
  const want = { k: held.k / 1.3, x: mx - (mx - held.x) / 1.3, y: my - (my - held.y) / 1.3 };
  const same = (a, b) => Math.abs(a.k - b.k) < 1e-3 && Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1;
  const open = await E(`!document.querySelector('.ag-drawer').hidden`);
  h.check(
    'beside a panel, a step out while a change of the window waits: nothing moves the diagram after it',
    changed && open && !same(fitted, held) && same(last, want),
    JSON.stringify({ changed, open, fitted, held, want, last }),
  );
  await h.key('Escape');
  await h.viewport(1512, 982);
  await fit();
}

// The rightmost card of the diagram as it is drawn: its button to open it, and its right edge.
const RIGHTMOST = `(() => { const at = document.querySelector('.ag-cv').getBoundingClientRect().left;
  return [...document.querySelectorAll('.ag-open')].map((b, i) => ({ i, right: b.closest('.ag-box').getBoundingClientRect().right - at }))
    .sort((a, b) => b.right - a.right)[0]; })()`;
// Where that card ends and where the panel begins, both from the diagram's left.
const CARD_AND_PANEL = (
  i,
) => `(() => { const at = document.querySelector('.ag-cv').getBoundingClientRect().left, p = document.querySelector('.ag-drawer');
  return { card: document.querySelectorAll('.ag-open')[${i}].closest('.ag-box').getBoundingClientRect().right - at, panel: p.hidden ? null : p.getBoundingClientRect().left - at }; })()`;

/** What a Fit pressed while a change waits leaves: read at `after`, beside the panel, and at `left`, without it. */
function fitKept(h, way, { changed, at, after, rest, own, beside, closed, left }) {
  // In the fitted view the card is under the panel: else there is nothing to glide for.
  h.check(
    `beside a panel, Fit while a change of the window waits, ${way}: the view stays fitted`,
    changed && at.panel !== null && at.card > at.panel && rest.fitted && after.t === rest.t,
    JSON.stringify({ changed, ...at, after: after.t, fitted: rest.t }),
  );
  // (A view of the owner's own that is the fitted one would make the way back that view.)
  h.check(
    `...and it still stands on that view after the panel closes, ${way}`,
    !own.fitted && own.t !== beside.t && closed && left.fitted && left.t === after.t,
    JSON.stringify({ own: own.t, ownFitted: own.fitted, beside: beside.t, closed, left: left.t, after: after.t }),
  );
}

/**
 * Fit pressed while a change of the window waits, a card open beside its panel
 * that the fitted view of the new window does not leave free: the view stays
 * fitted after the wait, and after the panel closes. The key is pressed while
 * the diagram is held, the button right after it is let go.
 */
async function fitWhileAChangeWaits({ h, E }) {
  const press = `document.querySelector('.ag-btn[aria-label^="Fit"]').click()`;
  const fit = async () => {
    await E(press);
    await sleep(700);
  };
  const key = (/** @type {string} */ k) =>
    `document.querySelector('.ag-cv').dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true }))`;
  for (const way of ['while the diagram is held', 'right after it is let go']) {
    const held = way.startsWith('while');
    await h.viewport(1100, 720);
    await fit();
    const { i } = await E(RIGHTMOST);
    await h.viewport(1920, 1080);
    await fit();
    // A view of the owner's own, which the card moves for its panel: a way back that Fit is to drop.
    await E(key('+'));
    await sleep(700);
    const own = await E(FIT_STATE);
    await E(`document.querySelectorAll('.ag-open')[${i}].click()`);
    await sleep(900);
    const beside = await E(FIT_STATE);
    const [x, y] = await E(BARE_PLACE);
    await h.move(x, y, 2);
    await h.mouse('mousePressed', x, y);
    const wide = await E(`document.querySelector('.ag-cv').clientWidth`);
    await h.viewport(1100, 720);
    const changed = await h.until(`document.querySelector('.ag-cv').clientWidth < ${wide}`, 3000);
    await sleep(100);
    if (held) await E(key('f'));
    else await E(`addEventListener('pointerup', () => { ${press}; }, { once: true }); true`);
    await h.mouse('mouseReleased', x, y);
    await sleep(1800);
    const after = await E(FIT_STATE);
    // Where the card stands in that view beside the panel. No second Fit before the panel closes: it would
    // itself drop the way back that the waiting one was to drop.
    const at = await E(CARD_AND_PANEL(i));
    await h.key('Escape');
    const closed = await h.until(`document.querySelector('.ag-drawer').hidden`, 3000);
    await sleep(700);
    const left = await E(FIT_STATE);
    // What the fitted view of this window is: else there is nothing to compare with.
    await fit();
    const rest = await E(FIT_STATE);
    fitKept(h, way, { changed, at, after, rest, own, beside, closed, left });
  }
  await h.viewport(1512, 982);
  await fit();
}

/** The canvas: its boxes and connections, pan and zoom, hover, and what a box tells. */
async function theCanvas(ctx) {
  await landing(ctx);
  await boxesForAgents(ctx);
  await workerBoxFacts(ctx);
  await connections(ctx);
  await whereTheBoxesStand(ctx);
  await needsBadges(ctx);
  await slimHeader(ctx);
  await stableLayout(ctx);
  await panZoomFit(ctx);
  await gridTipsAndFullscreen(ctx);
  await checkResize(ctx);
  await aStepOutBeforeAWaitingChange(ctx);
  await fitWhileAChangeWaits(ctx);
  await hoverHighlights(ctx);
  await hoverCards(ctx);
  await badgeQuestion(ctx);
  await badgeCoversNothing(ctx);
}

/** The drawers of the top box, a coordinator and a worker, with their answers. */
async function theDrawers(ctx) {
  await coordinatorDrawer(ctx);
  await drawerAnswerStub(ctx);
  await drawerDoubleClick(ctx);
  await drawerWordsAlone(ctx);
  await drawerWithoutWords(ctx);
  await topBoxDrawer(ctx);
  await topBoxQuestions(ctx);
  await dragPans(ctx);
  await canvasPictures(ctx);
  await workerDrawerOpens(ctx);
  await workerDrawerFacts(ctx);
  await escapeHidesTooltip(ctx);
  await escapeAndClose(ctx);
  await drawerLinksToDocument(ctx);
}

/** The full-screen documents, their answers and the addresses that lead to them. */
async function theDocuments(ctx) {
  await theJobDocument(ctx);
  await rawToggle(ctx);
  await escReturns(ctx);
  await backButton(ctx);
  await failedJobFetch(ctx);
  await lookSwitchClosesDrawer(ctx);
  await coordinatorDocument(ctx);
  await orchestratorDocument(ctx);
  await plainWords(ctx);
  await kindOfYesOnCanvas(ctx);
  await questionMarkdown(ctx);
  await taskShowsQuestion(ctx);
  await documentDoubleClick(ctx);
  await documentWordsAlone(ctx);
  await documentWithoutWords(ctx);
  await answerSent(ctx);
  await safeRenderer(ctx);
  await oldAddresses(ctx);
}

// What counts is said as it counts: on the demo's data, on a server of its own.
async function countedWords(h, bin) {
  const cfg = h.writeConfig('counts', { version: 1, source: { kind: 'demo' }, bots: [{ id: 'keeper', name: 'Keeper' }] });
  await checkCounts(h, (await h.serve(bin, ['-config', cfg, '-no-containers'])).base);
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  // --words runs only what the labels that count say.
  if (process.argv.includes('--words')) {
    await openTheBrowser(h, () => {});
    return countedWords(h, bin);
  }
  const requests = [];
  const posts = [];
  const msgHook = (msg) => {
    if (msg.method === 'Network.requestWillBeSent') {
      const r = msg.params.request;
      requests.push(r.url);
      if (r.method === 'POST' && r.url.includes('/api/work/answer')) posts.push(JSON.parse(r.postData || '{}'));
    }
  };
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const pipeline = await (await fetch(srv.base + 'api/v3/pipeline')).json();
  const work = await (await fetch(srv.base + 'api/work')).json();
  const ctx = { h, E, bin, requests, posts, srv, pipeline, work };

  // What the page must draw, from the data itself.
  await whoIsRunning(ctx);
  await whoIsLinked(ctx);

  await openTheBrowser(h, msgHook);
  await canvasReaders(ctx);
  await theCanvas(ctx);
  await theDrawers(ctx);
  await theDocuments(ctx);
  await slimesSkinCount(ctx);
  await slimesBoxClick(ctx);
  await tipGoesWithCard(ctx);
  await serverAway(ctx);
  await hygiene(ctx);
  await countedWords(h, bin);
});
