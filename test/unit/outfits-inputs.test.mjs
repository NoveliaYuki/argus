// What the logo's outfits and the picture items (web/slimes/engine) take from
// outside: the pack's logo, what of it becomes style rules and classes, a
// weather's name, a playback rate and a sheet's numbers. Each is given something malformed and something hostile. No page:
// only what needs none.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

// MASCOTS_WEB points the tests at another copy of web/.
const web = process.env.MASCOTS_WEB || fileURLToPath(new URL('../../web/', import.meta.url));
const read = (file) => readFileSync(`${web}/${file}`, 'utf8');

// The engine's files in the order the page loads them (app/theme-boot.js).
const files = [...read('app/theme-boot.js').matchAll(/'slimes\/engine\/((?!gl)[\w-]+\.js)'/g)].map((m) => m[1]);

/** A fresh page with the engine and the outfits, wearing a pack with the given logo. */
function page(logo = {}, more = {}) {
  const window = /** @type {any} */ ({ ...more });
  const context = { window, CustomEvent: class {} };
  for (const file of files) runInNewContext(read(`slimes/engine/${file}`), context);
  window.Mascots.useTheme({ items: {}, logo });
  return window;
}

const inherited = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'];
const plain = (value) => JSON.parse(JSON.stringify(value));

test('a weather that is none dresses nothing', () => {
  const { MascotOutfits: outfits } = page();
  assert.equal(outfits.outfitFor(false, 'rain'), 'rain');
  for (const bad of [undefined, null, '', 'hail', '<script>', ...inherited]) {
    assert.equal(outfits.outfitFor(false, bad), 'none', String(bad));
  }
});

test("a scene of the pack keeps only its parts' names, plain transforms and known easings", () => {
  const hostile = 'url(javascript:alert(1))';
  const { OutfitParts: parts } = page({
    transitions: {
      'none>rain': {
        ms: 'long',
        face: -5,
        drink: { prop: '"><script>', at: {} },
        steps: [
          null,
          { part: '"]<img>' },
          {
            part: 'act',
            ms: -1,
            at: 'soon',
            easing: hostile,
            keyframes: [{ transform: hostile, opacity: 9, offset: -1, color: 'red' }, null],
          },
        ],
      },
      'rain>none': 'all of it',
    },
  });
  assert.deepEqual(plain(parts.sceneOf('none', 'rain')), {
    name: 'No outfit to rain',
    ms: 900,
    face: 0,
    drink: null,
    steps: [{ t: 'act', f: [{ opacity: 1, offset: 0 }, {}], at: 0, dur: 1, ease: 'ease-in-out' }],
  });
  assert.equal(parts.sceneOf('rain', 'none').ms, 900);
});

test("a prop's drink without a plain carried class and a point to touch is none", () => {
  const { OutfitParts: parts } = page();
  for (const drink of [undefined, 'juice', {}, { carry: '.x', touch: [1, 2] }, { carry: 't-cup', touch: 'mouth' }]) {
    assert.equal(parts.drinkOf({ outfit: 'sunny', drink }), null, String(JSON.stringify(drink)));
  }
  const drink = parts.drinkOf({ outfit: 'sunny', drink: { carry: 't-cup', touch: ['a', 2], lean: 1e9, hold: -1, swallows: 'all' } });
  assert.deepEqual(plain([drink.touch, drink.lean, drink.hold, drink.swallows]), [[58.8, 2], 10, 1, []]);
});

test('parts and props with names that are not plain are left out', () => {
  const { MascotOutfits: outfits, OutfitParts: parts } = page({
    outfits: { rain: { label: 7, worn: [null, { name: '"><b>' }, { name: 'hat' }], props: 'all' } },
    props: { '<b>': { outfit: 'rain' }, lamp: { outfit: 'no-such' }, cup: null, pot: { outfit: 'rain' } },
  });
  assert.deepEqual(plain(parts.partsOf('rain', 'worn')), [{ name: 'hat' }]);
  assert.deepEqual(plain(parts.partsOf('rain', 'props')), []);
  assert.deepEqual(plain(outfits.props.map((p) => p.name)), ['pot']);
  assert.equal(outfits.labels.rain, '7');
});

/** The style rules made for a pack's props, one a line. */
function rulesOf(props) {
  let text = '';
  const sheets = {
    document: { adoptedStyleSheets: [] },
    CSSStyleSheet: class {
      replaceSync(rules) {
        text = rules;
      }
    },
  };
  const window = Object.assign(page({ props }), sheets);
  window.OutfitParts.themeRules();
  return text ? text.split('\n') : [];
}

