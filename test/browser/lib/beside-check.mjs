// What the slime of the Orchestrator and of a coordinator wears reaches out of
// its picture: the words of the card begin beside it, at every size of the
// diagram. The widest wings take 47.5 of the slime's 120 units at its right,
// the widest shield 32.5.

import { sleep } from './harness.mjs';

const UNITS = { orchestrator: 47.5, coordinator: 32.5 };

const SEEN = `(() => {
  const out = [];
  for (const b of document.querySelectorAll('.ag-box:is([data-type="orchestrator"], [data-type="coordinator"])')) {
    const p = b.querySelector('.sl-pic').getBoundingClientRect(), t = b.querySelector('.sl-text').getBoundingClientRect(), c = b.getBoundingClientRect();
    out.push({ type: b.dataset.type, units: +(((t.left - p.right) / p.width) * 120).toFixed(1), words: Math.round((t.width / c.width) * 100), inside: t.right <= c.right });
  }
  const k = +new DOMMatrix(document.querySelector('.ag-world').style.transform).a.toFixed(2);
  return { k, out };
})()`;

/**
 * Checks that the words of the Orchestrator's and the coordinators' cards begin
 * beside all their slime may wear, at every zoom.
 */
export async function checkBeside(h) {
  const press = (name) => h.evaluate(`(document.querySelector('.ag-btn[aria-label^="${name}"]').click(), true)`);
  await press('Fit');
  await sleep(700);
  const seen = [await h.evaluate(SEEN)];
  for (const [name, times] of Object.entries({ 'Zoom in': 5, 'Zoom out': 14 }))
    for (let i = 0; i < times; i++) {
      await press(name);
      await sleep(400);
      seen.push(await h.evaluate(SEEN));
    }
  const zooms = [...new Set(seen.map((s) => s.k))];
  const bad = seen.flatMap((s) => s.out.filter((c) => c.units < UNITS[c.type] || !c.inside).map((c) => ({ k: s.k, ...c })));
  h.check(
    'slimes: the words of the Orchestrator and the coordinators begin beside all their slime may wear, at every size',
    zooms.length > 3 && seen[0].out.length > 1 && !bad.length,
    JSON.stringify({ zooms: zooms.slice(0, 8), bad: bad.slice(0, 6), first: seen[0].out }),
  );
  await press('Fit');
  await sleep(700);
}
