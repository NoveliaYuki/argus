// The live reload script of the -web-dir mode, run against a stand-in page.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const code = readFileSync(new URL('../../web/dev/livereload.js', import.meta.url), 'utf8');

/**
 * Loads the script into a page of version v1 with one stylesheet.
 * @param {{ kept?: string, answer?: { version: string, code: string } }} [page] the text the tab's storage
 *   holds, and what the program says its version is
 */
function load({ kept = '', answer = { version: 'v1', code: 'c1' } } = {}) {
  const seen = { periods: /** @type {number[]} */ ([]), reloads: 0, swapped: /** @type {string[]} */ ([]), cleared: 0 };
  let poll = () => {};
  const link = {
    href: 'http://app.invalid/app/app.css',
    cloneNode: () => ({ href: '', addEventListener() {} }),
    after: (/** @type {{ href: string }} */ next) => seen.swapped.push(next.href),
  };
  vm.runInNewContext(code, {
    document: {
      currentScript: { getAttribute: (/** @type {string} */ name) => (name === 'data-version' ? 'v1' : 'c1') },
      visibilityState: 'visible',
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: (/** @type {string} */ sel) => (sel === 'link[rel="stylesheet"]' ? [link] : []),
    },
    window: { scrollTo() {}, scrollX: 0, scrollY: 0 },
    location: { href: 'http://app.invalid/', origin: 'http://app.invalid', reload: () => seen.reloads++ },
    URL,
    sessionStorage: { getItem: () => kept, removeItem() {}, setItem() {} },
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(answer) }),
    setInterval: (/** @type {() => void} */ fn, /** @type {number} */ period) => {
      poll = fn;
      return seen.periods.push(period);
    },
    clearInterval: () => seen.cleared++,
    setTimeout() {},
  });
  // One turn of the poll, with its answer read.
  seen.poll = async () => {
    poll();
    await new Promise((r) => setImmediate(r));
  };
  return seen;
}

test('a kept position of the wrong shape does not stop the version poll', () => {
  for (const kept of ['not JSON', '7', '{}', '{"els":"#a"}', '{"els":[null]}']) {
    assert.deepEqual(load({ kept }).periods, [500], kept);
  }
});

test('a changed file reloads the page, once, and the poll ends', async () => {
  const page = load({ answer: { version: 'v2', code: 'c2' } });
  await page.poll();
  assert.deepEqual([page.reloads, page.cleared, page.swapped.length], [1, 1, 0]);
});

test('a changed stylesheet is swapped in place, with no reload', async () => {
  const page = load({ answer: { version: 'v2', code: 'c1' } });
  await page.poll();
  assert.equal(page.reloads, 0);
  assert.equal(page.swapped.length, 1);
  assert.match(page.swapped[0], /^http:\/\/app\.invalid\/app\/app\.css\?_lr=\d+$/);
});

test('an answer that names no version changes nothing', async () => {
  for (const answer of [null, 7, 'v2', [], {}, { version: '' }, { code: '<script>' }]) {
    const page = load({ answer: /** @type {any} */ (answer) });
    await page.poll();
    assert.deepEqual([page.reloads, page.swapped.length], [0, 0], JSON.stringify(answer));
  }
});

test('the same version does nothing', async () => {
  const page = load();
  await page.poll();
  assert.deepEqual([page.reloads, page.swapped.length], [0, 0]);
});
