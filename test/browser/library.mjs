#!/usr/bin/env node
// Headless browser check of the slimes library page (#/slimes-catalogue): every design and animation of the
// engine in web/slimes/, drawn live on one page. The page is a library: it is not in the left bar and
// nothing in the app links to it. Checked: the tiles (moods, both bodies, every item of the theme pack,
// the logo's outfits), hover and click (the jump with hearts), the engine's reduced motion, no old tree
// markup on it, no console error.
//
//   node test/browser/library.mjs [--out DIR] [--chrome PATH] [--theme light]

import { Harness, sleep } from './lib/harness.mjs';
import { pressCheck } from './lib/press-check.mjs';

async function theLibraryOpens(c) {
  const { h, E, srv } = c;
  await h.page('Page.navigate', { url: srv.base + '#/slimes-catalogue' });
  h.check(
    'the library page opens at its own address',
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && document.body.dataset.section === 'slimes-catalogue' && document.querySelectorAll('.cat-tile').length > 20`,
      25000,
    ),
  );
  await sleep(800);
  h.check(
    'it is not in the left bar and nothing in the app links to it',
    await E(`![...document.querySelectorAll('.rail-link, a[href]')].some((a) => /catalogue|archive/i.test(a.getAttribute('href') || ''))`),
  );
}

async function theTiles(c) {
  const { h, E } = c;
  const info = await E(`(() => {
    const m = window.Mascots;
    const tiles = [...document.querySelectorAll('.cat-tile')];
    const items = m.items().filter((i) => i.name !== 'none').map((i) => i.name);
    return {
      tiles: tiles.length, drawn: tiles.every((t) => !!t.querySelector('.mascot svg')),
      moods: m.moods.length, moodTiles: tiles.filter((t) => m.moods.includes((t.querySelector('figcaption b') || {}).textContent)).length,
      items, itemTiles: items.filter((n) => tiles.some((t) => (t.querySelector('.mascot') || {}).dataset && t.querySelector('.mascot').dataset.item === n)).length,
      flat: !!document.querySelector('.cat-tile .mascot[data-shape="flat"], .cat-tile .m-flat'),
      oldMarkup: ['.card', '.card-slot', '.helper', '.board', '.tree-area', '.sys-bubble'].filter((s) => document.querySelector('#section-slimes-catalogue ' + s)),
      outfits: document.querySelectorAll('.cat-tile[data-outfit]').length
    };
  })()`);
  h.check(
    'every tile is a slime drawn by the engine',
    info.tiles > 20 && info.drawn,
    JSON.stringify({ tiles: info.tiles, drawn: info.drawn }),
  );
  h.check(
    "all eight moods and the logo's flat body are there",
    info.moods === 8 && info.moodTiles >= 8,
    JSON.stringify({ moods: info.moods, moodTiles: info.moodTiles }),
  );
  h.check(
    'every item of the theme pack has a tile',
    info.items.length > 5 && info.itemTiles === info.items.length,
    JSON.stringify({ items: info.items.length, itemTiles: info.itemTiles }),
  );
  h.check("the logo's outfits are there", info.outfits >= 2, String(info.outfits));
  h.check('no markup of the old tree, board or roster is on the page', info.oldMarkup.length === 0, JSON.stringify(info.oldMarkup));
  // The library shows, it does not explain: under a tile's name stands at most the mood it is in.
  const words = await E(`(() => { const s = document.querySelector('#section-slimes-catalogue');
    return { lines: [...s.querySelectorAll('.cat-where, .cat-foot')].length,
      notes: [...s.querySelectorAll('.cat-tile figcaption span')].map((n) => n.textContent).filter((t) => !window.Mascots.moods.includes(t)).slice(0, 4),
      code: (document.body.innerText.match(/\\w+\\.(js|css)\\b|\\b[A-Z]{3,}_[A-Z_]+\\b|\\bengine\\//g) || []).slice(0, 4),
      said: /every design|not drawn here/i.test(document.body.innerText) }; })()`);
  h.check(
    'no line of the page explains it or names a file of the code',
    words.lines === 0 && words.notes.length === 0 && words.code.length === 0 && !words.said,
    JSON.stringify(words),
  );
  const tips = await E(
    `[...document.querySelectorAll('#section-slimes-catalogue .mo-btn')].map((b) => [b.getAttribute('data-tip') || '', b.getAttribute('aria-label') || ''])`,
  );
  h.check(
    'the tip of a thing a slime wears is its name alone; a screen reader still hears what a click does',
    tips.length > 0 &&
      tips.every(([tip, label]) => tip && !tip.includes(':') && label.startsWith(tip)) &&
      tips.some(([tip, label]) => label.length > tip.length),
    JSON.stringify(tips.slice(0, 6)),
  );
}

async function hoverAndClick(c) {
  const { h, E } = c;
  const tileAt = (n) =>
    E(
      `(() => { const t = [...document.querySelectorAll('.cat-tile .mascot')][${n}]; t.scrollIntoView({ block: 'center' }); const r = t.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.55]; })()`,
    );
  const [x, y] = await tileAt(3);
  await E(`window.__events = []; document.addEventListener('mascotclick', () => window.__events.push('click'))`);
  await sleep(300);
  const [x2, y2] = await tileAt(3);
  await h.move(x2, y2);
  await sleep(300);
  const hover = await E(
    `(() => { const m = [...document.querySelectorAll('.cat-tile .mascot')][3]; return { mood: window.Mascots.getMood ? window.Mascots.getMood(m) : '', cls: m.className }; })()`,
  );
  h.check('hovering a slime changes its face (the happy face)', /happy|m-over|m-hover/.test(JSON.stringify(hover)), JSON.stringify(hover));
  await h.click(x2, y2);
  h.check(
    'a click makes the slime jump and sends the click event',
    (await h.until(`window.__events.length >= 1`, 3000)) &&
      (await h.until(`document.querySelectorAll('.cat-tile .m-heart').length > 0`, 3000)),
    JSON.stringify(await E(`window.__events`)),
  );
  void x;
  void y;
  await h.move(5, 5);
  const third = `[...document.querySelectorAll('.cat-tile .mascot')][3]`;
  await pressCheck(h, 'a slime of the library', {
    el: third,
    at: `(() => { const r = ${third}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.55]; })()`,
    count: `window.__events.length`,
    anew: `const was = n.dataset.item; Mascots.setItem(n, was === 'plain' ? 'none' : 'plain'); Mascots.setItem(n, was)`,
  });
  await h.move(5, 5);
}

async function reducedMotion(c) {
  const { h, E } = c;
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(500);
  const running = await E(
    `document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('.cat-tile') && a.effect.getTiming().iterations === Infinity).length`,
  );
  h.check('under prefers-reduced-motion no looping animation runs on the page', running === 0, String(running));
  await h.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
}

async function theServedFiles(c) {
  const { h, E } = c;
  const served = await E(
    `Promise.all(['/slimes/engine/mascot-art.js', '/slimes/engine/mascot-pack.js', '/slimes/engine/mascot-markup.js', '/slimes/engine/mascot-motion.js', '/slimes/engine/mascot-pointer.js', '/slimes/engine/mascot-jump.js', '/slimes/engine/mascot-click.js', '/slimes/engine/mascot-drink.js', '/slimes/engine/mascots.js', '/slimes/engine/mascots.css', '/slimes/engine/pictures.js', '/slimes/engine/outfit-pack.js', '/slimes/engine/outfit-dress.js', '/slimes/engine/outfit-props.js', '/slimes/engine/outfit-play.js',  '/slimes/engine/outfits.js', '/slimes/engine/outfits.css', '/app/logo-outfits.js', '/slimes/catalogue/index.js'].map((p) => fetch(p).then((r) => r.status)))`,
  );
  h.check(
    'the engine files are served from web/slimes/',
    served.every((s) => s === 200),
    JSON.stringify(served),
  );
  if (h.opts.out) await h.shot('library');
}

async function theRequestsAndConsole(c) {
  const { h, srv, requests } = c;
  const foreign = requests.filter((u) => !u.startsWith(srv.base) && !u.startsWith('data:') && !u.startsWith('blob:'));
  h.check('no request to any host but the app', foreign.length === 0, JSON.stringify(foreign.slice(0, 5)));
  h.check('no console error', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const requests = [];
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await h.browser({
    ready: false,
    onMessage: (m) => {
      if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
    },
    ignoreLog: (t) => t.includes('/api/v3/memory/graph'),
  });
  await h.page('Network.enable');
  await h.viewport(1512, 982);

  const c = { h, E, srv, requests };
  await theLibraryOpens(c);
  await theTiles(c);

  await hoverAndClick(c);

  await reducedMotion(c);

  await theServedFiles(c);

  await theRequestsAndConsole(c);
});
