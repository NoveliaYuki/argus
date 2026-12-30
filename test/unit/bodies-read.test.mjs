// A stream event or an answer whose body is JSON but no object (null, a number,
// a list) is passed over or refused at each place that reads one, and a section
// says when its stream brings its list. On a stand-in page that takes every
// call, on invented text. Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';

/** Every element made on the stand-in page. */
const made = /** @type {any[]} */ ([]);

// A thing that has whatever is asked of it, and keeps what is set on it.
function anything() {
  const kept = /** @type {Record<PropertyKey, any>} */ ({});
  return /** @type {any} */ (
    new Proxy(function () {}, {
      get(_, key) {
        if (key in kept) return kept[key];
        if (key === 'then') return undefined;
        if (key === Symbol.toPrimitive) return () => '';
        if (key === Symbol.iterator) return function* () {};
        return (kept[key] = anything());
      },
      set(_, key, value) {
        kept[key] = value;
        return true;
      },
      apply: () => anything(),
    })
  );
}

const streams = /** @type {Stream[]} */ ([]);
class Stream {
  static CLOSED = 2;
  constructor() {
    this.readyState = 1;
    this.heard = /** @type {Record<string, (e: { data: string }) => void>} */ ({});
    streams.push(this);
  }
  addEventListener(name, fn) {
    this.heard[name] = fn;
  }
  close() {
    this.readyState = 2;
  }
}

const page = anything();
page.hidden = false;
page.createElement = () => {
  const node = anything();
  made.push(node);
  return node;
};
Object.assign(globalThis, {
  window: anything(),
  document: page,
  Node: class {},
  EventSource: Stream,
  fetch: async (url) =>
    new Response(String(url).endsWith('/api/session') ? '{"token":"t"}' : sentBack, { headers: { 'Content-Type': 'application/json' } }),
  localStorage: anything(),
  getComputedStyle: () => anything(),
  MutationObserver: class {
    observe() {}
    disconnect() {}
  },
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  IntersectionObserver: class {
    observe() {}
    disconnect() {}
  },
  matchMedia: () => anything(),
  location: anything(),
  history: anything(),
  requestAnimationFrame: () => 0,
  setTimeout: () => 0,
  setInterval: () => 0,
});
Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });

const last = () => /** @type {Stream} */ (streams.at(-1));
let sentBack = 'null';
const BODIES = ['null', '5', '"text"', '[1]', 'not JSON'];

const { parseRecord, asRecord } = await import('../../web/app/util.js');
const store = await import('../../web/app/store.js');
const logs = await import('../../web/sections/containers-log.js');
const { watch, createStacks } = await import('../../web/sections/stacks.js');
const { createStream } = await import('../../web/sections/prdata.js');
const { takeView, streamBroke, closeStream } = await import('../../web/sections/containers.js');
const { addRepo, loadDetect } = await import('../../web/sections/stacks.js');
const { act } = await import('../../web/sections/stacks-list.js');
const { run } = await import('../../web/sections/stacks-form.js');
const { fetchDraft, lookAgain } = await import('../../web/sections/prdata.js');
const { createCompare, lostServer } = await import('../../web/sections/prcompare.js');
const { readUsage } = await import('../../web/v3/usage/usage.js');
const { readSystem } = await import('../../web/v3/system/system.js');
const { answerOf } = await import('../../web/app/shell.js');
const status = await import('../../web/app/status.js');
const { createLessons } = await import('../../web/v3/data.js');
const { post } = await import('../../web/v3/answers.js');

test('only an object is read from a body', () => {
  for (const body of BODIES) assert.equal(parseRecord(body), null, body);
  assert.deepEqual(parseRecord('{"a":1}'), { a: 1 });
});

test('a stream event that is no object reaches its handlers as none', () => {
  const got = [];
  store.onStream('work', (data) => got.push(data));
  store.start();
  const source = last();
  for (const body of BODIES) source.heard.work({ data: body });
  assert.deepEqual(
    got,
    BODIES.map(() => null),
  );
});

