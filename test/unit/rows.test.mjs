// Where a box without a scroll bar ends (web/app/rows.js): through the middle
// of a row, so that there is seen to be more.

import test from 'node:test';
import assert from 'node:assert/strict';
import { cutHeight } from '../../web/app/rows.js';

// A box at 100 px of the page, scrolled by `scrolled`, and its rows of 40 px; the one numbered `hidden` is
// not shown: it takes no room, and as in a browser it has no rectangles and an all-zero bounding one.
function cut(cap, count, { scrolled = 0, hidden = -1 } = {}) {
  let top = 100 - scrolled;
  const rows = Array.from({ length: count }, (_, i) => {
    if (i === hidden) return { getClientRects: () => [], getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) };
    const rect = { top, bottom: top + 40, height: 40 };
    top += 40;
    return { getClientRects: () => [rect], getBoundingClientRect: () => rect };
  });
  const box = { scrollTop: scrolled, getBoundingClientRect: () => ({ top: 100 }) };
  return cutHeight(/** @type {any} */ (box), cap, /** @type {any} */ (rows));
}

test('a box with more rows than it holds ends through the middle of one', () => {
  assert.equal(cut(100, 10), '100px'); // the middle of the third row is at the cap
  assert.equal(cut(99, 10), '60px');
  assert.equal(cut(130, 10), '100px');
});

test('a box whose rows all fit, or that holds not half a row, keeps its cap', () => {
  assert.equal(cut(400, 10), '');
  assert.equal(cut(19, 10), '');
  assert.equal(cut(100, 0), '');
});

test('a scrolled box ends where it did, and a row that is not shown does not count', () => {
  assert.equal(cut(100, 10, { scrolled: 70 }), '100px');
  assert.equal(cut(100, 10, { hidden: 1 }), '100px');
  // After the row the box is cut through, and last: nothing later makes up for counting it.
  assert.equal(cut(100, 10, { hidden: 5 }), '100px');
  assert.equal(cut(100, 10, { hidden: 9 }), '100px');
});
