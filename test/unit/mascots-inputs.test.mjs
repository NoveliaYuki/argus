// What the slime engine (web/slimes/engine) takes from outside: a theme pack, a
// look's name, a mood, the orbit's dots and a project's colour. Each is given
// something malformed and something hostile. No page: only what needs none.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

// MASCOTS_WEB points the tests at another copy of web/.
const web = process.env.MASCOTS_WEB || fileURLToPath(new URL('../../web/', import.meta.url));
const read = (file) => readFileSync(`${web}/${file}`, 'utf8');

// The engine's files in the order the page loads them (app/theme-boot.js).
const files = [...read('app/theme-boot.js').matchAll(/'slimes\/engine\/(mascots?[\w-]*)\.js'/g)].map((m) => `${m[1]}.js`);

/** @returns {Mascots} a fresh engine with one item and one drawing */
function engine(errors = /** @type {unknown[]} */ ([])) {
  const window = /** @type {any} */ ({});
  const console = { error: (/** @type {unknown} */ err) => errors.push(err) };
  for (const file of files) runInNewContext(read(`slimes/engine/${file}`), { window, console });
  window.Mascots.useTheme({
    items: { cap: { label: 'Cap', kind: 'worn', parts: [{ drawing: 'cap.svg' }] } },
    drawings: { 'cap.svg': '<path id="a" fill="var(--project)" d="M0 0"/>' },
    aliases: { hat: 'cap' },
  });
  return window.Mascots;
}

const inherited = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'];

test('a pack that is not one is refused', () => {
  const mascots = engine();
  for (const bad of [null, undefined, 3, 'pack', {}, { items: null }, { items: 'all' }]) {
    assert.equal(mascots.useTheme(bad), false, String(JSON.stringify(bad)));
  }
  assert.deepEqual(
    Array.from(mascots.items(), (item) => item.name),
    ['cap', 'none'],
  );
});

test('a name of a pack that is not a plain name is left out', () => {
  const mascots = engine();
  mascots.useTheme({
    items: { 'Bad Name': {}, '<img src=x>': {}, none: { label: 'mine' }, gone: null, ok: { parts: 'all' } },
    aliases: { '<b>': 'ok', lost: 'nothing', ...Object.fromEntries(inherited.map((name) => [`x${name}`, name])) },
  });
  assert.deepEqual(
    Array.from(mascots.items(), (item) => item.name),
    ['ok', 'none'],
  );
  assert.deepEqual({ ...mascots.aliases }, {});
});

test('a look that no item has is no item', () => {
  const mascots = engine();
  assert.equal(mascots.resolveItem('cap+hat+CAP'), 'cap');
  for (const bad of [null, 7, '<script>', '+++', 'no-such-item', ...inherited]) {
    assert.equal(mascots.resolveItem(bad), 'none', String(bad));
    assert.match(mascots.svg(/** @type {string} */ (bad), 'happy'), /^<svg /, String(bad));
    assert.equal(mascots.wears(/** @type {string} */ (bad), 'cap'), false);
  }
});

test('a state or a kind that is only a key of every object has no drawing of its own', () => {
  for (const name of inherited.filter((word) => /^[a-z]+$/i.test(word))) {
    const mascots = engine();
    const items = {
      hat: { kind: 'worn', parts: [{ drawing: 'cap.svg', states: { [name]: 'cap.svg' } }] },
      pin: { kind: name, parts: [{ drawing: 'cap.svg' }] },
    };
    assert.equal(mascots.useTheme({ items, drawings: { 'cap.svg': '<path d="M0 0"/>' } }), true, name);
    assert.match(mascots.svg('hat+pin', 'happy'), /data-item="pin"/, name);
  }
});

test('a pack that cannot be taken whole is refused with its error logged, and the one in use stays', () => {
  const errors = /** @type {Error[]} */ ([]);
  const mascots = engine(errors);
  const now = () => [mascots.themeData(), Array.from(mascots.items(), (item) => item.name), { ...mascots.aliases }];
  const before = now();
  const picture = () => mascots.svg('cap', 'happy').replaceAll(/mascot-s\d+/g, 'p');
  const drawn = picture();
  for (const part of [null, { orbit: {}, drawing: 'x.svg' }]) {
    const items = { other: { kind: 'worn', parts: [part] } };
    if (part) Object.assign(items.other, { kind: 'companion', float: { period: 1, path: [null] } });
    assert.equal(mascots.useTheme({ items, aliases: { thing: 'other' } }), false, JSON.stringify(part));
    assert.equal(errors.splice(0).filter((err) => err.name === 'TypeError').length, 1, JSON.stringify(part));
    assert.deepEqual(now(), before);
    assert.equal(picture(), drawn);
  }
});

