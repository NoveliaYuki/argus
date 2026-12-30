// The first view of the diagram shows every card whole and clear of the zoom
// buttons, in both looks, where its words can be read then. A team that fits: no
// word under 10 px, 11 in the Slimes look at 1440x900. A team that only nearly
// fits is shown whole with smaller words, never under 9.4 px at 1440x900 and
// 8.5 px at 1100x720 (the app's smallest window). Past that, a team whose workers
// alone run out below keeps the words of the first and they are reached by
// panning, and a team too wide for its coordinators is shown as Fit shows it.
// Fit always shows everything, no card under the zoom buttons.

import { sleep } from './harness.mjs';

export const WORDS =
  '.sl-name, .sl-rn, .sl-when, .sl-task, .ag-name, .pr-status, .pr-tid, .pr-tx, .ag-time, .ag-count-chip, .ag-count-text';

const SEEN = `(() => {
  const host = document.querySelector('.ag-cv').getBoundingClientRect();
  const k = new DOMMatrix(getComputedStyle(document.querySelector('.ag-world')).transform).a;
  let min = 99;
  for (const n of document.querySelectorAll('.ag-box :is(${WORDS})')) {
    if (n.textContent && n.getClientRects().length) min = Math.min(min, parseFloat(getComputedStyle(n).fontSize) * k);
  }
  const rects = (s) => [...document.querySelectorAll(s)].map((b) => b.getBoundingClientRect());
  const coords = rects('.ag-box[data-type="coordinator"]');
  const zoom = document.querySelector('.ag-controls').getBoundingClientRect();
  // What the slime takes of its card, by width and height.
  const share = {};
  for (const b of document.querySelectorAll('.ag-box')) {
    const p = b.querySelector('.sl-pic');
    if (p) share[b.dataset.type] = [p.offsetWidth / b.offsetWidth, p.offsetHeight / b.offsetHeight].map((x) => +x.toFixed(3));
  }
  const all = rects('.ag-box');
  const sides = [Math.min(...all.map((r) => r.left)) - host.left, host.right - Math.max(...all.map((r) => r.right))];
  const whole = (r) => r.left >= host.left - 0.5 && r.right <= host.right + 0.5 && r.top >= host.top - 0.5 && r.bottom <= host.bottom + 0.5 && !(r.left < zoom.right && r.right > zoom.left && r.top < zoom.bottom && r.bottom > zoom.top);
  return {
    leadsIn: [...coords, ...rects('.ag-box[data-type="orchestrator"]')].filter(whole).length,
    sides: sides.map(Math.round),
    k: +k.toFixed(3), min: +min.toFixed(2), coords: coords.length,
    coordsIn: coords.filter((r) => r.left >= host.left - 0.5 && r.right <= host.right + 0.5 && !(r.left < zoom.right && r.top < zoom.bottom && r.bottom > zoom.top)).length,
    out: rects('.ag-box').filter((r) => r.left < host.left - 0.5 || r.right > host.right + 0.5 || r.top < host.top - 0.5 || r.bottom > host.bottom + 0.5).length,
    under: rects('.ag-box').filter((r) => r.left < zoom.right && r.right > zoom.left && r.top < zoom.bottom && r.bottom > zoom.top).length,
    share
  };
})()`;

// Coordinators more, and workers more on one running task, added in the page to what the server answers.
const LARGER = (/** @type {number} */ coords, /** @type {number} */ workers) => `(() => {
  const real = window.fetch.bind(window);
  window.fetch = async (u, o) => {
    const r = await real(u, o);
    if (!String(u.url || u).includes('api/v3/pipeline') || !r.ok) return r;
    const d = await r.json();
    const some = d.lanes.filter((l) => l.kind !== 'orchestrator');
    ['Lumen', 'Orchard', 'Juniper', 'Lantern', 'Meadow'].slice(0, ${coords}).forEach((name, i) => {
      const l = JSON.parse(JSON.stringify(some[(i + 1) % some.length]));
      l.name = name;
      for (const t of l.tasks || []) { t.task += '-' + i; for (const s of t.steps || []) if (s.job) s.job += '-' + i; }
      d.lanes.push(l);
    });
    const runs = (s) => s.job && s.started && !s.ended;
    const { steps } = some.flatMap((l) => l.tasks || []).find((t) => (t.steps || []).some(runs));
    const step = steps.find(runs);
    for (let i = 0; i < ${workers}; i++) steps.push({ ...step, job: 'J-' + (9000 + i) });
    return new Response(JSON.stringify(d), { status: 200, headers: r.headers });
  };
})();`;

