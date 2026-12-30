// The rail, the Agents cards and the side panel take one list of waiting
// questions, the work feed's, whichever reading arrives first and whether the
// diagram is read or not. The page's own stores, on a stand-in server with
// invented tasks. Run with: node --test test/unit/waiting.test.mjs

import assert from 'node:assert/strict';
import test from 'node:test';

const served = /** @type {Record<string, any>} */ ({});
const node = { addEventListener() {}, querySelectorAll: () => [] };
Object.assign(globalThis, {
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  window: { ...node, matchMedia: () => ({ matches: false, addEventListener() {} }) },
  document: { ...node, hidden: true },
  // The readings are asked for here, not by the page's timers.
  setTimeout: () => 0,
  setInterval: () => 0,
  fetch: async (/** @type {string} */ url) => {
    const body = served[url.includes('pipeline') ? 'pipeline' : 'work'];
    if (!body) return new Response('{}', { status: 502 });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  },
});

const { waiting } = await import('../../web/v3/waiting.js');
const { deriveAgents } = await import('../../web/v3/agents-model.js');
const work = await import('../../web/v3/work-store.js');
const data = await import('../../web/v3/data.js');

const NOW = Date.parse('2026-01-10T12:00:00Z');
const asks = (/** @type {string} */ task, /** @type {string} */ question, coordinator = 'North') => ({ task, question, coordinator });
const feedOf = (/** @type {object[]} */ ...questions) => ({ schema: 1, source: 'command', needs_owner: questions });
// One question a task, as the pipeline holds them.
const diagramOf = (/** @type {Record<string, string>} */ questions) => ({
  source: 'live',
  lanes: [
    { name: 'Orchestrator', kind: 'orchestrator', tasks: [] },
    {
      name: 'North',
      kind: 'coordinator',
      tasks: Object.entries(questions).map(([task, question]) => ({ task, state: 'needs_owner', needs_owner: { question } })),
    },
  ],
});

let leave = () => {};
const enter = () => {
  leave = data.onPipe(() => {});
};

/** What the rail counts, and what each card holds of the same list. */
function seen() {
  const list = waiting()?.list || [];
  if (!data.pipeWatched()) return { rail: list.length };
  const d = deriveAgents(data.pipe.data, work.workStore.data, NOW, list);
  const cards = Object.fromEntries(d.boxes.filter((b) => b.needs?.length).map((b) => [b.name, b.needs?.map((n) => n.question)]));
  assert.equal(d.counts.needs, list.length, 'the cards add up to the list the rail counts');
  for (const b of d.boxes.filter((b) => b.type === 'coordinator')) {
    assert.equal(b.stack?.needs_owner || 0, b.needs?.length || 0, "a card's bar counts the questions of its tags");
  }
  return { rail: list.length, cards };
}

const read = {
  work: () => work.refresh(),
  pipeline: () => data.refresh(),
};

test('before the feed answers the diagram says them, and only while it is read', async () => {
  served.pipeline = diagramOf({ 'T-1': 'Left?' });
  assert.equal(waiting(), null, 'no reading says them');
  enter();
  await read.pipeline();
  assert.deepEqual(seen(), { rail: 1, cards: { North: ['Left?'] } });
  leave();
  assert.equal(waiting(), null);
});

const ALL = [asks('T-1', 'Left?'), asks('T-1', 'Up?'), asks('T-2', 'Whose?', '')];
const CARDS = { Orchestrator: ['Whose?'], North: ['Left?', 'Up?'] };

for (const order of [
  ['work', 'pipeline'],
  ['pipeline', 'work'],
]) {
  test(`two questions of one task and one without a coordinator, ${order[0]} first`, async () => {
    served.work = feedOf(...ALL);
    served.pipeline = diagramOf({ 'T-1': 'Left?' });
    enter();
    for (const one of order) await read[/** @type {'work'} */ (one)]();
    assert.deepEqual(seen(), { rail: 3, cards: CARDS });
    // A new question, told to one reading before the other.
    served.work = feedOf(...ALL, asks('T-3', 'Down?'));
    served.pipeline = diagramOf({ 'T-1': 'Left?', 'T-3': 'Down?' });
    for (const one of order) {
      await read[/** @type {'work'} */ (one)]();
      const fed = work.workStore.data?.needs_owner?.length;
      assert.equal(seen().rail, fed, 'the feed says how many, after either reading');
      assert.equal(seen().cards?.North?.includes('Up?'), true, 'no question drops off');
    }
    assert.equal(seen().rail, 4);
    leave();
    assert.deepEqual(seen(), { rail: 4 }, 'away from Agents');
    enter();
    await read.pipeline();
    assert.equal(seen().rail, 4, 'and back');
    leave();
  });
}