test('teams of a snapshot that is no list, or no records, are left out', () => {
  store.start();
  const source = last();
  const take = (teams) => {
    source.heard.snapshot({ data: JSON.stringify({ bots: [], teams }) });
    return /** @type {any} */ (store.store.snapshot);
  };
  for (const bad of [null, 5, 'text', {}, { length: 1 }]) assert.ok(!('teams' in take(bad)), JSON.stringify(bad));
  const team = { project: 'lamp', key: 'lamp' };
  assert.deepEqual(take([null, 5, 'text', [1], team]).teams, [team]);
});

test('an answer that has to be an object is refused when it is none', () => {
  for (const bad of [null, 5, 'text', [1]]) assert.throws(() => asRecord(bad), /not readable/, JSON.stringify(bad));
  const ok = { ok: true };
  assert.equal(asRecord(ok), ok);
});

const UNREADABLE = "The monitor's answer is not readable.";
const NO_OBJECTS = [null, 5, 'text', [1]];
/** Lets what waits on promises run; the stand-in's timers never fire. */
const settled = () => new Promise((r) => setImmediate(r));
/** Whether an element made since `from` says that an answer is not readable. */
const saidSince = (from) => made.slice(from).some((node) => node.textContent === UNREADABLE);

test('a session token is not taken from an answer that is no object', async () => {
  for (const body of ['null', '5', '[1]']) {
    const real = globalThis.fetch;
    globalThis.fetch = async () => new Response(body, { headers: { 'Content-Type': 'application/json' } });
    try {
      await assert.rejects(store.token(), /not readable/, body);
    } finally {
      globalThis.fetch = real;
    }
  }
});

test('an answer to adding, reading, running or stopping a stack that is no object is said', async () => {
  for (const body of NO_OBJECTS) {
    const p = anything();
    p.app.action = p.app.fetchJSON = async () => body;
    const go = { disabled: false };
    let from = made.length;
    await addRepo(p, /** @type {any} */ ({ url: anything(), ref: anything(), err: anything(), go }));
    assert.equal(go.disabled, false, 'add ' + JSON.stringify(body));
    assert.ok(saidSince(from), 'add ' + JSON.stringify(body));

    from = made.length;
    await loadDetect(p, 'lantern');
    assert.ok(saidSince(from), 'detect ' + JSON.stringify(body));

    from = made.length;
    await act(p, /** @type {any} */ ({ name: 'lantern' }), 'stop', anything());
    assert.ok(saidSince(from), 'stop ' + JSON.stringify(body));

    from = made.length;
    const form = { d: { name: 'lantern' }, dockerfile: true, vars: {} };
    await run(/** @type {any} */ ({ p, form, review: anything() }));
    assert.ok(saidSince(from), 'run ' + JSON.stringify(body));
  }
});

// The draft pages' own, with what a reading of theirs takes.
const draftPage = (answer) =>
  /** @type {any} */ ({
    app: { fetchJSON: async () => answer, answerOf },
    details: new Map(),
    misses: { forget: () => {}, waits: () => false },
    route: { id: 'd1' },
    shown: true,
    loading: '',
    listing: 'kept',
    render: () => {},
  });

test('a draft whose answer is no object is shown as one that could not be read', async () => {
  for (const body of NO_OBJECTS) {
    const P = draftPage(body);
    await fetchDraft(P, 'd1', 'v1');
    assert.equal(P.details.get('d1').answer?.title, 'This draft could not be read', JSON.stringify(body));
  }
});

