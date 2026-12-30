// Which coordinator wears which of a pack's looks (web/v3/slime-skin.js,
// dealLooks), on invented names. Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';
// The page's modules read window at load; an empty one is enough.
globalThis.window = globalThis.window || { matchMedia: () => ({ matches: false, addEventListener() {} }) };
const { dealLooks } = await import('../../web/v3/slime-skin.js');

const rule = (item, ...words) => ({ words, item });
const four = ['star', 'sprig', 'hardhat', 'glasses'].map((item) => rule(item, 'lead', 'manager'));
const RULES = [...four, rule('gear', 'builder', 'worker')];
const worn = (rules, names) => names.map((n) => dealLooks(rules, names).get(n));
// Invented, several of them in other scripts than Latin.
const NAMES = ['Aster', 'Birch', 'Cedar', 'Dune', 'Elm', 'Север', 'Юг', '東', '西', 'Ωμέγα'];

test('any four names wear four items, and a fifth goes round', () => {
  for (let i = 0; i + 5 <= NAMES.length; i++) {
    const names = NAMES.slice(i, i + 5);
    assert.equal(new Set(worn(RULES, names.slice(0, 4))).size, 4, names.join());
    const all = worn(RULES, names);
    assert.equal(new Set(all).size, 4, names.join());
    assert.ok(all.every(Boolean));
  }
});

test('the names alone decide: not their order', () => {
  assert.deepEqual(dealLooks(RULES, NAMES), dealLooks(RULES, [...NAMES].reverse()));
});

test('a name changes nothing for those that sort before it', () => {
  const sorted = [...NAMES].sort();
  for (let n = 1; n < sorted.length; n++) {
    const some = dealLooks(RULES, sorted.slice(0, n));
    const more = dealLooks(RULES, sorted.slice(0, n + 1));
    for (const name of sorted.slice(0, n)) assert.equal(more.get(name), some.get(name), name);
  }
});

test('names in other scripts are kept apart', () => {
  assert.equal(dealLooks(RULES, ['東', '西', 'Юг', 'Север']).size, 4);
  const items = new Set(NAMES.map((n) => dealLooks(RULES, [n]).get(n)));
  assert.ok(items.size > 1, 'alone, not every name picks the same item');
});

test('rules that name different words deal nothing', () => {
  assert.equal(dealLooks([rule('beret', 'lead'), rule('cap', 'manager')], NAMES).size, 0);
  assert.equal(dealLooks([rule('beret', 'lead', 'manager')], NAMES).size, 0);
  assert.equal(dealLooks([rule('gear', 'worker')], NAMES).size, 0);
});

test('only the rules with the word list of the first match are dealt', () => {
  const rules = [rule('star', 'lead', 'manager'), rule('cap', 'manager'), rule('sprig', 'manager', 'lead')];
  assert.deepEqual(new Set(worn(rules, ['Aster', 'Birch', 'Cedar'])), new Set(['star', 'sprig']));
});
