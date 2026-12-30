// The still picture of a card of a crowd (web/v3/slime-still.js): what each
// picture shows when stills come late or not at all, and the sheets that go
// into them. The page's pictures, canvases and fetches are stand-ins of the
// test's own: what loads, and when, is set by each test. Run with:
// node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';

const BLANK = 'data:image/png;base64,blank';
const page = { loads: true, context: true, held: false, sheets: true, fetches: 0, drawn: '' };
const loading = /** @type {any[]} */ ([]);
const heard = /** @type {Record<string, (e?: any) => void>} */ ({});
// The page's own things are stood in for, each only as far as it is used.
const g = /** @type {any} */ (globalThis);
g.requestAnimationFrame = () => 0;
g.MutationObserver = class {
  observe() {}
};
g.XMLSerializer = class {
  serializeToString(copy) {
    return copy.words + copy.querySelectorAll().map((image) => image.getAttribute('href'));
  }
};
g.FileReader = class {
  onload() {}
  readAsDataURL(blob) {
    this.result = 'data:image/png;base64,' + blob;
    this.onload();
  }
};
g.fetch = async () => ({ ok: page.sheets, status: page.sheets ? 200 : 404, blob: async () => (page.fetches++, 'SHEET') });
g.Image = class {
  onload() {}
  onerror() {}
  set src(url) {
    this.drawn = url;
    loading.push(this);
    if (!page.held) queueMicrotask(() => this.end());
  }
  end() {
    if (page.loads) this.onload();
    else this.onerror();
  }
};
g.document = {
  documentElement: {},
  head: { addEventListener: (type, hear) => (heard['head ' + type] = hear) },
  addEventListener: (type, hear) => (heard[type] = hear),
  createElement() {
    return {
      getContext: () => (page.context ? { drawImage: (image) => (page.drawn = image.drawn) } : null),
      toDataURL: () => (page.drawn ? 'data:image/png;base64,' + encodeURIComponent(page.drawn) : BLANK),
    };
  },
};
const { mayHave, onLooks, show, stillOf } = await import('../../web/v3/slime-still.js');

function picture(src) {
  const attrs = new Map(src ? [['src', src]] : []);
  return /** @type {any} */ ({
    hasAttribute: (n) => attrs.has(n),
    getAttribute: (n) => attrs.get(n) ?? null,
    set src(url) {
      attrs.set('src', url);
    },
  });
}
// A picture part's <image>, as the engine writes it (pictures.js).
function part(href) {
  let at = href;
  return { getAttribute: () => at, setAttribute: (_, value) => (at = value) };
}
const drawing = (words, parts = []) =>
  test.mock.fn(() => /** @type {any} */ ({ words: '<svg>' + words + '</svg>', querySelectorAll: () => parts }));
const settled = () => new Promise((done) => setImmediate(done));
const sheetLoaded = (id) => heard['head load']({ target: { id } });

let warned, erred;
test.beforeEach(() => {
  test.mock.restoreAll();
  warned = test.mock.method(console, 'warn', () => {}).mock;
  erred = test.mock.method(console, 'error', () => {}).mock;
  Object.assign(page, { loads: true, context: true, held: false, sheets: true, fetches: 0, drawn: '' });
  loading.length = 0;
});

test('a still is the drawing at once, and its pixels once painted', async () => {
  const img = picture();
  show(img, stillOf('painted', drawing('one')));
  assert.match(img.getAttribute('src'), /^data:image\/svg\+xml/);
  await settled();
  assert.match(img.getAttribute('src'), /^data:image\/png/);
  assert.notEqual(img.getAttribute('src'), BLANK);
});

test('where it cannot be painted to pixels it stays the drawing, never blank', async () => {
  page.context = false;
  const img = picture();
  show(img, stillOf('no context', drawing('two')));
  await settled();
  assert.match(img.getAttribute('src'), /^data:image\/svg\+xml/);
});

test('one that does not load leaves the drawing the card had', async () => {
  page.loads = false;
  const img = picture('data:image/png;base64,before');
  show(img, stillOf('broken', drawing('three')));
  await settled();
  assert.equal(img.getAttribute('src'), 'data:image/png;base64,before');
});

test('a later still takes the place of one that loads after it', async () => {
  page.held = true;
  const img = picture('data:image/png;base64,before');
  show(img, stillOf('first', drawing('four')));
  const second = /** @type {any} */ (stillOf('second', drawing('five')));
  show(img, second);
  await settled();
  const [first, later] = loading;
  later.end();
  await settled();
  first.end();
  await settled();
  assert.match(second.url, /^data:image\/png.*five/);
  assert.equal(img.getAttribute('src'), second.url);
});

test('one that comes when the picture no longer wants it is dropped', async () => {
  const img = picture('data:image/png;base64,before');
  show(img, stillOf('of the theme left', drawing('six')));
  show(img, null);
  await settled();
  assert.equal(img.getAttribute('src'), 'data:image/png;base64,before');
});

test('one that cannot be drawn is told once and not tried again under that name', () => {
  const portray = test.mock.fn(() => {
    throw new Error('no slime');
  });
  assert.equal(stillOf('throws', portray), null);
  assert.equal(stillOf('throws', portray), null);
  assert.equal(portray.mock.callCount(), 1);
  assert.equal(erred.callCount(), 1);
  assert.equal(
    mayHave('throws', () => {}),
    true,
  );
});