// The synthetic diagram of ?scale=N asks questions of its own: its cards have no
// "Needs you" tags of them once the feed, which lists the demo's, has answered.
test('a diagram that lists other questions (?scale=N) is not counted while the feed answers', async () => {
  served.work = feedOf(asks('T-41', 'Which provider?'));
  served.pipeline = diagramOf({ 'T-1001': 'Way 1?', 'T-1002': 'Way 2?' });
  enter();
  await read.pipeline();
  await read.work();
  assert.deepEqual(seen(), { rail: 1, cards: { North: ['Which provider?'] } });
  leave();
});

test('while the feed fails the diagram stands in; away from it the last known list is marked old', async () => {
  served.work = feedOf(...ALL);
  served.pipeline = diagramOf({ 'T-5': 'Now?' });
  enter();
  await read.work();
  await read.pipeline();
  served.work = null;
  await read.work();
  // T-2 has no coordinator, so the diagram cannot hold it: the feed's last known.
  const standIn = { rail: 2, cards: { North: ['Now?'], Orchestrator: ['Whose?'] } };
  assert.deepEqual(seen(), standIn);
  assert.equal(waiting()?.old, false);
  leave();
  assert.deepEqual({ rail: seen().rail, old: waiting()?.old }, { rail: 2, old: true }, 'the same number away from Agents');
  enter();
  assert.deepEqual(seen(), standIn, 'and back');
  served.pipeline = null;
  await read.pipeline();
  assert.equal(seen().rail, 3, 'both failed: the feed last said more');
  assert.equal(waiting()?.old, true);
  leave();
  assert.deepEqual({ rail: seen().rail, old: waiting()?.old }, { rail: 3, old: true });
  served.work = { ...feedOf(asks('T-1', 'Left?')), error: 'the command failed' };
  served.pipeline = diagramOf({ 'T-5': 'Now?' });
  enter();
  await read.work();
  await read.pipeline();
  assert.deepEqual(seen(), { rail: 1, cards: { North: ['Now?'] } }, 'the server says its reading failed');

  served.work = feedOf(asks('T-1', 'Left?'));
  await read.work();
  assert.deepEqual(seen(), { rail: 1, cards: { North: ['Left?'] } });
  leave();
});

// What is counted and shown once the feed has listed `listed` and then fails,
// the diagram drawing one question of T-1.
async function failedAfter(/** @type {object[]} */ listed, /** @type {string} */ drawn) {
  served.work = feedOf(...listed);
  served.pipeline = diagramOf({ 'T-1': drawn });
  enter();
  await read.work();
  await read.pipeline();
  served.work = null;
  await read.work();
  await read.pipeline();
  const said = seen();
  served.work = feedOf();
  await read.work();
  leave();
  return said;
}

test('a failed feed: a task with one listed question that the diagram words otherwise is counted once', async () => {
  assert.deepEqual(await failedAfter([asks('T-1', 'Left?')], 'Now?'), { rail: 1, cards: { North: ['Now?'] } });
});

test('a failed feed: the same words listed twice are counted twice', async () => {
  const twice = [asks('T-1', 'Left?'), asks('T-1', 'Left?')];
  assert.deepEqual(await failedAfter(twice, 'Left?'), { rail: 2, cards: { North: ['Left?', 'Left?'] } });
});

// The diagram holds one question of T-1; while the feed fails the other stays.
for (const [shown, other] of [
  ['Left?', 'Up?'],
  ['Up?', 'Left?'],
]) {
  test(`a failed feed keeps what the diagram cannot hold, "${shown}" drawn: on Agents, away and back`, async () => {
    const cards = { Orchestrator: ['Whose?'], North: [shown, other] };
    served.work = feedOf(...ALL);
    served.pipeline = diagramOf({ 'T-1': shown });
    enter();
    await read.work();
    await read.pipeline();
    served.work = null;
    await read.work();
    await read.pipeline();
    assert.deepEqual(seen(), { rail: 3, cards });
    leave();
    assert.equal(seen().rail, 3);
    enter();
    await read.pipeline();
    assert.deepEqual(seen(), { rail: 3, cards });
    // The diagram's task asks no more: none of its questions stay.
    served.pipeline = diagramOf({ 'T-1': '' });
    served.pipeline.lanes[1].tasks = [{ task: 'T-1', state: 'active' }];
    await read.pipeline();
    assert.deepEqual(seen(), { rail: 1, cards: { Orchestrator: ['Whose?'] } });
    served.work = feedOf();
    await read.work();
    leave();
  });
}
