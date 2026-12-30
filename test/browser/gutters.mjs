#!/usr/bin/env node
// Headless browser check of where the pages' content begins and ends, on
// invented data.
//
//   node test/browser/gutters.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It checks, at two window sizes: Usage, System, Containers and PR previews
// leave the same room on the left and on the right and begin their first card
// at one distance from the top; a draft's side column ends where the line under
// its tabs ends; its tabs keep their places when another one is chosen; the
// empty states of Containers and PR previews stand in the same place, look the
// same and have no frame, and a drafts folder that is not there yet reads "No
// drafts yet".

import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Harness, socketRoot, sleep } from './lib/harness.mjs';
import { FakeRuntime } from './lib/fake-runtime.mjs';

const PAGES = [
  ['usage', '#section-usage .v3o-grid'],
  ['system', '#section-system .v3o-grid'],
  ['containers', '#section-containers .ctr-box'],
  ['pr-previews', '#section-pr-previews .pr-listbox'],
];

const TABS = `(() => [...document.querySelectorAll('.pr-tab')].map((t) => { const r = t.getBoundingClientRect(); return [r.left, r.width].map((v) => Math.round(v * 10) / 10).join(' '); }).join(' | '))()`;

/** Loads a program anew at the page and waits for what stands there. */
async function openPage(h, base, hash, sel) {
  await h.page('Page.navigate', { url: base + '/#/' + hash });
  await h.until(`window.__amReady === true && location.href.startsWith('${base}') && !!document.querySelector('${sel}')`, 20000);
  await sleep(400);
}

/** Goes to another page of the loaded program and waits until it shows. */
async function goToPage(h, hash, sel) {
  await h.evaluate(`(location.hash = '#/${hash}', true)`);
  await h.until(`!!document.querySelector('${sel}')?.getClientRects().length`, 15000);
  await sleep(400);
}

/** The room left and right of a page's content, inside its body. */
function roomAround(h, id, sel) {
  return h.evaluate(`(() => { const n = document.querySelector('${sel}').getBoundingClientRect(), b = document.querySelector('#section-${id} .section-body'), r = b.getBoundingClientRect();
    return [Math.round(n.left - r.left), Math.round(r.left + b.clientWidth - n.right)]; })()`);
}

/** Where a page with nothing to show says so, what it says and how it looks. */
async function emptyState(h, id) {
  await goToPage(h, id, `#section-${id} .empty`);
  return h.evaluate(`(() => { const n = document.querySelector('#section-${id} .empty'), r = n.getBoundingClientRect(), t = n.querySelector('.empty-title');
    let framed = false;
    for (let a = n; a && !a.matches('.section-body'); a = a.parentElement) framed ||= parseFloat(getComputedStyle(a).borderTopWidth) > 0;
    const slime = n.querySelector('.empty-mark').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), title: t.textContent, framed,
      look: [getComputedStyle(t).fontSize, getComputedStyle(t).lineHeight, getComputedStyle(n).maxWidth, Math.round(slime.width), Math.round(slime.height)].join() }; })()`);
}

/** The pages of cards and lists leave one room, the same left and right. */
async function oneGutterForAllPages(h, base, w) {
  await openPage(h, base, 'usage', PAGES[0][1]);
  const rooms = {};
  const tops = {};
  for (const [id, sel] of PAGES) {
    await goToPage(h, id, sel);
    rooms[id] = await roomAround(h, id, sel);
    tops[id] = await h.evaluate(`document.querySelector('${sel}').getBoundingClientRect().top`);
    await h.shot(`gutters-${id}-${w}`);
  }
  h.check(
    `${w}: the first card of every page begins 72 px from the top`,
    Object.values(tops).every((v) => v === 72),
    JSON.stringify(tops),
  );
  const all = Object.values(rooms).flat();
  h.check(
    `${w}: one gutter for all pages, the same left and right`,
    all.every((v) => v === all[0]),
    JSON.stringify(rooms),
  );
}

/** A draft's side column ends with its tabs, and the tabs do not move. */
async function aDraftsColumnAndTabs(h, w) {
  const E = (x) => h.evaluate(x);
  await goToPage(h, 'pr-previews/built-in-sample', '.pr-sidebar');
  const ends = await E(`['.pr-tabs', '.pr-sidebar'].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().right))`);
  h.check(`${w}: a draft's side column ends where the line under the tabs ends`, ends[0] === ends[1], JSON.stringify(ends));
  const before = await E(TABS);
  await E(`document.querySelectorAll('.pr-tab')[1].click()`);
  await h.until(`document.querySelectorAll('.pr-tab')[1].getAttribute('aria-selected') === 'true'`, 8000);
  await sleep(300);
  const after = await E(TABS);
  h.check(`${w}: the tabs keep their places when another one is chosen`, before === after, before + ' / ' + after);
}

/** With nothing to list, Containers and PR previews say so in one place. */
async function emptyStatesInOnePlace(h, base) {
  await h.viewport(1440, 900);
  await openPage(h, base, 'containers', '#section-containers .empty');
  const c = await emptyState(h, 'containers');
  await h.shot('gutters-empty-containers');
  const p = await emptyState(h, 'pr-previews');
  await h.shot('gutters-empty-drafts');
  h.check(
    'the empty states of Containers and PR previews stand in the same place',
    Math.abs(c.x - p.x) <= 1 && Math.abs(c.y - p.y) <= 1,
    JSON.stringify([c, p]),
  );
  h.check('and look the same, neither in a frame', !c.framed && !p.framed && c.look === p.look, JSON.stringify([c, p]));
  h.check('a drafts folder that is not there yet reads "No drafts yet"', p.title === 'No drafts yet', p.title);
}

/** Every page at two sizes, with containers to list; then the empty pages, without. */
async function allPages(h, sock) {
  const bin = h.build();
  const config = (name, more) =>
    h.writeConfig(name, {
      version: 1,
      source: { kind: 'demo' },
      containers: { socket: sock },
      bots: [{ id: 'a', name: 'A', role: 'coordinator' }],
      ...more,
    });
  const sample = await h.serve(bin, ['-config', config('gutters', {})], 0, { DOCKER_HOST: '' });
  const empty = { containers: { socket: '/nonexistent/runtime.sock' }, prDrafts: { dir: path.join(h.work, 'not-there') } };
  const bare = await h.serve(bin, ['-config', config('gutters-bare', empty)], 0, { DOCKER_HOST: '' });
  await h.browser();
  for (const [w, height] of [
    [1440, 900],
    [2200, 1300],
  ]) {
    await h.viewport(w, height);
    await oneGutterForAllPages(h, sample.base, w);
    await aDraftsColumnAndTabs(h, w);
  }
  await emptyStatesInOnePlace(h, bare.base);
}

Harness.main(async (h) => {
  const sockDir = mkdtempSync(path.join(socketRoot(), 'amgu-'));
  const fake = new FakeRuntime(path.join(sockDir, 'colima.sock'));
  try {
    await fake.start();
    await allPages(h, fake.sock);
  } finally {
    await fake.stop();
    rmSync(sockDir, { recursive: true, force: true });
  }
});