const hostileText = ['0; } body { display: none', 'url(javascript:alert(1))', '"></style><script>', '*/ @import "x"; /*'];
const lamp = { outfit: 'night', part: 'lamp', hit: [100, 60, 20, 30] };
const box = (sel, x, y, w, h) =>
  `${sel} { left: calc(${x} / 120 * 100%); top: calc(${y} / 120 * 100%); width: calc(${w} / 120 * 100%); height: calc(${h} / 120 * 100%); }`;
const shownRule = '.mo-props[data-outfit="night"]:not([data-outfit-playing]) .mo-btn-lamp { display: block; }';

test("a prop's button has the rules of its numbers", () => {
  const off = '.mo-props[data-switch-lamp="off"] .mo-btn-lamp';
  const shape = {
    hitShape: [
      [100, 60],
      [120, 60],
      [110, 90],
    ],
    hitOff: [1, 2, 3, 4],
    switch: true,
  };
  assert.deepEqual(rulesOf({ lamp: { ...lamp, ...shape } }), [
    box('.mo-btn-lamp', 100, 60, 20, 30),
    shownRule,
    box(off, 1, 2, 3, 4),
    '.mo-btn-lamp { clip-path: polygon(0% 0%, 100% 0%, 50% 100%); }',
    `${off} { clip-path: none; }`,
  ]);
});

test("numbers of a prop's button that are none are nought, and a list of another length is no button", () => {
  for (const bad of [...hostileText, NaN, Infinity, {}, undefined]) {
    assert.deepEqual(rulesOf({ lamp: { ...lamp, hit: [bad, 60, 20, bad] } }), [box('.mo-btn-lamp', 0, 60, 20, 0), shownRule], String(bad));
  }
  for (const hit of [undefined, null, 'all', [], [1, 2, 3], [1, 2, 3, 4, 5], { length: 4 }, ...hostileText]) {
    assert.deepEqual(rulesOf({ lamp: { ...lamp, hit } }), [], String(JSON.stringify(hit)));
    assert.equal(rulesOf({ lamp: { ...lamp, switch: true, hitOff: hit } }).length, 2, String(JSON.stringify(hit)));
  }
});

test("an outline of a prop's button is made of numbers alone, or there is none", () => {
  const outline = (hitShape, hit = lamp.hit) => rulesOf({ lamp: { ...lamp, hit, hitShape } }).slice(2);
  for (const bad of [...hostileText, NaN, {}]) {
    assert.deepEqual(
      outline([
        [bad, 60],
        [120, bad],
        [110, 90],
      ]),
      ['.mo-btn-lamp { clip-path: polygon(-500% 0%, 100% -200%, 50% 100%); }'],
    );
    assert.deepEqual(outline([bad, [120, 60], [110, 90]]), [], String(bad));
    assert.deepEqual(outline(bad), [], String(bad));
  }
  assert.deepEqual(
    outline([
      [1, 1],
      [2, 2],
    ]),
    [],
  );
  assert.deepEqual(
    outline(
      [
        [1, 1],
        [2, 2],
        [3, 3],
      ],
      [100, 60, 0, 30],
    ),
    [],
  );
  assert.deepEqual(
    outline(
      [
        [1, 1],
        [2, 2],
        [3, 3],
      ],
      [100, 60, 20, -1],
    ),
    [],
  );
});

test('a prop moves under the pointer only by a plain transform about a point', () => {
  const hover = (more) => rulesOf({ lamp: { ...lamp, hit: null, ...more } });
  const target = '.mo-props .mo-night-lamp';
  const origin = (x, y) => `${target} { transform-origin: ${x}px ${y}px; transition: transform .15s ease; }`;
  const moved =
    '.mo-props:not(.mo-drinking):has(.mo-btn-lamp:hover, .mo-btn-lamp:focus-visible) .mo-night-lamp { transform: rotate(4deg) scale(1.1); }';
  const transform = 'rotate(4deg) scale(1.1)';
  assert.deepEqual(hover({ hover: { transform, origin: [110, 90] } }), [origin(110, 90), moved]);
  for (const bad of [...hostileText, 7, null, {}, ['rotate(4deg)'], 'rotate(4deg); color: red', 'rotate(4deg) url(x)', '']) {
    assert.deepEqual(hover({ hover: { transform: bad, origin: [110, 90] } }), [], String(bad));
  }
  for (const bad of hostileText) {
    assert.deepEqual(hover({ hover: { transform, origin: [bad, 90] } }), [origin(58.8, 90), moved], bad);
    assert.deepEqual(hover({ hover: { transform, origin: bad } }), [origin(58.8, 66), moved], bad);
    assert.deepEqual(hover({ part: bad, hover: { transform } }), [], bad);
    assert.deepEqual(hover({ hover: bad }), [], bad);
  }
});

