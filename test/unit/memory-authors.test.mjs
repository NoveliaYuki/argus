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

test('pinned authorMarks override shape and tone including pink and cyan', async () => {
  const { registerAuthors, authorStyle } = await fresh(['North', 'Harbor', 'Quill', 'Lumen']);

  registerAuthors(
    [],
    {},
    {
      North: { shape: 'hourglass', tone: 'pink' },
      Harbor: { shape: 'star', tone: 'cyan' },
    },
  );

  assert.equal(authorStyle('North').shape.name, 'hourglass');
  assert.equal(authorStyle('North').tone, 'pink');
  assert.equal(authorStyle('Harbor').shape.name, 'star');
  assert.equal(authorStyle('Harbor').tone, 'cyan');
  // Unpinned authors keep their non-colliding slots.
  const ref = await fresh(['North', 'Harbor', 'Quill', 'Lumen']);
  ref.registerAuthors([]);
  assert.deepEqual(authorStyle('Quill'), ref.authorStyle('Quill'));
  assert.deepEqual(authorStyle('Lumen'), ref.authorStyle('Lumen'));
});

test('authorMarks work with authorAliases in both directions', async () => {
  // Pinned under canonical name applies to legacy alias.
  const a = await fresh(['OldNorth', 'Harbor']);
  a.registerAuthors([], { OldNorth: 'North' }, { North: { shape: 'diamond', tone: 'pink' } });
  assert.equal(a.authorStyle('North').shape.name, 'diamond');
  assert.equal(a.authorStyle('North').tone, 'pink');
  assert.deepEqual(a.authorStyle('OldNorth'), a.authorStyle('North'));

  // Pinned under legacy alias applies to canonical name.
  const b = await fresh(['North', 'Harbor']);
  b.registerAuthors([], { OldNorth: 'North' }, { OldNorth: { shape: 'cross', tone: 'cyan' } });
  assert.equal(b.authorStyle('North').shape.name, 'cross');
  assert.equal(b.authorStyle('North').tone, 'cyan');
  assert.deepEqual(b.authorStyle('OldNorth'), b.authorStyle('North'));

  // Direct canonical key wins over aliased legacy key.
  const c = await fresh(['North']);
  c.registerAuthors(
    [],
    { OldNorth: 'North' },
    {
      OldNorth: { shape: 'cross', tone: 'cyan' },
      North: { shape: 'pentagon', tone: 'pink' },
    },
  );
  assert.equal(c.authorStyle('North').shape.name, 'pentagon');
  assert.equal(c.authorStyle('North').tone, 'pink');
});

test('invalid authorMarks shape or tone fall back to assigned slot', async () => {
  const { registerAuthors, authorStyle } = await fresh(['North', 'Harbor', 'Quill']);
  const ref = await fresh(['North', 'Harbor', 'Quill']);
  ref.registerAuthors([]);

  registerAuthors(
    [],
    {},
    {
      North: { shape: 'hexagon', tone: 'pink' },
      Harbor: { shape: 'star', tone: 'gold' },
      '   ': { shape: 'diamond', tone: 'ok' },
    },
  );

  assert.deepEqual(authorStyle('North'), ref.authorStyle('North'));
  assert.deepEqual(authorStyle('Harbor'), ref.authorStyle('Harbor'));
  assert.deepEqual(authorStyle('Quill'), ref.authorStyle('Quill'));
});

test('non-record or incomplete authorMarks entries fall back to assigned slot', async () => {
  const { registerAuthors, authorStyle } = await fresh(['North', 'Harbor', 'Quill']);
  const ref = await fresh(['North', 'Harbor', 'Quill']);
  ref.registerAuthors([]);

  registerAuthors(
    [],
    {},
    {
      North: null,
      Harbor: { shape: 'star' },
      Quill: { tone: 'cyan' },
    },
  );

  assert.deepEqual(authorStyle('North'), ref.authorStyle('North'));
  assert.deepEqual(authorStyle('Harbor'), ref.authorStyle('Harbor'));
  assert.deepEqual(authorStyle('Quill'), ref.authorStyle('Quill'));

  // A non-record marks value clears active pins rather than throwing.
  registerAuthors([], {}, { North: { shape: ' star ', tone: ' pink ' } });
  assert.equal(authorStyle('North').shape.name, 'star');
  assert.equal(authorStyle('North').tone, 'pink');
  registerAuthors([], {}, /** @type {any} */ (null));
  assert.deepEqual(authorStyle('North'), ref.authorStyle('North'));
});

