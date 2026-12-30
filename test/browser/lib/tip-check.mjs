// The tip of a resting pointer goes with its card, and with a change of page,
// zoom or look. Real mouse input; the card leaves through the data.

import { sleep } from './harness.mjs';

const SHOWN = `!document.querySelector('.ag-tip').hidden`;

// The tip is there and can be seen.
const seen = `(() => { const t = document.querySelector('.ag-tip'); return !t.hidden && getComputedStyle(t).visibility === 'visible'; })()`;

// What the steps share: resting the pointer on a card, and looking for its tip after something.
function context(h) {
  const E = (x) => h.evaluate(x);
  // Rests the pointer on the text of a running worker's card; returns its job.
  const rest = async () => {
    await E(`location.hash = '#/agents'; document.querySelector('.ag-btn[aria-label^="Fit"]').click(); true`);
    await sleep(600);
    const p = await E(
      `(() => { for (const n of document.querySelectorAll('.ag-box[data-type="worker"] .ag-name')) { const r = n.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; if (n.closest('.ag-box').contains(document.elementFromPoint(x, y))) return [x, y, n.closest('.ag-box').dataset.id.slice(2)]; } return null; })()`,
    );
    if (!p) return { at: [0, 0], job: '', shown: false };
    await h.move(2, 2, 1);
    await h.move(p[0], p[1], 4);
    await h.until(SHOWN, 3000);
    return { at: p, job: p[2], shown: await E(SHOWN) };
  };
  const gone = async (what, act) => {
    const r = await rest();
    await act(r);
    await sleep(500);
    // What moved under the resting pointer may show its own tip: the old one may not stay.
    const now = await E(
      `(() => { const t = document.querySelector('.ag-tip'); if (t.hidden) return null; const box = document.elementFromPoint(${r.at[0]}, ${r.at[1]})?.closest('.ag-box'); return { tip: t.querySelector('b')?.textContent || '', under: box ? box.querySelector('.ag-name').textContent : '' }; })()`,
    );
    const own = !now || (!!now.under && now.tip.includes(now.under) && !now.tip.includes(r.job));
    h.check('the tip of a card goes with ' + what, r.shown && own, JSON.stringify({ shownBefore: r.shown, job: r.job, now }));
  };
  return { h, E, rest, gone };
}

// A zoom, a pan, another page and another look each take the tip away.
async function goesWithChanges({ h, E, gone }) {
  await gone('a zoom by the wheel with Command', (r) => h.mouse('mouseWheel', r.at[0], r.at[1], { deltaX: 0, deltaY: -40, modifiers: 4 }));
  await gone('a zoom by a key', () => h.key('-'));
  await gone('a pan by a key', () => h.key('ArrowLeft'));
  await gone('a change of page', () => E(`location.hash = '#/usage'; true`));
  await gone('a change of look', () => E(`import('/app/look.js').then((m) => m.setLook('slimes'))`));
  await E(`import('/app/look.js').then((m) => m.setLook('professional'))`);
}

// The tip of a card that has the keyboard's focus stays with it.
async function staysWithFocus({ h, E, rest }) {
  await rest();
  await h.move(2, 2, 1);
  await E(`document.querySelector('.ag-cv').focus({ preventScroll: true })`);
  await h.key('Tab');
  await sleep(500);
  // Above it or below; a chip's also to its side, where that covers no other chip.
  const beside = () =>
    E(
      `(() => { const t = document.querySelector('.ag-tip'), n = document.activeElement?.closest('.ag-box, .ag-llabel'); if (t.hidden || !n) return false; const a = t.getBoundingClientRect(), b = n.getBoundingClientRect(); return (a.left < b.right && a.right > b.left && Math.min(Math.abs(a.bottom - b.top), Math.abs(a.top - b.bottom)) < 12) || (n.matches('.ag-llabel') && a.top < b.bottom && a.bottom > b.top && Math.min(Math.abs(a.right - b.left), Math.abs(a.left - b.right)) < 12); })()`,
    );
  const off = [];
  if (!(await beside())) off.push('Tab');
  for (const key of ['ArrowDown', 'ArrowUp', '+', '-', '0']) {
    await h.key(key);
    await sleep(450);
    if (!(await beside())) off.push(key);
  }
  h.check('the tip of a card with the keyboard focus follows it through pans and zooms', !off.length, off.join(' '));
  for (let i = 0; i < 30; i++) await h.key('ArrowRight');
  await sleep(200);
  const away = await E(seen);
  for (let i = 0; i < 30; i++) await h.key('ArrowLeft');
  await sleep(200);
  h.check('out of view it is not shown, and is back with its card', !away && (await E(seen)) && (await beside()), JSON.stringify({ away }));
}

// A pan under way brings another card under the resting pointer: its tip stays once it is there.
async function staysAfterZoom({ h, E, rest }) {
  await rest();
  await h.move(2, 2, 1);
  await h.key('-');
  await sleep(60);
  const under = await E(
    `(() => { const n = [...document.querySelectorAll('.ag-box[data-type="worker"] .ag-name')].find((x) => { const r = x.getBoundingClientRect(); return r.top > 100 && r.bottom < innerHeight - 100; }); const r = n.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await h.move(under[0], under[1], 1);
  await sleep(700);
  const still = await E(
    `(() => { const n = document.elementFromPoint(${under[0]}, ${under[1]})?.closest('.ag-box'); return { card: !!n, shown: ${seen} }; })()`,
  );
  h.check('a tip that comes while a zoom is under way stays when it ends', !still.card || still.shown, JSON.stringify(still));
}

// A card that leaves the data takes its tip along.
async function goesWithCard({ h, E, gone }) {
  await gone('its card when that leaves the data', async (r) => {
    await E(`(() => { const real = window.fetch; window.fetch = async (url, options) => {
      const answer = await real(url, options);
      if (!String(url).includes('/api/v3/pipeline')) return answer;
      const body = await answer.json();
      for (const l of body.lanes) for (const t of l.tasks) t.steps = [];
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }; return true; })()`);
    await E(`import('/v3/data.js').then((m) => m.refresh())`);
    await h.until(`!document.querySelector('.ag-box[data-id="w:${r.job}"]')`, 8000);
  });
}

/**
 * Checks that the tip of a resting pointer goes with its card and with a change of
 * page, zoom or look. The diagram is drawn in the Professional look before the
 * call.
 * @param {import('./harness.mjs').Harness} h
 */
export async function checkTip(h) {
  const c = context(h);
  await goesWithChanges(c);
  await staysWithFocus(c);
  await staysAfterZoom(c);
  await goesWithCard(c);
}
