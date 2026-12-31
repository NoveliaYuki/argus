// What the Memory page takes from outside: the monitor's answers, the address, the search text and the
// stored settings. Each is given something malformed and something hostile. No page: only what needs none.
// Run with: node --test test/unit

import assert from 'node:assert/strict';
import { test } from 'node:test';

const stored = new Map();
globalThis.localStorage = /** @type {any} */ ({
  getItem: (k) => stored.get(k) ?? null,
  setItem: (k, v) => stored.set(k, String(v)),
});

const { ingest, wholeNote, foundIn, matchesIn, storedSettings, addressParts, ticksOf, addressOf, chainIds, modeWords } =
  await import('../../web/v3/memory/notes.js');
const { api, getJSON, registerAuthors, authorStyle, AUTHOR_SHAPES, kindOf } = await import('../../web/v3/memory/common.js');

// What the reader's Markdown asks of the page's document, and nothing else: there is no way in for markup.
class Node {
  constructor(tag, text) {
    this.tag = tag;
    this.text = text;
    this.attributes = {};
    this.childNodes = [];
  }
  append(...nodes) {
    this.childNodes.push(...nodes.map((n) => (typeof n === 'string' ? new Node('#text', n) : n)));
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
}
globalThis.Node = /** @type {any} */ (Node);
globalThis.document = /** @type {any} */ ({
  createElement: (tag) => new Node(tag),
  createDocumentFragment: () => new Node('#fragment'),
  createTextNode: (text) => new Node('#text', text),
});
const { renderMarkdown } = await import('../../web/v3/memory/reader.js');
const all = (n) => [n, ...n.childNodes.flatMap(all)];

// What a field may hold that the page expects no such thing in; none of them can be written as text safely.
const WRONG = /** @type {unknown[]} */ ([undefined, null, 0, 5, true, [], ['x'], {}, { toString: 1 }, { toString: null, valueOf: null }]);
const FIELDS = ['title', 'kind', 'namespace', 'scope', 'owner', 'date', 'confidence', 'status', 'task', 'topic', 'stamp', 'excerpt'];
const keep = (key, raw) => stored.set('agent-monitor.' + key, raw);
const markup = '<img src=x onerror=alert(1)>';

/** Answers every request with one status and body, and notes what was asked. */
function monitor(status, body) {
  const asked = [];
  globalThis.fetch = /** @type {any} */ (
    async (url) => {
      asked.push(url);
      return { ok: status < 300, status, json: async () => JSON.parse(body) };
    }
  );
  return asked;
}

test('a graph of the wrong shape holds no notes', () => {
  for (const g of [{}, { nodes: 'x', edges: 'y' }, { nodes: {}, edges: 7 }, { nodes: [null, 1, 'n', {}, { id: 7 }] }]) {
    const d = ingest(g);
    assert.deepEqual([d.nodes, d.edges], [[], []], JSON.stringify(g));
  }
});

test('a hostile graph gives notes of plain texts and links only between them', () => {
  const d = ingest({
    nodes: [{ id: 'a-1', title: markup, kind: markup, owner: { toString: null, valueOf: () => markup }, date: 0, task: 0 }, { id: 'b-2' }],
    edges: [null, { from: 'a-1', to: 'a-1' }, { from: 'a-1', to: 'nowhere' }, { from: 'a-1', to: 'b-2', type: 'supersedes' }],
  });
  assert.equal(d.nodes[0].title, markup); // written to the page as text only
  assert.equal(d.nodes[0].kind, 'lesson');
  assert.deepEqual([d.nodes[0].date, d.nodes[0].task, d.nodes[1].owner], ['', '', 'unknown']);
  assert.equal(d.edges.length, 1);
});

test('a note of the graph with a field of any wrong type is held as plain texts', () => {
  for (const field of FIELDS)
    for (const value of WRONG) {
      const [n] = ingest({ nodes: [{ id: 'a-1', [field]: value }] }).nodes;
      for (const [key, held] of Object.entries(n)) assert.equal(typeof held, 'string', `${field} ${JSON.stringify(value)}: ${key}`);
    }
});

test('a whole note with a field of any wrong type is held as plain texts too', () => {
  const whole = { id: 'a-1', body: 'The text.', title: 'Invented', kind: 'lesson', owner: 'Alder', date: '2026-03-05', links: [] };
  const more = ['quote', 'source', 'saved_at', 'superseded_by', 'supersedes', 'review_date', 'expires', 'links'];
  for (const field of [...FIELDS, ...more])
    for (const value of [...WRONG, 'x']) {
      const n = wholeNote({ ...whole, [field]: value }, 'a-1');
      for (const [key, held] of Object.entries(n)) assert.equal(typeof held, 'string', `${field} ${JSON.stringify(value)}: ${key}`);
      assert.ok(n.title && n.kind && n.owner && n.status && n.confidence, field);
      assert.ok(AUTHOR_SHAPES.includes(authorStyle(n.owner).shape), field);
    }
  const n = wholeNote({ ...whole, kind: 'a-kind-of-tomorrow', quote: 'As said.' }, 'a-1');
  assert.deepEqual([n.kind, n.quote, n.owner, n.date, n.title], ['a-kind-of-tomorrow', 'As said.', 'Alder', '2026-03-05', 'Invented']);
});

test('an answer that is another note, or has no body, is no note', () => {
  for (const answer of [
    null,
    'x',
    7,
    {},
    [],
    { id: 'b-2', body: 'x' },
    { id: 5, body: 'x' },
    ...WRONG.map((body) => ({ id: 'a-1', body })),
  ])
    assert.throws(
      () => wholeNote(answer, 'a-1'),
      { message: "The monitor's answer is not readable.", status: 200 },
      JSON.stringify(answer),
    );
});

test('a kind or a search mode named like a part of every object is none', () => {
  for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.equal(ingest({ nodes: [{ id: 'a-1', kind: name }] }).nodes[0].kind, 'lesson', name);
    assert.equal(kindOf(name), undefined, name);
    assert.equal(modeWords(name), name);
  }
  assert.equal(modeWords('semantic'), 'By meaning');
});

