// A view nobody moved stands still while workers start and end: it changes only
// where a coordinator or a whole card would be cut, the team could be a quarter
// larger, or a team that was not whole fits whole again. None of these walks
// goes to and fro. Columns too high for names of 5 px run out below, the
// coordinators whole. Walked through on a diagram of its own with invented
// teams, at two window sizes and in both looks.

import { sleep } from './harness.mjs';
import { checkReturnView } from './return-view-check.mjs';

const SIZES = [
  [1440, 900],
  [1100, 720],
];
const LOOKS = ['slimes', 'professional'];
const STEPS = 60;

// In the page: a diagram of its own as large as the page's, and invented teams for it.
export const BENCH = `(async () => {
  const { createCanvas } = await import('/v3/canvas.js');
  const room = document.querySelector('.ag-cv').getBoundingClientRect();
  const names = ['North', 'South', 'East', 'West', 'Lumen', 'Orchard', 'Juniper', 'Lantern', 'Meadow'];
  const box = (o) => ({ model: '', note: '', task: '', taskId: '', needs: [], projects: [], workers: 0, openTasks: 0, stack: {}, avatars: [], progress: null, started: '', ended: '', agent: '', causeClass: '', vaultOpen: 0, orderCount: 0, state: 'running', href: 'coordinator/x', ...o });
  const team = (cols, first) => {
    const boxes = [box({ id: 'orchestrator', type: 'orchestrator', name: 'Orchestrator', role: 'Orchestrator', task: 'T-1 Plan the week', taskId: 'T-1' })];
    const links = [];
    cols.forEach((jobs, i) => {
      if (jobs == null) return;
      const id = 'c:' + names[i];
      const name = (!i && first) || names[i];
      boxes.push(box({ id, type: 'coordinator', name, role: name, task: 'T-' + (10 + i) + ' Repair the gate', taskId: 'T-' + (10 + i) }));
      links.push({ id: 'orchestrator>' + id, from: 'orchestrator', to: id, type: 'order', label: 'T-1', missions: ['T-1'], title: 'Order T-1', lines: [] });
      for (let j = 0; j < jobs; j++) {
        const w = 'w:J-' + (100 * (i + 1) + j);
        boxes.push(box({ id: w, type: 'worker', name: w.slice(2), role: 'builder', parent: id, task: 'T-' + (10 + i) + ' Repair the gate', taskId: 'T-' + (10 + i) }));
        links.push({ id: id + '>' + w, from: id, to: w, type: 'worker', faded: false, label: '' });
      }
    });
    return { boxes, links };
  };
  const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  let cv = null;
  const open = async (look, cols) => {
    cv?.root.remove();
    localStorage.removeItem('agent-monitor.agents.view3');
    cv = createCanvas({ host: document.body });
    cv.root.style.cssText = 'position:fixed;left:0;top:0;z-index:90;width:' + room.width + 'px;height:' + room.height + 'px';
    cv.setSkin(look);
    await frames();
    cv.setData(team(cols));
    await frames();
    cv.fit(false);
  };
  // What is seen: the zoom, the coordinators and the Orchestrator that are cut, and whether every card is whole.
  const seen = () => {
    const o = cv.root.getBoundingClientRect(), z = cv.root.querySelector('.ag-controls').getBoundingClientRect();
    const whole = (b) => { const r = b.getBoundingClientRect(); return r.left >= o.left - 0.5 && r.right <= o.right + 0.5 && r.top >= o.top - 0.5 && r.bottom <= o.bottom + 0.5 && !(r.left < z.right && r.right > z.left && r.top < z.bottom && r.bottom > z.top); };
    const boxes = [...cv.root.querySelectorAll('.ag-box')];
    return { ...cv.getView(), cut: boxes.filter((b) => b.dataset.type !== 'worker' && !whole(b)).length, all: boxes.every(whole) };
  };
  // A press that drags nothing, on an empty corner of the diagram.
  const press = () => {
    const r = cv.root.getBoundingClientRect(), o = { bubbles: true, button: 0, isPrimary: true, pointerId: 7, pointerType: 'mouse', clientX: r.right - 4, clientY: r.bottom - 4 };
    cv.root.dispatchEvent(new PointerEvent('pointerdown', o));
    cv.root.dispatchEvent(new PointerEvent('pointerup', o));
  };
  // Longer than a glide takes, and a frame past it.
  const still = async () => { await new Promise((r) => setTimeout(r, 600)); await frames(); };
  // How often the styles are asked for the size of a name while that runs.
  const nameReads = async (run) => {
    const style = window.getComputedStyle;
    let n = 0;
    window.getComputedStyle = (e, p) => (e.matches('.sl-name, .ag-name') && n++, style.call(window, e, p));
    try {
      await run();
    } finally {
      window.getComputedStyle = style;
    }
    return n;
  };
  // The smallest name on the screen at the current zoom.
  const name = () => {
    const least = Math.min(...[...cv.root.querySelectorAll('.ag-box :is(.sl-name, .ag-name)')].filter((n) => n.getClientRects().length).map((n) => parseFloat(getComputedStyle(n).fontSize)));
    return least * cv.getView().k;
  };
  window.__bench = {
    open, seen, name, press, still, nameReads, frames,
    set: (cols, first) => cv.setData(team(cols, first)),
    skin: (look) => cv.setSkin(look),
    fit: () => cv.fit(false),
    fitAll: () => cv.fit(false, true),
    // A panel over the right of the diagram, about that card.
    panel: (id) => {
      const node = document.createElement('div');
      node.style.cssText = 'position:fixed;top:0;bottom:0;z-index:91;width:420px;left:' + (room.width - 420) + 'px';
      document.body.append(node);
      cv.openBeside(id, node);
      return () => { cv.closeBeside(false); node.remove(); };
    },
    // As wide as that; the diagram hears of it before the next frame.
    wideAs: (px) => ((cv.root.style.width = px + 'px'), frames()),
    wide: () => ({ diagram: cv.layout().width * cv.getView().k, room: room.width }),
    close: () => { cv.root.remove(); cv = null; },
  };
  return true;
})()`;

