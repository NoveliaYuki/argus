// What the Agents diagram is made of comes from outside: an answer that is not there, or not what it
// should be, makes no box and throws nothing, and an odd name stays inside its own address.

import { test } from 'node:test';
import assert from 'node:assert/strict';

// The pages' modules ask the window for its pointer and motion as they load.
/** @type {any} */ (globalThis).window = { matchMedia: () => ({ matches: false, addEventListener() {} }) };
const { deriveAgents } = await import('../../web/v3/agents-model.js');
const { unescaped } = await import('../../web/app/util.js');
const { shaped, rowsOf, PIPELINE, WORK, DOCS, GRAPH } = await import('../../web/v3/shapes.js');

const NOW = Date.parse('2026-12-28T12:00:00Z');
const derive = (/** @type {any} */ data, /** @type {any} */ work = null) => deriveAgents(data, work, NOW);
const lane = (/** @type {string} */ name, /** @type {any[]} */ tasks = [], kind = 'coordinator') => ({ name, kind, tasks });

test('no answer, or lanes that are no list, make an empty diagram', () => {
  for (const data of [null, undefined, {}, { lanes: null }, { lanes: 'North' }, { lanes: 3 }, { lanes: {} }]) {
    const d = derive(data);
    assert.deepEqual([d.boxes, d.links, d.counts.running, d.counts.needs], [[], [], 0, 0], JSON.stringify(data));
  }
});

test('vault requests that are no list, or from nobody in the diagram, make no line', () => {
  const lanes = [lane('Top', [], 'orchestrator'), lane('North')];
  for (const vault of [undefined, null, {}, { pending: null }, { pending: 'VR-1' }, { pending: { request: 'VR-1' } }]) {
    assert.deepEqual(derive({ lanes }, { vault }).links, [], JSON.stringify(vault));
  }
  const pending = [{ request: 'VR-1', requester: 'Nobody' }, { request: 'VR-2' }];
  assert.deepEqual(derive({ lanes }, { vault: { pending } }).links, []);
  assert.equal(derive({ lanes }, { vault: { pending: [{ request: 'VR-3', requester: 'North' }] } }).links.length, 1);
});

test('a task with nothing but its number, and times that are none, are taken', () => {
  const step = { job: 'J-1', status: 'running', started: 'yesterday', beat_age_s: 'soon' };
  const d = derive({ lanes: [lane('North', [{ task: 'T-1' }, { task: 'T-2', state: 'active', steps: [step] }])] });
  assert.deepEqual(
    d.boxes.map((b) => b.id),
    ['c:North', 'w:J-1'],
  );
  assert.equal(d.boxes[1].beat, null, 'a beat that is no number is none');
});

test('a mission whose task is in no lane, or is done, gives no order', () => {
  const top = lane('Top', [{ task: 'T-1', state: 'active', children: ['T-2', 'T-3', 'T-9'] }], 'orchestrator');
  const orders = (/** @type {string} */ state) =>
    derive({ lanes: [top, lane('North', [{ task: 'T-2', state }])] }).links.filter((l) => l.type === 'order');
  assert.equal(orders('done').length, 0);
  assert.equal(orders('cancelled').length, 0);
  assert.deepEqual(
    orders('active').map((l) => l.missions),
    [['T-1']],
  );
});

