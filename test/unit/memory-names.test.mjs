// Where a name of the Memory map stands among the marks. No page: only what needs none.
// Run with: node --test test/unit

import assert from 'node:assert/strict';
import { test } from 'node:test';

globalThis.localStorage = /** @type {any} */ ({ getItem: () => null, setItem: () => {} });

const { offMarks, meets } = await import('../../web/v3/memory/map-places.js');

test('a name on no mark stays where the way out would end on one', () => {
  // a map 600 wide; the name stands clear of a mark that is 2 px off, and the way out leads to the map's border, past it
  const S = { w: 600, h: 400, edge: 0, cam: { dist: 1 }, geo: { yF: 0 }, V: { px: 0, py: 1000, pz: 0, fx: 0, fy: 0, fz: 0 } },
    box = { x: 540, y: 100, w: 50, h: 14 },
    mark = { x: 592, y: 96, w: 24, h: 22 },
    place = { c: [565, 107], box },
    env = { marks: (/** @type {any} */ b) => meets(b, mark), near: () => [mark], boxes: () => [], fit: false };
  assert.equal(env.marks(box), false);
  const stands = offMarks(S, { e: [0, 1], n: [1, 0] }, { i: 0, w: 50, end: [530, 107] }, place, () => [0, 0, 0], env, []);
  assert.equal(stands, place);
});