test('a second list of drafts that is no object is not taken, and is told', async () => {
  status.openThing('pr-previews/draft', 'd1');
  for (const body of NO_OBJECTS) {
    status.readResult('pr-previews/draft', '', 'd1');
    const P = draftPage(body);
    P.away = { id: 'd1', said: false };
    await lookAgain(P, P.away);
    assert.equal(P.listing, 'kept', JSON.stringify(body));
    assert.ok(status.readFailures('pr-previews').includes(UNREADABLE), JSON.stringify(body));
  }
  status.openThing('pr-previews/draft', '');
});

test('a comparison that cannot be read is shown as failed, a lost server is not', async () => {
  assert.equal(lostServer(/** @type {any} */ (new TypeError('Failed to fetch'))), true);
  assert.equal(lostServer(/** @type {any} */ ({ status: 503 })), true);
  assert.equal(lostServer(/** @type {any} */ (new SyntaxError('Unexpected token'))), false);
  const lost = () => Promise.reject(new TypeError('Failed to fetch'));
  const half = () => Promise.reject(new SyntaxError('Unexpected end of JSON input'));
  for (const [name, fetchJSON, title] of /** @type {[string, () => Promise<unknown>, string | undefined][]} */ ([
    ...NO_OBJECTS.map((body) => [JSON.stringify(body), async () => body, 'It could not be loaded']),
    ['half an answer', half, 'It could not be loaded'],
    ['no answer', lost, undefined],
  ])) {
    let shown;
    const app = { fetchJSON, answerOf, lostState: (_, answer) => (shown = answer.title) };
    const c = createCompare(/** @type {any} */ ({ app, rerender: () => {}, filesView: anything() }));
    const draft = /** @type {any} */ ({ id: 'd1', version: 'v1' });
    const route = /** @type {any} */ ({ tab: 'files', query: { base: 'main', compare: 'lantern' } });
    c.filesPanel(draft, route);
    await settled();
    c.filesPanel(draft, route);
    assert.equal(shown, title, name);
  }
});

test('an answer that is no graph is a failed reading of the lessons', async () => {
  status.openThing('agents/lessons', 'north');
  const lines = [];
  const lessons = createLessons({ box: () => null, none: (text) => (lines.push(text), anything()), every: 60000 });
  for (const body of ['null', '5', '"text"', '[1]', '{}', '{"nodes":5}']) {
    sentBack = body;
    status.readResult('agents/lessons', '', 'north');
    lessons.stop();
    await lessons.show('north', new Set());
    assert.ok(status.readFailures('agents').includes(UNREADABLE), body);
    assert.equal(lines.at(-1), `Memory is not available here (${UNREADABLE.slice(0, -1)}).`, body);
  }
  for (const body of ['{"nodes":[]}', '{"nodes":null}']) {
    sentBack = body;
    lessons.stop();
    await lessons.show('north', new Set());
    assert.ok(!status.readFailures('agents').includes(UNREADABLE), body);
  }
  lessons.stop();
  status.openThing('agents/lessons', '');
});

test('Usage and System take no numbers from an answer that is no object', async () => {
  for (const [name, read] of /** @type {[string, typeof readUsage][]} */ ([
    ['usage', readUsage],
    ['system', /** @type {any} */ ((view, weeks, update, draw) => readSystem(view, weeks, update, draw))],
  ])) {
    for (const body of ['null', '5', '[1]']) {
      sentBack = body;
      const view = /** @type {any} */ ({ data: null, loadError: '' });
      let taken = 0;
      let drawn = 0;
      await read(
        view,
        /** @type {any} */ ({ read() {}, under: () => null }),
        () => taken++,
        () => drawn++,
      );
      assert.equal(view.loadError, UNREADABLE, name + ' ' + body);
      assert.deepEqual([view.data, taken, drawn], [null, 0, 1], name + ' ' + body);
    }
  }
});

// What a section keeps has no age while its stream brings it, whatever else
// fails; once the stream stops it has one.
function age(key) {
  status.readResult(key, 'a Refresh failed');
  const since = status.unreadSince(key.split('/')[0]);
  status.readResult(key, '');
  return since > 0;
}