// One worker starts or ends at each step: more start than end in the first half,
// the other way round in the second. The same walk in every run of the check.
function walk(/** @type {number} */ n) {
  let seed = 7 + n;
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const cols = [5, 3, 7, 4, 6, 2, 5, 3, 4].slice(0, n);
  const steps = [cols.slice()];
  while (steps.length <= STEPS) {
    const i = Math.floor(next() * n);
    const up = next() < (steps.length <= STEPS / 2 ? 0.85 : 0.2);
    const was = cols[i];
    cols[i] = Math.min(14, Math.max(0, was + (up ? 1 : -1)));
    if (cols[i] !== was) steps.push(cols.slice());
  }
  return steps;
}

/** @typedef {{ x: number, y: number, k: number, cut: number, all: boolean }} Seen */

const same = (/** @type {Seen} */ a, /** @type {Seen} */ b) =>
  Math.abs(a.k - b.k) < 0.0005 && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;

// The changes of zoom in a walk, those turned back within three steps, the steps
// that moved the view and kept its zoom, and those with a lead cut.
function judge(/** @type {Seen[]} */ seen) {
  const changes = [],
    moved = [];
  seen.slice(1).forEach((s, i) => {
    if (Math.abs(s.k - seen[i].k) > 0.0005) changes.push({ step: i + 1, way: Math.sign(s.k - seen[i].k) });
    else if (!same(s, seen[i])) moved.push(i + 1);
  });
  const back = changes.filter((c, i) => i > 0 && c.way !== changes[i - 1].way && c.step - changes[i - 1].step <= 3);
  return { changes: changes.length, back: back.map((c) => c.step), moved, cut: seen.filter((s) => s.cut).length };
}

// The changes of zoom in the walk, by window and look, for 6 and 9 coordinators.
const CHANGES = {
  '1440x900': { slimes: [2, 0], professional: [2, 0] },
  '1100x720': { slimes: [1, 0], professional: [1, 0] },
};
// The walks that move once at the same zoom: the diagram grew so high that a card
// would be cut, and the plain resting view still shows every one.
const MOVES = ['slimes at 1100x720, 6'];

async function walkOne(/** @type {import('./harness.mjs').Harness} */ h, look, n, size) {
  const steps = walk(n);
  const seen = await h.evaluate(`(async () => {
    const b = window.__bench, steps = ${JSON.stringify(steps)};
    await b.open('${look}', steps[0]);
    return steps.map((cols, i) => (i && b.set(cols), b.seen()));
  })()`);
  const got = judge(seen);
  const name = `${look} at ${size}, ${n} coordinators, ${STEPS} changes of workers`;
  console.log(
    `      ${name}: ${got.changes} changes of zoom, ${got.back.length} turned back, ${got.moved.length} moves at the same zoom, ${got.cut} steps with a lead cut`,
  );
  const changes = CHANGES[size][look][n === 6 ? 0 : 1];
  h.check(`${name}: ${changes} changes of zoom`, got.changes === changes, JSON.stringify(got));
  const moves = MOVES.includes(`${look} at ${size}, ${n}`) ? 1 : 0;
  h.check(`${name}: ${moves} moves of the view at the same zoom`, got.moved.length === moves, JSON.stringify(got));
  h.check(`${name}: no coordinator is ever cut`, !got.cut, JSON.stringify(got));
  h.check(`${name}: the zoom does not go to and fro within three steps`, !got.back.length, JSON.stringify(got));
}

