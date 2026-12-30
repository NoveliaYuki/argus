// The worker lines of the Slimes look share a trunk under their coordinator:
// each is drawn solid, so the shared run is no lighter or thicker for being
// shared, a pale line of a finished job lies under the others, a lit one over
// them, and each end dot is clear of its card.

import { sleep } from './harness.mjs';

const READ = `(() => {
  const alpha = (c) => { const m = /\\/\\s*([\\d.]+)\\)$/.exec(c) || /^rgba\\(.*,\\s*([\\d.]+)\\)$/.exec(c); return m ? +m[1] : 1; };
  const lines = [...document.querySelectorAll('.ag-link[data-type="worker"]')];
  lines.forEach((p) => { p.style.transition = 'none'; });
  const seeThrough = lines.filter((p) => { const s = getComputedStyle(p); return alpha(s.stroke) < 1 || +s.opacity < 1; }).length;
  const faded = lines.map((p) => p.classList.contains('faded')), lit = lines.map((p) => p.classList.contains('on'));
  const cards = [...document.querySelectorAll('.ag-box[data-type="worker"]')].map((b) => b.getBoundingClientRect());
  const under = [...document.querySelectorAll('circle.ag-linkdot')].filter((d) => { const r = d.getBoundingClientRect(); return cards.some((c) => r.right > c.left + 0.5 && r.left < c.right && r.bottom > c.top && r.top < c.bottom); }).length;
  lines.forEach((p) => { p.style.transition = ''; });
  return { n: lines.length, seeThrough, under, faded: faded.filter(Boolean).length, fadedFirst: faded.lastIndexOf(true) < faded.indexOf(false), lit: lit.filter(Boolean).length, litLast: !lit.includes(true) || lit.slice(lit.indexOf(true)).every(Boolean) };
})()`;

// Where a line still runs beside a longer one of the same start, both are on the
// same spot: the number of sample points that are not.
const FRAYED = `(() => {
  const groups = new Map();
  for (const p of document.querySelectorAll('.ag-link[data-type="worker"]')) {
    const len = p.getTotalLength(), a = p.getPointAtLength(0), b = p.getPointAtLength(len);
    if (Math.abs(b.y - a.y) < 1) continue;
    const k = Math.round(a.x) + ',' + Math.round(a.y);
    groups.set(k, [...(groups.get(k) || []), { p, len, x: a.x, end: b.y }]);
  }
  let off = 0, seen = 0;
  for (const g of groups.values()) {
    g.sort((m, n) => m.end - n.end);
    g.slice(1).forEach((l, i) => {
      for (let s = 0; s <= l.len; s += 2) {
        const q = l.p.getPointAtLength(s);
        if (q.y > g[i].end - 24) break;
        seen++;
        if (Math.abs(q.x - l.x) > 0.5) off++;
      }
    });
  }
  return { off, seen };
})()`;

/**
 * Checks the shared trunk of the Slimes look's worker lines: solid, the shared
 * run on one spot, a finished job's line under the others and the pointed
 * worker's over them, each end dot clear of its card.
 * @param {import('./harness.mjs').Harness} h
 */
export async function checkTrunk(h) {
  const E = (x) => h.evaluate(x);
  const rest = await E(READ);
  h.check(
    'slimes: every worker line is drawn solid, a finished job’s under the others',
    rest.n > 10 && rest.seeThrough === 0 && rest.faded > 0 && rest.fadedFirst,
    JSON.stringify(rest),
  );
  h.check('slimes: the end dot of a worker line is clear of its card', rest.under === 0, JSON.stringify(rest));
  const run = await E(FRAYED);
  h.check(
    'slimes: the worker lines of a coordinator run down on one spot, a trunk that does not fray',
    run.seen > 100 && run.off === 0,
    JSON.stringify(run),
  );
  // one running and one finished worker under the pointer
  for (const state of ['running', 'finished']) {
    await E(
      `document.querySelector('.ag-box[data-type="worker"][data-state="${state}"]').dispatchEvent(new PointerEvent('pointerenter')), true`,
    );
    await sleep(100);
    const hot = await E(READ);
    h.check(
      'slimes: with a ' + state + ' worker pointed at, its line lies over the others and all stay solid',
      hot.lit === 1 && hot.litLast && hot.seeThrough === 0,
      JSON.stringify(hot),
    );
    await E(
      `document.querySelector('.ag-box[data-type="worker"][data-state="${state}"]').dispatchEvent(new PointerEvent('pointerleave')), true`,
    );
  }
  const back = await E(READ);
  h.check('slimes: the finished jobs’ lines go under again', back.fadedFirst && back.lit === 0, JSON.stringify(back));
}