const hostileNames = [...hostileText, 'a b', 'a,body', 'a:hover', 'a"]', 'A', '-a', '', 'x'.repeat(41)];

test('a prop with a name or an outfit that is not plain has no rule', () => {
  for (const bad of hostileNames) {
    assert.deepEqual(rulesOf({ [bad]: { ...lamp, hover: { transform: 'scale(2)' } } }), [], bad);
    assert.deepEqual(rulesOf({ lamp: { ...lamp, outfit: bad, hover: { transform: 'scale(2)' } } }), [], bad);
  }
});

/** The props' layer made for a pack, and every selector asked of it. */
function layerOf(logo) {
  const asked = /** @type {string[]} */ ([]);
  const made = /** @type {any[]} */ ([]);
  const createElement = (tag) => {
    const attributes = {};
    const node = {
      tag,
      attributes,
      children: /** @type {any[]} */ ([]),
      setAttribute: (name, value) => (attributes[name] = value),
      addEventListener() {},
      appendChild: (child) => node.children.push(child),
      querySelectorAll: (selector) => (asked.push(selector), []),
    };
    made.push(node);
    return node;
  };
  const window = Object.assign(page(logo), { document: { createElement } });
  const layer = window.OutfitParts.propLayer({ p: 'p', opts: {} });
  return { layer, asked, buttons: made.filter((node) => node.tag === 'button') };
}

test("the props' layer has the classes of plain names alone", () => {
  const part = (name) => ({ name, drawing: 'x.svg' });
  const { layer, asked, buttons } = layerOf({
    outfits: { night: { props: [part('lamp'), ...hostileNames.map(part)] } },
    effects: [part('spark'), ...hostileNames.map(part)].map((e) => ({ ...e, layer: 'props' })),
    props: {
      lamp: {
        ...lamp,
        tip: '"><img src=x>: now',
        origins: Object.fromEntries(['t-arm', ...hostileNames, '.t-arm', 't-a b', 't-a,*'].map((c) => [c, [1, 2]])),
      },
      ...Object.fromEntries(hostileNames.map((name) => [name, lamp])),
    },
  });
  const values = [...layer.innerHTML.matchAll(/ (?:class|data-part)="([^"]*)"/g)]
    .map((m) => m[1])
    .filter((value) => /lamp|spark|fx/.test(value));
  assert.deepEqual(values, ['mo-part mo-night-lamp', 'night.lamp', 'mo-idle mo-idle-lamp', 'mo-part mo-fx', 'fx.spark']);
  assert.equal(layer.innerHTML.match(/mo-part/g).length, 2);
  assert.doesNotMatch(layer.innerHTML, /script|import|body|javascript/);
  assert.deepEqual(asked, ['.mo-part[data-part]', '.mo-o-night .t-arm']);
  assert.deepEqual(
    buttons.map((b) => [b.className, b.attributes['data-prop'], b.attributes['aria-label'], b.title]),
    [['mo-btn mo-btn-lamp', 'lamp', '"><img src=x>: now', '"><img src=x>']],
  );
});

/** An animation as far as a rate needs one; like the browser's, a rate is a finite number. */
class Clock {
  set playbackRate(rate) {
    this.updatePlaybackRate(rate);
  }
  updatePlaybackRate(rate) {
    if (!Number.isFinite(Number(rate))) throw new TypeError('a rate is a finite number');
    this.rate = rate;
  }
  play() {}
  cancel() {}
}

/** A dressed mascot with no drawing, so that a change plays its clocks alone. */
function dressed() {
  const window = page(
    {},
    { Animation: Clock, KeyframeEffect: class {}, document: { timeline: {}, addEventListener() {}, dispatchEvent() {} } },
  );
  const node = () => ({
    setAttribute() {},
    removeAttribute() {},
    querySelectorAll: () => [],
    querySelector: () => null,
    classList: { add() {}, remove() {} },
  });
  const el = { ...node(), dispatchEvent() {}, style: { getPropertyValue: () => '' } };
  const st = /** @type {any} */ ({ el, layer: node(), current: 'none', playing: null, prop: null, off: {}, rate: 1 });
  window.OutfitParts.state.set(el, st);
  return { outfits: window.MascotOutfits, el, st };
}

