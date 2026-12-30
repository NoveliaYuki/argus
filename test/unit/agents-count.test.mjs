// The Agents count: the number of cards whose shown state is Running, of any
// role, on invented data. Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';
// The model imports a helper that reads window at load; an empty one is enough.
globalThis.window = globalThis.window || {};
const { deriveAgents, runningCount } = await import('../../web/v3/agents-model.js');

const NOW = Date.parse('2026-12-23T12:00:00Z');
const iso = (minAgo) => new Date(NOW - minAgo * 60000).toISOString();

const step = (job, status, endedAgo) => ({
  job,
  status,
  kind: 'build',
  agent: 'a-' + job,
  model: 'm',
  started: iso(30),
  ended: status === 'running' ? '' : iso(endedAgo == null ? 1 : endedAgo),
});
const task = (id, state, steps) => ({ task: id, title: 'Title ' + id, state, steps: steps || [] });

// An idle top agent, coordinators Red (idle), Green (idle) and Blue (running
// jobs), Gold (running jobs and one finished), and Plum (one succeeded and one
// failed job, no running job).
const data = {
  lanes: [
    { kind: 'orchestrator', name: 'Top', tasks: [task('M-1', 'done')] },
    { kind: 'coordinator', name: 'Red', tasks: [task('T-1', 'done')] },
    { kind: 'coordinator', name: 'Green', tasks: [] },
    { kind: 'coordinator', name: 'Blue', tasks: [task('T-2', 'active', [step('J-1', 'running'), step('J-2', 'running')])] },
    { kind: 'coordinator', name: 'Gold', tasks: [task('T-3', 'active', [step('J-3', 'running'), step('J-4', 'succeeded')])] },
    { kind: 'coordinator', name: 'Plum', tasks: [task('T-4', 'done', [step('J-5', 'succeeded'), step('J-6', 'failed')])] },
  ],
};

const byId = (d) => Object.fromEntries(d.boxes.map((b) => [b.id, b]));

test('the count is the cards that show Running, any role', () => {
  const d = deriveAgents(data, null, NOW);
  const b = byId(d);
  assert.equal(b.orchestrator.state, 'idle');
  assert.equal(b['c:Red'].state, 'idle');
  assert.equal(b['c:Green'].state, 'idle');
  assert.equal(b['c:Plum'].state, 'idle');
  assert.equal(b['c:Blue'].state, 'running');
  assert.equal(b['c:Gold'].state, 'running');
  // Two coordinators and three running workers; nothing else.
  assert.equal(d.counts.running, 5);
  assert.equal(runningCount(d.boxes), 5);
  assert.equal(d.counts.running, d.boxes.filter((x) => x.state === 'running').length);
});

test('finished, failed and idle cards are not running', () => {
  const d = deriveAgents(data, null, NOW);
  const b = byId(d);
  assert.equal(b['w:J-4'].state, 'finished');
  assert.equal(b['w:J-6'].state, 'failed');
  assert.equal(b['w:J-5'].state, 'finished');
  assert.equal(runningCount([b['w:J-4'], b['w:J-5'], b['w:J-6'], b.orchestrator, b['c:Red']]), 0);
});

test('a waiting card is not running', () => {
  const waiting = {
    lanes: [
      { kind: 'coordinator', name: 'Wait', tasks: [{ task: 'T-9', title: 'x', state: 'waiting', waiting: { kind: 'date' }, steps: [] }] },
    ],
  };
  const d = deriveAgents(waiting, null, NOW);
  assert.equal(d.boxes[0].state, 'waiting');
  assert.equal(d.counts.running, 0);
});

test('a coordinator with an active task and no running job shows Running and counts', () => {
  const lone = { lanes: [{ kind: 'coordinator', name: 'Lone', tasks: [task('T-10', 'active', [step('J-8', 'succeeded')])] }] };
  const d = deriveAgents(lone, null, NOW);
  assert.equal(byId(d)['c:Lone'].state, 'running');
  assert.equal(d.counts.running, 1);
  assert.equal(runningCount(d.boxes), 1);
});

test('a coordinator that needs the owner or is stalled is not counted', () => {
  const ask = { ...task('T-11', 'active'), needs_owner: { question: 'Which one?', options: [], since: iso(5) } };
  const stuck = { ...task('T-12', 'active'), stalled: true };
  const d = deriveAgents(
    {
      lanes: [
        { kind: 'coordinator', name: 'Asker', tasks: [ask] },
        { kind: 'coordinator', name: 'Stuck', tasks: [stuck] },
      ],
    },
    null,
    NOW,
  );
  const b = byId(d);
  assert.notEqual(b['c:Asker'].state, 'running');
  assert.notEqual(b['c:Stuck'].state, 'running');
  assert.equal(d.counts.running, 0);
});

test('an idle top agent and idle coordinators alone make zero', () => {
  const quiet = { lanes: data.lanes.slice(0, 3) };
  const d = deriveAgents(quiet, null, NOW);
  assert.equal(d.boxes.length, 3);
  assert.equal(d.counts.running, 0);
});

test('a running top agent counts too', () => {
  const busy = { lanes: [{ kind: 'orchestrator', name: 'Top', tasks: [task('M-2', 'active', [step('J-7', 'running')])] }] };
  const d = deriveAgents(busy, null, NOW);
  assert.equal(byId(d).orchestrator.state, 'running');
  assert.equal(d.counts.running, 2);
});

test('an order for a task in a second top lane is left out, not an error', () => {
  const mission = { ...task('M-3', 'active'), children: ['T-13'] };
  const d = deriveAgents(
    {
      lanes: [
        { kind: 'orchestrator', name: 'Top', tasks: [mission] },
        { kind: 'orchestrator', name: 'Other', tasks: [task('T-13', 'active')] },
      ],
    },
    null,
    NOW,
  );
  assert.deepEqual(d.links, []);
});

test('runningCount copes with nothing', () => {
  assert.equal(runningCount(undefined), 0);
  assert.equal(runningCount([]), 0);
});