test('one that fails late leaves alone a newer still of its name', async () => {
  onLooks(() => {});
  page.held = true;
  stillOf('same name', drawing('old pack'));
  await settled();
  sheetLoaded('mascots-theme-css');
  const newer = stillOf('same name', drawing('new pack'));
  page.loads = false;
  loading[0].end();
  await settled();
  assert.equal(stillOf('same name', drawing('again')), newer);
});

test('the sheet of a picture part goes into the still, fetched once', async () => {
  const img = picture();
  show(img, stillOf('with a sheet', drawing('seven', [part('/pics/wings')])));
  assert.equal(img.getAttribute('src'), null, 'nothing is shown without its sheet');
  await settled();
  assert.match(decodeURIComponent(decodeURIComponent(img.getAttribute('src'))), /seven.*data:image\/png;base64,SHEET/);
  const next = picture();
  show(next, stillOf('with the same sheet', drawing('eight', [part('/pics/wings')])));
  assert.match(decodeURIComponent(next.getAttribute('src')), /eight.*base64,SHEET/, 'at once');
  assert.equal(page.fetches, 1);
});

test('a still without its sheet is neither shown nor kept, and the sheet is asked for again', async () => {
  page.sheets = false;
  const img = picture('data:image/png;base64,before');
  const portray = drawing('nine', [part('/pics/gone')]);
  show(img, stillOf('no sheet', portray));
  await settled();
  assert.equal(img.getAttribute('src'), 'data:image/png;base64,before');
  assert.equal(stillOf('no sheet', portray), null);
  assert.equal(warned.callCount(), 1);
  page.sheets = true;
  show(img, stillOf('another name', drawing('ten', [part('/pics/gone')])));
  await settled();
  assert.equal(page.fetches, 1);
  assert.match(img.getAttribute('src'), /^data:image\/png.*ten/);
});

test('a still that lacked its sheet is made again when it is asked for some seconds later', async (t) => {
  // A module of its own: what it says of this frame's time is set for good.
  const fresh = await import(String(new URL('../../web/v3/slime-still.js?again', import.meta.url)));
  let clock = 1000;
  t.mock.method(performance, 'now', () => clock);
  page.sheets = false;
  const portray = drawing('twelve', [part('/pics/late')]);
  fresh.stillOf('came late', portray);
  await settled();
  page.sheets = true;
  clock += 4999;
  assert.equal(fresh.stillOf('came late', portray), null, 'not sooner');
  assert.equal(portray.mock.callCount(), 1);
  clock += 1;
  const img = picture();
  fresh.show(img, fresh.stillOf('came late', portray));
  await settled();
  assert.deepEqual([portray.mock.callCount(), page.fetches], [2, 1], 'the sheet is read now');
  assert.match(img.getAttribute('src'), /^data:image\/png.*twelve/);
  clock += 60000;
  fresh.stillOf('came late', portray);
  assert.equal(portray.mock.callCount(), 2, 'once made, it is kept');
});

test('one to be made again waits for a frame with time for it', async (t) => {
  const fresh = await import(String(new URL('../../web/v3/slime-still.js?turn', import.meta.url)));
  let clock = 1000;
  t.mock.method(performance, 'now', () => clock);
  page.sheets = false;
  fresh.stillOf('in turn', drawing('thirteen', [part('/pics/busy')]));
  await settled();
  fresh.fromNextFrame();
  assert.equal(
    fresh.mayHave('in turn', () => {}),
    true,
    'nothing to make yet',
  );
  clock += 5000;
  assert.equal(
    fresh.mayHave('in turn', () => {}),
    false,
  );
});

test('one that does not load, or cannot be drawn, is not made again however late', async (t) => {
  let clock = 1000;
  t.mock.method(performance, 'now', () => clock);
  page.loads = false;
  const broken = drawing('fourteen');
  stillOf('stays broken', broken);
  const throws = test.mock.fn(() => {
    throw new Error('no slime');
  });
  stillOf('stays thrown', throws);
  await settled();
  page.loads = true;
  clock += 3600000;
  assert.equal(stillOf('stays broken', broken), null);
  assert.equal(stillOf('stays thrown', throws), null);
  assert.deepEqual([broken.mock.callCount(), throws.mock.callCount()], [1, 1]);
});

test('a change of pack is told, and after its sheet has come the stills are made anew', async (t) => {
  // A module of its own: what it says changes to is set once.
  const fresh = await import(String(new URL('../../web/v3/slime-still.js?pack', import.meta.url)));
  const changed = t.mock.fn();
  fresh.onLooks(changed);
  const portray = drawing('eleven');
  fresh.stillOf('kept', portray);
  heard.mascotstheme();
  assert.equal(changed.mock.callCount(), 1);
  sheetLoaded('another-sheet');
  fresh.stillOf('kept', portray);
  assert.deepEqual([changed.mock.callCount(), portray.mock.callCount()], [1, 1]);
  sheetLoaded('mascots-theme-css');
  fresh.stillOf('kept', portray);
  assert.deepEqual([changed.mock.callCount(), portray.mock.callCount()], [2, 2]);
});
