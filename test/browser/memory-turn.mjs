#!/usr/bin/env node
// Measures what turning the Memory map costs: invented notes (served by a
// stand-in asys written into the check's temporary folder), 6 seconds of a
// real mouse drag, a hover over the marks, and the time each drawn frame took.
// Twice: 1000 notes at 1440x900, and the narrow map, 160 notes at 1100x720.
//
//   node test/browser/memory-turn.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It prints the frames drawn, the draw time per frame (mean, median, 95th
// percentile, worst) and the main thread's busy time (with --out DIR also into
// DIR/numbers.txt). It fails on more than one draw for a change, a rebuild while
// turning or hovering, anything drawn while nothing changes, and on times past
// the limits of a quiet machine, which grow with the machine's own frame time
// (measured first) when that is longer than one frame of 60 a second, and never
// past CEILING_MS: what takes longer is lag on any machine.

import { writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';

const VIEWS = [
    { notes: 1000, width: 1440, height: 900 },
    { notes: 160, width: 1100, height: 720 },
  ],
  SECONDS = 6;
const QUIET = { turnP95: 16, handlerP95: 8, hoverP95: 16 }; // ms
const CEILING_MS = 50; // the worst frame of a turn; no limit is ever above this

// Invented notes: every kind, confidence and status, nine owners, forty days.
function invented(count) {
  let s = 11;
  const rnd = (n) => (s = (s * 16807) % 2147483647) % n;
  const kinds = ['decision', 'lesson', 'result', 'artefact', 'state'];
  const owners = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', 'Gum', 'Hazel', 'Ivy'];
  const nodes = [];
  for (let i = 0; i < count; i++) {
    const owner = owners[rnd(owners.length)],
      ns = i % 4 === 0 ? 'common/policy' : i % 4 === 1 ? 'topics/topic-' + rnd(5) : 'agents/' + owner.toLowerCase();
    const day = new Date(Date.UTC(2026, 10, 1) + rnd(40) * 86400000).toISOString().slice(0, 10);
    nodes.push({
      id: '20261101-invented-' + String(i).padStart(4, '0'),
      title: 'Invented note ' + i,
      kind: kinds[rnd(5)],
      namespace: ns,
      scope: ns,
      owner,
      date: day,
      confidence: ['measured', 'estimated', 'unsourced'][rnd(3)],
      status: rnd(10) === 0 ? 'superseded' : rnd(12) === 0 ? 'expired' : 'active',
      excerpt: 'Invented.',
      task: null,
      topic: null,
    });
  }
  const edges = [];
  for (let i = 0; i + 1 < count; i += 40) edges.push({ from: nodes[i].id, to: nodes[i + 1].id, type: 'supersedes' });
  const names = [...new Set(nodes.map((n) => n.namespace))];
  return {
    schema: 1,
    generated_at: '2026-12-10T10:00:00Z',
    namespaces: names.map((name) => ({ name, count: nodes.filter((n) => n.namespace === name).length })),
    nodes,
    edges,
  };
}

async function openTheMap(ctx) {
  const { h, bin, notes, width, height } = ctx;
  const E = (x) => h.evaluate(x);
  ctx.on = `${notes} notes at ${width}x${height}: `;
  const check = (name, ok, detail) => h.check(ctx.on + name, ok, detail);
  const dir = h.tempDir('memory-turn-' + notes);
  const data = path.join(dir, 'graph.json'),
    asys = path.join(dir, 'asys'),
    bots = path.join(dir, 'bots');
  writeFileSync(data, JSON.stringify(invented(notes)));
  writeFileSync(asys, `#!/bin/sh\ncase "$2" in graph) cat '${data}';; esac\n`);
  chmodSync(asys, 0o755);
  mkdirSync(bots, { recursive: true });
  const cfg = h.writeConfig('turn-' + notes, {
    version: 1,
    source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir: bots },
    bots: [{ id: 'a', name: 'A' }],
    work: { asys: { bin: asys } },
  });
  const srv = await h.serve(bin, ['-config', cfg, '-no-containers']);
  await h.viewport(width, height);
  await h.page('Page.navigate', { url: srv.base + '#/memory' });
  const M = `document.querySelector('.mem-c3')._mem3`;
  check(
    `the map holds ${notes} invented notes`,
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.mem-c3') && ${M}.probe().notes === ${notes}`,
      30000,
    ),
  );
  Object.assign(ctx, { E, check, M });
}

async function idleBeforeTheTurn(ctx) {
  const { E, check, M } = ctx;
  await sleep(1500);
  const rest0 = await E(`${M}.probe().frames`);
  await sleep(1000);
  check('an idle map draws nothing before the turn', (await E(`${M}.probe().frames`)) === rest0);
}