// Columns too high for names of 5 px: the leads whole, the width filled. Lower ones: the whole team.
async function highColumns(/** @type {import('./harness.mjs').Harness} */ h, look, n, deep) {
  const s = await h.evaluate(`(async () => {
    const b = window.__bench;
    await b.open('${look}', Array(${n}).fill(${deep}));
    const high = { ...b.seen(), ...b.wide() };
    b.fitAll();
    const fit = { ...b.seen(), name: b.name() };
    await b.open('${look}', Array(${n}).fill(14));
    b.set(Array(${n}).fill(${deep}));
    const grown = b.seen();
    await b.open('${look}', [5, 5, 5, 5, 5, 5]);
    return { high, fit, grown, low: { ...b.seen(), name: b.name() } };
  })()`);
  const { high, fit, grown, low } = s;
  h.check(
    `${look}: a whole team that grows so high goes to that view at once`,
    !grown.cut && Math.abs(grown.k - high.k) < 0.001,
    JSON.stringify(s),
  );
  h.check(
    `${look}: where every card would have names under 5 px, the coordinators are whole, the zoom follows the width and workers run out below`,
    fit.name < 5 && !high.cut && !high.all && high.k > fit.k && Math.abs(high.room - high.diagram - 56) < 8,
    JSON.stringify(s),
  );
  h.check(`${look}: where the names keep 5 px the whole team is shown`, low.all && low.name >= 5, JSON.stringify(low));
}

const motion = (/** @type {import('./harness.mjs').Harness} */ h, /** @type {'reduce' | 'no-preference'} */ value) =>
  h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });

// Runs in the page with the bench as `b`.
const bench = (/** @type {import('./harness.mjs').Harness} */ h, /** @type {string} */ body) =>
  h.evaluate(`(async () => { const b = window.__bench; ${body} })()`);

// Workers that ran out below and are few enough again after one reading of the team.
async function fitsAgain(/** @type {import('./harness.mjs').Harness} */ h, look, few) {
  const [from, after] = await bench(
    h,
    `await b.open('${look}', Array(6).fill(24));
     const from = b.seen();
     b.set(Array(6).fill(${few}));
     return [from, b.seen()];`,
  );
  h.check(
    `${look}: workers that ran out, ${few} in a column after one reading: every card is in sight`,
    !from.all && after.all,
    JSON.stringify({ from, after }),
  );
}

// A coordinator that goes or comes, where the width and where the height holds the zoom.
async function coordinators(/** @type {import('./harness.mjs').Harness} */ h) {
  const gone = await bench(
    h,
    `await b.open('slimes', [2, 2, 2, 2, 2, 2]);
     const six = b.seen();
     b.set([2, 2, 2, 2, 2, null]);
     return [six, b.seen()];`,
  );
  h.check('a coordinator that goes: the team is fitted anew, larger', gone[1].k > gone[0].k && !gone[1].cut, JSON.stringify(gone));
  const high = await bench(
    h,
    `await b.open('slimes', [4, 4, null]);
     const first = b.seen();
     await b.open('slimes', [4, 4, 1]);
     const from = b.seen();
     b.set([4, 4, null]);
     return { first, from, after: b.seen(), wide: b.wide() };`,
  );
  h.check(
    'where the height holds the zoom, a coordinator that goes leaves the rest in the middle, as a first view of them',
    high.wide.diagram < high.wide.room - 100 && !same(high.from, high.first) && same(high.after, high.first) && !high.after.cut,
    JSON.stringify(high),
  );
  const came = await bench(
    h,
    `await b.open('slimes', [3, 3, null]);
     const two = b.seen();
     b.set([3, 3, 3]);
     return [two, b.seen()];`,
  );
  h.check(
    'a coordinator that comes: it is whole, and so is a team that was',
    came[0].all && came[1].all && !came[1].cut,
    JSON.stringify(came),
  );
}

// A panel that is closed after the team changed.
async function closedPanel(/** @type {import('./harness.mjs').Harness} */ h) {
  const got = await bench(
    h,
    `await b.open('slimes', [3, 3, 3]);
     const stood = b.seen();
     let close = b.panel('c:East');
     const beside = b.seen();
     b.set([3, 3, 2]);
     close();
     const again = b.seen();
     await b.open('slimes', [3, 3, 3]);
     b.set([3, 3, 9]);
     const without = b.seen();
     await b.open('slimes', [3, 3, 3]);
     close = b.panel('c:East');
     b.set([3, 3, 9]);
     close();
     return { stood, beside, again, without, grown: b.seen() };`,
  );
  h.check(
    'a panel closed after a change the view allows: it stands where it stood',
    !same(got.beside, got.stood) && same(got.again, got.stood),
    JSON.stringify(got),
  );
  h.check(
    'a panel closed after a team grew past that view: where the diagram goes without a panel, no lead cut',
    same(got.grown, got.without) && !same(got.grown, got.stood) && !got.grown.cut,
    JSON.stringify(got),
  );
}

