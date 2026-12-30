// Memory author aliases: in-place migration of stored authors, duplicate removal,
// order preservation, canonical lookups, and server payload wiring.
// Run with: node --test test/unit

import assert from 'node:assert/strict';
import { test } from 'node:test';

const AUTHORS_KEY = 'agent-monitor.v3.memory.authors';
let seq = 0;

async function fresh(initial) {
  const stored = new Map();
  if (initial !== undefined) stored.set(AUTHORS_KEY, JSON.stringify(initial));
  globalThis.localStorage = /** @type {any} */ ({
    getItem: (k) => stored.get(k) ?? null,
    setItem: (k, v) => stored.set(k, String(v)),
  });
  const tag = `?case=${++seq}`;
  const common = await import(`../../web/v3/memory/common.js${tag}`);
  const notes = await import(`../../web/v3/memory/notes.js${tag}`);
  const kept = () => {
    const raw = stored.get(AUTHORS_KEY);
    return raw == null ? null : JSON.parse(raw);
  };
  return { ...common, ingest: notes.ingest, signatureOf: notes.signatureOf, kept };
}

test('migrates legacy authors in place without shifting untouched authors', async () => {
  const { registerAuthors, authorStyle, kept } = await fresh(['Quill', 'OldNorth', 'Ember', 'OldHarbor', 'Lumen']);
  const aliases = { OldNorth: 'North', OldHarbor: 'Harbor' };

  registerAuthors([], aliases);

  assert.deepEqual(kept(), ['Quill', 'North', 'Ember', 'Harbor', 'Lumen']);
  assert.deepEqual(authorStyle('OldNorth'), authorStyle('North'));
  assert.deepEqual(authorStyle('OldHarbor'), authorStyle('Harbor'));

  const ref = await fresh(['Quill', 'North', 'Ember', 'Harbor', 'Lumen']);
  ref.registerAuthors([]);
  for (const name of ['Quill', 'North', 'Ember', 'Harbor', 'Lumen']) {
    assert.deepEqual(authorStyle(name), ref.authorStyle(name), name);
  }
});

test('drops trailing duplicate when legacy name precedes canonical name', async () => {
  const { registerAuthors, authorStyle, kept } = await fresh(['Quill', 'OldNorth', 'Ember', 'North', 'Lumen']);

  registerAuthors([{ owner: 'North', date: '2026-04-01' }], { OldNorth: 'North' });

  assert.deepEqual(kept(), ['Quill', 'North', 'Ember', 'Lumen']);
  assert.deepEqual(authorStyle('OldNorth'), authorStyle('North'));

  const ref = await fresh(['Quill', 'North', 'Ember', 'Lumen']);
  ref.registerAuthors([]);
  assert.deepEqual(authorStyle('North'), ref.authorStyle('North'));
  assert.deepEqual(authorStyle('Ember'), ref.authorStyle('Ember'));
  assert.deepEqual(authorStyle('Lumen'), ref.authorStyle('Lumen'));
});

test('keeps earlier canonical slot and drops later legacy duplicate', async () => {
  const { registerAuthors, authorStyle, kept } = await fresh(['Quill', 'North', 'Ember', 'OldNorth', 'Lumen']);

  registerAuthors([{ owner: 'OldNorth', date: '2026-01-01' }], { OldNorth: 'North' });

  assert.deepEqual(kept(), ['Quill', 'North', 'Ember', 'Lumen']);
  assert.deepEqual(authorStyle('OldNorth'), authorStyle('North'));

  const ref = await fresh(['Quill', 'North', 'Ember', 'Lumen']);
  ref.registerAuthors([]);
  assert.deepEqual(authorStyle('North'), ref.authorStyle('North'));
  assert.deepEqual(authorStyle('Ember'), ref.authorStyle('Ember'));
  assert.deepEqual(authorStyle('Lumen'), ref.authorStyle('Lumen'));
});

test('canonicalizes new notes and preserves aliases across calls without aliases arg', async () => {
  const { registerAuthors, authorStyle, kept } = await fresh(['Quill']);

  registerAuthors(
    [
      { owner: 'OldNorth', date: '2026-02-01' },
      { owner: 'North', date: '2026-03-01' },
      { owner: 'Ember', date: '2026-02-15' },
    ],
    { OldNorth: 'North' },
  );

  assert.deepEqual(kept(), ['Quill', 'North', 'Ember']);
  assert.deepEqual(authorStyle('OldNorth'), authorStyle('North'));

  // Subsequent call without aliases (e.g. map rebuild) keeps the active alias map.
  registerAuthors([{ owner: 'OldHarbor', date: '2026-04-01' }]);
  assert.deepEqual(authorStyle('OldNorth'), authorStyle('North'));
  assert.deepEqual(kept(), ['Quill', 'North', 'Ember', 'OldHarbor']);
});

test('handles empty, missing, self-mapped, chained, and cyclic aliases safely', async () => {
  const { registerAuthors, authorStyle, kept } = await fresh(['Quill', 'OldNorth', 'Harbor']);

  registerAuthors([], undefined);
  assert.deepEqual(kept(), ['Quill', 'OldNorth', 'Harbor']);

  registerAuthors([], {});
  assert.deepEqual(kept(), ['Quill', 'OldNorth', 'Harbor']);

  registerAuthors([], { '': 'North', Ember: ' ', Harbor: 'Harbor', LegacyNorth: 'OldNorth', OldNorth: 'North' });
  assert.deepEqual(kept(), ['Quill', 'North', 'Harbor']);
  assert.deepEqual(authorStyle('LegacyNorth'), authorStyle('North'));
  assert.deepEqual(authorStyle('OldNorth'), authorStyle('North'));

  // Cycle terminates without infinite recursion.
  registerAuthors([], { LoopA: 'LoopB', LoopB: 'LoopA' });
  const a = authorStyle('LoopA');
  assert.ok(a.shape && a.tone);
});

test('ingest passes string aliases from server payload to registerAuthors', async () => {
  const { ingest, registerAuthors, authorStyle, kept } = await fresh(['Quill', 'OldHarbor', 'Ember']);
  const d = ingest({
    nodes: [{ id: 'n-1', owner: 'Harbor', date: '2026-05-01' }],
    edges: [],
    aliases: { OldHarbor: 'Harbor', '': 'Ignored', Bad: 123, Blank: '   ' },
  });

  assert.deepEqual(d.aliases, { OldHarbor: 'Harbor' });
  registerAuthors(d.nodes, d.aliases);
  assert.deepEqual(kept(), ['Quill', 'Harbor', 'Ember']);
  assert.deepEqual(authorStyle('OldHarbor'), authorStyle('Harbor'));
});

test('signatureOf changes when aliases change and ignores key order', async () => {
  const { ingest, signatureOf } = await fresh([]);
  const base = { nodes: [{ id: 'n-1', owner: 'North', date: '2026-05-01' }], edges: [] };
  const none = signatureOf(ingest(base));
  const empty = signatureOf(ingest({ ...base, aliases: {} }));
  const one = signatureOf(ingest({ ...base, aliases: { OldNorth: 'North' } }));
  const changed = signatureOf(ingest({ ...base, aliases: { OldNorth: 'Harbor' } }));
  const twoA = signatureOf(ingest({ ...base, aliases: { OldNorth: 'North', OldHarbor: 'Harbor' } }));
  const twoB = signatureOf(ingest({ ...base, aliases: { OldHarbor: 'Harbor', OldNorth: 'North' } }));

  assert.equal(none, empty);
  assert.notEqual(none, one);
  assert.notEqual(one, changed);
  assert.notEqual(one, twoA);
  assert.equal(twoA, twoB);
});