// the machine's own frame time: the 95th percentile of 60 animation frames of an idle page
async function theMachinesFrameTime(ctx) {
  const { E } = ctx;
  const own = await E(
    `new Promise((done) => { const gaps = []; let last = 0; const step = (now) => { if (last) gaps.push(now - last); last = now; if (gaps.length < 60) requestAnimationFrame(step); else done(gaps.sort((a, b) => a - b)[56]); }; requestAnimationFrame(step); })`,
  );
  const slow = Math.max(1, own / 17);
  const LIMIT = Object.fromEntries(Object.entries(QUIET).map(([k, v]) => [k, Math.min(CEILING_MS, Math.round(v * slow))]));
  console.log(ctx.on + `own frame time p95 ${own.toFixed(2)} ms: limits ${JSON.stringify(LIMIT)}`);
  Object.assign(ctx, { LIMIT });
}

async function turnTheMap(ctx) {
  const { h, E, M } = ctx;
  await h.page('Performance.enable');
  const metrics = async () => Object.fromEntries((await h.page('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  await E(
    `(() => { const m = ${M}; const t = (window.__turn = { ms: [], last: m.probe().frames, on: true }); const step = () => { const p = m.probe(); if (p.frames !== t.last) { t.ms.push(p.lastMs); t.last = p.frames; } if (t.on) requestAnimationFrame(step); }; requestAnimationFrame(step); })()`,
  );
  const [x, y] = await h.center('.mem-c3-canvas');
  await h.mouse('mousePressed', x, y);
  const counts = () => E(`(({ frames, rafCalls, builds }) => ({ frames, rafCalls, builds }))(${M}.probe())`);
  const c0 = await counts(),
    m0 = await metrics(),
    t0 = Date.now();
  ctx.moves = 0;
  for (let i = 0; Date.now() - t0 < SECONDS * 1000; i++) {
    await h.mouse('mouseMoved', x + 160 * Math.sin(i / 40), y + 50 * Math.sin(i / 67), { buttons: 1 });
    ctx.moves++;
    await sleep(12);
  }
  const m1 = await metrics(),
    took = (Date.now() - t0) / 1000;
  await h.mouse('mouseReleased', x, y);
  const c1 = await counts(); // before the names left half faded come to rest
  await sleep(500);
  const ms = (await E(`(window.__turn.on = false, window.__turn.ms)`)).sort((a, b) => a - b);
  const at = (q) => ms[Math.min(ms.length - 1, Math.floor(q * ms.length))].toFixed(2);
  ctx.line = `turn ${took.toFixed(1)} s: ${ms.length} frames; draw ms mean ${(ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(2)}, median ${at(0.5)}, p95 ${at(0.95)}, worst ${ms[ms.length - 1].toFixed(2)}; main thread busy ${(m1.TaskDuration - m0.TaskDuration).toFixed(2)} s, script ${(m1.ScriptDuration - m0.ScriptDuration).toFixed(2)} s`;
  console.log(ctx.on + ctx.line);
  Object.assign(ctx, { counts, c0, c1, ms, at });
}

async function whatTheTurnCost(ctx) {
  const { check, LIMIT, c0, c1, ms, at } = ctx;
  const drawn = c1.frames - c0.frames;
  check(
    'the turn draws at most once for each move, one animation frame each, and builds nothing',
    drawn >= 1 && drawn <= ctx.moves && Math.abs(c1.rafCalls - c0.rafCalls - drawn) <= 1 && c1.builds === c0.builds,
    JSON.stringify({ moves: ctx.moves, c0, c1 }),
  );
  check(
    `a turn's frame draws within ${LIMIT.turnP95} ms at the 95th percentile and ${CEILING_MS} ms at worst`,
    ms.length > 0 && Number(at(0.95)) <= LIMIT.turnP95 && ms[ms.length - 1] <= CEILING_MS,
    ctx.line,
  );
}

async function idleAfterTheTurn(ctx) {
  const { E, check, M } = ctx;
  const rest1 = await E(`${M}.probe().frames`);
  await sleep(1000);
  check('an idle map draws nothing after the turn', (await E(`${M}.probe().frames`)) === rest1);
}

// a hover over the 1000 notes: the pointer goes from mark to mark; the time is the page's own, from the move
// reaching the window to the handlers being done, and the frame that hover then draws
async function hoverOverTheNotes(ctx) {
  const { h, notes, E, M, counts } = ctx;
  await E(
    `(() => { const t = (window.__hover = { handle: [], frame: [], at: 0, last: ${M}.probe().frames, on: true }); addEventListener('pointermove', () => { t.at = performance.now(); }, true); addEventListener('pointermove', () => { t.handle.push(performance.now() - t.at); }, false); const step = () => { const p = ${M}.probe(); if (p.frames !== t.last) { t.frame.push(p.lastMs); t.last = p.frames; } if (t.on) requestAnimationFrame(step); }; requestAnimationFrame(step); })()`,
  );
  const spots = await E(
    `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return ${M}.marks().filter((m) => m.x > 5 && m.y > 5 && m.x < r.width - 5 && m.y < r.height - 5).map((m) => [r.left + m.x, r.top + m.y]); })()`,
  );
  const step = Math.max(1, Math.floor(spots.length / 150));
  const h0 = await counts();
  ctx.hovered = 0;
  for (let i = 0; i < spots.length; i += step) {
    await h.mouse('mouseMoved', spots[i][0], spots[i][1]);
    ctx.hovered++;
    await sleep(40);
  }
  const hv = await E(`(window.__hover.on = false, window.__hover)`);
  const sum = (a) => {
    const s = a.slice().sort((x, y) => x - y);
    return `longest ${s[s.length - 1].toFixed(2)}, p95 ${s[Math.min(s.length - 1, Math.floor(0.95 * s.length))].toFixed(2)}`;
  };
  const at95 = (a) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(0.95 * a.length))];
  const whole = hv.handle.length && hv.frame.length;
  ctx.hline = whole
    ? `hover over ${notes} notes: ${hv.handle.length} moves, handler ms ${sum(hv.handle)}; ${hv.frame.length} frames, draw ms ${sum(hv.frame)}`
    : 'no hover measured';
  console.log(ctx.on + ctx.hline);
  Object.assign(ctx, { spots, h0, hv, at95, whole });
}

