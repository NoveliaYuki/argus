#!/usr/bin/env node
// Headless browser checks of the colours the Memory map draws with after the
// appearance changes, on the program's INVENTED demo notes.
//
//   node test/browser/memory-theme.mjs [--out DIR] [--chrome PATH]
//
// WebKit, which shows the app's pages, answers for an element that is not shown
// with the style from before a change of theme; Chrome does not. The check
// makes the page answer as WebKit does, and then: a change of the theme made
// while another page or the table is shown leaves the map, once it is back, as
// a map first built that way, in both directions, with and without a note open;
// so are the table's marks; and a change of the look or of the theme pack
// leaves the map as it was.

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep, setAppearance } from './lib/harness.mjs';
import { writeSynthPack } from './lib/synth-pack.mjs';

const M = `document.querySelector('.mem-c3')._mem3`;
const shown = `document.body.dataset.section === 'memory' && !!document.querySelector('.mem-c3') && ${M}.probe().notes > 0 && ${M}.probe().idle`;

async function openTheDemo(ctx) {
  const { h } = ctx;
  const bin = h.build();
  const synthDir = writeSynthPack(path.join(h.work, 'synth-theme'));
  const demoCfg = h.writeConfig('memory-theme-demo', {
    version: 1,
    source: { kind: 'demo', seed: 5 },
    theme: { dir: synthDir },
    bots: [{ id: 'scout', name: 'Scout' }],
  });
  const srv = await h.serve(bin, ['-config', demoCfg, '-no-containers']);
  const graph = await (await fetch(srv.base + 'api/v3/memory/graph')).json();
  const note = graph.nodes.find((n) => n.status === 'active').id;
  await h.browser({ ready: false });
  await h.viewport(1440, 900);
  Object.assign(ctx, { bin, srv, note });
}

// The map's picture, and the ways to another page, look and theme.
function mapTools(ctx) {
  const { h, E, srv } = ctx;
  const settle = async () => {
    await h.until(shown, 20000);
    await sleep(400);
    await h.until(shown, 5000);
  };
  // The map as it is drawn now, and how many of its pixels differ from a picture taken before.
  const picture = () => E(`document.querySelector('.mem-c3-canvas').toDataURL()`);
  const differ = (a, b) =>
    E(`(async () => {
    const read = async (url) => { const i = new Image(); i.src = url; await i.decode(); const c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); return c.getImageData(0, 0, i.width, i.height).data; };
    const a = await read(${JSON.stringify(a)}), b = await read(${JSON.stringify(b)});
    if (a.length !== b.length) return -1;
    let n = 0;
    for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3]) > 12) n++;
    return n;
  })()`);
  const go = async (hash) => {
    await E(`location.hash = ${JSON.stringify(hash)}`);
    await sleep(500);
  };
  const look = (v) => E(`import('/app/look.js').then((m) => m.setLook(${JSON.stringify(v)}))`);
  const load = async (theme, hash, base = srv.base) => {
    await h.page('Page.navigate', { url: base + hash });
    await settle();
    await E(setAppearance(theme));
    await E(`location.reload()`);
    await sleep(300);
    await settle();
  };

  Object.assign(ctx, { settle, picture, differ, go, look, load });
}

// The page answering as WebKit does, the table, and a map compared with one taken before.
function tableTools(ctx) {
  const { h, E, picture, differ } = ctx;
  // From here on a hidden probe answers in the theme shown now, as in WebKit.
  const asWebKit = () =>
    E(`(() => {
    const real = window.getComputedStyle.bind(window), was = document.documentElement.dataset.theme;
    window.getComputedStyle = (el, ...rest) => {
      if (!el.classList || !el.classList.contains('mem-c3-probe') || el.getClientRects().length) return real(el, ...rest);
      const old = document.createElement('span');
      old.dataset.theme = was;
      old.style.color = el.style.color;
      document.body.append(old);
      const color = real(old).color;
      old.remove();
      return { color };
    };
  })()`);
  // the colours of the table's marks, pills and words
  const tableColours = () =>
    E(
      `JSON.stringify([...document.querySelectorAll('.mem-table tbody tr')].slice(0, 20).flatMap((tr) => [...tr.querySelectorAll('td, .mem-mark, .mem-pill')].map((n) => { const s = getComputedStyle(n); return [s.color, s.fill, s.stroke, s.borderColor]; })))`,
    );
  const view = (name) => E(`[...document.querySelectorAll('.mem-seg-btn')].find((b) => b.textContent === ${JSON.stringify(name)}).click()`);
  // A stale palette redraws every name and line; a few hundred single pixels differ from one raster to the next.
  const same = async (name, was) => {
    const got = await picture(),
      n = await differ(got, was);
    h.check(name, n >= 0 && n < 1500, n + ' pixels differ');
  };

  Object.assign(ctx, { asWebKit, tableColours, view, same });
}

