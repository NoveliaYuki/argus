// The server goes away and comes back: the diagram steps back, its run times
// stand at the last reading (cards and hover), and on return all is read again
// within a second. Both looks. The page's clock is put two hours on while the
// server is away, so that a clock that goes on counting shows at once. The bar
// says so and the diagram steps back in one frame, and both come back in one.
// With the stream alone refused the readings come in: the diagram has stepped
// back too, and its clock stands at the newest of them.

import { sleep } from './harness.mjs';

const TIMES = `[...document.querySelectorAll('.ag-box[data-type="worker"]')].map((b) => (b.querySelector('.ag-cv[data-skin="slimes"] .sl-when') || b.querySelector('.ag-time'))?.textContent || '').join()`;
const SAID = `(() => { const b = document.querySelector('.ag-box[data-type="worker"][data-state="running"]'); b.dispatchEvent(new PointerEvent('pointerleave')); b.dispatchEvent(new PointerEvent('pointerenter')); return document.querySelector('.ag-tip').innerText; })()`;
const PANEL = `document.querySelector('.ag-drawer:not([hidden]) [data-key="Running time"] .ag-dr-v')?.textContent || ''`;
// How strong the veil over the diagram is, and how solid what lies under it: a see-through card would show the grid.
const DIM = `(() => {
  const cv = document.querySelector('.ag-cv'), veil = getComputedStyle(cv, '::after');
  return {
    veil: veil.content === 'none' ? 0 : +veil.opacity,
    solid: [...cv.querySelectorAll(':scope > .ag-world, :scope > .m-gl-canvas')].every((n) => getComputedStyle(n).opacity === '1'),
  };
})()`;

// The bar's mode, not its words: after a minute away they say how old the data is.
const GONE = `document.querySelector('.live').dataset.mode === 'down'`;

// How far apart the bar's change and the diagram's step back are, seen frame by frame: window.__turns
// is a list of [what, whether it is so now, the frame's number].
const WATCH = `(() => {
  const now = () => ({ bar: ${GONE}, diagram: document.querySelector('.ag-cv').hasAttribute('data-away') });
  const turns = (window.__turns = []);
  const run = (window.__run = {});
  let was = now(), n = 0;
  const step = () => { if (window.__run !== run) return; const is = now(); n++; for (const k in is) if (is[k] !== was[k]) turns.push([k, is[k], n]); was = is; requestAnimationFrame(step); };
  requestAnimationFrame(step);
  return true;
})()`;
const together = (turns, on) => {
  const at = (k) => turns.filter((t) => t[0] === k && t[1] === on).map((t) => t[2]);
  return at('bar').length === 1 && at('bar').join() === at('diagram').join();
};

// How strong the bar's count of the running agents is drawn.
const COUNT = `+getComputedStyle(document.querySelector('.ag-count')).opacity`;

