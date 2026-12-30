// Labels that count say one of a thing as one, and a worker that just ended is
// said to have finished just now. On the demo's data, which holds one vault
// request, one order and one question; one vault pass and one ended worker are
// made of the answer.

import { sleep } from './harness.mjs';

// The page's readings of the diagram, with one pass and J-90 ended this moment.
const CRAFT = `(() => {
  const real = window.fetch;
  window.fetch = async (u, o) => {
    const r = await real.call(window, u, o);
    if (!String(u).includes('/api/v3/pipeline')) return r;
    const d = await r.json();
    d.lanes.find((l) => l.name === 'North').vault = { pending: 0, passes: 1 };
    const step = d.lanes.flatMap((l) => l.tasks).flatMap((t) => t.steps).find((s) => s.job === 'J-90');
    Object.assign(step, { status: 'succeeded', ended: new Date().toISOString() });
    return new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
})()`;

const TOP = '.ag-box[data-type="orchestrator"] .ag-count-chip';
const NORTH = '.ag-box[data-id="c:North"] .ag-stack';
const ENDED = '.ag-box[data-id="w:J-90"]';

/**
 * Checks what the labels that count say of one.
 *
 * @param {import('./harness.mjs').Harness} h with its browser open
 * @param {string} base a server on the demo's data
 */
export async function checkCounts(h, base) {
  const E = (x) => h.evaluate(x);
  const added = await h.page('Page.addScriptToEvaluateOnNewDocument', { source: CRAFT });
  const open = async (look, at) => {
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url: base + '#/agents' });
    await h.until(`!!window.Mascots && !!document.querySelector('.ag-box')`, 8000);
    await E(`import('/app/look.js').then((m) => m.setLook('${look}'))`);
    await E(`location.hash = '${at}'`);
    await sleep(700);
  };

  await open('professional', '#/agents');
  const said = await E(`({
    vault: document.querySelector('${TOP}[data-t="vault"]')?.title,
    order: document.querySelector('${TOP}[data-t="order"]')?.title,
    stack: document.querySelector('${NORTH}')?.title,
    name: document.querySelector('${NORTH}')?.getAttribute('aria-label'),
  })`);
  h.check('one open vault request is said as one', said.vault === '1 open vault request', said.vault);
  h.check('one open order given is said as one', said.order === '1 open order given', said.order);
  h.check('one task that needs you is said as one', /(^| · )1 needs you/.test(said.stack), said.stack);
  h.check('... and so to who does not see it', /(^|, )1 needs you/.test(said.name), said.name);

  await open('professional', '#/agents/coordinator/North');
  const facts = await E(`document.querySelector('.dc-facts')?.textContent`);
  h.check('one vault pass is said as one', /1 pass(?!es)/.test(facts), facts);

  await open('slimes', '#/agents');
  await h.until(`!!document.querySelector('${ENDED} .sl-when')`, 8000);
  const when = await E(`document.querySelector('${ENDED} .sl-when').textContent`);
  h.check('a worker that just ended: its card says "Finished just now"', when === 'Finished just now', when);
  await E(`document.querySelector('.ag-controls [aria-label="Fit all agents"]')?.click()`);
  await sleep(600);
  await h.move(...(await h.center(ENDED + ' .sl-name')), 3);
  await h.until(`!!document.querySelector('.ag-tip:not([hidden])')`, 3000);
  const tip = await E(`document.querySelector('.ag-tip:not([hidden]) span')?.textContent`);
  h.check('... and so do its facts under the pointer', tip === 'Finished just now', tip);
  await E(`import('/app/look.js').then((m) => m.setLook('professional'))`);
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: added.identifier });
}