async function whatTheHoverCost(ctx) {
  const { check, LIMIT, counts, h0, hv, at95, whole } = ctx;
  const h1 = await counts();
  check(
    'a hover draws at most once for each move and builds nothing',
    h1.frames - h0.frames >= 1 && h1.frames - h0.frames <= ctx.hovered && h1.builds === h0.builds,
    JSON.stringify({ hovered: ctx.hovered, h0, h1 }),
  );
  check(
    `a hover is handled within ${LIMIT.handlerP95} ms and drawn within ${LIMIT.hoverP95} ms at the 95th percentile`,
    !!whole && at95(hv.handle) <= LIMIT.handlerP95 && at95(hv.frame) <= LIMIT.hoverP95,
    ctx.hline,
  );
}

// the same mark again: nothing changes, so nothing is drawn
async function stillOnOneMark(ctx) {
  const { h, check, counts, spots } = ctx;
  const [lx, ly] = spots[0];
  await h.mouse('mouseMoved', lx, ly);
  await sleep(300);
  const still = await counts();
  for (let i = 0; i < 5; i++) {
    await h.mouse('mouseMoved', lx, ly);
    await sleep(60);
  }
  await sleep(500);
  check('nothing is drawn while nothing changes: the pointer stays on a mark, then rests', (await counts()).frames === still.frames);
}

// what the first view and a return to the page do besides showing it
async function awayAndBack(ctx) {
  const { h, E, check, counts } = ctx;
  check(
    'what is not on the first view is not built for it: the empty table has no slime yet',
    await E(`!!document.querySelector('.mem-table-empty') && !document.querySelector('.mem-table-empty .empty-slime')`),
  );
  await h.mouse('mouseMoved', 5, 5); // off the map: a mark under the pointer would be a change to draw
  await sleep(300);
  await E(`location.hash = '#/agents'`);
  await sleep(500);
  const gone = await counts();
  await E(`location.hash = '#/memory'`);
  await sleep(500);
  const back = await counts();
  check(
    'a return to the page builds and draws nothing again',
    back.builds === gone.builds && back.frames === gone.frames,
    JSON.stringify({ gone, back }),
  );
}

async function measure(h, bin, { notes, width, height }) {
  const ctx = { h, bin, notes, width, height };
  await openTheMap(ctx);
  await idleBeforeTheTurn(ctx);
  await theMachinesFrameTime(ctx);
  await turnTheMap(ctx);
  await whatTheTurnCost(ctx);
  await idleAfterTheTurn(ctx);
  await hoverOverTheNotes(ctx);
  await whatTheHoverCost(ctx);
  await stillOnOneMark(ctx);
  await awayAndBack(ctx);
  return [ctx.on + ctx.line, ctx.on + ctx.hline];
}

Harness.main(async (h) => {
  const bin = h.build();
  // the invented notes come with no work feed: leaving for the Agents page asks for one
  await h.browser({ ready: false, ignoreLog: (t) => t.includes('/api/v3/pipeline') });
  const lines = [];
  for (const view of VIEWS) lines.push(...(await measure(h, bin, view)));
  if (h.opts.out) {
    mkdirSync(h.opts.out, { recursive: true });
    writeFileSync(path.join(h.opts.out, 'numbers.txt'), lines.join('\n') + '\n');
  }
  h.check('no console error on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
});