test('a playback rate that is no finite number above zero is not taken', () => {
  for (const rate of [Infinity, -1, 0, NaN, 'fast']) {
    const { outfits, el, st } = dressed();
    outfits.wear(el, 'rain', { rate: /** @type {number} */ (rate) });
    assert.equal(st.playing.rate, 1, String(rate));
    outfits.setRate(el, /** @type {number} */ (rate));
    assert.equal(st.rate, 1, String(rate));
  }
});

test("an outfit's name that is none is no outfit", () => {
  for (const bad of ['', '<script>', ...inherited]) {
    const { outfits, el, st } = dressed();
    outfits.wear(el, 'rain', { animate: false });
    outfits.wear(el, bad, { animate: false });
    assert.equal(st.current, 'none', bad);
  }
});

/** The picture items' part of a slime's markup. */
function picture(set) {
  const window = /** @type {any} */ ({ document: { addEventListener() {} } });
  runInNewContext(read('slimes/engine/pictures.js'), { window });
  return window.MascotPictures.markup({ pictures: set });
}

/** A set whose every number is one, with `more` in place of its own values. */
const pictures = (more = {}) => ({
  frame: [8, 8],
  size: [4, 4],
  at: [60, 60],
  clips: { sleep: { sheet: 'a.png', frames: 2, cols: 2 } },
  ...more,
});

test('a picture set that is none, or whose numbers are none, draws nothing', () => {
  assert.match(picture(pictures()), /^<g class="m-pic-breathe"/);
  for (const bad of [undefined, 'sheet', {}, { frame: 'all', size: [1, 1], at: [1, 1], clips: {} }]) {
    assert.equal(picture(bad), '', String(JSON.stringify(bad)));
  }
  for (const bad of ['"><script>', '8', NaN, Infinity, null, {}]) {
    for (const key of ['frame', 'size', 'at', 'anchor']) {
      assert.equal(picture(pictures({ [key]: [bad, 1] })), '', `${key} ${String(bad)}`);
      assert.equal(picture(pictures({ [key]: [1, bad] })), '', `${key} ${String(bad)}`);
    }
    assert.equal(picture(pictures({ clips: { sleep: { sheet: 'a.png', frames: bad } } })), '', `frames ${String(bad)}`);
  }
  for (const key of ['frame', 'size']) {
    for (const pair of [
      [0, 8],
      [8, 0],
      [-1, 8],
      [8, -1],
    ]) {
      assert.equal(picture(pictures({ [key]: pair })), '', `${key} ${pair}`);
    }
  }
  // No frames or fewer is no clip; so are columns below none. No columns says one row of all the frames.
  for (const clip of [{ frames: 0 }, { frames: -1 }, { frames: 2, cols: -1 }]) {
    assert.equal(picture(pictures({ clips: { sleep: { sheet: 'a.png', ...clip } } })), '', JSON.stringify(clip));
  }
  for (const clip of [{ frames: 1 }, { frames: 2, cols: 0 }]) {
    assert.match(picture(pictures({ clips: { sleep: { sheet: 'a.png', ...clip } } })), /m-pic-sheet/, JSON.stringify(clip));
  }
  for (const clips of [undefined, {}, { sleep: null }, { sleep: { sheet: 'a.png', frames: 2, cols: '"><script>' } }]) {
    assert.equal(picture(pictures({ clips })), '', String(JSON.stringify(clips)));
  }
});

test("a sheet's hostile name is drawn as a plain one", () => {
  const markup = picture(pictures({ clips: { sleep: { sheet: '"><script>', frames: 2 } } }));
  assert.doesNotMatch(markup, /<script/);
  assert.match(markup, /data-sheet="script"/);
});

test('a frame rate past the format’s sixty plays at sixty', () => {
  const frames = [];
  const images = [{ getAttribute: () => 'a.png', setAttribute() {} }];
  const window = /** @type {any} */ ({
    document: { addEventListener() {}, hidden: false, documentElement: { getAttribute: () => null } },
    requestAnimationFrame: (f) => frames.push(f),
  });
  runInNewContext(read('slimes/engine/pictures.js'), { window });
  const set = { frame: [8, 8], size: [8, 8], at: [0, 0], clips: { sleep: { sheet: 'a.png', frames: 1000, loop: true, fps: 1e15 } } };
  const id = String(/data-pic="(\d+)"/.exec(window.MascotPictures.markup({ pictures: set }))?.[1]);
  const node = { getAttribute: () => id, parentNode: null, isConnected: true, querySelectorAll: () => images };
  const el = { querySelectorAll: () => [node], classList: { contains: () => false }, getAttribute: () => null };
  window.MascotPictures.attach(el);
  for (const now of [1000, 1100]) frames.splice(0).forEach((f) => f(now));
  assert.equal(window.MascotPictures.state(el)[0].frame, 6);
});
