// How many slimes of the diagram are built in one frame (web/v3/slime-skin.js):
// among many by the time building takes, never by how long the frames are, so
// that a screen at 30, 60 or 120 pictures a second builds as fast. Invented
// costs on a clock of the test's own. Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';
// The page's modules read window at load; an empty one is enough.
globalThis.window = globalThis.window || { matchMedia: () => ({ matches: false, addEventListener() {} }) };
const { isCrowd, mayBuild } = await import('../../web/v3/slime-skin.js');

// One frame in which each build takes `cost` ms: how many are built.
function frame(crowd, cost, per) {
  let n = 0;
  while (n < 100 && mayBuild(crowd, n, n * cost, per)) n++;
  return n;
}

test('a crowd is more than 40 cards', () => {
  assert.equal(isCrowd(40), false);
  assert.equal(isCrowd(41), true);
});

test('among many a frame builds as many as fit its time, one at least, six at most', () => {
  assert.equal(frame(true, 0.5, 1), 6);
  assert.equal(frame(true, 1, 1), 4);
  assert.equal(frame(true, 2, 1), 2);
  assert.equal(frame(true, 40, 6), 1);
});

test('among many the pace of the frames does not count', () => {
  for (const per of [1, 2, 6]) assert.equal(frame(true, 2, per), 2);
});

test('among few the pace of the frames counts, within 8 ms', () => {
  assert.equal(frame(false, 0.5, 4), 4);
  assert.equal(frame(false, 3, 6), 3);
  assert.equal(frame(false, 40, 6), 1);
});
