// How old the data is: the same in the window that holds the stream and in one
// that takes the picture from it, and not shortened by a clock set back. Two
// windows on a stand-in page with clocks of the test's own.
// Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';

// The wall clock, which can be set, and the clock that only runs.
let wall = Date.parse('2030-01-01T12:00:00Z');
let ran = 5000;
Date.now = () => wall;
Object.defineProperty(performance, 'now', { value: () => ran, configurable: true });
const pass = (/** @type {number} */ ms) => ((wall += ms), (ran += ms));

const channels = /** @type {Channel[]} */ ([]);
class Channel {
  constructor() {
    this.onmessage = /** @type {((e: { data: any }) => void) | null} */ (null);
    this.posted = /** @type {any[]} */ ([]);
    channels.push(this);
  }
  postMessage(/** @type {unknown} */ message) {
    this.posted.push(structuredClone(message));
  }
  close() {}
}

class Stream {
  static CLOSED = 2;
  addEventListener() {}
  close() {}
}

const nothing = () => {};
// Whether the next window to ask gets the lock, and so holds the stream.
let free = true;
const request = (/** @type {string} */ _name, /** @type {unknown} */ _options, /** @type {() => unknown} */ held) => {
  if (!free) return new Promise(nothing);
  free = false;
  return Promise.resolve(held());
};
Object.assign(globalThis, {
  window: { addEventListener: nothing },
  document: { addEventListener: nothing, querySelectorAll: () => [], getElementById: () => null, hidden: false },
  BroadcastChannel: Channel,
  EventSource: Stream,
  setTimeout: () => 0,
  setInterval: () => 0,
});
Object.defineProperty(globalThis, 'navigator', { value: { locks: { request } }, configurable: true });

const first = await import('../../web/app/store.js');
first.start();
const second = /** @type {typeof first} */ (await import(/** @type {string} */ ('../../web/app/store.js?second')));
second.start();
const [mine, theirs] = channels;

const source = () => [{ id: 'work', name: 'Work', checkedAt: new Date(wall).toISOString(), everySeconds: 5 }];
const age = (/** @type {typeof first} */ s) => ({
  heard: Date.now() - s.store.heardAt,
  checked: s.freshOf('work')?.checkedAge,
});

// The first window passes its picture on to the second, as to one that has just joined.
const passOn = () => {
  mine.posted.length = 0;
  mine.onmessage?.({ data: { t: 'hello', id: 'second' } });
  const sync = mine.posted.find((m) => m.t === 'sync');
  theirs.onmessage?.({ data: { ...sync, to: undefined } });
};

test('a window that takes the picture from the first counts its age from when it was heard', () => {
  first.inject('snapshot', { bots: [], state: { status: {}, serverTime: new Date(wall).toISOString(), live: { fresh: source() } } });
  pass(20000);
  first.inject('heartbeat', { serverTime: new Date(wall).toISOString(), sources: source() });
  pass(125000);
  passOn();
  assert.deepEqual(age(first), { heard: 125000, checked: 125000 });
  assert.deepEqual(age(second), { heard: 125000, checked: 125000 });
});

test('a clock set back does not shorten the age', () => {
  first.inject('heartbeat', { serverTime: new Date(wall).toISOString(), sources: source() });
  first.readResult('agents/pipeline');
  wall -= 3600000;
  pass(125000);
  first.readResult('agents/pipeline', 'no answer');
  assert.deepEqual(age(first), { heard: 125000, checked: 125000 });
  assert.equal(Date.now() - first.unreadSince('agents'), 125000);
  passOn();
  assert.deepEqual(age(second), { heard: 125000, checked: 125000 });
});

// (The clock that only runs stands still while the computer sleeps.)
test('the time the computer slept counts too', () => {
  first.inject('heartbeat', { serverTime: new Date(wall).toISOString(), sources: source() });
  first.readResult('agents/pipeline', '');
  wall += 3600000;
  first.readResult('agents/pipeline', 'no answer');
  assert.deepEqual(age(first), { heard: 3600000, checked: 3600000 });
  assert.equal(Date.now() - first.unreadSince('agents'), 3600000);
  passOn();
  assert.deepEqual(age(second), { heard: 3600000, checked: 3600000 });
});
