// The list's width, the "Viewed" marks and the chosen runtime, as they are
// kept in the browser, when what the storage holds is not what the page wrote.
// On a stand-in page. Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';

const storage = /** @type {Map<string, string>} */ (new Map());
const nothing = () => {};
class Observer {
  observe() {}
  disconnect() {}
}
Object.assign(globalThis, {
  localStorage: {
    getItem: (/** @type {string} */ k) => storage.get(k) ?? null,
    setItem: (/** @type {string} */ k, /** @type {string} */ v) => storage.set(k, String(v)),
  },
  window: { addEventListener: nothing, matchMedia: () => ({ matches: false, addEventListener: nothing }) },
  document: {
    addEventListener: nothing,
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    hidden: false,
    head: { append: nothing, querySelector: () => null },
    createElement: () => ({
      setAttribute: nothing,
      addEventListener: nothing,
      append: nothing,
      classList: { add: nothing },
      dataset: {},
      style: {},
    }),
    body: { addEventListener: nothing },
    documentElement: {
      getAttribute: () => 'slimes',
      setAttribute: nothing,
      removeAttribute: nothing,
      classList: { add: nothing, remove: nothing, toggle: nothing },
      style: { setProperty: nothing },
    },
  },
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  MutationObserver: Observer,
  ResizeObserver: Observer,
  IntersectionObserver: Observer,
  setTimeout: () => 0,
  setInterval: () => 0,
});

const { wantedRuntime } = await import('../../web/sections/containers-heads.js');
const { restoreWidth } = await import('../../web/sections/containers.js');
const { readViewed } = await import('../../web/sections/prfiles.js');

const HOSTILE = ['not JSON', 'null', 'true', '7', '-1e999', '1e999', '"text"', '"40"', '[]', '["a"]', '{}', '{"a":1}', ''];

/** Keeps the text under the preference's name, as something else wrote it. */
function keep(/** @type {string} */ key, /** @type {string} */ text) {
  storage.clear();
  storage.set('agent-monitor.' + key, text);
}

test('the chosen runtime is a text or none', () => {
  for (const text of HOSTILE) {
    keep('containers.runtime', text);
    const got = wantedRuntime();
    assert.equal(typeof got, 'string', text);
    assert.ok(got === '' || got === 'text' || got === '40', text + ' gave ' + got);
  }
});

test('the list takes a width within its bounds', () => {
  for (const text of HOSTILE) {
    keep('containers.split', text);
    const set = /** @type {string[]} */ ([]);
    const split = {
      getBoundingClientRect: () => ({ width: 0 }),
      style: { setProperty: (/** @type {string} */ _, /** @type {string} */ v) => set.push(v) },
    };
    const width = { split: /** @type {any} */ (split), handle: /** @type {any} */ ({ setAttribute: nothing }), pct: 28, auto: true };
    restoreWidth(width);
    assert.ok(width.pct >= 20 && width.pct <= 40, text + ' gave ' + width.pct);
    assert.match(String(set.at(-1)), /^\d\d%$/, text);
  }
});

test('the "Viewed" marks are an object that can be kept again', () => {
  for (const text of HOSTILE) {
    keep('prViewed.x', text);
    const marks = readViewed('prViewed.x');
    marks['dir/file.go'] = 'sig';
    assert.equal(JSON.parse(JSON.stringify(marks))['dir/file.go'], 'sig', text);
  }
});