test('a chain that runs in a circle ends', () => {
  const nodes = ['a', 'b', 'c'].map((id) => ({ id }));
  const edges = [
    ['a', 'b'],
    ['b', 'c'],
    ['c', 'a'],
  ].map(([from, to]) => ({ from, to, type: 'supersedes' }));
  assert.equal(new Set(chainIds('a', ingest({ nodes, edges }).adj)).has('a'), true);
});

test('a search answer of the wrong shape or with unknown ids finds nothing', () => {
  const byId = new Map([['a-1', {}]]);
  for (const results of [undefined, 'x', {}, [null, 0, {}, { id: 'other' }, { id: '__proto__' }]])
    assert.deepEqual(foundIn({ results }, byId).found, []);
  assert.equal(foundIn({ results: Array(60).fill({ id: 'other' }) }, byId).full, true);
  const note = /** @type {any} */ ({ id: 'a-1', status: 'active' });
  const matched = matchesIn([{ id: 'a-1', score: markup }], new Map([['a-1', note]]));
  assert.equal(matched.scores.get('a-1'), 0);
});

test('an answer that is no JSON object is refused', async () => {
  for (const body of ['<html>', '"text"', 'null', '7']) {
    monitor(200, body);
    await assert.rejects(getJSON('x'), /./, body);
  }
  monitor(500, JSON.stringify({ error: markup }));
  await assert.rejects(getJSON('x'), { message: markup, status: 500, lost: false }); // shown as text
  monitor(502, '<html>');
  await assert.rejects(getJSON('x'), { lost: true });
});

test('a search text and a note id cannot leave their place in the request', async () => {
  const asked = monitor(200, '{}');
  await api.search('a&semantic=1#/../x', false);
  await api.note('../../session?x=1');
  assert.deepEqual(asked, ['api/v3/memory/search?q=a%26semantic%3D1%23%2F..%2Fx', 'api/v3/memory/note/..%2F..%2Fsession%3Fx%3D1']);
  assert.throws(() => api.search('\ud800', false), URIError); // half a character is never sent
});

test('an address ticks only the statuses there are', () => {
  for (const sub of [undefined, '', '////', 'show=', 'status=', 'show=expired']) assert.equal(addressParts(sub).id, '');
  assert.deepEqual(ticksOf('status='), []);
  assert.deepEqual(ticksOf(`status=${markup},__proto__,constructor,expired,expired,active`), ['active', 'expired']);
  assert.deepEqual(ticksOf('show=superseded,expired'), []); // what an older page wrote ticks nothing
  assert.equal(addressOf(null, new Set([markup, 'expired'])), '#/memory/status=expired');
});

test('settings that are no settings read as the page chooses', () => {
  const usual = { view: 'map', semantic: false, left: true, right: true, status: [], links: 'chains' };
  for (const raw of ['{', '"x"', '[]', 'null', JSON.stringify(markup), '{"__proto__":{}}']) {
    for (const key of ['view', 'semantic', 'left', 'right', 'status', 'links']) keep('v3.memory.' + key, raw);
    assert.deepEqual(storedSettings(), usual, raw);
  }
});

test('kept authors that are no names are passed over', () => {
  for (const raw of ['{', '{"length":3}', '7', JSON.stringify([null, 1, {}, ['x']])]) {
    keep('v3.memory.authors', raw);
    registerAuthors([]);
  }
  keep('v3.memory.authors', JSON.stringify(['__proto__', 'constructor']));
  registerAuthors([{ owner: 'toString' }]);
  for (const owner of ['__proto__', 'constructor', 'toString', markup]) assert.ok(AUTHOR_SHAPES.includes(authorStyle(owner).shape), owner);
});

test('a note body that is no text, or holds markup and scripts, makes only the text and safe links', () => {
  for (const body of [undefined, null, 0, {}, '```', '|', '> ', '- ']) assert.equal(renderMarkdown(body).tag, 'div');
  const links = '[a](javascript:alert(1)) [b](data:text/html,x) [c](//example.org) [d](https://example.org/x) [e](#/usage)';
  const made = all(renderMarkdown(`<script>x</script>\n\n# ${markup}\n\n${links}`));
  assert.deepEqual([...new Set(made.map((n) => n.tag))].sort(), ['#fragment', '#text', 'a', 'div', 'h3', 'p']);
  assert.deepEqual(
    made.filter((n) => n.tag === 'a').map((n) => n.attributes.href),
    ['https://example.org/x', '#/usage'],
  );
});
