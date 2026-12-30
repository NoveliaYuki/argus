// Where the opened card goes beside its panel: the way off the zoom buttons.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFree, placeBeside } from '../../web/v3/beside.js';

const GAP = 12;
const corner = { x: 60, y: 400 };
// A card over the zoom buttons: 42 px to the right or 72 px up are free of them.
const card = { x: 0, y: 0, w: 200, h: 100 };
const view = { x: 30, y: 360, k: 1 };

// The strip as a panel's edge pushes it: narrower by the gap, which is then not asked for again.
const pushed = (/** @type {{ w: number, h: number }} */ s) => placeBeside(view, card, { ...s, w: s.w - GAP, corner }, 0);

test('a panel that comes nearer sends the card the same way off the zoom buttons as one that stands', () => {
  // What stays between the card and the panel once it has gone to the right: from none to more than twice the gap.
  for (let spare = 0; spare <= 30; spare++) {
    const strip = { w: 60 + GAP + card.w + spare, h: 600 };
    const stands = placeBeside(view, card, { ...strip, corner });
    const comes = pushed(strip);
    assert.deepEqual([comes.x, comes.y], [stands.x, stands.y], spare + ' px');
    assert.ok(isFree(comes, card, { ...strip, corner }), spare + ' px: free');
  }
});

test('the shorter way is to the right where the gap stays, and up where it does not', () => {
  assert.deepEqual(pushed({ w: 60 + GAP + card.w + GAP, h: 600 }), { x: 60 + GAP, y: 360, k: 1 });
  assert.deepEqual(pushed({ w: 60 + GAP + card.w + GAP - 1, h: 600 }), { x: 30, y: 400 - GAP - card.h, k: 1 });
});
