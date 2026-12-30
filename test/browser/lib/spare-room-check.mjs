// The room to spare of a changed team is taken only where the team itself allows
// that view: after one worker more, one coordinator less and back again, no view
// lets workers run out where the plain resting view of that team shows every
// card, and the same team read again leaves the view as it is. In both looks, at
// three window sizes, with a mouse, on the bench of still-view-check.mjs.

import { sleep } from './harness.mjs';
import { BENCH } from './still-view-check.mjs';

// The team of each case: so many coordinators with so many workers each, at the
// edge of what that window shows whole.
/** @type {{ size: [number, number], look: string, coords: number, workers: number }[]} */
const CASES = [
  { size: [700, 380], look: 'slimes', coords: 3, workers: 1 },
  { size: [700, 380], look: 'slimes', coords: 3, workers: 2 },
  { size: [700, 380], look: 'professional', coords: 5, workers: 5 },
  { size: [1100, 720], look: 'slimes', coords: 3, workers: 5 },
  { size: [1100, 720], look: 'professional', coords: 5, workers: 8 },
  { size: [1440, 900], look: 'slimes', coords: 4, workers: 7 },
  { size: [1440, 900], look: 'professional', coords: 6, workers: 12 },
];

// The team it opens with, read again, then the changes: as columns of workers,
// null for a coordinator that is gone.
function steps(/** @type {number} */ coords, /** @type {number} */ workers) {
  const team = Array(coords).fill(workers);
  const more = [workers + 1, ...team.slice(1)];
  return {
    'the same team': team,
    'a worker more': more,
    'a coordinator less': [...more.slice(0, -1), null],
    'the coordinator back': more,
    'the worker gone again': team,
  };
}

// The view after each change and after that team read again, then the plain
// resting view of each of those teams: of a diagram nobody moved, fitted anew.
const walk = (/** @type {string} */ look, /** @type {Record<string, (number | null)[]>} */ changes) => `(async () => {
  const b = window.__bench, changes = Object.entries(${JSON.stringify(changes)});
  await b.open('${look}', changes[0][1]);
  const seen = changes.map(([step, cols]) => {
    b.set(cols);
    const one = b.seen();
    b.set(cols);
    return { step, cols, one, two: b.seen() };
  });
  return seen.map(({ step, cols, one, two }) => (b.set(cols), b.fit(), { step, one, two, plain: b.seen() }));
})()`;

const same = (a, b) => Math.abs(a.k - b.k) < 0.0005 && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;

/**
 * Checks the views of changed teams against their plain resting views.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} base the check's server of invented data
 */
export async function checkSpareRoom(h, base) {
  // The page in the Slimes look: the engine of the slimes comes with it.
  const set = await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('agent-monitor.look', '"slimes"'); } catch (e) {}`,
  });
  for (const c of CASES) {
    await h.viewport(...c.size);
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url: base });
    await h.until(`!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.ag-box .mascot')`, 25000);
    await sleep(500);
    await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await h.evaluate(BENCH);
    const got = await h.evaluate(walk(c.look, steps(c.coords, c.workers)));
    const mouse = await h.evaluate(`matchMedia('(pointer: fine)').matches`);
    const name = `${c.look} at ${c.size.join('x')}, ${c.coords} coordinators with ${c.workers} workers each`;
    const out = got.filter((s) => !s.plain.all || !s.one.all);
    h.check(
      `${name}: after each change every card is whole, as in the plain resting view of that team`,
      mouse && !out.length,
      JSON.stringify({ mouse, out }),
    );
    const moved = got.filter((s) => !same(s.one, s.two));
    h.check(`${name}: the same team read again leaves the view as it is`, !moved.length, JSON.stringify(moved));
    await h.evaluate('window.__bench.close()');
    await h.page('Emulation.setEmulatedMedia', { features: [] });
  }
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: set.identifier });
  await h.viewport(1512, 982);
}
