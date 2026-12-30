// What the pages refuse of the monitor's answers (web/v3/data.js and
// work-store.js), on a small stand-in for the page, on invented text. Run with:
// node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';

let answer = /** @type {unknown} */ (null);
globalThis.window = /** @type {any} */ ({ addEventListener() {} });
globalThis.document = /** @type {any} */ ({ hidden: true, addEventListener() {} });
globalThis.EventSource = /** @type {any} */ (
  class {
    addEventListener() {}
    close() {}
  }
);
globalThis.fetch = async () => new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } });

const { pipe, refresh, readReport, fetchDoc, readLessons } = await import('../../web/v3/data.js');
const { fetchJSON } = await import('../../web/app/store.js');
const work = await import('../../web/v3/work-store.js');

// Neither an empty answer, one of another shape, nor one that only looks like it.
const unusable = [null, 'a page of <script>text</script>', [], { lanes: 'none', state: 5 }];

test('an answer that is no pipeline is refused and the last one stays', async () => {
  answer = { lanes: [] };
  await refresh();
  const good = pipe.data;
  for (const bad of unusable) {
    answer = bad;
    await refresh();
    assert.equal(pipe.error, 'The answer is not a pipeline.', JSON.stringify(bad));
    assert.equal(pipe.data, good);
  }
});

test('an answer that is no report is unreadable', async () => {
  for (const [i, bad] of unusable.entries()) {
    answer = bad;
    assert.equal((await readReport('invented-' + i)).state, 'unreadable', JSON.stringify(bad));
  }
});

test('an answer that is no work feed is refused and the last one stays', async () => {
  answer = { schema: 1, source: 'command' };
  await work.refresh();
  const good = work.workStore.data;
  for (const bad of [null, 'text', [{ schema: 1 }]]) {
    answer = bad;
    await work.refresh();
    assert.equal(work.workStore.fetchError, 'unexpected answer', JSON.stringify(bad));
    assert.equal(work.workStore.data, good);
  }
});

test('an answer that is no document is refused as one of no use', async () => {
  for (const bad of [null, 'a page of <script>text</script>', [], 7]) {
    answer = bad;
    const r = await fetchDoc('task', 'T-1');
    assert.deepEqual([r.ok, r.status, r.data], [false, 200, null], JSON.stringify(bad));
  }
  answer = { job: 'J-1' };
  assert.equal((await fetchDoc('job', 'J-1')).ok, true);
});

test('an answer of the memory whose notes are no list is refused', async () => {
  for (const bad of [null, 'text', {}, { nodes: 'none' }, { nodes: { a: { kind: 'lesson' } } }]) {
    answer = bad;
    const r = await readLessons();
    assert.ok(r.err, JSON.stringify(bad));
    assert.equal(r.nodes, undefined, JSON.stringify(bad));
  }
  for (const none of [[], null]) {
    answer = { nodes: none };
    assert.deepEqual(await readLessons(), { nodes: [] });
  }
});

test('only a request that no answer came to counts as unanswered', async () => {
  const real = globalThis.fetch;
  try {
    globalThis.fetch = async () => Promise.reject(new TypeError('Failed to fetch'));
    assert.equal((await fetchDoc('task', 'T-1')).status, 0);
    await assert.rejects(fetchJSON('x'), { lost: true });
    // half an answer: the connection ended in its middle
    globalThis.fetch = /** @type {any} */ (
      async () => ({ headers: new Headers(), text: () => Promise.reject(new TypeError('network error')) })
    );
    await assert.rejects(fetchJSON('x'), { lost: true });
    globalThis.fetch = async () => new Response('{', { headers: { 'Content-Type': 'application/json' } });
    await assert.rejects(fetchJSON('x'), (/** @type {any} */ err) => err instanceof SyntaxError && !('lost' in err));
  } finally {
    globalThis.fetch = real;
  }
});

const { shaped, DOCS, REPORTS } = await import('../../web/v3/shapes.js');
const HOSTILE = /** @type {unknown[]} */ ([null, 0, 'a.md', {}, [], ['b.md'], true, { toString: 'no' }]);

test('the documents of a task and of a job are a list of names, or are left out', async () => {
  for (const kind of /** @type {const} */ (['task', 'job'])) {
    for (const documents of [null, 0, 'x', {}]) {
      answer = { documents, title: 'Lamp' };
      const { ok, data } = await fetchDoc(kind, 'T-1');
      assert.deepEqual([ok, data], [true, { title: 'Lamp' }], `${kind} ${JSON.stringify(documents)}`);
    }
    answer = { documents: [] };
    assert.deepEqual((await fetchDoc(kind, 'T-1')).data, { documents: [] }, kind);
    answer = { documents: HOSTILE };
    assert.deepEqual((await fetchDoc(kind, 'T-1')).data, { documents: ['a.md'] }, kind);
  }
});

test('the list of reports of a task keeps its records only', () => {
  for (const bad of [null, 0, 'x', {}]) assert.equal(shaped(bad, REPORTS), undefined, JSON.stringify(bad));
  assert.deepEqual(shaped([], REPORTS), []);
  assert.deepEqual(shaped(structuredClone(HOSTILE), REPORTS), /** @type {unknown[]} */ ([{}, { toString: 'no' }]));
});

test('a report that is no record is refused, and one that is keeps what it says', async () => {
  for (const bad of [null, 0, 'x', []]) {
    assert.equal(shaped(bad, DOCS.report), undefined, JSON.stringify(bad));
    answer = bad;
    assert.equal((await fetchDoc('report', 'R-1')).ok, false, JSON.stringify(bad));
  }
  for (const good of [{}, { name: HOSTILE, body: 0 }]) {
    answer = good;
    assert.deepEqual((await fetchDoc('report', 'R-1')).data, good);
  }
});