// The theme changed while another page is shown, in both directions.
async function themeChangedOnAnotherPage(ctx, open, hash) {
  const { h, E, settle, picture, differ, go, load, asWebKit, same } = ctx;
  // each theme's picture of a map first built in it
  const fresh = {};
  for (const theme of ['dark', 'light']) {
    await load(theme, hash);
    fresh[theme] = await picture();
  }
  h.check(`${open}: the two themes draw different maps`, (await differ(fresh.dark, fresh.light)) > 20000);
  for (const [from, to] of [
    ['dark', 'light'],
    ['light', 'dark'],
  ]) {
    await load(from, hash);
    await asWebKit();
    await go('#/agents');
    await E(setAppearance(to));
    await go(hash);
    await settle();
    await same(`${open}: ${from} to ${to} on another page: back on Memory the map is as one first built ${to}`, fresh[to]);
    await h.shot(`memory-theme-${from}-to-${to}-${open.replaceAll(' ', '-')}`);
  }
}

// The same while the table stands in the map's place.
async function underTheTable(ctx) {
  const { h, E, settle, picture, go, load, asWebKit, tableColours, view, same } = ctx;
  for (const [from, to] of [
    ['dark', 'light'],
    ['light', 'dark'],
  ]) {
    await load(to, '#/memory');
    const map = await picture();
    await view('Table');
    const marks = await tableColours();
    // the map is drawn first: a page that opens on the table has not sized it yet
    await load(from, '#/memory');
    await view('Map');
    await settle();
    await asWebKit();
    await view('Table');
    await go('#/agents');
    await E(setAppearance(to));
    await go('#/memory');
    await sleep(300);
    h.check(`table: ${from} to ${to} on another page: its marks and words have the colours of ${to}`, (await tableColours()) === marks);
    await E(setAppearance(from));
    await E(setAppearance(to));
    await view('Map');
    await settle();
    await same(`${from} to ${to} under the table: the map is then as one first built ${to}`, map);
    await view('Table');
    await view('Map');
  }
}

// The look: changed away on another page, and back.
async function theLookChangedAway(ctx) {
  const { settle, picture, go, look, load, same } = ctx;
  await load('dark', '#/memory');
  const before = await picture();
  await go('#/agents');
  await look('professional');
  await sleep(300);
  await go('#/memory');
  await settle();
  await same('the Professional look, chosen on another page, leaves the map as it was', before);
  await look('slimes');
  await sleep(300);
}

// The theme pack: changed while another page is shown, and back.
async function thePackChanged(ctx) {
  const { h, E, bin, settle, picture, go, load, asWebKit, same } = ctx;
  const pack = writeSynthPack(path.join(h.work, 'pack'));
  const own = await h.serve(bin, [
    '-config',
    h.writeConfig('pack', { version: 1, source: { kind: 'demo', seed: 3 }, theme: { dir: pack }, bots: [{ id: 'scout', name: 'Scout' }] }),
    '-no-containers',
  ]);
  for (const theme of ['dark', 'light']) {
    await load(theme, '#/memory', own.base);
    const was = await picture(),
      id = await E(`Mascots.theme().id`);
    await asWebKit();
    await go('#/agents');
    const file = path.join(pack, 'theme.json'),
      json = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...json, name: 'Invented ' + theme }));
    const taken = await h.until(`Mascots.theme().id !== ${JSON.stringify(id)}`, 20000);
    await go('#/memory');
    await settle();
    h.check(`${theme}: the page takes the pack changed while another page is shown`, taken);
    await same(`${theme}: a theme pack changed on another page leaves the map as it was`, was);
    await h.shot(`memory-theme-pack-${theme}`);
  }
}

Harness.main(async (h) => {
  const ctx = { h, E: (x) => h.evaluate(x) };
  await openTheDemo(ctx);
  mapTools(ctx);
  tableTools(ctx);
  for (const [open, hash] of [
    ['no note open', '#/memory'],
    ['a note open', '#/memory/' + ctx.note],
  ])
    await themeChangedOnAnotherPage(ctx, open, hash);
  await underTheTable(ctx);
  await theLookChangedAway(ctx);
  await thePackChanged(ctx);
  h.check('no console error on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
});
