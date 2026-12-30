// The lines of a task title on a Professional card (web/v3/pro-title.js), with
// every grapheme 10 px wide in the synthetic width function, and whole-pixel layout.

import assert from 'node:assert/strict';
import test from 'node:test';
import { proTitle, titleGrowth, wrapTitle } from '../../web/v3/pro-title.js';
import { G, G_PRO, layout } from '../../web/v3/layout.js';

const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const width = (/** @type {string} */ text) => Array.from(seg.segment(text)).length * 10;
const wrap = (/** @type {string} */ title, most = 3) => wrapTitle(title, { first: 60, whole: 100, most, width });

test('a title that fits beside its number takes one line', () => {
  assert.deepEqual(wrap('a lamp'), { lines: ['a lamp'], cut: false });
});

test('a longer title takes the lines it needs, the first of them shorter', () => {
  assert.deepEqual(wrap('one two three four five'), { lines: ['one ', 'two three ', 'four five'], cut: false });
});

test('only the last line a card may have is cut', () => {
  assert.deepEqual(wrap('one two three four five six seven', 2), { lines: ['one ', 'two three four five six seven'], cut: true });
});

test('an overlong single word breaks on line 1 instead of leaving it blank', () => {
  assert.deepEqual(wrap('lanterns'), { lines: ['lanter', 'ns'], cut: false });
});

test('a word that no line holds is broken cleanly across lines', () => {
  assert.deepEqual(wrap('abcdefghijklmnopqr'), { lines: ['abcdef', 'ghijklmnop', 'qr'], cut: false });
});

test('grapheme boundaries keep ZWJ emoji, flags and combining sequences intact', () => {
  const family = '👨\u200d👩\u200d👧\u200d👦';
  const flag = '🇫🇷';
  const accent = 'e\u0301';
  const word = family + flag + accent + 'abcd' + family + flag;
  // 10 px per grapheme, first line holds 6 graphemes: family, flag, accent, a, b, c
  const got = wrap(word);
  assert.deepEqual(got, { lines: [family + flag + accent + 'abc', 'd' + family + flag], cut: false });
});

test('unspaced CJK text fills line 1 and continues cleanly', () => {
  const cjk = '秋の市の前に予備のランタンを色別に';
  const got = wrap(cjk, 2);
  assert.deepEqual(got, { lines: ['秋の市の前に', '予備のランタンを色別に'], cut: true });
});

test('a card grows by the further lines of its title, three at most on a coordinator and two on a worker', () => {
  const task = 'T-12 ' + 'lantern '.repeat(30);
  const box = { type: 'coordinator', taskId: 'T-12', task, state: 'idle' };
  assert.equal(proTitle(box, 210).lines.length, 3);
  assert.equal(titleGrowth(box, 210), 36);
  assert.equal(titleGrowth({ ...box, type: 'worker' }, 196), 18);
  assert.equal(titleGrowth({ ...box, task: 'T-12 a lamp' }, 210), 0);
  assert.equal(titleGrowth({ ...box, task: '' }, 210), 0);
});

test('no change of state or time parts a title anew', () => {
  const box = { type: 'worker', taskId: 'T-12', task: 'T-12 sort the spare lanterns by colour' };
  const lines = (/** @type {object} */ more) => proTitle({ ...box, ...more }, 196).lines;
  const waiting = lines({ state: 'waiting' });
  assert.deepEqual(lines({ state: 'running', started: '2031-03-01T10:00:00Z' }), waiting);
  assert.deepEqual(lines({ state: 'finished', ended: '2031-03-01T11:00:00Z' }), waiting);
});

test('layout places every card and every line end on whole pixels', () => {
  const long = 'T-12 ' + 'lantern '.repeat(25);
  const boxes = [
    { id: 'orchestrator', type: 'orchestrator', taskId: 'T-1', task: long },
    { id: 'w:J-1', type: 'worker', parent: 'orchestrator', taskId: 'T-1', task: 'T-1 short' },
    { id: 'w:J-2', type: 'worker', parent: 'orchestrator', taskId: 'T-2', task: long },
    { id: 'c:Lumen', type: 'coordinator', taskId: 'T-3', task: long },
    { id: 'c:Orchard', type: 'coordinator', taskId: '', task: '' },
    { id: 'w:J-3', type: 'worker', parent: 'c:Lumen', taskId: 'T-3', task: long },
    { id: 'w:J-4', type: 'worker', parent: 'c:Lumen', taskId: 'T-4', task: 'T-4 quick' },
  ];
  const links = [
    { id: 'o1', from: 'orchestrator', to: 'c:Lumen', type: 'order' },
    { id: 'v1', from: 'c:Lumen', to: 'orchestrator', type: 'vault' },
    { id: 'o2', from: 'orchestrator', to: 'c:Orchard', type: 'order' },
    { id: 'w1', from: 'orchestrator', to: 'w:J-1', type: 'worker' },
    { id: 'w2', from: 'orchestrator', to: 'w:J-2', type: 'worker' },
    { id: 'w3', from: 'c:Lumen', to: 'w:J-3', type: 'worker' },
    { id: 'w4', from: 'c:Lumen', to: 'w:J-4', type: 'worker' },
  ];
  for (const g of [G, G_PRO]) {
    const lay = layout(boxes, links, g);
    assert.ok(Number.isInteger(lay.width) && Number.isInteger(lay.height));
    for (const [id, p] of lay.pos) {
      for (const k of /** @type {const} */ (['x', 'y', 'w', 'h'])) {
        assert.ok(Number.isInteger(p[k]), `${id}.${k} = ${p[k]} is not a whole pixel`);
      }
    }
    for (const [id, pts] of lay.paths) {
      for (const [x, y] of pts) {
        assert.ok(Number.isInteger(x) && Number.isInteger(y), `link ${id} point [${x}, ${y}] is not on whole pixels`);
      }
    }
  }
});
