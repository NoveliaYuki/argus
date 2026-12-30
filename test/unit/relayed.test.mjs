// A tab that holds no stream takes what the leading tab passes on, a body that
// is no object as none. On a stand-in page with a lock that is never given.
// Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';

const channels = /** @type {Channel[]} */ ([]);
class Channel {
  constructor() {
    this.onmessage = /** @type {((e: { data: unknown }) => void) | null} */ (null);
    channels.push(this);
  }
  postMessage() {}
  close() {}
}

const nothing = () => {};
Object.assign(globalThis, {
  window: { addEventListener: nothing },
  document: { addEventListener: nothing, querySelectorAll: () => [], getElementById: () => null, hidden: false },
  BroadcastChannel: Channel,
  setTimeout: () => 0,
  setInterval: () => 0,
});
Object.defineProperty(globalThis, 'navigator', { value: { locks: { request: () => new Promise(nothing) } }, configurable: true });

const store = await import('../../web/app/store.js');

test('what is relayed as no object reaches its handlers as none', () => {
  const got = /** @type {unknown[]} */ ([]);
  store.onStream('work', (data) => got.push(data));
  store.start();
  const hear = /** @type {NonNullable<Channel['onmessage']>} */ (channels.at(-1)?.onmessage);
  const bodies = ['null', '5', '"text"', '[1]', 'not JSON'];
  for (const raw of bodies) hear({ data: { t: 'ev', name: 'work', raw } });
  assert.deepEqual(
    got,
    bodies.map(() => null),
  );
  hear({ data: { t: 'ev', name: 'work', raw: '{"a":1}' } });
  assert.deepEqual(got.at(-1), { a: 1 });
});

// The channel is the origin's own, but what arrives on it is not trusted to be
// what a tab of this build sends.
test('a hostile message between tabs is passed over', () => {
  const got = /** @type {unknown[]} */ ([]);
  store.onStream('lessons', (data) => got.push(data));
  const hear = /** @type {NonNullable<Channel['onmessage']>} */ (channels.at(-1)?.onmessage);
  const hostile = [
    ...[null, undefined, 0, 7, 'text', true, [], [1], {}],
    { t: 'nonsense' },
    { t: 'names', names: 'lessons' },
    { t: 'names', names: [1, null, {}, ['a']] },
    { t: 'hello' },
    { t: 'hello', id: { a: 1 } },
    { t: 'names?' },
    { t: 'retry' },
    { t: 'ev' },
    { t: 'ev', name: '__proto__', raw: '{"a":1}' },
    { t: 'ev', name: 'constructor', raw: '{}' },
    { t: 'ev', name: 'toString', raw: '{}' },
    { t: 'ev', name: {}, raw: {} },
    { t: 'sync' },
    { t: 'sync', snapshot: 'no', heard: 5, connected: 'yes', pushes: 'all' },
    { t: 'sync', snapshot: { bots: 'none' } },
    { t: 'sync', to: 'another tab', snapshot: { bots: [] } },
    { t: 'conn' },
    { t: 'conn', v: {}, unheard: 'x' },
  ];
  for (const data of hostile) assert.doesNotThrow(() => hear({ data }), JSON.stringify(data));
  assert.deepEqual(got, []);
  assert.equal(store.store.snapshot, null);
  // What a tab of this build sends still arrives.
  hear({ data: { t: 'ev', name: 'lessons', raw: '{"a":2}' } });
  assert.deepEqual(got, [{ a: 2 }]);
});