test('a hostile name is escaped in the address of its box and stays as it is in its name', () => {
  const name = '"><img src=x onerror=1>/../50%';
  const [box] = derive({ lanes: [lane(name)] }).boxes;
  assert.equal(box.name, name);
  assert.equal(box.href, 'coordinator/' + encodeURIComponent(name));
  assert.doesNotMatch(box.href.slice('coordinator/'.length), /["<>/ ]/);
  assert.equal(unescaped(box.href), 'coordinator/' + name, 'read once, it is the name again');
});

test('an address that is escaped wrongly stays as it is written', () => {
  for (const address of ['%', '100%', '%E0%A4%A', 'agents/coordinator/%zz', '%C3%28']) assert.equal(unescaped(address), address);
  assert.equal(unescaped('D%20e%2Ff'), 'D e/f');
  assert.equal(unescaped('a%2520b'), 'a%20b', 'once, not twice');
});

// Wrong shapes one level down: every list of an answer the Agents pages read, and every entry of it.
const WRONG = [null, 0, 'x', [], {}];
const good = {
  pipeline: () => ({
    lanes: [
      {
        ...lane(
          'Top',
          [
            {
              task: 'T-1',
              state: 'active',
              children: ['T-2'],
              after: ['T-9'],
              watches: [{ on: 'T-9' }],
              steps: [{ job: 'J-9', status: 'queued' }],
            },
          ],
          'orchestrator',
        ),
        vault: { pending: 0, passes: 0 },
        projects: ['demo'],
      },
      lane('North', [
        {
          task: 'T-2',
          state: 'active',
          needs_owner: { question: 'Which?', options: ['a', 'b'] },
          steps: [{ job: 'J-1', status: 'running' }],
        },
      ]),
    ],
  }),
  work: () => ({ vault: { pending: [{ request: 'VR-1', requester: 'North' }], passes: [{ pass: 'P-1' }] } }),
  task: () => ({
    done_means: [{ n: 1, text: 'one', met: true }],
    checks: ['make test'],
    history: [{ ts: '', actor: 'a', change: 'c' }],
    steps: [{ job: 'J-1', status: 'running' }],
    children: ['T-3'],
    after: ['T-9'],
    watches: [{ on: 'T-9' }],
    needs_owner: { options: ['a'] },
    waiting: { kind: 'job' },
    criteria: { met: 1, total: 2 },
    review: { badge: 'ok' },
    review_receipt: { counts: { nit: 1 } },
  }),
  job: () => ({
    journal: [{ note: 'n' }],
    result: {
      commits: ['abc', { sha: 'def', subject: 's' }],
      checks: [{ cmd: 'make', exit: 0 }],
      criteria: [{ n: 1, met: true, evidence: 'e' }],
      files_changed: ['a.go'],
      lessons: ['l'],
    },
    log_tail: { stdout: 'ok' },
  }),
  graph: () => ({ nodes: [{ id: 'n', kind: 'lesson' }] }),
};
const SHAPES = { pipeline: PIPELINE, work: WORK, ...DOCS, graph: GRAPH };

// Every place of an answer that holds a list or an object, as the keys that lead to it.
function places(/** @type {any} */ value, /** @type {(string | number)[]} */ at = []) {
  if (!value || typeof value !== 'object') return [];
  const inner = Object.entries(value).flatMap(([k, v]) => places(v, [...at, Array.isArray(value) ? Number(k) : k]));
  return at.length ? [at, ...inner] : inner;
}
const holder = (/** @type {any} */ value, /** @type {(string | number)[]} */ at) => at.slice(0, -1).reduce((v, k) => v[k], value);
const isObject = (/** @type {unknown} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);

test('an answer of the right shapes is taken as it is', () => {
  for (const [name, answer] of Object.entries(good)) assert.deepEqual(shaped(answer(), SHAPES[name]), answer(), name);
});

// What is written by hand, and the options, have rules of their own (below).
const byHand = (/** @type {string} */ name, /** @type {(string | number)[]} */ at) =>
  (name === 'job' && at[0] === 'result') || (name === 'task' && ['done_means', 'checks'].includes(String(at[0])));
// Whether that wrong value is still of the place: a list for a list, an object or "none" for a part.
const stays = (/** @type {boolean} */ isList, /** @type {unknown} */ wrong) =>
  isList ? Array.isArray(wrong) : isObject(wrong) || wrong === null;
// An empty object is no lane and no task: it has no name and no id.
const unknown = (/** @type {string} */ name, /** @type {(string | number)[]} */ at) =>
  name === 'pipeline' && ['lanes', 'tasks'].includes(String(at.at(-1)));
// The lists whose entries are held to the rules below.
const apart = (/** @type {string} */ name, /** @type {(string | number)[]} */ at) => byHand(name, at) || at.at(-1) === 'options';

test('a list that is no list, and a part that is no object, are left out', () => {
  for (const [name, answer] of Object.entries(good)) {
    for (const at of places(answer())) {
      const key = at.at(-1);
      if (typeof key !== 'string' || byHand(name, at)) continue;
      const isList = Array.isArray(holder(answer(), at)[key]);
      for (const wrong of WRONG) {
        const got = answer();
        holder(got, at)[key] = structuredClone(wrong);
        const left = holder(shaped(got, SHAPES[name]), at)[key];
        const where = name + ' ' + at.join('.') + ' = ' + JSON.stringify(wrong);
        assert.deepEqual(left, stays(isList, wrong) ? wrong : undefined, where);
      }
    }
  }
});

test('an entry that is not what its list is of is left out, and the others stay', () => {
  for (const [name, answer] of Object.entries(good)) {
    for (const at of places(answer()).filter((p) => Array.isArray(p.reduce((v, k) => v[k], answer())))) {
      if (apart(name, at)) continue;
      const list = at.reduce((v, k) => v[k], answer());
      const takesText = list.some((x) => typeof x === 'string');
      const takesObjects = list.some(isObject);
      for (const wrong of WRONG) {
        const got = answer();
        at.reduce((v, k) => v[k], got).unshift(structuredClone(wrong));
        const left = at.reduce((v, k) => v[k], shaped(got, SHAPES[name]));
        const kept = (takesText && typeof wrong === 'string') || (takesObjects && isObject(wrong) && !unknown(name, at));
        assert.deepEqual(left, kept ? [wrong, ...list] : list, name + ' ' + at.join('.') + ' [' + JSON.stringify(wrong) + ']');
      }
    }
  }
});

// The kinds a value written by hand may come as; none of these stops the page.
const BY_HAND = ['one line', '', 5, 0, true, null, [], ['a', 5, true, '', ['b'], { n: 1 }], { by: 'name' }];
const resultOf = (/** @type {string} */ key, /** @type {unknown} */ v) =>
  shaped({ result: { [key]: structuredClone(v) } }, DOCS.job).result[key];

test('a value written by hand stays as it was written', () => {
  for (const v of BY_HAND) {
    for (const key of ['lessons', 'files_changed', 'criteria', 'commits', 'checks', 'next']) {
      assert.deepEqual(resultOf(key, v), v, key + ' = ' + JSON.stringify(v));
    }
    assert.deepEqual(shaped({ checks: structuredClone(v) }, DOCS.task), { checks: v });
    assert.deepEqual(shaped({ done_means: structuredClone(v) }, DOCS.task), { done_means: v });
  }
  for (const result of ['one line', 5, ['a', null], null]) {
    assert.deepEqual(shaped({ result: structuredClone(result) }, DOCS.job), { result });
  }
});

test('of it only what would stop the page is left out', () => {
  const list = [null, 'a', 5, null];
  for (const key of ['commits', 'checks']) assert.deepEqual(resultOf(key, list), ['a', 5], key);
  assert.deepEqual(shaped({ done_means: [...list] }, DOCS.task), { done_means: ['a', 5] });
  // A record with a length passes for a list.
  assert.equal(resultOf('commits', { length: 2 }), undefined);
  assert.deepEqual(shaped({ done_means: { length: 2 } }, DOCS.task), {});
});

test('a list written by hand is drawn row by row, and a text or a number is a row', () => {
  const of = (/** @type {string} */ text) => ({ text });
  const rows = [{ text: 'a longer text' }, { text: '0' }, { n: 1 }];
  assert.deepEqual(rowsOf(['a longer text', 0, '', true, null, ['b'], { n: 1 }], of), rows);
  assert.deepEqual(rowsOf('one line', of), [{ text: 'one line' }]);
  assert.deepEqual(rowsOf(5, of), [{ text: '5' }]);
  for (const none of ['', true, null, undefined, [], { by: 'name' }]) assert.deepEqual(rowsOf(none, of), [], JSON.stringify(none));
});

test('an option is kept in words, and what has none is no option', () => {
  const options = () => ['a', 2, 0, false, ['b'], [{ toString: 1 }], null, {}, '', []];
  const said = ['a', '2', '0', 'false'];
  assert.deepEqual(shaped({ needs_owner: { options: options() } }, DOCS.task).needs_owner.options, said);
  const asks = { lanes: [{ name: 'North', tasks: [{ task: 'T-1', needs_owner: { options: options() } }] }] };
  assert.deepEqual(shaped(asks, PIPELINE).lanes[0].tasks[0].needs_owner.options, said);
  for (const lone of ['yes', 2]) assert.deepEqual(shaped({ needs_owner: { options: lone } }, DOCS.task).needs_owner, {});
});

test('with a wrong list or entry anywhere the diagram is still drawn, of what is good', () => {
  const ids = (/** @type {any} */ d) => d.boxes.map((/** @type {any} */ b) => b.id);
  const drawn = (/** @type {any} */ data, /** @type {any} */ work) => derive(shaped(data, PIPELINE), shaped(work, WORK));
  const open = (/** @type {any} */ d) => d.boxes.map((/** @type {any} */ b) => b.openTasks);
  const whole = drawn(good.pipeline(), good.work());
  assert.deepEqual(ids(whole), ['orchestrator', 'c:North', 'w:J-1']);
  for (const name of ['pipeline', 'work']) {
    for (const at of places(good[name]())) {
      for (const wrong of WRONG) {
        for (const how of ['in place', 'as one more entry']) {
          const answers = { pipeline: good.pipeline(), work: good.work() };
          const target = at.reduce((v, k) => v[k], answers[name]);
          if (how === 'in place') holder(answers[name], at)[at.at(-1) ?? ''] = structuredClone(wrong);
          else if (Array.isArray(target)) target.unshift(structuredClone(wrong));
          else continue;
          const where = [name, at.join('.'), JSON.stringify(wrong), how].join(' ');
          const d = drawn(answers.pipeline, answers.work);
          if (how === 'in place') continue; // what was put in place of is gone; nothing is thrown
          assert.deepEqual(ids(d), ids(whole), where);
          assert.deepEqual(d.counts, whole.counts, where);
          assert.deepEqual(open(d), open(whole), where);
          assert.equal(d.links.length >= whole.links.length, true, where);
        }
      }
    }
  }
});

test('the answers that stopped the page: a lane that is nothing, tasks that are an object, a request that is nothing', () => {
  const data = { lanes: [null, { name: 'South', kind: 'coordinator', tasks: {} }, ...good.pipeline().lanes] };
  const work = { vault: { pending: [null, ...good.work().vault.pending] } };
  const d = derive(shaped(data, PIPELINE), shaped(work, WORK));
  assert.deepEqual(d.boxes.map((b) => b.id).sort(), ['c:North', 'c:South', 'orchestrator', 'w:J-1']);
  assert.equal(d.counts.running, 3);
  assert.equal(d.links.filter((l) => l.type === 'vault').length, 1);
});

test('a lane without a name and a task without an id are no card and are not counted', () => {
  const unnamed = [{}, { kind: 'coordinator' }, { name: '', kind: 'coordinator' }, { name: 5, tasks: [] }];
  const asks = { state: 'needs_owner', needs_owner: { question: 'Which?' }, steps: [{ job: 'J-7', status: 'running' }] };
  const data = good.pipeline();
  for (const l of data.lanes) l.tasks.push(...[{}, asks, { ...asks, task: '' }, { ...asks, task: 7 }]);
  data.lanes.push(.../** @type {any[]} */ (unnamed));
  const got = shaped(data, PIPELINE);
  assert.deepEqual(got, good.pipeline());
  const d = derive(got, null);
  assert.deepEqual(d.counts, derive(good.pipeline(), null).counts);
  assert.deepEqual(
    d.boxes.map((b) => [b.id, b.openTasks]),
    [
      ['orchestrator', 1],
      ['c:North', 1],
      ['w:J-1', undefined],
    ],
  );
});

test('the top lane uses its own name and falls back to Orchestrator when unnamed', () => {
  const [named] = derive({ lanes: [lane('Conductor', [], 'orchestrator')] }).boxes;
  assert.deepEqual(
    [named.id, named.type, named.name, named.role, named.href],
    ['orchestrator', 'orchestrator', 'Conductor', 'Conductor', 'orchestrator'],
  );
  const [other] = derive({ lanes: [lane('Dispatcher', [], 'orchestrator')] }).boxes;
  assert.deepEqual(
    [other.id, other.type, other.name, other.role, other.href],
    ['orchestrator', 'orchestrator', 'Dispatcher', 'Dispatcher', 'orchestrator'],
  );
  const [unnamed] = derive({ lanes: [lane('', [], 'orchestrator')] }).boxes;
  assert.deepEqual(
    [unnamed.id, unnamed.type, unnamed.name, unnamed.role, unnamed.href],
    ['orchestrator', 'orchestrator', 'Orchestrator', 'Orchestrator', 'orchestrator'],
  );
});
