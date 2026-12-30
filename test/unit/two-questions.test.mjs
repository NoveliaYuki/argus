// Two questions of one task: each has its own draft and answer. On stand-in
// boxes and a stand-in server, on invented text. Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';

const storage = /** @type {Record<string, any>} */ ({});
for (const [name, fn] of Object.entries({
  getItem: (/** @type {string} */ k) => storage[k] ?? null,
  setItem: (/** @type {string} */ k, /** @type {string} */ v) => (storage[k] = String(v)),
  removeItem: (/** @type {string} */ k) => delete storage[k],
}))
  Object.defineProperty(storage, name, { value: fn });

const posts = /** @type {any[]} */ ([]);
Object.assign(globalThis, {
  localStorage: storage,
  window: { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} },
  document: { hidden: true, querySelectorAll: () => [], addEventListener() {} },
  setTimeout: () => 0,
  setInterval: () => 0,
  fetch: async (/** @type {string} */ url, /** @type {any} */ o) => {
    if (o?.method === 'POST') posts.push(JSON.parse(o.body));
    return new Response(JSON.stringify({ ok: true, message: 'Answered.', token: 'invented' }), {
      headers: { 'Content-Type': 'application/json' },
    });
  },
});

const { answerable, answersRead, feedRead } = await import('../../web/v3/answers.js');

const FIRST = { question: 'Left or right?', since: '2026-01-10T10:00:00Z' };
const SECOND = { question: 'Up or down?', since: '2026-01-10T11:00:00Z' };

/** The box of a question of T-1 with two options. */
function drawn(/** @type {{ question: string, since: string }} */ q, /** @type {string[]} */ options) {
  const inputs = options.map((value) => ({ value, checked: false, disabled: false }));
  let changed = () => {};
  const group = {
    querySelectorAll: () => inputs,
    addEventListener: (/** @type {string} */ type, /** @type {() => void} */ fn) => {
      if (type === 'change') changed = fn;
    },
  };
  const send = { disabled: true };
  const result = { textContent: '', dataset: {} };
  const box = /** @type {any} */ ({ dataset: {} });
  const of = /** @type {any} */ ({ task: 'T-1', q, group, words: null, send, result, sent: () => {} });
  const answer = answerable(box, of);
  const choose = (/** @type {number} */ i) => {
    inputs[i].checked = true;
    changed();
  };
  return { inputs, send, result, box, answer, choose, checked: () => inputs.filter((i) => i.checked).map((i) => i.value) };
}

const kept = () => Object.values(storage).map((v) => JSON.parse(v).option);
const lists = (/** @type {object[]} */ ...qs) => qs.map((q) => ({ task: 'T-1', ...q }));
// A reading of the pipeline, which holds the task's first question alone.
const pipeline = () => answersRead([{ task: 'T-1', needs_owner: /** @type {any} */ (FIRST) }], Date.now() + 1000);

test("the second question's draft outlasts a reading that holds the first alone", () => {
  feedRead(lists(FIRST, SECOND), 0);
  drawn(SECOND, ['Up', 'Down']).choose(1);
  pipeline();
  assert.deepEqual(kept(), ['Down']);
  assert.deepEqual(drawn(SECOND, ['Up', 'Down']).checked(), ['Down']);
  assert.deepEqual(drawn(FIRST, ['Left', 'Right']).checked(), []);
});

test('its option is chosen, sent and taken, and the first question is untouched', async () => {
  const first = drawn(FIRST, ['Left', 'Right']);
  const second = drawn(SECOND, ['Up', 'Down']);
  first.choose(0);
  await second.answer();
  assert.deepEqual(posts, [{ task: 'T-1', question: SECOND.question, option: 'Down' }]);
  assert.equal(second.result.textContent, 'Answered.');
  assert.equal(second.box.dataset.sent, '1');
  assert.equal(first.box.dataset.sent, undefined);
  assert.equal(first.send.disabled, false);
  assert.deepEqual(first.checked(), ['Left']);
  assert.deepEqual(kept(), ['Left'], "the first one's draft stays");
});

test('a question the feed no longer lists loses its draft', () => {
  const third = { question: 'In or out?', since: '2026-01-10T11:30:00Z' };
  feedRead(lists(FIRST, third), 0);
  drawn(third, ['In', 'Out']).choose(0);
  feedRead(lists(FIRST), 0);
  pipeline();
  assert.deepEqual(kept(), ['Left']);
});

test('the only question of a task is answered with its words too', async () => {
  const only = { question: 'Now or later?', since: '2026-01-10T11:45:00Z' };
  feedRead(lists(only), 0);
  const box = drawn(only, ['Now', 'Later']);
  box.choose(0);
  await box.answer();
  assert.deepEqual(posts.at(-1), { task: 'T-1', question: only.question, option: 'Now' });
});

// A page just loaded hears of the pipeline first: the feed has not said yet that
// the task has a second question, so the draft itself has to say it.
test("the second question's draft outlasts a reload where the diagram answers first", async () => {
  for (const key of Object.keys(storage)) delete storage[key];
  const other = { question: 'Near or far?', since: '2026-01-10T11:50:00Z' };
  feedRead(lists(FIRST, other), 0);
  drawn(other, ['Near', 'Far']).choose(1);
  // The module anew, as a reload has it: all it knows is what is kept.
  const reload = '../../web/v3/answers.js?reload';
  const page = await import(reload);
  page.answersRead([{ task: 'T-1', needs_owner: /** @type {any} */ (FIRST) }], Date.now() + 1000);
  assert.deepEqual(kept(), ['Far']);
  page.feedRead(lists(FIRST, other), Date.now() + 1000);
  page.answersRead([{ task: 'T-1', needs_owner: /** @type {any} */ (FIRST) }], Date.now() + 2000);
  assert.deepEqual(kept(), ['Far']);
});