/** @typedef {{ look: string, w: number, hh: number, coords: number, more?: number, least: number, team: 'fits' | 'nearly' | 'larger' | 'wide', middle?: boolean }} Case */
/** @type {Case[]} */
const CASES = [
  // the room above the zoom buttons is used: the team is not pushed to one side
  { look: 'slimes', w: 1100, hh: 720, coords: 4, least: 8.5, team: 'nearly', middle: true },
  { look: 'slimes', w: 1100, hh: 720, coords: 7, least: 0, team: 'wide' },
  { look: 'slimes', w: 1440, hh: 900, coords: 4, least: 11, team: 'fits' },
  { look: 'slimes', w: 1440, hh: 900, coords: 5, more: 3, least: 9.4, team: 'nearly' },
  { look: 'slimes', w: 1440, hh: 900, coords: 4, more: 4, least: 11, team: 'larger' },
  { look: 'slimes', w: 1440, hh: 900, coords: 6, least: 9.4, team: 'nearly' },
  { look: 'slimes', w: 1512, hh: 882, coords: 9, least: 0, team: 'wide' },
  { look: 'professional', w: 1100, hh: 720, coords: 4, least: 10, team: 'fits' },
  { look: 'professional', w: 1100, hh: 720, coords: 5, more: 2, least: 8.5, team: 'nearly' },
  { look: 'professional', w: 1100, hh: 720, coords: 6, least: 8.5, team: 'nearly' },
  { look: 'professional', w: 1100, hh: 720, coords: 7, least: 0, team: 'wide' },
  { look: 'professional', w: 1100, hh: 720, coords: 4, more: 20, least: 10, team: 'larger' },
  { look: 'professional', w: 1440, hh: 900, coords: 4, more: 4, least: 9.4, team: 'nearly' },
  { look: 'professional', w: 1440, hh: 900, coords: 7, more: 30, least: 10, team: 'larger' },
  { look: 'professional', w: 1440, hh: 900, coords: 9, least: 0, team: 'wide' },
];
// The words of a team that fits: a nearly fitting one has smaller ones, else its case shows nothing.
const usual = (/** @type {Case} */ c) => (c.look === 'slimes' && c.w >= 1440 ? 11 : 10);

// The slime's share of its card before the cards were made to read: it may only grow.
const SHARE = { orchestrator: [0.3, 0.738], coordinator: [0.291, 0.6], worker: [0.225, 0.54] };

/**
 * The slimes keep their share of the card.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} name
 * @param {any} s
 */
function judgeShare(h, name, s) {
  const grown = Object.entries(SHARE).every(([t, [x, y]]) => s.share[t] && s.share[t][0] >= x && s.share[t][1] >= y);
  h.check(`${name}: the slimes take as much of their card as before, or more`, grown, JSON.stringify(s.share));
}

/**
 * Fit shows everything, and a wide team starts as Fit shows it.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} name
 * @param {Case} c
 * @param {any} s
 * @param {any} all
 */
function judgeFit(h, name, c, s, all) {
  h.check(`${name}: the fit button shows everything, clear of the zoom buttons`, !all.out && !all.under, JSON.stringify(all));
  if (c.team === 'wide') h.check(`${name}: the view starts as the fit button shows it`, s.k === all.k, JSON.stringify([s.k, all.k]));
}

/**
 * What one case must hold: `s` is its first view, `all` what Fit shows.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} name
 * @param {Case} c
 * @param {any} s
 * @param {any} all
 */
function judge(h, name, c, s, all) {
  const said = JSON.stringify(s);
  const small = c.team === 'nearly' ? s.min < usual(c) : true;
  h.check(`${name}: no card's text under ${c.least} px in the first view`, s.min >= c.least && small && s.coords === c.coords, said);
  if (c.team === 'larger')
    h.check(
      `${name}: only workers run out, to be reached by panning, and the Orchestrator and every coordinator are whole`,
      s.out + s.under > 0 && s.leadsIn === c.coords + 1,
      said,
    );
  else h.check(`${name}: every card whole, none under the zoom buttons`, !s.out && !s.under && s.coordsIn === c.coords, said);
  if (c.look === 'slimes') judgeShare(h, name, s);
  if (c.middle) h.check(`${name}: the team stands in the middle`, Math.abs(s.sides[0] - s.sides[1]) <= 2, JSON.stringify(s.sides));
  judgeFit(h, name, c, s, all);
}

const VIEW = `(() => { const m = new DOMMatrix(document.querySelector('.ag-world').style.transform); return { k: +m.a.toFixed(4), x: Math.round(m.e), y: Math.round(m.f) }; })()`;
const same = (a, b) => Math.abs(a.k - b.k) < 0.002 && Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1;
// A window the demo team fits, and one too narrow for its coordinators.
const ROOMY = /** @type {const} */ ([1100, 720]);
const NARROW = /** @type {const} */ ([700, 600]);

