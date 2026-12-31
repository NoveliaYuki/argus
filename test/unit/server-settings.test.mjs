// Settings Monitor server UI (preferences.js) and the store.js reconnect
// triggered by argus:server-changed. Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';

const storage = /** @type {Map<string, string>} */ (new Map());
/** @type {FakeEventSource[]} */
const openedSources = [];
/** @type {FakeNode[]} */
let allNodes = [];

class FakeEventSource {
  static CLOSED = 2;
  /** @param {string} url */
  constructor(url) {
    this.url = url;
    this.closed = false;
    this.readyState = 1;
    /** @type {Map<string, Set<Function>>} */
    this.listeners = new Map();
    openedSources.push(this);
  }
  /** @param {string} name @param {Function} fn */
  addEventListener(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name)?.add(fn);
  }
  close() {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }
}

class FakeNode {
  /** @param {string} tag */
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.className = '';
    this.textContent = '';
    this.innerHTML = '';
    this.hidden = false;
    this.open = false;
    this.value = '';
    this.checked = false;
    this.tabIndex = 0;
    /** @type {FakeNode | null} */
    this.parentNode = null;
    /** @type {FakeNode[]} */
    this.children = [];
    /** @type {Record<string, string>} */
    this.dataset = {};
    this.style = { setProperty() {} };
    /** @type {Map<string, string>} */
    this.attrs = new Map();
    /** @type {Map<string, Set<Function>>} */
    this.listeners = new Map();
    this.classList = this._makeClassList();
    allNodes.push(this);
  }
  _makeClassList() {
    const read = () => new Set(this.className.split(/\s+/).filter(Boolean));
    /** @param {Set<string>} set */
    const write = (set) => {
      this.className = [...set].join(' ');
    };
    return {
      add: (/** @type {string} */ c) => {
        const set = read();
        set.add(c);
        write(set);
      },
      remove: (/** @type {string} */ c) => {
        const set = read();
        set.delete(c);
        write(set);
      },
      toggle: (/** @type {string} */ c, /** @type {boolean | undefined} */ force) => {
        const set = read();
        const on = force === undefined ? !set.has(c) : !!force;
        if (on) set.add(c);
        else set.delete(c);
        write(set);
        return on;
      },
      contains: (/** @type {string} */ c) => read().has(c),
    };
  }
  /** @param {string} k @param {string} v */
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
  }
  /** @param {string} k */
  getAttribute(k) {
    return this.attrs.get(k) ?? null;
  }
  /** @param {string} k */
  removeAttribute(k) {
    this.attrs.delete(k);
  }
  /** @param {...(FakeNode | string)} nodes */
  append(...nodes) {
    for (const n of nodes) {
      if (n instanceof FakeNode) n.parentNode = this;
      this.children.push(/** @type {FakeNode} */ (n));
    }
  }
  /** @param {...(FakeNode | string)} nodes */
  prepend(...nodes) {
    for (const n of nodes.reverse()) {
      if (n instanceof FakeNode) n.parentNode = this;
      this.children.unshift(/** @type {FakeNode} */ (n));
    }
  }
  /** @param {string} name @param {Function} fn */
  addEventListener(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name)?.add(fn);
  }
  /** @param {{ type: string, target?: unknown, preventDefault?: () => void }} ev */
  dispatchEvent(ev) {
    ev.target ??= this;
    for (const fn of this.listeners.get(ev.type) ?? []) fn(ev);
    return true;
  }
  /** @param {FakeNode | null} target */
  contains(target) {
    return target === this || this.children.some((c) => c instanceof FakeNode && c.contains(target));
  }
  /** @param {string} selector */
  closest(selector) {
    /** @type {FakeNode | null} */
    let cur = this;
    while (cur) {
      if (selector.startsWith('.') && cur.hasClass(selector.slice(1))) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  /** @param {string} name */
  hasClass(name) {
    return this.className.split(/\s+/).includes(name);
  }
  /** @param {string} selector @returns {FakeNode | null} */
  querySelector(selector) {
    for (const c of this.children) {
      if (!(c instanceof FakeNode)) continue;
      if (selector.startsWith('.') && c.hasClass(selector.slice(1))) return c;
      const found = c.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
    this.dispatchEvent({ type: 'close' });
  }
  focus() {
    fakeDocument.activeElement = this;
  }
}

/** @type {Map<string, Set<Function>>} */
const winListeners = new Map();
const fakeWindow = {
  /** @type {{ call?: (name: string, ...args: unknown[]) => Promise<unknown> } | undefined} */
  mygo: undefined,
  /** @param {string} name @param {Function} fn */
  addEventListener(name, fn) {
    if (!winListeners.has(name)) winListeners.set(name, new Set());
    winListeners.get(name)?.add(fn);
  },
  /** @param {{ type: string }} ev */
  dispatchEvent(ev) {
    for (const fn of winListeners.get(ev.type) ?? []) fn(ev);
    return true;
  },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
};

const fakeDocument = {
  hidden: false,
  /** @type {FakeNode | null} */
  activeElement: null,
  documentElement: new FakeNode('html'),
  head: new FakeNode('head'),
  body: new FakeNode('body'),
  /** @param {string} tag */
  createElement: (tag) => new FakeNode(tag),
  /** @param {string} text */
  createTextNode: (text) => text,
  /** @param {string} id */
  getElementById: (id) => allNodes.find((n) => n.getAttribute('id') === id) ?? null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
};

let nextTimer = 1;
Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
Object.assign(globalThis, {
  BroadcastChannel: undefined,
  Node: FakeNode,
  EventSource: FakeEventSource,
  localStorage: {
    getItem: (/** @type {string} */ k) => storage.get(k) ?? null,
    setItem: (/** @type {string} */ k, /** @type {string} */ v) => storage.set(k, String(v)),
  },
  sessionStorage: { getItem: () => null, setItem() {} },
  window: fakeWindow,
  document: fakeDocument,
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  setTimeout: () => nextTimer++,
  clearTimeout() {},
  setInterval: () => nextTimer++,
  clearInterval() {},
});

const { mountPreferences } = await import('../../web/app/preferences.js');
const { start: startStore, store } = await import('../../web/app/store.js');

const rail = new FakeNode('nav');
const gear = /** @type {any} */ (mountPreferences(/** @type {any} */ (rail)));
startStore();

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

function serverElements() {
  const wrap = /** @type {FakeNode} */ (allNodes.find((n) => n.hasClass('prefs-server')));
  const form = /** @type {FakeNode} */ (allNodes.find((n) => n.hasClass('prefs-server-form')));
  const input = /** @type {FakeNode} */ (allNodes.find((n) => n.hasClass('prefs-server-input')));
  const err = /** @type {FakeNode} */ (allNodes.find((n) => n.hasClass('prefs-server-err')));
  return { wrap, form, input, err };
}

function openSettings() {
  gear.dispatchEvent({ type: 'click' });
}

test('Monitor server group stays hidden without a Server bridge', async () => {
  fakeWindow.mygo = undefined;
  openSettings();
  await flushMicrotasks();
  const { wrap } = serverElements();
  assert.equal(wrap.hidden, true);
});

test('Monitor server group stays hidden when Server.Get fails initially', async () => {
  fakeWindow.mygo = {
    call: async (name) => {
      assert.equal(name, 'Server.Get');
      throw new Error('not bound');
    },
  };
  openSettings();
  await flushMicrotasks();
  const { wrap } = serverElements();
  assert.equal(wrap.hidden, true);
});

test('Server.Get shows form, syncs URL, and skips overwriting focused input', async () => {
  let current = 'https://host.ts.net:7850';
  fakeWindow.mygo = {
    call: async (name) => {
      assert.equal(name, 'Server.Get');
      return current;
    },
  };
  openSettings();
  await flushMicrotasks();
  const { wrap, input, err } = serverElements();
  assert.equal(wrap.hidden, false);
  assert.equal(err.hidden, true);
  assert.equal(input.value, current);

  // While the user is editing, Server.Get must not clobber their text.
  input.value = 'https://editing.ts.net';
  fakeDocument.activeElement = input;
  current = 'https://other.ts.net';
  openSettings();
  await flushMicrotasks();
  assert.equal(input.value, 'https://editing.ts.net');
  fakeDocument.activeElement = null;
});

test('Server.Set validation error is shown and dispatches no reconnect event', async () => {
  const seen = /** @type {string[]} */ ([]);
  fakeWindow.addEventListener('argus:server-changed', () => seen.push('server-changed'));
  fakeWindow.addEventListener('argus:refresh', () => seen.push('refresh'));
  fakeWindow.mygo = {
    call: async (name) => {
      if (name === 'Server.Get') return 'https://host.ts.net:7850';
      throw new Error('plain http is allowed only for loopback hosts');
    },
  };
  openSettings();
  await flushMicrotasks();
  const { form, input, err } = serverElements();
  const opensBefore = store.opens;
  input.value = 'http://example.ts.net:7850';
  form.dispatchEvent({ type: 'submit', preventDefault() {} });
  await flushMicrotasks();
  assert.equal(err.hidden, false);
  assert.equal(err.textContent, 'plain http is allowed only for loopback hosts');
  assert.deepEqual(seen, []);
  assert.equal(store.opens, opensBefore);
});

test('Server.Set success dispatches argus:server-changed and reconnects store stream', async () => {
  const seen = /** @type {string[]} */ ([]);
  fakeWindow.addEventListener('argus:server-changed', () => seen.push('server-changed'));
  fakeWindow.addEventListener('argus:refresh', () => seen.push('refresh'));
  fakeWindow.mygo = {
    call: async (name, value) => {
      if (name === 'Server.Get') return 'https://old.ts.net:7850';
      assert.equal(name, 'Server.Set');
      assert.equal(value, 'https://new.ts.net:7850/');
      return 'https://new.ts.net:7850';
    },
  };
  openSettings();
  await flushMicrotasks();
  const { form, input, err } = serverElements();
  const firstSource = openedSources.at(-1);
  assert.ok(firstSource);
  const opensBefore = store.opens;

  input.value = 'https://new.ts.net:7850/';
  form.dispatchEvent({ type: 'submit', preventDefault() {} });
  await flushMicrotasks();

  assert.equal(err.hidden, true);
  assert.equal(input.value, 'https://new.ts.net:7850');
  assert.deepEqual(seen, ['server-changed', 'refresh']);
  assert.equal(store.opens, opensBefore + 1);
  assert.equal(store.updating, true);
  assert.equal(firstSource.closed, true);
  assert.equal(openedSources.at(-1)?.url, '/api/stream');
  assert.equal(openedSources.at(-1)?.closed, false);
});