// What may meet a glide: a frame, a press, a fit, another look. With motion.
async function glides(/** @type {import('./harness.mjs').Harness} */ h) {
  // Where the change leads, set at once under reduced motion.
  const to = await bench(h, `await b.open('slimes', [3, 3, 3]); b.set([3, 3, 9]); return b.seen();`);
  await motion(h, 'no-preference');
  const glide = `await b.open('slimes', [3, 3, 3]); const from = b.seen(); b.set([3, 3, 9]); const at = b.seen();`;
  const way = await bench(h, `${glide} await b.still(); return { from, at, end: b.seen() };`);
  h.check(
    'a change of the team glides to its view',
    !same(to, way.from) && same(way.at, way.from) && same(way.end, to),
    JSON.stringify({ to, ...way }),
  );
  const pressed = await bench(h, `${glide} b.press(); await b.still(); return { from, end: b.seen() };`);
  h.check(
    'a press that drags nothing, on a glide by itself: it goes on to its view',
    same(pressed.end, to),
    JSON.stringify({ to, ...pressed }),
  );
  const rests = await bench(
    h,
    `await b.open('slimes', [3, 3, 3]); const from = b.seen(); b.press(); await b.still(); return { from, end: b.seen() };`,
  );
  h.check('and on a view that stands it moves nothing', same(rests.from, rests.end), JSON.stringify(rests));
  const fitted = await bench(h, `${glide} b.fitAll(); const set = b.seen(); await b.still(); return { set, end: b.seen() };`);
  h.check(
    'a fit set at once ends a glide that runs',
    !same(fitted.set, to) && same(fitted.set, fitted.end),
    JSON.stringify({ to, ...fitted }),
  );
  const look = await bench(h, `${glide} b.skin('professional'); const set = b.seen(); await b.still(); return { set, end: b.seen() };`);
  h.check('and so does another look', same(look.set, look.end) && !look.end.cut, JSON.stringify(look));
  await motion(h, 'reduce');
}

// Without semantic zoom, canvas-fit never needs getComputedStyle on names.
async function fewReads(/** @type {import('./harness.mjs').Harness} */ h) {
  const got = await bench(
    h,
    `const high = Array(6).fill(24);
     const first = await b.nameReads(() => b.open('slimes', high));
     const again = await b.nameReads(async () => b.set(high));
     const resized = await b.nameReads(async () => { for (let w = 1; w <= 5; w++) await b.wideAs(1300 - 3 * w); });
     const renamed = await b.nameReads(async () => b.set(high, 'Northwesterly'));
     return { first, again, resized, renamed };`,
  );
  h.check(
    'canvas-fit never forces style reads on card names',
    !got.first && !got.again && !got.resized && !got.renamed,
    JSON.stringify(got),
  );
}

/**
 * Walks teams through changes of their workers.
 * @param {import('./harness.mjs').Harness} h
 * @param {any} srv the check's server of invented data
 */
export async function checkStillView(h, srv) {
  for (const [w, hh] of SIZES) {
    await h.viewport(w, hh);
    // The page in the Slimes look: the engine of the slimes comes with it.
    const set = await h.page('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { localStorage.setItem('agent-monitor.look', '"slimes"'); } catch (e) {}`,
    });
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url: srv.base });
    await h.until(`!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.ag-box .mascot')`, 25000);
    await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: set.identifier });
    await sleep(500);
    await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await h.evaluate(BENCH);
    for (const look of LOOKS) for (const n of [6, 9]) await walkOne(h, look, n, `${w}x${hh}`);
    if (w === 1440) {
      // As many workers as it takes to make the names of a whole team too small.
      await highColumns(h, 'slimes', 6, 24);
      await highColumns(h, 'professional', 9, 45);
      // Professional cards are low: ten of them fit where the view stands, twelve only smaller.
      await fitsAgain(h, 'slimes', 10);
      await fitsAgain(h, 'professional', 10);
      await fitsAgain(h, 'professional', 12);
      await coordinators(h);
      await closedPanel(h);
      await glides(h);
      await fewReads(h);
    }
    await h.evaluate('window.__bench.close()');
    await h.page('Emulation.setEmulatedMedia', { features: [] });
  }
  await h.viewport(1440, 900);
  await checkReturnView(h, srv.base);
  await h.viewport(1512, 982);
}