/**
 * The window of an untouched view shrinks until a coordinator would be cut, and grows again.
 * @param {import('./harness.mjs').Harness} h the diagram as it opens in a roomy window
 * @param {string} look
 */
async function shrunk(h, look) {
  const to = async (/** @type {readonly [number, number]} */ size) => {
    await h.viewport(...size);
    await sleep(900);
    return h.evaluate(VIEW);
  };
  const before = await h.evaluate(VIEW);
  const narrow = await to(NARROW),
    seen = await h.evaluate(SEEN);
  const back = await to(ROOMY),
    again = await to(NARROW);
  await h.evaluate(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
  await sleep(900);
  const fit = await h.evaluate(VIEW);
  const said = JSON.stringify({ before, narrow, back, again, fit, leadsIn: seen.leadsIn });
  h.check(
    `${look}: a window too narrow for the coordinators turns an untouched view into the Fit view, each of them whole`,
    same(narrow, fit) && same(again, fit) && !same(narrow, before) && seen.leadsIn === seen.coords + 1,
    said,
  );
  h.check(`${look}: and the view it had comes back with the window`, same(back, before), said);
}

/**
 * A view that was moved keeps its zoom in a narrow window, and over a new start there.
 * @param {import('./harness.mjs').Harness} h the diagram as it opens in a roomy window
 * @param {any} srv
 * @param {string} look
 */
async function movedAndKept(h, srv, look) {
  await h.evaluate(`(() => { const c = document.querySelector('.ag-cv'), r = c.getBoundingClientRect(), at = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    c.dispatchEvent(new WheelEvent('wheel', { ...at, ctrlKey: true, deltaY: -20 })); c.dispatchEvent(new WheelEvent('wheel', { ...at, altKey: true, deltaX: 60, deltaY: 40 })); })()`);
  await sleep(900);
  const moved = await h.evaluate(VIEW);
  await h.viewport(...NARROW);
  await sleep(900);
  const narrow = await h.evaluate(VIEW);
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.page('Page.navigate', { url: srv.base });
  await h.until(
    `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.ag-cv[data-skin="${look}"] .ag-box')`,
    25000,
  );
  await sleep(900);
  const kept = await h.evaluate(VIEW);
  h.check(
    `${look}: a moved view keeps its zoom in a window too narrow for the coordinators, and after a new start`,
    Math.abs(narrow.k - moved.k) < 0.002 && same(kept, narrow),
    JSON.stringify({ moved, narrow, kept }),
  );
}

/**
 * Checks the first view of the diagram at several window and team sizes: the
 * size of the words, the cards whole or reached by panning, how much of its
 * card a slime takes, and that Fit shows everything.
 * @param {import('./harness.mjs').Harness} h
 * @param {any} srv the check's server of invented data
 */
export async function checkFirstView(h, srv) {
  const E = (x) => h.evaluate(x);
  const open = async (/** @type {Case} */ { look, w, hh, coords, more = 0 }) => {
    await h.viewport(w, hh);
    // A page that opens in that look with no view of its own.
    const set = await h.page('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { localStorage.removeItem('agent-monitor.agents.view3'); localStorage.setItem('agent-monitor.look', '"${look}"'); } catch (e) {}
        ${LARGER(coords - 4, more)}`,
    });
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url: srv.base });
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && document.querySelector('.ag-cv[data-skin="${look}"]') && document.querySelectorAll('.ag-box[data-type="coordinator"]').length === ${coords}`,
      25000,
    );
    await sleep(800);
    await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: set.identifier });
    const at = await E(SEEN);
    await h.shot(`first-${look}-${coords}-${more}-${w}x${hh}`);
    return at;
  };
  const fit = async () => {
    await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
    await sleep(700);
    return E(SEEN);
  };
  for (const c of CASES) {
    const name = `${c.look} at ${c.w}x${c.hh}, ${c.coords} coordinators${c.more ? ` and ${c.more} workers more` : ''}`;
    const s = await open(c);
    judge(h, name, c, s, await fit());
  }
  for (const look of ['slimes', 'professional']) {
    const demo = /** @type {Case} */ ({ look, w: ROOMY[0], hh: ROOMY[1], coords: 4, least: 0, team: 'fits' });
    await open(demo);
    await shrunk(h, look);
    await open(demo);
    await movedAndKept(h, srv, look);
  }
  await h.viewport(1512, 982);
  await fit(); // no moved view is left stored for what comes after
}