test('a mood that is not one is the awake one', () => {
  const mascots = engine();
  const awake = mascots.svg('cap', 'awake').replaceAll(/mascot-s\d+/g, 'p');
  for (const bad of [undefined, 9, '"><script>', ...inherited]) {
    const picture = mascots.svg('cap', /** @type {string} */ (bad));
    assert.equal(picture.replaceAll(/mascot-s\d+/g, 'p'), awake, String(bad));
  }
});

/** As much of an element as making a slime with no pointer needs. */
function element() {
  const attributes = new Map();
  const properties = new Map();
  return {
    innerHTML: '',
    className: '',
    ownerDocument: {},
    attributes,
    properties,
    style: { setProperty: (name, value) => properties.set(name, value) },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute: (name, value) => attributes.set(name, value),
    getAttribute: (name) => attributes.get(name) ?? null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

/** An engine whose one item is an orbit of dots, with a document to make slimes in. */
function ringed(more = {}) {
  const window = /** @type {any} */ ({ requestAnimationFrame: () => 1, ...more });
  for (const file of files) runInNewContext(read(`slimes/engine/${file}`), { window, console: { error() {} } });
  window.Mascots.useTheme({
    items: { ring: { parts: [{ orbit: { sample: ['#111111'], dot: 'dot.svg' } }] } },
    drawings: { 'dot.svg': '<circle class="dot" fill="var(--project)" r="2"/>' },
  });
  const document = /** @type {any} */ ({ createElement: (/** @type {string} */ tag) => Object.assign(element(), { tag }) });
  const create = (options) => window.Mascots.create({ item: 'ring', document, followPointer: false, interactive: false, ...options });
  return { mascots: window.Mascots, window, create };
}

/** The markup of a slime whose orbit was asked for with `orbit`, by `create` and by `setOrbit` alike. */
function orbiting(orbit) {
  const { mascots, create } = ringed();
  const made = create({ orbit }).innerHTML;
  const given = create({ orbit: [{ key: 'before', color: '#999999' }] });
  mascots.setOrbit(given, orbit);
  const bare = (/** @type {string} */ markup) => markup.replaceAll(/mascot\d+/g, 'p');
  assert.equal(bare(given.innerHTML), bare(made), 'setOrbit and create show the same dots');
  return made;
}

const colours = (markup) => [...markup.matchAll(/class="dot" fill="(#[0-9a-f]+)"/g)].map((m) => m[1]);

test('an orbit dot with a hostile key is left out, and a hostile colour is grey', () => {
  const markup = orbiting([
    { key: 'constructor', color: '#aa0000' },
    { key: '"><script>', color: '#00bb00' },
    { key: 'b', color: '"/><script>alert(1)</script>' },
    { key: 'constructor', color: '#0000cc' },
    null,
    undefined,
    0,
    7,
  ]);
  assert.doesNotMatch(markup, /script|#00bb00|#0000cc/);
  assert.deepEqual([...new Set(colours(markup))], ['#aa0000', '#8b949e']);
});

test('an orbit that is no list shows the sample, and a long one stops at twelve', () => {
  for (const bad of [undefined, 'all', 3, { length: 5 }]) {
    assert.deepEqual([...new Set(colours(orbiting(bad)))], ['#111111'], String(bad));
  }
  const many = Array.from({ length: 40 }, (_, i) => ({ key: `k${i}`, color: `#${String(100000 + i)}` }));
  const shown = new Set(colours(orbiting(many)));
  assert.equal(shown.size, 12);
});

test("a colour that is not a colour is the pack's grey", () => {
  const mascots = engine();
  assert.match(mascots.drawing('cap.svg', 'p', { color: '#abc' }), /fill="#abc"/);
  for (const bad of ['red', '#12345', '"/><script>alert(1)</script>', 'url(x)']) {
    assert.equal(mascots.drawing('cap.svg', 'p', { color: bad }), '<path id="p-a" fill="#8b949e" d="M0 0"/>', bad);
  }
  assert.equal(mascots.drawing('no-such.svg', 'p'), '');
  assert.equal(mascots.drawing(/** @type {any} */ ({}), 'p'), '');
});

test('what a slime is made with stays text: its label, class, tag and size', () => {
  const { create } = ringed();
  const hostile = '"><img src=x onerror=alert(1)>';
  const slime = create({ label: hostile, className: hostile, size: hostile, seed: hostile });
  assert.doesNotMatch(slime.innerHTML, /onerror/);
  assert.equal(slime.attributes.get('aria-label'), hostile);
  assert.equal(slime.className, `mascot ${hostile}`);
  for (const tag of [undefined, '', 'a b', '<li>', 'script', 'SCRIPT', 'style', 'iframe', 'object', 'embed', 7, {}]) {
    assert.equal(create({ tag }).tag, 'div', String(tag));
  }
  assert.equal(create({ tag: 'li' }).tag, 'li');
  assert.equal(create({ tag: 'LI' }).tag, 'LI');
  for (const size of [NaN, Infinity, -Infinity]) {
    assert.equal(create({ size }).properties.has('--m-size'), false, String(size));
  }
  assert.equal(create({ size: 40 }).properties.get('--m-size'), '40px');
});

/** Web Animations as far as a drink's clocks need them; like the browser's, a rate is a finite number. */
function animations() {
  return {
    document: { timeline: {} },
    KeyframeEffect: class {},
    Animation: class {
      set playbackRate(rate) {
        if (!Number.isFinite(Number(rate))) throw new TypeError('a rate is a finite number');
      }
      play() {}
      cancel() {}
    },
  };
}

test("a drink's options that are not numbers in reason are the usual ones", () => {
  const { mascots, create } = ringed(animations());
  const slime = create({});
  const usual = mascots.drink(slime, {});
  const times = (d) => [d.touch, d.leave, d.end, d.lean];
  for (const bad of [undefined, 'soon', 7, { at: 'x', reach: {}, hold: NaN, back: Infinity, lean: '"><' }]) {
    assert.deepEqual(times(mascots.drink(slime, /** @type {any} */ (bad))), times(usual), String(JSON.stringify(bad)));
  }
  for (const rate of [Infinity, -1, 'fast', NaN]) {
    assert.ok(mascots.drink(slime, /** @type {any} */ ({ rate, easing: 'url(x)', swallows: 'all' })), String(rate));
  }
  assert.equal(mascots.drink(slime, { lean: 1e9 }).lean, 10);
  assert.equal(mascots.drink(/** @type {any} */ ({}), {}), null);
});

test('a bundle that is no pack is not taken into use', async () => {
  const { mascots, window } = ringed();
  const before = mascots.themeData();
  const answer = (value) => () => Promise.resolve({ ok: true, json: () => value });
  const bad = [
    () => Promise.reject(new Error('offline')),
    () => Promise.resolve({ ok: false, json: () => Promise.resolve({ items: {} }) }),
    answer(Promise.reject(new SyntaxError('not JSON'))),
    answer(Promise.resolve(null)),
    answer(Promise.resolve('<html>')),
    answer(Promise.resolve({ items: 'all' })),
    answer(Promise.resolve({ items: { x: { parts: [null] } } })),
  ];
  for (const [i, fetch] of bad.entries()) {
    window.fetch = fetch;
    assert.equal(await mascots.loadTheme('bundle.json'), false, `answer ${i}`);
    assert.equal(mascots.themeData(), before);
  }
  window.fetch = answer(Promise.resolve({ items: {} }));
  assert.equal(await mascots.loadTheme(''), false);
  assert.equal(await mascots.loadTheme('bundle.json'), true);
});

test('a pack without mascot falls back to a plain circle, and one with mascot renders sanitized SVGs with prefixed ids', () => {
  const mascots = engine();
  const fallback = mascots.svg('cap', 'bright');
  assert.match(fallback, /<g class="m-jelly"><path class="m-outline" d="M58\.8,30 A38,38 0 1,1 58\.8,106 A38,38 0 1,1 58\.8,30 Z"/);
  assert.match(fallback, /<g class="m-face">/);
  assert.doesNotMatch(fallback, new RegExp(['m-' + 'blush', 'ec' + 'afbe', '41' + '475f', '58\\.8,' + '27\\.8'].join('|')));

  assert.equal(
    mascots.useTheme({
      items: { cap: { label: 'Cap', kind: 'worn', parts: [{ drawing: 'cap.svg' }] } },
      mascot: {
        body: 'mascot/body.svg',
        flatBody: 'mascot/body-flat.svg',
        faces: { bright: 'mascot/face-bright.svg' },
      },
      drawings: {
        'cap.svg': '<path id="a" fill="var(--project)" d="M0 0"/>',
        'mascot/body.svg': '<defs><linearGradient id="bg"/></defs><path class="custom-body" fill="url(#bg)" d="M10 10"/>',
        'mascot/body-flat.svg': '<path class="custom-flat" d="M20 20"/>',
        'mascot/face-bright.svg': '<circle class="custom-face" cx="50" cy="60" r="2"/>',
      },
    }),
    true,
  );
  const custom = mascots.svg('cap', 'working');
  assert.match(custom, /class="custom-body"/);
  assert.match(custom, /id="mascot-s\d+-body-bg"/);
  assert.match(custom, /url\(#mascot-s\d+-body-bg\)/);
  assert.match(custom, /class="custom-face"/);
  const flat = mascots.svg('cap', 'working', 'flat');
  assert.match(flat, /class="custom-flat"/);
});
