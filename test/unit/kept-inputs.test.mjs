// The answers kept in the browser for the questions of opened pages, when what
// the storage holds is not what the page wrote. On a stand-in page, on
// invented text. Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';

const KEPT = 'agent-monitor.agents.draft.';
const storage = /** @type {Record<string, any>} */ ({});
// Storage lists its entries as the keys of the object itself.
for (const [name, fn] of Object.entries({
  getItem: (/** @type {string} */ k) => storage[k] ?? null,
  setItem: (/** @type {string} */ k, /** @type {string} */ v) => (storage[k] = String(v)),
  removeItem: (/** @type {string} */ k) => delete storage[k],
}))
  Object.defineProperty(storage, name, { value: fn });

Object.assign(globalThis, {
  localStorage: storage,
  window: { matchMedia: () => ({ matches: false, addEventListener() {} }) },
  document: { querySelectorAll: () => [] },
  // The page's store keeps timers of its own.
  setTimeout: () => 0,
  setInterval: () => 0,
});

// Entries that are there when the page starts: none of them is one the page wrote.
const NOT_KEPT = ['not JSON', 'null', '7', '"text"', '[1]', '{}', '{"at":"today"}', '{"at":0}'];
NOT_KEPT.forEach((text, i) => (storage[KEPT + 'T-' + i + '.old'] = text));

const { answerable, answersRead, askedOf } = await import('../../web/v3/answers.js');

test('at the start an entry that is no kept answer is removed', () => {
  assert.deepEqual(Object.keys(storage), []);
});

/** A text box that writes what it is given as a textarea does. */
function textBox() {
  let value = '';
  return {
    get value() {
      return value;
    },
    set value(v) {
      value = v === null ? '' : String(v);
    },
    addEventListener() {},
  };
}

/** The box of a question with one option, filled from what is kept. */
function drawn(/** @type {string} */ task, /** @type {{ question: string, since: string }} */ q) {
  const option = { value: 'a', checked: false };
  const of = {
    task,
    q: /** @type {any} */ (q),
    group: /** @type {any} */ ({ querySelectorAll: () => [option], addEventListener() {} }),
    words: textBox(),
    send: { disabled: false },
    result: /** @type {any} */ ({ textContent: '', dataset: {} }),
    sent: () => {},
  };
  answerable({ dataset: {} }, of);
  return { option, words: of.words.value, send: of.send };
}

const q = { question: 'Which lantern?', since: '2026-12-01T10:00:00Z' };

test('kept words that are no text leave the box empty', () => {
  const at = Date.now();
  for (const words of [undefined, null, 7, true, ['x'], { toString: 1 }]) {
    storage[KEPT + 'T-1.' + askedOf(q)] = JSON.stringify({ task: 'T-1', asked: askedOf(q), words, option: '', at });
    const box = drawn('T-1', q);
    assert.deepEqual([box.words, box.option.checked, box.send.disabled], ['', false, true], JSON.stringify(words) ?? 'no words');
  }
});

test('a kept option that names none of the options chooses none', () => {
  for (const option of [undefined, null, 7, ['a'], { value: 'a' }, 'b']) {
    storage[KEPT + 'T-2.' + askedOf(q)] = JSON.stringify({ task: 'T-2', asked: askedOf(q), words: 'kept', option, at: Date.now() });
    const box = drawn('T-2', q);
    assert.deepEqual([box.words, box.option.checked], ['kept', false], JSON.stringify(option) ?? 'no option');
  }
});

test('a reading of the tasks drops only the kept answers of questions no longer asked', () => {
  for (const key of Object.keys(storage)) delete storage[key];
  NOT_KEPT.forEach((text, i) => (storage[KEPT + 'T-3.' + i] = text));
  const keep = (/** @type {string} */ name, /** @type {unknown} */ task, /** @type {unknown} */ asked, at = 1) =>
    (storage[KEPT + name] = JSON.stringify({ task, asked, at }));
  keep('T-3.other', { toString: 1 }, ['x']);
  keep('T-3.still', 'T-3', askedOf(q));
  keep('T-4.unread', 'T-4', 'old');
  keep('T-3.later', 'T-3', 'old', 3);
  const stay = Object.keys(storage);
  keep('T-3.gone', 'T-3', 'old');
  answersRead([{ task: 'T-3', needs_owner: /** @type {any} */ (q) }], 2);
  assert.deepEqual(Object.keys(storage), stay);
});