test('unpinned authors avoid colliding with pinned shape and tone pairs', async () => {
  const { registerAuthors, authorStyle, AUTHOR_SHAPES, AUTHOR_TONES } = await fresh(['North', 'Harbor', 'Quill', 'Lumen']);
  // Pin North (slot 0) to Harbor's default (slot 1), and pin Lumen (slot 3) to Quill's default (slot 2).
  const slot1 = { shape: AUTHOR_SHAPES[1].name, tone: AUTHOR_TONES[1] };
  const slot2 = { shape: AUTHOR_SHAPES[2].name, tone: AUTHOR_TONES[2] };

  registerAuthors([], {}, { North: slot1, Lumen: slot2 });

  const pair = (name) => {
    const s = authorStyle(name);
    return s.shape.name + ':' + s.tone;
  };
  assert.equal(pair('North'), slot1.shape + ':' + slot1.tone);
  assert.equal(pair('Lumen'), slot2.shape + ':' + slot2.tone);

  const all = ['North', 'Harbor', 'Quill', 'Lumen'].map(pair);
  assert.equal(new Set(all).size, all.length, 'expected all pairs to be distinct: ' + all.join(', '));
});

test('clearing marks restores default slots and undefined preserves active marks', async () => {
  const { registerAuthors, authorStyle } = await fresh(['North', 'Harbor']);
  const ref = await fresh(['North', 'Harbor']);
  ref.registerAuthors([]);

  registerAuthors([], {}, { North: { shape: 'star', tone: 'pink' } });
  assert.equal(authorStyle('North').shape.name, 'star');
  assert.equal(authorStyle('North').tone, 'pink');

  // Calling without marks keeps active pinned marks (e.g. map rebuild).
  registerAuthors([{ owner: 'Harbor', date: '2026-05-01' }]);
  assert.equal(authorStyle('North').shape.name, 'star');
  assert.equal(authorStyle('North').tone, 'pink');

  // Calling with empty marks clears pins and restores default slot.
  registerAuthors([], {}, {});
  assert.deepEqual(authorStyle('North'), ref.authorStyle('North'));
});

test('ingest parses marks and signatureOf changes when marks change', async () => {
  const { ingest, registerAuthors, authorStyle, signatureOf } = await fresh(['North']);
  const base = { nodes: [{ id: 'n-1', owner: 'North', date: '2026-05-01' }], edges: [] };
  const none = signatureOf(ingest(base));
  const empty = signatureOf(ingest({ ...base, marks: {} }));
  const one = signatureOf(ingest({ ...base, marks: { North: { shape: 'diamond', tone: 'pink' } } }));
  const toneChanged = signatureOf(ingest({ ...base, marks: { North: { shape: 'diamond', tone: 'cyan' } } }));
  const shapeChanged = signatureOf(ingest({ ...base, marks: { North: { shape: 'star', tone: 'pink' } } }));
  const twoA = signatureOf(
    ingest({ ...base, marks: { North: { shape: 'diamond', tone: 'pink' }, Harbor: { shape: 'star', tone: 'cyan' } } }),
  );
  const twoB = signatureOf(
    ingest({ ...base, marks: { Harbor: { shape: 'star', tone: 'cyan' }, North: { shape: 'diamond', tone: 'pink' } } }),
  );

  assert.equal(none, empty);
  assert.notEqual(none, one);
  assert.notEqual(one, toneChanged);
  assert.notEqual(one, shapeChanged);
  assert.notEqual(one, twoA);
  assert.equal(twoA, twoB);

  const parsed = ingest({
    ...base,
    marks: {
      North: { shape: 'diamond', tone: 'pink' },
      '': { shape: 'circle', tone: 'accent' },
      Bad: 'diamond',
      BlankShape: { shape: '  ', tone: 'warn' },
    },
  });
  assert.deepEqual(parsed.marks, { North: { shape: 'diamond', tone: 'pink' } });
  registerAuthors(parsed.nodes, parsed.aliases, parsed.marks);
  assert.equal(authorStyle('North').shape.name, 'diamond');
  assert.equal(authorStyle('North').tone, 'pink');
});