test('the list of containers vouches from its first view to the end of its stream', () => {
  for (const [name, end] of /** @type {[string, (p: any) => void][]} */ ([
    ['closed', closeStream],
    ['broken', (p) => streamBroke(p, /** @type {any} */ ({ readyState: 0 }))],
  ])) {
    const p = anything();
    p.app.store.snapshot = null; // nothing to draw yet
    takeView(p, '{"groups":[],"containers":[]}');
    assert.equal(age('containers/list'), false, name + ': while it brings the list');
    end(p);
    assert.equal(age('containers/list'), true, name + ': after it');
  }
});

test('the list of drafts vouches from its first list to the end of its stream', () => {
  for (const end of ['disconnect', 'error']) {
    const P = anything();
    Object.assign(P, { shown: true, listing: null });
    const stream = createStream(P);
    stream.connect();
    const source = last();
    source.heard.drafts({ data: '{"drafts":[]}' });
    assert.equal(age('pr-previews/list'), false, end + ': while it brings the list');
    if (end === 'error') source.heard.error(/** @type {any} */ ({}));
    else stream.disconnect();
    assert.equal(age('pr-previews/list'), true, end + ': after it');
    stream.disconnect();
  }
});

test('an answer to a question that cannot be read is not left as sending', async () => {
  for (const body of ['null', '5', '[1]']) {
    sentBack = body;
    const said = await post({ task: 'T-1' });
    assert.equal(said.ok, false, body);
    assert.match(said.message, /not readable/, body);
  }
});

test('a list of stacks that is no object leaves the panel closed', async () => {
  for (const body of [null, 5, [1]]) {
    const trigger = createStacks(/** @type {any} */ ({ app: { fetchJSON: async () => body }, mount: anything() }));
    await trigger.refresh();
    assert.equal(trigger.enabled, false, JSON.stringify(body));
  }
});

test('a log passes over such lines, and such an end ends it', () => {
  const view = anything();
  Object.assign(view, { view: null, logId: '', rows: new Map(), busy: new Map(), shown: true, app: { now: () => 0 } });
  for (const body of BODIES) {
    const log = logs.createLog(view);
    view.logId = '';
    logs.openLog(log, 'lantern');
    const source = last();
    source.heard.lines({ data: body });
    source.heard.end({ data: body });
    assert.equal(log.ended, true, body);
    assert.equal(log.es, null, body);
  }
});

test('a run of a stack whose end cannot be read is not left as running', () => {
  for (const body of BODIES) {
    const p = anything();
    Object.assign(p, { es: null, runningOp: '', watching: '', panel: null, onChange: null });
    p.app.fetchJSON = async () => ({ enabled: true, stacks: [] });
    const from = made.length;
    watch(p, { op: 'op-1', title: 'Building', name: 'lantern', after: () => {}, back: () => {} });
    const source = last();
    source.heard.output({ data: body });
    source.heard.done({ data: body });
    assert.equal(p.runningOp, '', body);
    assert.equal(p.es, null, body);
    assert.equal(source.readyState, Stream.CLOSED, body);
    assert.ok(
      made.slice(from).some((node) => node.dataset.state === 'failed'),
      body,
    );
  }
});

test('the list of containers passes over such a view', () => {
  const view = { log: {}, stacks: {} };
  for (const body of BODIES) {
    const p = /** @type {any} */ ({ ...view, view: 'kept', unanswered: true });
    takeView(p, body);
    assert.equal(p.view, 'kept', body);
    assert.equal(p.unanswered, true, body);
  }
});

test('the list of drafts passes over such a list', () => {
  const P = anything();
  Object.assign(P, { shown: true, listing: 'kept', unanswered: true });
  createStream(P).connect();
  const source = last();
  for (const body of BODIES) source.heard.drafts({ data: body });
  assert.equal(P.listing, 'kept');
  assert.equal(P.unanswered, true);
});