// Puts the diagram of a look on the page, at rest. Says whether it left the
// panel of a running worker open (Slimes has none).
async function showDiagram(h, look) {
  const E = (x) => h.evaluate(x);
  await E(
    `(localStorage.setItem('agent-monitor.look', '"${look}"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  await h.until(
    `document.querySelector('.ag-cv').dataset.skin === '${look}' && !!document.querySelector('.ag-box[data-type="worker"][data-state="running"]')`,
    15000,
  );
  const panel = look === 'professional';
  if (panel) {
    await E(`document.querySelector('.ag-box[data-type="worker"][data-state="running"] .ag-open').click()`);
    await h.until(`!!(${PANEL})`, 8000);
  }
  await sleep(1200);
  return panel;
}

// The refused requests of the time away are the point of the check.
function dropRefused(h, since) {
  const made = h.problems.splice(since);
  h.problems.push(...made.filter((t) => !/net::ERR_|Failed to fetch|Failed to load resource/.test(t)));
}

async function checkSpinners(h, look) {
  const E = (x) => h.evaluate(x);
  const angle = `window.MascotGL.spun(document.querySelector('.ag-cv'))?.angle`,
    turned = look === 'slimes' && [await E(angle), (await sleep(300), await E(angle))];
  if (turned)
    h.check(
      'slimes: the spinners on the canvas stand still while the server is away',
      turned[0] >= 0 && turned[0] === turned[1],
      JSON.stringify(turned),
    );
}

// The diagram once the server is gone and the clock has run on two hours.
async function checkWhileAway(h, look, { before, panel }) {
  const E = (x) => h.evaluate(x);
  const away = await h.until(GONE, 20000);
  await E(`(() => { const real = Date.now; window.__real = real; Date.now = () => real() + 7200000; return true; })()`);
  await sleep(2200);
  const went = await E(`window.__turns`);
  h.check(look + ': the diagram steps back in the frame the bar turns to it', together(went, true), JSON.stringify(went));
  const held = await E(TIMES),
    dim = await E(DIM),
    said = await E(SAID);
  const count = await E(COUNT);
  h.check(look + ': the count of the running agents is grey while the server is away', count < 0.7, String(count));
  await checkSpinners(h, look);
  await h.shot(`agents-away-${look}-${h.opts.theme || 'dark'}`);
  h.check(
    look + ': while the server is away the diagram steps back a little, and its cards stay solid over the grid',
    away && dim.veil > 0.2 && dim.veil < 0.7 && dim.solid,
    JSON.stringify([away, dim]),
  );
  h.check(
    look + ': run times stand still at the last reading, on the cards and in the hover',
    held === before && !/\b[2-9]h\b/.test(said),
    JSON.stringify({ before, held, said }),
  );
  if (panel) {
    const one = await E(PANEL);
    await sleep(1200);
    const two = await E(PANEL);
    h.check(
      'the run time in the side panel stands with the diagram',
      !!one && one === two && !/\b[2-9]h\b/.test(one),
      JSON.stringify([one, two]),
    );
  }
}

// The server comes again: the diagram and the open panel are read anew.
async function checkReturned(h, look, { start, panel }) {
  const E = (x) => h.evaluate(x);
  await E(
    `Date.now = window.__real, document.querySelector('.ag-box[data-type="worker"]').dispatchEvent(new PointerEvent('pointerleave')), true`,
  );
  await start();
  const back = await h.until(`!(${GONE})`, 40000, 20);
  const at = Date.now();
  const current = await h.until(
    `(async () => { const p = (await import('/v3/data.js')).pipe, w = (await import('/v3/work-store.js')).workStore, c = document.querySelector('.ag-cv'); return !c.hasAttribute('data-away') && !p.error && !w.fetchError && Date.now() - p.at < 1500 && Date.now() - w.at < 1500 && getComputedStyle(c, '::after').content === 'none'; })()`,
    1000,
    20,
  );
  const came = await E(`window.__turns`);
  h.check(look + ': and comes back in the frame the bar does', together(came, false), JSON.stringify(came));
  h.check(look + ': on return all is current within a second', back && current, JSON.stringify({ back, ms: Date.now() - at }));
  h.check(look + ': and the count is back as it was', (await E(COUNT)) === 1);
  if (!panel) return;
  const one = await E(PANEL);
  const counts = await h.until(`(${PANEL}) !== ${JSON.stringify(one)}`, 4000);
  const unread = await h.until(`!document.querySelector('.ag-dr-error')`, 4000);
  h.check('on return the side panel is read again and counts on', !!one && counts && unread, JSON.stringify([one, await E(PANEL), unread]));
  await E(`(document.querySelector('.ag-dr-close').click(), true)`);
}

// One look: the server goes with the diagram open and comes again.
async function checkLookAway(h, look, { stop, start }) {
  const panel = await showDiagram(h, look);
  const before = await h.evaluate(TIMES);
  const problems = h.problems.length;
  await h.evaluate(WATCH);
  await stop();
  await checkWhileAway(h, look, { before, panel });
  await checkReturned(h, look, { start, panel });
  dropRefused(h, problems);
}

/**
 * Checks the Agents page while the server is gone or hangs.
 * @param {import('./harness.mjs').Harness} h
 * @param {object} server
 * @param {() => Promise<unknown>} server.stop it goes
 * @param {() => Promise<unknown>} server.start it comes again on the same port
 * @param {(on: boolean) => void} server.hang it is stopped where it stands, connected
 *   and silent, and let go on
 */
export async function checkAway(h, { stop, start, hang }) {
  const E = (x) => h.evaluate(x);
  // a page of its own: what a check before left in it is gone
  await E(`(location.hash = '#/agents', setTimeout(() => location.reload(), 50), true)`);
  await sleep(1000);
  for (const look of ['professional', 'slimes']) await checkLookAway(h, look, { stop, start });
  await E(
    `(localStorage.setItem('agent-monitor.look', '"professional"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  await checkPageAway(h, { stop, start });
  await checkStreamAway(h, { stop, start });
  await checkQuietStream(h);
  await checkHung(h, { hang });
}

// A server that hangs refuses nothing: its silence alone holds the diagram.
async function checkHung(h, { hang }) {
  const E = (x) => h.evaluate(x);
  const HELD = `document.querySelector('.ag-cv').hasAttribute('data-away')`;
  const problems = h.problems.length;
  let held, errors;
  await hang(true);
  try {
    held = await h.until(HELD, 45000);
    errors = await E(`(async () => (await import('/v3/data.js')).pipe.error + (await import('/v3/work-store.js')).workStore.fetchError)()`);
  } finally {
    await hang(false);
  }
  const back = await h.until(`!(${HELD}) && !(${GONE})`, 30000);
  h.check(
    'a server that hangs, with no reading failed, holds the diagram until it answers again',
    held && errors === '' && back,
    JSON.stringify({ held, errors, back }),
  );
  dropRefused(h, problems);
}

// Lets the check drop every message of the stream while its flag is up: the
// stream stays open and says nothing, and everything else answers.
const HUSH = `(() => { const Real = window.EventSource; window.EventSource = class extends Real { addEventListener(type, fn, o) { super.addEventListener(type, (e) => { if (!window.__hush) fn(e); }, o); } }; })();`;

// A stream gone quiet is declared down while the server still answers: the
// diagram steps back with the word in the bar all the same.
async function checkQuietStream(h) {
  const E = (x) => h.evaluate(x);
  const { identifier } = await h.page('Page.addScriptToEvaluateOnNewDocument', { source: HUSH });
  await E(`(location.hash = '#/agents', setTimeout(() => location.reload(), 50), true)`);
  await sleep(1000);
  await h.until(`!(${GONE}) && !!document.querySelector('.ag-box[data-type="worker"]')`, 20000);
  await sleep(1000);
  await E(WATCH);
  await E(`window.__hush = true`);
  const down = await h.until(GONE, 30000);
  await sleep(1000);
  const turns = await E(`window.__turns`);
  h.check(
    'a quiet stream is declared down and the diagram steps back in the same frame',
    down && together(turns, true),
    JSON.stringify(turns),
  );
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  await E(`(setTimeout(() => location.reload(), 50), true)`);
  await sleep(1000);
  await h.until(`!(${GONE}) && !!document.querySelector('.ag-box[data-type="worker"]')`, 20000);
}

// A document opened from the diagram: the times of what still runs stand too.
async function checkPageAway(h, { stop, start }) {
  const E = (x) => h.evaluate(x);
  const RUNS = `[...document.querySelectorAll('.section-agents3 [data-words="for"]')].map((n) => n.textContent)`;
  const problems = h.problems.length;
  await E(`(location.hash = '#/agents/task/T-70', true)`);
  await h.until(`${RUNS}.length > 0`, 15000);
  await stop();
  await h.until(GONE, 20000);
  await sleep(500);
  await E(`(() => { const real = Date.now; window.__real = real; Date.now = () => real() + 7200000; return true; })()`);
  await sleep(2200);
  const one = await E(RUNS);
  await sleep(1200);
  const two = await E(RUNS);
  h.check(
    'on an opened page the running times stand while the server is away',
    one.length > 0 && one.join() === two.join() && !one.some((t) => /\dh/.test(t)),
    JSON.stringify([one, two]),
  );
  await start();
  const on = await h.until(`(() => { const t = ${RUNS}; return t.length > 0 && t.every((x) => /\\dh/.test(x)); })()`, 40000);
  h.check('on return the running times of an opened page count again', on, JSON.stringify(await E(RUNS)));
  await E(`(Date.now = window.__real, location.hash = '#/agents', true)`);
  await sleep(500);
  const made = h.problems.splice(problems);
  h.problems.push(...made.filter((t) => !/net::ERR_|Failed to fetch|Failed to load resource/.test(t)));
}

const WORKERS = `(() => {
  const of = (s) => [...document.querySelectorAll('.ag-box[data-type="worker"]' + s)];
  return { running: of('[data-state="running"]').map((b) => b.querySelector('.ag-time').textContent), finished: of(':not([data-state="running"])').length, held: document.querySelector('.ag-cv').hasAttribute('data-away') };
})()`;
// The stream is refused and everything else answers.
async function checkStreamAway(h, { stop, start }) {
  const E = (x) => h.evaluate(x);
  const problems = h.problems.length;
  const reload = async () => {
    await E(`(location.hash = '#/agents', setTimeout(() => location.reload(), 50), true)`);
    await sleep(1000);
    return h.until(`${GONE} && !!document.querySelector('.ag-box[data-type="worker"][data-state="finished"]')`, 20000);
  };
  await h.page('Network.setBlockedURLs', { urls: ['*/api/stream*'] });
  const away = await reload();
  await sleep(2000);
  const before = await E(WORKERS),
    lit = await E(DIM);
  h.check(
    'with the stream alone refused the bar says Disconnected and the diagram has stepped back',
    away && before.held && before.running.length > 0 && before.finished > 0 && lit.veil > 0.2,
    JSON.stringify([away, before, lit]),
  );
  await E(`(() => { const real = Date.now; window.__real = real; Date.now = () => real() + 7200000; return true; })()`);
  const on = await h.until(
    `(() => { const w = ${WORKERS}; return w.held && w.finished === 0 && w.running.length > 0 && w.running.every((t) => /\\dh/.test(t)); })()`,
    20000,
  );
  h.check(
    'with the stream alone refused run times go on from the last reading and finished workers age out',
    on,
    JSON.stringify(await E(WORKERS)),
  );
  // then the server goes altogether and answers again, the stream still refused
  await reload();
  const HELD = `document.querySelector('.ag-cv').hasAttribute('data-away')`;
  await stop();
  await sleep(1500);
  const held = await E(`${HELD} && ${GONE}`);
  await start();
  await sleep(1500);
  const still = await E(`${HELD} && ${GONE}`);
  h.check('the diagram stays back for as long as the bar says Disconnected', held && still, JSON.stringify({ held, still }));
  await h.page('Network.setBlockedURLs', { urls: [] });
  await E(`(setTimeout(() => location.reload(), 50), true)`);
  await sleep(1000);
  await h.until(`!(${GONE}) && !!document.querySelector('.ag-box[data-type="worker"]')`, 20000);
  const made = h.problems.splice(problems);
  h.problems.push(...made.filter((t) => !/net::ERR_|Failed to fetch|Failed to load resource/.test(t)));
}
