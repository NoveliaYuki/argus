// What the page reads and takes as it stands: the choices the browser keeps and
// the messages of the diagram frames. Malformed and hostile values, on a
// stand-in page. Run with: node --test test/unit

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const boot = readFileSync(new URL('../../web/app/theme-boot.js', import.meta.url), 'utf8');

/**
 * Runs theme-boot.js over the kept texts and the data block; gives the root
 * element's attributes and the parsed block.
 * @param {Record<string, string>} kept
 * @param {string} [block]
 */
function booted(kept, block) {
  const attrs = /** @type {Record<string, string>} */ ({});
  const window = /** @type {any} */ ({ matchMedia: () => ({ matches: false }), navigator: {} });
  vm.runInNewContext(boot, {
    window,
    document: {
      documentElement: {
        getAttribute: (/** @type {string} */ name) => attrs[name] ?? null,
        setAttribute: (/** @type {string} */ name, /** @type {string} */ value) => (attrs[name] = value),
        removeAttribute: (/** @type {string} */ name) => delete attrs[name],
      },
      querySelector: () => null,
      getElementById: (/** @type {string} */ id) => (id === 'am-boot' && block !== undefined ? { textContent: block } : null),
      currentScript: null,
    },
    localStorage: { getItem: (/** @type {string} */ key) => kept[key.replace('agent-monitor.', '')] ?? null },
    setTimeout() {},
  });
  return { attrs, block: window.AgentMonitorBoot };
}

const HOSTILE = ['not JSON', '7', 'null', '{}', '["neon"]', '{"toString":1}', '"__proto__"', '"constructor"', '"dark\\"><script>"'];

test('a kept theme, look or power choice that is none reads as the default', () => {
  for (const value of HOSTILE) {
    const { attrs } = booted({ theme: value, look: value, 'agents.mode': value, power: value });
    assert.deepEqual(
      [attrs['data-theme'], attrs['data-theme-from'], attrs['data-look'], attrs['data-power']],
      ['dark', 'config', 'professional', undefined],
      value,
    );
  }
});

test('look stays professional without hasSlimes and allows slimes when a pack provides them', () => {
  assert.equal(booted({ look: '"slimes"' }, '{"theme":{"hasSlimes":false}}').attrs['data-look'], 'professional');
  assert.equal(booted({ look: '"slimes"' }).attrs['data-look'], 'professional');
  assert.equal(booted({}, '{"theme":{"hasSlimes":true}}').attrs['data-look'], 'slimes');
  assert.equal(booted({ look: '"professional"' }, '{"theme":{"hasSlimes":true}}').attrs['data-look'], 'professional');
  assert.equal(booted({ look: '"slimes"' }, '{"theme":{"hasSlimes":true}}').attrs['data-look'], 'slimes');
});

test('a data block that is no object is passed over', () => {
  for (const block of ['', 'not JSON', '7', '"text"', 'null', '</script>']) assert.equal(booted({}, block).block, null, block);
});

// The page's modules, on a stand-in page.

const listeners = /** @type {Record<string, (e: unknown) => void>} */ ({});
const made = /** @type {any[]} */ ([]);
const kept = /** @type {Record<string, string>} */ ({});

class Stand {
  constructor(/** @type {string} */ tag) {
    this.tag = tag;
    this.className = '';
    this.textContent = '';
    this.isConnected = true;
    this.dataset = /** @type {Record<string, string>} */ ({});
    this.children = /** @type {any[]} */ ([]);
    const style = /** @type {Record<string, string>} */ ({});
    this.style = Object.assign(style, {
      setProperty: (/** @type {string} */ k, /** @type {string} */ v) => (style[k] = v),
      removeProperty() {},
    });
    this.classList = { add() {}, remove() {} };
    if (tag === 'iframe') this.contentWindow = { postMessage() {} };
  }
  setAttribute() {}
  addEventListener() {}
  getBoundingClientRect() {
    return { width: 0 };
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  prepend(...nodes) {
    this.children.unshift(...nodes);
  }
  remove() {}
}

Object.assign(globalThis, {
  Node: Stand,
  window: { innerWidth: 1600, addEventListener: (name, fn) => (listeners[name] = fn) },
  document: {
    createElement: (/** @type {string} */ tag) => {
      const node = new Stand(tag);
      made.push(node);
      return node;
    },
  },
  localStorage: { getItem: (key) => kept[key] ?? null, setItem() {}, removeItem() {} },
  ResizeObserver: class {
    observe() {}
    unobserve() {}
  },
});

const { createResizer } = await import('../../web/app/resize.js');
const { drawDiagrams } = await import('../../web/sections/prdiagrams.js');

test('a kept panel width that is no width is not taken, and a huge one is held to the limit', () => {
  const width = (/** @type {string} */ text) => {
    kept['agent-monitor.side.w'] = text;
    const main = /** @type {any} */ (new Stand('div'));
    createResizer(
      /** @type {any} */ ({
        main,
        panel: new Stand('div'),
        side: 'left',
        key: 'side.w',
        name: 'list',
        min: 200,
        max: 500,
        prop: '--w',
        cls: 'w',
      }),
    );
    return main.style['--w'];
  };
  for (const bad of ['not JSON', 'null', '-50', '0', '{}', '"wide"', '"300px;background:url(x)"', '1e999']) {
    assert.equal(width(bad), undefined, bad);
  }
  assert.deepEqual([width('1000000000'), width('5'), width('320')], ['500px', '200px', '320px']);
});

test("a message is taken from a diagram's own frame only, and its numbers and text are bounded", (t) => {
  const box = /** @type {any} */ (new Stand('div'));
  box.querySelector = () => ({ textContent: 'graph TD; a-->b' });
  const real = globalThis.setTimeout;
  t.after(() => (globalThis.setTimeout = real));
  globalThis.setTimeout = /** @type {any} */ (() => 0);
  drawDiagrams([box], 'dark', null);
  const frame = made.findLast((n) => n.tag === 'iframe');
  const send = (/** @type {unknown} */ data, source = frame.contentWindow) => listeners.message({ source, data });

  send({ type: 'size', height: 300 }, { postMessage() {} });
  send({ type: 'error', message: 'forged' }, null);
  for (const data of [null, 'size', 7, { type: 'other' }]) send(data);
  assert.deepEqual([box.dataset.ghState, frame.style.height], ['drawing', undefined]);

  for (const [height, shown] of [
    ['1; top: 0', '40px'],
    [-5, '40px'],
    [1e12, '8000px'],
  ]) {
    send({ type: 'size', height });
    assert.equal(frame.style.height, shown, String(height));
  }

  send({ type: 'error', message: '<img src=x onerror=alert(1)>'.repeat(100) });
  const text = made.findLast((n) => n.className === 'gh-mermaid-error-text').textContent;
  assert.equal(box.dataset.ghState, 'error');
  assert.equal(text.length, 600);
});
