// A finished worker leaves the diagram with its line, also when that line was
// lit at that moment: its coordinator chosen or under the pointer, or the
// worker itself chosen. Both looks, on invented data.

import { sleep } from './harness.mjs';

const COUNTS = `['.ag-box[data-type="worker"]', '.ag-link[data-type="worker"]', '.ag-linkdot[data-type="worker"]'].map((s) => document.querySelectorAll(s).length)`;

// A coordinator with a running worker and one that ended this many seconds ago.
function teamData({ pipeline, work }, endedAgo) {
  const ago = (s) => new Date(Date.now() - s * 1000).toISOString();
  return {
    pipeline: {
      ...pipeline,
      lanes: [
        { name: 'Orchestrator', kind: 'orchestrator', tasks: [] },
        {
          name: 'Alder',
          kind: 'coordinator',
          tasks: [
            {
              task: 'T-201',
              title: 'Work of Alder',
              state: 'active',
              steps: [
                { job: 'J-71', kind: 'build', status: 'running', started: ago(600) },
                { job: 'J-72', kind: 'review', status: 'succeeded', started: ago(900), ended: ago(endedAgo) },
              ],
            },
          ],
        },
      ],
    },
    work: { ...work, vault: { ...work.vault, pending: [] } },
  };
}

// One look and one way of lighting the line: the worker ages out, the line with it.
async function ageOut(h, page, look, [how, id, choose]) {
  const E = (x) => h.evaluate(x);
  const { open, serve } = page;
  const name = look === 'slimes' ? '.sl-name' : '.ag-name';
  serve(teamData(page, 30));
  await open(look);
  await h.until(
    `document.querySelectorAll('.ag-box[data-type="worker"]').length === 2 && !document.documentElement.hasAttribute('data-veil')`,
    15000,
  );
  await sleep(700);
  const [x, y] = await E(
    `(() => { const r = document.querySelector('.ag-box[data-id="${id}"] ${name}').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  if (choose) {
    await h.click(x, y);
    await sleep(600);
    await h.key('Escape'); // the panel closes, or the page that opened is left
    await sleep(600);
    await h.move(5, 5);
    await E(`(document.activeElement.blur(), true)`);
  } else await h.move(x, y);
  await sleep(200);
  const before = await E(COUNTS);
  const lit = await E(
    `[document.querySelectorAll('.ag-link.faded.on').length, !!document.querySelector('.ag-box[data-id="${id}"].${choose ? 'is-selected' : 'is-hot'}')]`,
  );
  serve(teamData(page, 600));
  await E(`import('/v3/data.js').then((m) => m.refresh()).then(() => true)`);
  const gone = await h.until(`document.querySelectorAll('.ag-box[data-type="worker"]').length === 1`, 10000);
  await sleep(300);
  const after = await E(COUNTS);
  h.check(
    look + ': a lit finished worker ages out and its line stays gone, with ' + how,
    before.join() === '2,2,2' && lit.join() === '1,true' && gone && after.join() === '1,1,1',
    JSON.stringify({ before, lit, gone, after }),
  );
  await h.move(5, 5);
}

/**
 * Checks that a worker that finishes takes its line along.
 * @param {import('./harness.mjs').Harness} h
 * @param {object} page
 * @param {(look: string) => Promise<unknown>} page.open shows the Agents page with
 *   the data serve() was last given
 * @param {(data: any) => unknown} page.serve
 * @param {any} page.pipeline
 * @param {any} page.work
 */
export async function checkLeftLine(h, { open, serve, pipeline, work }) {
  for (const look of ['professional', 'slimes']) {
    for (const way of /** @type {[string, string, boolean][]} */ ([
      ['its coordinator chosen', 'c:Alder', true],
      ['its coordinator under the pointer', 'c:Alder', false],
      ['the worker itself chosen', 'w:J-72', true],
    ])) {
      await ageOut(h, { open, serve, pipeline, work }, look, way);
    }
  }
}
