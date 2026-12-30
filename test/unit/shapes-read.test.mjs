// What data.js leaves out of the answers for a task, a job and the memory's graph
// as they come in (web/v3/shapes.js), on a small stand-in for the page, on invented
// text. Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';

let answer = /** @type {unknown} */ (null);
globalThis.window = /** @type {any} */ ({ addEventListener() {} });
globalThis.document = /** @type {any} */ ({ hidden: true, addEventListener() {} });
globalThis.fetch = async () => new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } });

const { fetchDoc, readLessons } = await import('../../web/v3/data.js');

test('a task is taken without what has another shape', async () => {
  answer = { task: 'T-1', steps: [null, { job: 'J-1' }], children: 'x', done_means: [null, { n: 1 }] };
  const got = await fetchDoc('task', 'T-1');
  assert.deepEqual(got.data, { task: 'T-1', steps: [{ job: 'J-1' }], done_means: [{ n: 1 }] });
});

test('a job is taken without what has another shape', async () => {
  answer = { job: 'J-1', journal: [null, { note: 'n' }], result: { commits: [null, 'ab12'] }, log_tail: 'x' };
  const got = await fetchDoc('job', 'J-1');
  assert.deepEqual(got.data, { job: 'J-1', journal: [{ note: 'n' }], result: { commits: ['ab12'] } });
});

test("the memory's graph is taken without what is no note", async () => {
  answer = { nodes: [null, 'x', { id: 'n-1', kind: 'lesson' }] };
  assert.deepEqual(await readLessons(), { nodes: [{ id: 'n-1', kind: 'lesson' }] });
});
