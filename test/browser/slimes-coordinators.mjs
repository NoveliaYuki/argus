#!/usr/bin/env node
// Headless browser check of what the coordinators wear on the Slimes canvas, on invented names added
// to the answer the diagram is drawn from: with the default theme four wear four items and a fifth
// goes round, the names alone decide (a reload with nothing kept, the lanes in another order), and
// fewer lanes keep the looks; a pack with one rule for them, or with rules that name different words,
// dresses every coordinator alike.
//
//   node test/browser/slimes-coordinators.mjs [--out DIR] [--chrome PATH]

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';

const ITEMS = ['glasses', 'hardhat', 'sprig', 'star'];
const FOUR = ['Cedar', 'Dune', 'Север', '東'];
const CONFIG = { version: 1, source: { kind: 'demo', seed: 7 }, bots: [{ id: 'conductor', name: 'Conductor', role: 'coordinator' }] };

// The coordinators of the answer are those the check names, each with a copy of the first one's work.
const NAMED = `(() => { const real = window.fetch.bind(window); window.fetch = async (url, options) => {
  const answer = await real(url, options);
  const names = JSON.parse(localStorage.getItem('check.names') || 'null');
  if (!names || !String(url.url || url).includes('api/v3/pipeline') || !answer.ok) return answer;
  const body = await answer.json();
  const some = body.lanes.find((l) => l.kind !== 'orchestrator');
  body.lanes = body.lanes.filter((l) => l.kind === 'orchestrator').concat(names.map((name, i) => {
    const lane = JSON.parse(JSON.stringify(some));
    lane.name = name;
    lane.vault = null;
    for (const t of lane.tasks || []) { t.task += '-' + i; for (const s of t.steps || []) if (s.job) s.job += '-' + i; }
    return lane;
  }));
  return new Response(JSON.stringify(body), { status: answer.status, headers: { 'content-type': 'application/json' } });
}; })()`;

// Coordinator name -> the item its slime wears, once every one of `n` has its slime.
const WORN = (n) => `(() => {
  const boxes = [...document.querySelectorAll('.ag-box[data-type="coordinator"]')];
  const worn = boxes.map((b) => [b.querySelector('.sl-name')?.textContent, b.querySelector('.sl-pic > .mascot')?.dataset.item]);
  return worn.length === ${n} && worn.every(([name, item]) => name && item) ? Object.fromEntries(worn.sort()) : null;
})()`;

function canvas(h) {
  const E = (x) => h.evaluate(x);
  const worn = async (n) => {
    await h.until(`document.querySelectorAll('.ag-box[data-type="coordinator"]').length === ${n}`, 15000);
    await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click()`);
    // (a card that stays is dressed anew at the next tick of its clock)
    await sleep(1600);
    await h.until(`!!${WORN(n)}`, 10000);
    return (await E(WORN(n))) || {};
  };
  const open = async (base, names) => {
    await h.page('Page.navigate', { url: base });
    await h.until(`!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.ag-btn')`, 25000);
    await E(`localStorage.clear(); localStorage.setItem('check.names', ${JSON.stringify(JSON.stringify(names))})`);
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url: base });
    await h.until(`!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.ag-btn')`, 25000);
    return worn(names.length);
  };
  // The page stays; only the answer it reads next has other lanes.
  const change = async (names) => {
    await E(`localStorage.setItem('check.names', ${JSON.stringify(JSON.stringify(names))})`);
    await E(`import('/v3/data.js').then((m) => m.refresh()).then(() => 1)`);
    return worn(names.length);
  };
  return { open, change };
}

const items = (worn) => [...new Set(Object.values(worn))].sort();
const same = (a, b, names = Object.keys(a)) => names.every((n) => a[n] && a[n] === b[n]);

async function theDefaultTheme(h, base) {
  const { open, change } = canvas(h);
  const four = await open(base, FOUR);
  h.check('default theme: four coordinators wear four items', items(four).join() === ITEMS.join(), JSON.stringify(four));
  await h.shot('coordinators-four');

  // One whose name sorts after theirs.
  const five = await change([...FOUR, '西']);
  h.check(
    'a fifth goes round, and the four on the screen keep theirs',
    ITEMS.includes(five['西']) && same(four, five),
    JSON.stringify(five),
  );
  const fewer = await change(FOUR.slice(0, 3));
  h.check('fewer lanes: those sorting before the one that left keep theirs', same(fewer, four), JSON.stringify(fewer));

  // Names sorting before theirs: what is on the screen must be what a new page shows.
  const more = ['Aster', 'Birch', ...FOUR];
  const live = await change(more);
  const fresh = await open(base, [...more].reverse());
  h.check(
    'the open page and a new one, nothing kept and the lanes reversed, dress the same names alike',
    same(live, fresh) && Object.keys(fresh).length === more.length,
    JSON.stringify({ live, fresh }),
  );
  h.check('(a name sorting first did move a look, so the open page was dressed anew)', !same(four, live, FOUR), JSON.stringify(live));
}

async function aPackOfItsOwn(h, name, roles, item) {
  const dir = path.join(h.work, 'pack-' + name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'theme.json'),
    JSON.stringify({ format: 'agent-monitor-theme/1', name, extends: 'default', looks: { roles } }),
  );
  const srv = await h.serve(h.bin, ['-config', h.writeConfig(name, { ...CONFIG, theme: { dir } }), '-no-containers']);
  const worn = await canvas(h).open(srv.base, FOUR);
  h.check(`a pack with ${name}: every coordinator wears ${item}, as before`, items(worn).join() === item, JSON.stringify(worn));
}

Harness.main(async (h) => {
  h.bin = h.build();
  const srv = await h.serve(h.bin, ['-config', h.writeConfig('default', CONFIG), '-no-containers']);
  await h.browser({ ready: false, ignoreLog: (t) => t.includes('ERR_CONNECTION_REFUSED') || t.includes('/api/stack') });
  await h.page('Page.addScriptToEvaluateOnNewDocument', { source: NAMED });
  await h.viewport(1512, 982);
  await theDefaultTheme(h, srv.base);
  const worker = { words: ['builder', 'worker'], item: 'gear' };
  await aPackOfItsOwn(h, 'one-rule', [{ words: ['lead', 'manager'], item: 'sprig' }, worker], 'sprig');
  await aPackOfItsOwn(h, 'two-words', [{ words: ['lead'], item: 'hardhat' }, { words: ['manager'], item: 'star' }, worker], 'hardhat');
});
