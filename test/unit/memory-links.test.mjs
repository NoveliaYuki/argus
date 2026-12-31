// Memory note connections: which edges the map draws by strength, what rests in each mode, what the
// pointer on a note lights, and which way a replacement's arrow points.
// Run with: node --test test/unit

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  LINK_MODES,
  UNLIT,
  brightness,
  ends,
  focusOf,
  linksMode,
  mapEdges,
  neighbours,
  previewEdges,
  restingEdges,
  selectionEdges,
} from '../../web/v3/memory/links.js';

const edge = (from, to, type) => ({ from, to, type });
// c replaced b, which replaced a; b names d; d shares a task with e; a has f's topic.
const EDGES = [
  edge('a', 'f', 'same_topic'),
  edge('d', 'e', 'same_task'),
  edge('b', 'd', 'mentions'),
  edge('b', 'a', 'supersedes'),
  edge('c', 'b', 'supersedes'),
  edge('c', 'b', 'mentions'),
  edge('a', 'z', 'some_new_type'),
];
const said = (edges) => edges.map((e) => `${e.from}>${e.to} ${e.type}`).sort();

test('the map draws no same_topic or unknown edge, and one for each two notes: the strongest', () => {
  assert.deepEqual(said(mapEdges(EDGES)), ['b>a supersedes', 'b>d mentions', 'c>b supersedes', 'd>e same_task']);
  assert.deepEqual(said(mapEdges([edge('a', 'b', 'mentions'), edge('b', 'a', 'mentions')])), ['a>b mentions']);
});

test('at rest: nothing with Off, replacements with Chains, mentions too with Strong', () => {
  const links = mapEdges(EDGES);
  assert.deepEqual(restingEdges(links, 'off'), []);
  assert.deepEqual(said(restingEdges(links, 'chains')), ['b>a supersedes', 'c>b supersedes']);
  assert.deepEqual(said(restingEdges(links, 'strong')), ['b>a supersedes', 'b>d mentions', 'c>b supersedes']);
});

test('a kept value that is no mode reads as Chains', () => {
  assert.deepEqual(
    LINK_MODES.map((m) => linksMode(m.key)),
    ['off', 'chains', 'strong'],
  );
  for (const v of [undefined, null, '', 'all', 3, {}]) assert.equal(linksMode(v), 'chains');
});

test('connected notes: the whole chain both ways, and one step of the others', () => {
  const links = mapEdges(EDGES);
  assert.deepEqual([...neighbours('a', links)].sort(), ['b', 'c']);
  assert.deepEqual([...neighbours('b', links)].sort(), ['a', 'c', 'd']);
  assert.deepEqual([...neighbours('d', links)].sort(), ['b', 'e']);
  assert.deepEqual([...neighbours('f', links)], []);
  assert.deepEqual(said(previewEdges('a', links)), ['b>a supersedes', 'c>b supersedes']);
  assert.deepEqual(said(previewEdges('d', links)), ['b>d mentions', 'd>e same_task']);
});

test('a chain that runs in a circle ends', () => {
  const links = mapEdges([edge('b', 'a', 'supersedes'), edge('c', 'b', 'supersedes'), edge('a', 'c', 'supersedes')]);
  assert.deepEqual([...neighbours('a', links)].sort(), ['b', 'c']);
});

test('with a chosen note: its own lines, the lit replacements and those pointed at', () => {
  const links = mapEdges(EDGES);
  const lit = (id) => ['d', 'b', 'e'].includes(id);
  assert.deepEqual(said(selectionEdges('d', links, lit, [null, null])), ['b>d mentions', 'd>e same_task']);
  assert.deepEqual(said(selectionEdges('d', links, lit, ['a', null])), ['b>a supersedes', 'b>d mentions', 'd>e same_task']);
});

test('a replacement is pointed to from the note it replaces', () => {
  assert.deepEqual(ends(edge('newer', 'older', 'supersedes')), { tail: 'older', head: 'newer' });
  assert.deepEqual(ends(edge('a', 'b', 'mentions')), { tail: 'a', head: 'b' });
});

test('what stands out: the chosen note, else the one pointed at, never a crowd mark', () => {
  const items = new Map(['a', 'b', 'c', 'f'].map((id) => [id, { crowd: 0, out: false }]));
  const S = { selected: null, hover: null, items, linkedSet: new Set(), links: mapEdges(EDGES) };
  assert.equal(focusOf(S).dim, 0);
  const preview = focusOf({ ...S, hover: 'a' });
  assert.equal(preview.dim, UNLIT.preview);
  assert.deepEqual(['a', 'b', 'c', 'f'].map(preview.lit), [true, true, true, false]);
  const chosen = focusOf({ ...S, selected: 'f', hover: 'a' });
  assert.equal(chosen.dim, UNLIT.selected);
  assert.deepEqual(['a', 'f'].map(chosen.lit), [false, true]);
  items.set('a', { crowd: 3, out: false });
  assert.equal(focusOf({ ...S, hover: 'a' }).dim, 0);
});

test('the preview dims less than a choice, and a search dims what stands out too', () => {
  assert.ok(UNLIT.preview > UNLIT.selected && UNLIT.preview >= 0.22 && UNLIT.preview <= 0.28);
  assert.equal(brightness(UNLIT.preview, false, false), 0.25);
  assert.equal(brightness(UNLIT.selected, false, true), 0.12);
  assert.equal(brightness(UNLIT.selected, true, true), 0.25);
  assert.equal(brightness(0, false, false), 1);
});
