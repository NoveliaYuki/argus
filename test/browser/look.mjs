#!/usr/bin/env node
// Headless browser check of the Look preference (Professional | Slimes) on the program's invented
// demo data: without slime designs (built-in empty pack, hasSlimes: false) the page stays in
// Professional and hides the Slimes choice; with a synthetic theme pack (hasSlimes: true) the
// choice is shown in Preferences > Appearance, remembered in this browser, on the root element as
// data-look before the first paint, and the Agents view follows it (no switch of its own).
//
//   node test/browser/look.mjs [--out DIR] [--chrome PATH]

import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { Harness, sleep } from './lib/harness.mjs';
import { CENSUS_SCRIPT, census, bare } from './lib/slime-census.mjs';

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function minimalPng(w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  raw[4] = 255; // opaque first pixel so the frame is non-empty
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function synthItems() {
  const clip = (sheet, pose) => ({ sheet, frames: 2, loop: true, pose });
  const turn = (from, to) => ({ sheet: 'sleep.png', frames: 2, from, to });
  const clips = {
    sleep: clip('sleep.png', 'curled'),
    fly: clip('fly.png', 'open'),
    wake: turn('curled', 'open'),
    land: turn('open', 'curled'),
  };
  const pictures = { frame: [20, 10], size: [20, 10], at: [20, 90], fps: 8, clips };
  return {
    hat: { label: 'Hat', kind: 'worn', parts: [{ drawing: 'items/hat.svg' }] },
    star: { label: 'Star', kind: 'worn', parts: [{ drawing: 'items/star.svg' }] },
    glasses: { label: 'Glasses', kind: 'worn', parts: [{ drawing: 'items/glasses.svg' }] },
    sprig: { label: 'Sprig', kind: 'worn', parts: [{ drawing: 'items/sprig.svg' }] },
    bird: {
      label: 'Bird',
      kind: 'independent',
      parts: [{ layer: 'back', roams: true, pictures }],
      roam: { center: [20, 90], radius: 12, zone: { left: 0.9, right: 6, above: 0.8, below: 0 } },
    },
  };
}

// A tiny synthetic theme pack (hasSlimes: true) with SVG worn items and one pictured item.
function writeSynthPack(dir) {
  mkdirSync(path.join(dir, 'items'), { recursive: true });
  const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">${inner}</svg>`;
  const looks = {
    roles: [
      { words: ['lead', 'manager'], item: 'star' },
      { words: ['builder', 'worker'], item: 'hat' },
    ],
    markers: [],
  };
  writeFileSync(
    path.join(dir, 'theme.json'),
    JSON.stringify({ format: 'agent-monitor-theme/1', name: 'Synth', items: synthItems(), looks, logo: { item: 'hat' } }),
  );
  writeFileSync(path.join(dir, 'items/hat.svg'), svg('<g><path d="M36 34 Q59 10 82 34 Z" fill="var(--project)"/></g>'));
  writeFileSync(path.join(dir, 'items/star.svg'), svg('<g><circle cx="59" cy="22" r="7" fill="#e3b341"/></g>'));
  writeFileSync(
    path.join(dir, 'items/glasses.svg'),
    svg('<g fill="none" stroke="#c9d1d9" stroke-width="3"><circle cx="46" cy="68" r="8"/><circle cx="72" cy="68" r="8"/></g>'),
  );
  writeFileSync(
    path.join(dir, 'items/sprig.svg'),
    svg('<g><path d="M59 28 Q66 14 74 20" stroke="#3fb950" stroke-width="3" fill="none"/></g>'),
  );
  const sheet = minimalPng(40, 10);
  writeFileSync(path.join(dir, 'sleep.png'), sheet);
  writeFileSync(path.join(dir, 'fly.png'), sheet);
  return dir;
}

async function withoutSlimeDesigns(c, emptySrv) {
  const { h, E, canvasReady, look, skin } = c;
  await h.page('Network.setCacheDisabled', { cacheDisabled: true });
  c.fetched.clear();
  c.pictures = 0;
  c.engine.length = 0;
  await h.page('Page.navigate', { url: emptySrv.base });
  h.check('without slime designs: the page opens on the Agents canvas', await h.until(canvasReady, 25000));
  h.check('without slime designs: default look is Professional', (await look()) === 'professional' && (await skin()) === 'professional');
  h.check('without slime designs: the Agents view has no look switch', !(await E(`!!document.querySelector('.ag-seg, .topbar .seg-btn')`)));

  await E(`document.getElementById('prefs-button').click()`);
  await sleep(300);
  h.check(
    'without slime designs: Preferences hides the Look group',
    await E(
      `(() => { const w = document.querySelector('#preferences .prefs-look'); return !!w && w.hidden && w.getClientRects().length === 0; })()`,
    ),
  );
  await h.shot('look-empty-theme-prefs');
  await E(`document.getElementById('preferences').close()`);

  // Even a stored Slimes preference stays Professional without slime designs.
  await E(`localStorage.setItem('agent-monitor.look', '"slimes"'); 1`);
  await h.page('Page.navigate', { url: emptySrv.base + '#/agents' });
  h.check(
    'without slime designs: reload with stored "slimes" stays Professional',
    (await h.until(canvasReady, 25000)) && (await look()) === 'professional' && (await skin()) === 'professional',
  );

  await E(`location.hash = '#/slimes-catalogue'`);
  h.check(
    'without slime designs: library says no slime designs loaded and has no tiles',
    await h.until(
      `document.body.dataset.section === 'slimes-catalogue' && !document.querySelector('.cat-tile') && /no slime designs loaded/i.test(document.querySelector('#section-slimes-catalogue').innerText)`,
      10000,
    ),
  );
  h.check(
    'without slime designs: library is not in the rail',
    !(await E(`[...document.querySelectorAll('.rail-link')].some((a) => /slimes-catalogue/.test(a.getAttribute('href')))`)),
  );
  const files = [...c.fetched].sort();
  const slimes = files.filter((f) => SLIMES_ONLY.test(f));
  h.check(
    'without slime designs: no slime engine file or picture is fetched',
    !slimes.length && c.pictures === 0,
    JSON.stringify({ slimes, pictures: c.pictures }),
  );
  const seen = await census(h, 1512, 982);
  h.check(
    'without slime designs: no slime element, context, texture, reading, animation, timer or frame',
    bare(seen),
    JSON.stringify(seen),
  );
  await E(`localStorage.removeItem('agent-monitor.look'); 1`);
  await h.page('Network.setCacheDisabled', { cacheDisabled: false });
  c.fetched.clear();
  c.pictures = 0;
  c.engine.length = 0;
}

async function theChoiceInPreferences(c) {
  const { h, E, srv, canvasReady, look, skin } = c;
  await h.page('Page.navigate', { url: srv.base });
  h.check('the page opens on the Agents canvas', await h.until(canvasReady, 25000));
  h.check('default look is Slimes', (await look()) === 'slimes' && (await skin()) === 'slimes');
  h.check('the Agents view has no Professional | Slimes switch', !(await E(`!!document.querySelector('.ag-seg, .topbar .seg-btn')`)));

  await E(`document.getElementById('prefs-button').click()`);
  h.check(
    'Preferences has the visible Look radio group',
    await h.until(
      `(() => { const w = document.querySelector('#preferences .prefs-look'); return !!w && !w.hidden && w.querySelectorAll('.look-seg [role="radio"]').length === 2; })()`,
      5000,
    ),
  );
  await sleep(300);
  await h.shot('look-prefs-slimes');
  await E(`document.getElementById('look-professional').click()`);
  await sleep(300);
  h.check(
    'Professional at once: root attribute, the choice checked, stored',
    (await look()) === 'professional' &&
      (await E(`document.getElementById('look-professional').getAttribute('aria-checked')`)) === 'true' &&
      (await E(`localStorage.getItem('agent-monitor.look')`)) === '"professional"',
  );
  await h.shot('look-prefs-professional');
  await E(`document.getElementById('preferences').close()`);
  await sleep(400);
  h.check('the Agents view followed to the Professional canvas', (await skin()) === 'professional');
  await h.shot('look-agents-professional');

  await h.page('Page.navigate', { url: srv.base });
  await h.until(canvasReady, 25000);
  h.check(
    'the choice survives a reload and is on the root element at once',
    (await look()) === 'professional' && (await skin()) === 'professional',
  );

  await E(`document.getElementById('prefs-button').click()`);
  await sleep(300);
  await E(`document.getElementById('look-slimes').click()`);
  await sleep(400);
  h.check('Slimes again: the view follows', (await look()) === 'slimes' && (await skin()) === 'slimes');
}

async function professionalPreferencesAndAgents(c) {
  const { h, E } = c;
  // A slime is a .mascot (every drawn slime, also the logo, companions and hearts live inside one),
  // or a Preferences preview slime or mark.
  const slimeFinds = () =>
    E(`(() => {
    const shown = (n) => n.getClientRects().length > 0 && getComputedStyle(n).display !== 'none';
    const out = [];
    for (const n of document.querySelectorAll('.mascot, .m-roam, .m-heart, .sl-pic, .sl-body, .logo')) out.push(n.className.toString().split(' ')[0] || n.tagName);
    for (const n of document.querySelectorAll('.pv-slime, .pv-logo, #logo-slot')) if (shown(n) && (n.id !== 'logo-slot' || n.children.length)) out.push(n.className || n.id);
    const fav = document.getElementById('favicon').getAttribute('href');
    return { out, favicon: /favicon\\.svg$/.test(fav) || fav.includes('%3Cdefs') ? 'slime' : 'plain' };
  })()`);
  const noSlimeOn = async (name, route, ready) => {
    await E(`location.hash = '${route}'`);
    h.check(
      name + ' opens',
      await h.until(`document.body.dataset.section === '${ready}' && !document.documentElement.hasAttribute('data-veil')`, 15000),
    );
    await sleep(600);
    const f = await slimeFinds();
    h.check(name + ' (Professional): no slime element, a plain tab icon', f.out.length === 0 && f.favicon === 'plain', JSON.stringify(f));
    await h.shot('look-pro-' + ready);
  };
  await E(`document.getElementById('prefs-button').click()`);
  await sleep(300);
  await E(`document.getElementById('look-professional').click()`);
  await sleep(400);
  const pf = await slimeFinds();
  h.check(
    'Preferences open (Professional): no preview slime, the previews are still there',
    pf.out.length === 0 && (await E(`document.querySelectorAll('#preferences .pv-page').length > 0`)),
    JSON.stringify(pf),
  );
  await E(`document.getElementById('preferences').close()`);
  await sleep(300);
  await noSlimeOn('Agents', '#/agents', 'agents');
  Object.assign(c, { slimeFinds, noSlimeOn });
}

async function theHoverCards(c) {
  const { h, E, slimeFinds } = c;
  // Hover cards: a box's and the badge's, shown by the same pointer events a hand makes.
  const hoverCard = (sel) =>
    E(
      `(async () => { const n = document.querySelector('${sel}'); if (!n) return 'missing'; n.dispatchEvent(new PointerEvent('pointerenter')); await new Promise((r) => setTimeout(r, 120)); const t = document.querySelector('.ag-tip'); const shown = !!t && !t.hidden && t.textContent.length > 5; const slime = !!document.querySelector('.ag-tip .mascot, .ag-tip .sl-pic'); n.dispatchEvent(new PointerEvent('pointerleave')); return shown ? (slime ? 'slime' : 'ok') : 'none'; })()`,
    );
  h.check(
    'the hover card of a worker box (Professional): shown, no slime in it',
    (await hoverCard('.ag-box[data-id="w:J-91"] .ag-open, .ag-box[data-id="w:J-91"]')) === 'ok',
  );
  h.check(
    'the hover card of the Needs you badge (Professional): shown, no slime in it',
    (await hoverCard('.ag-box[data-id="c:North"] .ag-need')) === 'ok',
  );
  const hov = await slimeFinds();
  h.check('after the hover cards (Professional): still no slime element', hov.out.length === 0, JSON.stringify(hov));
}

async function theDocumentsAndPages(c) {
  const { h, E, noSlimeOn } = c;
  // The task and job documents (they draw the shared sad slime when something is missing).
  await noSlimeOn('Task document', '#/agents/task/T-41', 'agents');
  h.check('the task document is open', await E(`!!document.querySelector('.ag-doc')`));
  await noSlimeOn('Job document', '#/agents/job/J-91', 'agents');
  h.check('the job document is open with its text', await h.until(`!!document.querySelector('.ag-doc .dc-md')`, 12000));
  await noSlimeOn('Missing task document', '#/agents/task/T-99', 'agents');
  h.check(
    'a missing task shows its empty state with a plain icon, no slime',
    (await h.until(`!!document.querySelector('.ag-doc .empty-slime.is-icon, .ag-doc .dc-none .empty-slime.is-icon')`, 8000)) &&
      !(await E(`!!document.querySelector('.ag-doc .mascot')`)),
  );
  await noSlimeOn('Agents', '#/agents', 'agents');
  await noSlimeOn('Memory', '#/memory', 'memory');
  await noSlimeOn('Usage', '#/usage', 'usage');
  await noSlimeOn('System', '#/system', 'system');
  await noSlimeOn('Containers (empty)', '#/containers', 'containers');
  h.check(
    'Containers shows its empty state with a plain icon',
    await E(`!!document.querySelector('#section-containers .empty .empty-mark .empty-slime.is-icon')`),
  );
}

async function anEmptyDraftsFolder(c) {
  const { h, E, bin, slimeFinds } = c;
  // PR previews has no empty state in the studio example (no drafts folder: a built-in sample is
  // listed instead), so a second program runs on a configuration whose drafts folder is empty, as
  // test/browser/prpreviews.mjs does. The look is stored per origin, so it is chosen again there.
  const emptyDrafts = path.join(h.work, 'drafts-empty');
  mkdirSync(emptyDrafts, { recursive: true });
  const cfgFile = h.writeConfig('look-prpreviews', {
    version: 1,
    source: { kind: 'demo' },
    prDrafts: { dir: emptyDrafts },
    bots: [
      { id: 'conductor', name: 'Conductor', role: 'coordinator' },
      { id: 'scribe', name: 'Scribe', parent: 'conductor', role: 'builder' },
    ],
  });
  const srv2 = await h.serve(bin, ['-config', cfgFile, '-no-containers']);
  await h.page('Page.navigate', { url: srv2.base });
  await h.until(`document.body && document.body.dataset.section`, 25000);
  await E(`localStorage.setItem('agent-monitor.look', '"professional"')`);
  await h.page('Page.navigate', { url: srv2.base }); // a full reload, so the stored look is read before the first paint
  await h.until(`document.documentElement.getAttribute('data-look') === 'professional' && document.body.dataset.section`, 25000);
  await E(`location.hash = '#/pr-previews'`);
  h.check(
    'PR previews (empty folder) opens under Professional',
    await h.until(
      `document.documentElement.getAttribute('data-look') === 'professional' && document.body.dataset.section === 'pr-previews' && !document.documentElement.hasAttribute('data-veil')`,
      25000,
    ),
  );
  const emptyShown = await h.until(
    `!!document.querySelector('#section-pr-previews .empty') && /No drafts yet/.test(document.querySelector('#section-pr-previews').innerText)`,
    10000,
  );
  h.check(
    'PR previews shows its real empty state ("No drafts yet", not the built-in sample)',
    emptyShown && !(await E(`!!document.querySelector('.pr-sample-note')`)),
    await E(`(document.querySelector('#section-pr-previews') || document.body).innerText.slice(0, 200)`),
  );
  await sleep(600);
  const pf2 = await slimeFinds();
  h.check(
    'PR previews (empty, Professional): no slime element, a plain tab icon',
    pf2.out.length === 0 && pf2.favicon === 'plain',
    JSON.stringify(pf2),
  );
  h.check(
    'PR previews shows its empty state with a plain icon',
    await E(
      `!!document.querySelector('#section-pr-previews .empty .empty-mark .empty-slime.is-icon') && !document.querySelector('#section-pr-previews .empty .mascot')`,
    ),
  );
  await h.shot('look-pro-pr-previews-empty');
}

async function theLibraryUnderProfessional(c) {
  const { h, E, srv, noSlimeOn } = c;
  await h.page('Page.navigate', { url: srv.base + '#/agents' });
  await h.until(`document.body.dataset.section === 'agents' && !document.documentElement.hasAttribute('data-veil')`, 25000);
  await sleep(300);
  await noSlimeOn('Slimes library', '#/slimes-catalogue', 'slimes-catalogue');
  h.check(
    'the library entry (Professional): not in the rail, and its page is on the one route',
    !(await E(`[...document.querySelectorAll('.rail-link')].some((a) => /slimes-catalogue/.test(a.getAttribute('href')))`)) &&
      (await E(`location.hash`)) === '#/slimes-catalogue',
  );
  h.check(
    'the library says the slimes are off and has no tiles',
    await E(
      `!document.querySelector('.cat-tile') && /slimes are off/i.test(document.querySelector('#section-slimes-catalogue').innerText)`,
    ),
  );
}

// What only the Slimes look draws with.
const SLIMES_ONLY = /^\/(slimes\/|v3\/slime-|app\/(logo-outfits|slimes-start)\.js)/;

// A start in Professional and a visit to every page fetch none of it: every file
// fetched is listed. The cache is off, so that each request is one to be seen.
async function professionalFetchesNoSlimes(c) {
  const { h, E, srv, canvasReady } = c;
  await E(`localStorage.setItem('agent-monitor.look', '"professional"'); 1`);
  await h.page('Network.setCacheDisabled', { cacheDisabled: true });
  await h.page('Page.navigate', { url: 'about:blank' });
  c.fetched.clear();
  await h.page('Page.navigate', { url: srv.base + '#/agents' });
  await h.until(canvasReady, 25000);
  for (const name of ['memory', 'usage', 'system', 'containers', 'pr-previews', 'agents/task/T-41', 'slimes-catalogue']) {
    await E(`location.hash = '#/${name}'`);
    await sleep(700);
  }
  const files = [...c.fetched].sort();
  console.log('fetched in Professional (' + files.length + ' files): ' + files.join(' '));
  const slimes = files.filter((f) => SLIMES_ONLY.test(f));
  h.check(
    'a start in Professional and a visit to every page fetch no file of the slimes',
    files.length > 40 && !slimes.length,
    JSON.stringify(slimes),
  );
  await h.page('Network.setCacheDisabled', { cacheDisabled: false });
}

async function slimesComeBack(c) {
  const { h, E, slimeFinds } = c;
  await E(
    `localStorage.setItem('agent-monitor.look', '"slimes"'); window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' }))`,
  );
  h.check('Slimes: the library draws its slimes again', await h.until(`document.querySelectorAll('.cat-tile .mascot').length > 10`, 15000));
  h.check(
    'Slimes: the logo and the tab icon are back',
    (await E(`!!document.querySelector('#logo-slot .mascot')`)) && (await slimeFinds()).favicon === 'slime',
  );
  await h.shot('look-slimes-library');
  await E(`location.hash = '#/containers'`);
  await h.until(`document.body.dataset.section === 'containers'`, 15000);
  await sleep(500);
  h.check('Slimes: the Containers empty state has its slime', await E(`!!document.querySelector('#section-containers .empty .mascot')`));
}

async function professionalCostsNothing(c) {
  const { h, E, srv, canvasReady } = c;
  const size = [1512, 982];
  const open = async (look) => {
    await E(`localStorage.setItem('agent-monitor.look', '"${look}"'); 1`);
    await h.page('Page.navigate', { url: 'about:blank' }); // a full load, not a move within the page
    c.pictures = 0;
    await h.page('Page.navigate', { url: srv.base + '#/agents' });
    return h.until(canvasReady, 25000);
  };
  const left = async (name) => {
    const seen = await census(h, ...size);
    h.check(
      name + ': no slime element (also none held off the page), WebGL context, texture, reading, animation, timer or frame',
      bare(seen),
      JSON.stringify(seen),
    );
  };
  // An empty state as a page builds it, taken off the page and kept or dropped.
  const emptyOff = (keep) =>
    E(`(async () => {
    const { emptyState } = await import('/app/shell.js');
    const box = emptyState({ title: '${keep || 'Dropped'}' });
    document.body.append(box);
    box.remove();
    ${keep ? `window['${keep}'] = box;` : `(window.__dropped ||= []).push(new WeakRef(box.querySelector('.empty-slime')));`}
    return 1;
  })()`);
  const markOf = (keep) =>
    E(
      `(() => { const box = window['${keep}']; const m = box.querySelector('.empty-slime'); return { off: !box.isConnected, slime: !!m && m.classList.contains('mascot') && !!m.querySelector('svg'), icon: !!m && m.classList.contains('is-icon'), marks: box.querySelectorAll('.empty-slime').length }; })()`,
    );
  const setLook = (to) => E(`(async () => { (await import('/app/look.js')).setLook('${to}'); return 1; })()`);

  // The preload hints for the slimes' pictures: in the served template, and
  // switched on (copied into the head) by app/theme-boot.js.
  const hints = () =>
    E(
      `(() => { const q = 'link[rel="preload"][as="image"]'; const t = document.getElementById('am-pictures'); return { served: t ? t.content.querySelectorAll(q).length : 0, on: document.head.querySelectorAll(q).length }; })()`,
    );
  await open('professional');
  const proHints = await hints();
  h.check(
    'a start in Professional switches on none of the preload hints',
    proHints.served > 0 && proHints.on === 0,
    JSON.stringify(proHints),
  );
  await left('started in Professional');
  h.check('started in Professional: no picture of the slimes was fetched', c.pictures === 0, String(c.pictures));
  for (let i = 0; i < 20; i++) await emptyOff('');
  await h.page('HeapProfiler.collectGarbage');
  await h.page('HeapProfiler.collectGarbage');
  const held = await E(`window.__dropped.filter((r) => r.deref()).length`);
  h.check('a discarded empty state is held by nothing', held === 0, String(held));
  Object.assign(c, { open, left, emptyOff, markOf, setLook, hints });
}

// Every file the slime engine consists of, as the page asks for it.
const ENGINE =
  'gl-canvas.js gl-compose.js gl-draw.js gl-paint.js gl-parts.js gl-read.js gl-sample.js gl-shaders.js gl-take.js gl.js mascot-art.js mascot-click.js mascot-drink.js mascot-jump.js mascot-markup.js mascot-motion.js mascot-pack.js mascot-pointer.js mascots.css mascots.js outfit-dress.js outfit-pack.js outfit-play.js outfit-props.js outfits.css outfits.js pictures.js';

async function theEngineIsAskedForOnce(c) {
  const { h, E, engine, open, setLook } = c;
  const asked = () => [...engine].sort().join(' ');
  const drawn = `!!document.querySelector('.ag-box .sl-pic > .mascot') && !!document.querySelector('#logo-slot > .mascot') && !!window.Mascots.theme()`;
  const faults = h.problems.length;
  engine.length = 0;
  await open('professional');
  for (const hash of [
    '#/memory',
    '#/usage',
    '#/system',
    '#/containers',
    '#/pr-previews',
    '#/slimes-catalogue',
    '#/agents/task/T-41',
    '#/agents/job/J-91',
    '#/agents/task/T-99',
    '#/agents',
  ]) {
    await E(`location.hash = '${hash}'`);
    await sleep(700);
  }
  await E(`document.getElementById('prefs-button').click()`);
  await sleep(500);
  h.check(
    'Professional, from the start through every page and Preferences: no file of the slime engine is asked for',
    engine.length === 0,
    asked(),
  );
  h.check('... and nothing fails for want of it', h.problems.length === faults, h.problems.slice(faults).join(' / '));
  await E(`document.getElementById('look-slimes').click()`);
  h.check(
    'the change to Slimes is marked at once in Preferences',
    (await E(`document.getElementById('look-slimes').getAttribute('aria-checked')`)) === 'true',
  );
  h.check('... draws the slimes, with their items', await h.until(drawn, 10000));
  h.check('... and asks for each file of the engine once', asked() === ENGINE, asked());
  h.check('... and the engine paints them', await h.until(`window.MascotGL.state().painted > 3`, 20000));
  await E(`document.getElementById('preferences').close()`);
  for (const to of ['professional', 'slimes', 'professional', 'slimes']) {
    await setLook(to);
    await sleep(300);
  }
  h.check('later changes ask for nothing more', asked() === ENGINE, asked());
  Object.assign(c, { asked, drawn, faults });
}

// The look changed in another window arrives as a storage event.
async function aChangeMadeInAnotherWindow(c) {
  const { h, E, engine, look, skin, open, drawn, asked, faults } = c;
  await open('professional');
  engine.length = 0;
  await E(
    `localStorage.setItem('agent-monitor.look', '"slimes"'); window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })); window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })); 1`,
  );
  h.check('a change made in another window loads the engine too, once', (await h.until(drawn, 10000)) && asked() === ENGINE, asked());
  await open('professional');
  await E(
    `localStorage.setItem('agent-monitor.look', '"slimes"'); window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })); localStorage.setItem('agent-monitor.look', '"professional"'); window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })); 1`,
  );
  await sleep(1500);
  h.check(
    'Slimes chosen and taken back while the engine loads: the page stays Professional',
    (await look()) === 'professional' && (await skin()) === 'professional' && !(await E(`!!document.querySelector('.mascot')`)),
  );
  h.check('... with nothing failing', h.problems.length === faults, h.problems.slice(faults).join(' / '));
}

async function aFileOfTheEngineDoesNotCome(c) {
  const { h, E, engine, look, open, drawn, asked, faults } = c;
  // It is one in the middle: files before it have run already.
  await open('professional');
  await E(`localStorage.setItem('agent-monitor.look', '"professional"'); 1`);
  engine.length = 0;
  c.failing = 'gl-paint.js';
  await h.page('Fetch.enable', { patterns: [{ urlPattern: '*/slimes/engine/' + c.failing }] });
  await E(`document.getElementById('prefs-button').click()`);
  await sleep(300);
  const word = () =>
    E(
      `(() => { const n = document.querySelector('#preferences .look-err'); return n && n.getClientRects().length ? n.textContent : ''; })()`,
    );
  const state = async () => ({
    look: await look(),
    stored: await E(`localStorage.getItem('agent-monitor.look')`),
    marked: await E(`[...document.querySelectorAll('#preferences .look-seg [aria-checked="true"]')].map((n) => n.dataset.look).join()`),
    word: await word(),
    slimes: await E(`document.querySelectorAll('.mascot').length`),
  });
  await E(`document.getElementById('look-slimes').click()`);
  h.check(
    'a file of the engine that does not come is said in Preferences, in a word',
    (await h.until(`!!document.querySelector('#preferences .look-err:not([hidden])')`, 8000)) && (await word()) === 'Not loaded',
    await word(),
  );
  await sleep(300);
  let now = await state();
  h.check(
    '... the page stays Professional, the choice is not kept and Professional is the one marked',
    now.look === 'professional' && now.stored === '"professional"' && now.marked === 'professional' && now.slimes === 0,
    JSON.stringify(now),
  );
  await h.shot('look-prefs-not-loaded');
  await E(`document.getElementById('look-slimes').click()`);
  h.check(
    'the next choice draws the slimes',
    (await h.until(drawn, 10000)) && (await h.until(`window.MascotGL.state().painted > 3`, 20000)),
  );
  now = await state();
  h.check(
    '... keeps it, marks it and takes the word away',
    now.look === 'slimes' && now.stored === '"slimes"' && now.marked === 'slimes' && now.word === '',
    JSON.stringify(now),
  );
  const times = (name) => engine.filter((f) => f === name).length;
  const ranBefore = ['pictures.js', 'mascots.js', 'gl-read.js'];
  h.check(
    '... asks again for the file that failed, and for none that had run',
    times(c.failing) === 2 && ranBefore.every((f) => times(f) === 1),
    asked(),
  );
  h.check('... with nothing failing', h.problems.length === faults, h.problems.slice(faults).join(' / '));
  await h.page('Fetch.disable');
  c.failing = '';
}

// What the canvas holds whatever the look: its cards and lines, and how many slimes.
const DIAGRAM = `(() => ({ look: document.documentElement.dataset.look, cards: document.querySelectorAll('.ag-box').length, lines: [...document.querySelectorAll('path.ag-link')].filter((p) => p.getAttribute('d')).length, slimes: document.querySelectorAll('.mascot').length }))()`;
const plain = (d) => d.look === 'professional' && d.cards > 3 && d.lines > 2 && d.slimes === 0;

// Every script of the engine asked for once, and on the page once. (Its sheets go
// again with a switch that fails, and are asked for again.)
const engineOnce = async (c) => {
  const scripts = await c.E(`[...document.querySelectorAll('script[src^="slimes/engine/"]')].map((n) => n.getAttribute('src'))`);
  const js = (list) => list.filter((f) => f.endsWith('.js')).join(' ');
  return { ok: js(c.asked().split(' ')) === js(ENGINE.split(' ')) && new Set(scripts).size === scripts.length, detail: c.asked() };
};

const chooseSlimes = async (c) => {
  await c.E(`document.getElementById('prefs-button').click()`);
  await sleep(300);
  await c.E(`document.getElementById('look-slimes').click()`);
};

async function losing(c, path, run) {
  c.lost = '/' + path;
  c.lostAgain = path.includes('/catalogue/'); // the library is lost at every address
  c.late.length = 0;
  c.engine.length = 0;
  await c.h.page('Network.setCacheDisabled', { cacheDisabled: true });
  await c.h.page('Fetch.enable', { patterns: [{ urlPattern: '*/' + path + '*' }] });
  await run(() => c.late.filter((f) => f.startsWith('/' + path)));
  await c.h.page('Fetch.disable');
  await c.h.page('Network.setCacheDisabled', { cacheDisabled: false });
  c.lost = '';
}

// The next try loses the module too, at its new address.
async function aSecondFailure(c, path) {
  const { h, E } = c;
  const word = `!!document.querySelector('#preferences .look-err:not([hidden])')`;
  c.lostAgain = true;
  const hidden = await E(`(() => { document.getElementById('look-slimes').click(); return !(${word}); })()`);
  h.check(
    '... lost again: the word goes while it tries, then it is said again',
    hidden && (await h.until(word, 8000)) && c.late.includes('/' + path + '?again=1'),
    c.late.join(' '),
  );
  const d = await E(DIAGRAM);
  h.check('... and the diagram still stands', plain(d), JSON.stringify(d));
  c.lostAgain = false;
}

// A full load of the page with Slimes kept, up to the drawn diagram.
async function startInSlimes(c) {
  const { h, E } = c;
  await E(`localStorage.setItem('agent-monitor.look', '"slimes"'); 1`);
  await h.page('Page.navigate', { url: 'about:blank' });
  c.engine.length = 0;
  await h.page('Page.navigate', { url: c.srv.base + '#/agents' });
  const up = await h.until(c.canvasReady, 25000);
  await sleep(600);
  return up;
}

const openSettings = async (c) => {
  await c.E(`document.getElementById('prefs-button').click()`);
  await sleep(300);
};

// What the Look group of the open panel says and marks.
const lookPanel = (c) =>
  c.E(
    `(() => ({ word: document.querySelector('#preferences .look-err:not([hidden])')?.textContent || '', marked: [...document.querySelectorAll('#preferences .look-seg [aria-checked="true"]')].map((n) => n.dataset.look).join() }))()`,
  );
const saidNotLoaded = (p) => p.word === 'Not loaded' && p.marked === 'slimes';
const leftForProfessional = (p) => p.word === '' && p.marked === 'professional';

// Another window of the page chooses a look.
const chosenElsewhere = (c, look) =>
  c.E(
    `localStorage.setItem('agent-monitor.look', '"${look}"'); window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })); 1`,
  );

// From a Slimes start without its modules, Professional is chosen: here, in another window with the
// panel open, and here where nothing can be stored.
async function leavingNotLoaded(c) {
  const { h, E } = c;
  const stored = () => E(`localStorage.getItem('agent-monitor.look')`);
  const without = async () => {
    await startInSlimes(c);
    await openSettings(c);
    const p = await lookPanel(c);
    h.check('a Slimes start without its modules: "Not loaded", Slimes marked', saidNotLoaded(p), JSON.stringify(p));
  };
  const chooseProfessional = () => E(`document.getElementById('look-professional').click()`);
  await losing(c, 'v3/slime-skin.js', async () => {
    await without();
    await chooseProfessional();
    let p = await lookPanel(c);
    h.check(
      '... Professional chosen: the word goes, Professional is marked and kept',
      leftForProfessional(p) && (await stored()) === '"professional"',
      JSON.stringify(p),
    );

    await without();
    await chosenElsewhere(c, 'professional');
    p = await lookPanel(c);
    h.check('... chosen in another window, the panel open: the same', leftForProfessional(p), JSON.stringify(p));

    await without();
    await E(
      `window.__setItem = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new DOMException('no room', 'QuotaExceededError'); }; 1`,
    );
    await chooseProfessional();
    p = await lookPanel(c);
    h.check(
      '... chosen where it cannot be stored: the word goes and Professional is marked',
      leftForProfessional(p) && (await stored()) === '"slimes"',
      JSON.stringify(p),
    );
    await E(`Storage.prototype.setItem = window.__setItem; 1`);
  });
}

// Another window takes Professional and then Slimes: the try that starts here is held on its way.
async function tryElsewhere(c) {
  c.holding = true;
  await chosenElsewhere(c, 'professional');
  await chosenElsewhere(c, 'slimes');
  for (let i = 0; i < 200 && !c.held.length; i++) await sleep(50);
  return c.held.length > 0;
}

// Answers the held try: with the file, or with a failure.
async function release(c, comes) {
  c.holding = false;
  for (const requestId of c.held.splice(0))
    await c.h.page(comes ? 'Fetch.continueRequest' : 'Fetch.fulfillRequest', { requestId, ...(comes ? {} : { responseCode: 500 }) });
}

// While another window's choice has the slimes tried again, "Not loaded" is not said: with the panel
// open through the try or opened during it, after a start or a switch that did not have them.
async function anotherWindowTries(c) {
  const { h, open, drawn } = c;
  const word = `!!document.querySelector('#preferences .look-err:not([hidden])')`;
  const quiet = async (name, held, marked) => {
    const p = await lookPanel(c);
    h.check(name, held && p.word === '' && p.marked === marked, JSON.stringify(p));
  };
  const said = async (name, marked) => {
    const up = await h.until(word, 8000);
    const p = await lookPanel(c);
    h.check(name, up && p.word === 'Not loaded' && p.marked === marked, JSON.stringify(p));
  };
  await losing(c, 'v3/slime-skin.js', async () => {
    await startInSlimes(c);
    await openSettings(c);
    await quiet('another window has the slimes tried again: no "Not loaded" while they load', await tryElsewhere(c), 'slimes');
    await release(c, false);
    await said('... said again when that try fails', 'slimes');
    await quiet('... and not while the next one loads', await tryElsewhere(c), 'slimes');
    await release(c, true);
    h.check('... which draws them, nothing said', (await h.until(drawn, 10000)) && (await lookPanel(c)).word === '');

    await startInSlimes(c);
    const held = await tryElsewhere(c);
    await openSettings(c);
    await quiet('the panel opened during such a try: no "Not loaded"', held, 'slimes');
    await release(c, false);
    await said('... said when the try fails', 'slimes');

    await open('professional');
    await chooseSlimes(c);
    await said('a switch made here that fails: "Not loaded", Professional marked', 'professional');
    await quiet('... no longer said while another window has them tried again', await tryElsewhere(c), 'professional');
    await release(c, false);
    await said('... and said again when that try fails', 'professional');

    // The other window is back on Professional before the try it started has come.
    const again = await tryElsewhere(c);
    await chosenElsewhere(c, 'professional');
    await release(c, true);
    const ended = await h.until(`import('/app/look.js').then((m) => !m.trying())`, 10000);
    await sleep(100);
    await quiet('... gone once a try that another window started has succeeded', again && ended, 'professional');
  });
}

// One of the modules only Slimes draws with does not come, one that another imports and the one that
// is run, at a switch and at a start: its address stays lost, and the next try asks at another.
async function aLateModuleDoesNotCome(c) {
  const { h, E, open, drawn, faults } = c;
  for (const path of ['v3/slime-skin.js', 'app/slimes-start.js']) {
    const name = path.slice(path.lastIndexOf('/') + 1);
    await losing(c, path, async (asked) => {
      await open('professional');
      await chooseSlimes(c);
      h.check(
        name + ' lost at a switch: said in Preferences',
        await h.until(`!!document.querySelector('#preferences .look-err:not([hidden])')`, 8000),
      );
      const d = await E(DIAGRAM);
      h.check('... the diagram stays drawn: cards and lines, no slime', plain(d), JSON.stringify(d));
      if (path.startsWith('v3/')) await aSecondFailure(c, path);
      await E(`document.getElementById('look-slimes').click()`);
      h.check('... the next choice draws the slimes, without a reload', await h.until(drawn, 10000));
      h.check(
        '... asking at another address',
        asked().some((f) => f === '/' + path) && c.late.some((f) => f.includes(path.startsWith('v3/') ? '?again=2' : '?again=1')),
        c.late.join(' '),
      );
      const once = await engineOnce(c);
      h.check('... and runs no script of the engine twice', once.ok, once.detail);
    });
    await losing(c, path, async () => {
      const up = await startInSlimes(c);
      const d = await E(DIAGRAM);
      h.check(name + ' lost at a Slimes start: the diagram is drawn, cards and lines, no slime', up && plain(d), JSON.stringify(d));
      h.check('... the choice of Slimes is kept', (await E(`localStorage.getItem('agent-monitor.look')`)) === '"slimes"');
      await openSettings(c);
      const panel = await lookPanel(c);
      h.check('... said in Preferences, the kept choice marked', saidNotLoaded(panel), JSON.stringify(panel));
      await h.shot('look-start-without-' + name.replace('.js', ''));
      await E(`document.getElementById('preferences').close()`);
      await sleep(300);
      await chooseSlimes(c);
      h.check('... choosing Slimes draws them, without a reload', (await h.until(drawn, 10000)) && (await E(DIAGRAM)).lines > 2);
      h.check(
        '... from another address',
        c.late.some((f) => f.includes('?again=1')),
        c.late.join(' '),
      );
      const once = await engineOnce(c);
      h.check('... and runs no script of the engine twice', once.ok, once.detail);
    });
  }
  h.check('lost modules: nothing else fails', h.problems.length === faults, h.problems.slice(faults).join(' / '));
}

async function theLibraryCannotBeHad(c) {
  const { h, E, open } = c;
  const said = `document.querySelector('#section-slimes-catalogue .empty-title')?.textContent || ''`;
  await losing(c, 'slimes/catalogue/index.js', async () => {
    await open('slimes');
    await E(`location.hash = '#/slimes-catalogue'`);
    h.check(
      'a library that cannot be fetched: its page says so, with Try again',
      (await h.until(`(${said}) === 'This page could not be loaded'`, 8000)) &&
        (await E(`document.querySelector('#section-slimes-catalogue .gh-btn')?.textContent`)) === 'Try again',
      await E(said),
    );
    await h.shot('look-library-lost');
    const button = `document.querySelector('#section-slimes-catalogue .gh-btn')`;
    const waiting = await E(`(() => { const b = ${button}; b.focus(); b.click(); return b.getAttribute('aria-disabled'); })()`);
    await sleep(900);
    const after = await E(
      `(() => { const b = ${button}; return { disabled: b.getAttribute('aria-disabled'), focused: document.activeElement === b, lines: document.querySelectorAll('#section-slimes-catalogue .is-lost').length }; })()`,
    );
    h.check(
      '... a Try again that fails again: the button waits, then the same line, the focus kept',
      waiting === 'true' &&
        after.disabled === null &&
        after.focused &&
        after.lines === 1 &&
        (await E(said)) === 'This page could not be loaded',
      JSON.stringify({ waiting, ...after }),
    );
    const tried = (n) => c.late.includes('/slimes/catalogue/index.js?again=' + n);
    h.check('... having asked at another address', tried(1), c.late.join(' '));
    c.lost = '';
    await E(`${button}.click()`);
    h.check(
      '... Try again fetches and draws it, and the sentence goes',
      (await h.until(`document.querySelectorAll('.cat-tile .mascot').length > 10`, 15000)) && (await E(said)) === '',
    );
    h.check('... from yet another address', tried(2), c.late.join(' '));
  });
}

async function whatDoesNotCome(c) {
  await aFileOfTheEngineDoesNotCome(c);
  await aLateModuleDoesNotCome(c);
  await leavingNotLoaded(c);
  await anotherWindowTries(c);
  await theLibraryCannotBeHad(c);
}

async function aStartInSlimes(c) {
  const { h, open, hints } = c;
  h.check(
    'a start in Slimes draws them on the canvas',
    (await open('slimes')) && (await h.until(`window.MascotGL.state().painted > 3`, 20000)),
  );
  await sleep(600);
  const early = await c.E(
    `performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname).filter((p) => p.startsWith('/slimes/catalogue/'))`,
  );
  h.check("... and asks for neither the library's sheet nor its script", early.length === 0, early.join(' '));
  h.check('... and fetches their pictures ahead', c.pictures > 0, String(c.pictures));
  const slimeHints = await hints();
  h.check(
    '... with every preload hint of theirs switched on',
    slimeHints.served > 0 && slimeHints.on === slimeHints.served,
    JSON.stringify(slimeHints),
  );
}

async function theLibraryOpenedAgain(c) {
  const { h, E, setLook } = c;
  // Every page that draws slimes is visited, then the look is changed.
  for (const hash of ['#/slimes-catalogue', '#/memory', '#/usage', '#/containers', '#/agents']) {
    await E(`location.hash = '${hash}'`);
    await sleep(1200);
  }
  const catalogue = () =>
    E(
      `(() => { const s = document.querySelector('#section-slimes-catalogue'); const n = (q) => s.querySelectorAll(q).length; return { off: /slimes are off/i.test(s.textContent), intro: n('.cat-intro'), actions: n('.cat-actions'), foot: n('.cat-foot'), tiles: n('.cat-tile'), slimes: n('.cat-tile .mascot') }; })()`,
    );
  const whole = (c, was) => !c.off && c.intro === 1 && c.actions === 1 && c.foot === 0 && c.tiles === was.tiles && c.slimes === was.slimes;
  const tiles = await catalogue();
  h.check('the library has its slimes', tiles.tiles > 10 && tiles.slimes >= tiles.tiles, JSON.stringify(tiles));
  // Open in Professional, left, the look changed, opened again.
  const reopened = async () => {
    await setLook('professional');
    await E(`location.hash = '#/slimes-catalogue'`);
    await h.until(`/slimes are off/i.test(document.querySelector('#section-slimes-catalogue').textContent)`, 10000);
    await E(`location.hash = '#/agents'`);
    await sleep(300);
    await setLook('slimes');
    await E(`location.hash = '#/slimes-catalogue'`);
    await h.until(`document.querySelectorAll('#section-slimes-catalogue .cat-tile .mascot').length >= ${tiles.slimes}`, 15000);
    await sleep(300);
    return catalogue();
  };
  const again = await reopened();
  h.check(
    'the library opened in Professional, left and opened again after the change: whole, built once, no "off" note',
    whole(again, tiles),
    JSON.stringify(again),
  );
  await h.shot('look-library-again');
  Object.assign(c, { whole, tiles, reopened });
}

async function anEmptyStateOffThePage(c) {
  const { h, E, left, emptyOff, markOf, setLook } = c;
  await E(`location.hash = '#/agents'`);
  await sleep(1200);
  await emptyOff('__kept');
  await setLook('professional');
  await sleep(600);
  await left('switched from Slimes');
  const away = await markOf('__kept');
  h.check(
    'an empty state off the page holds a plain icon under Professional',
    away.off && away.icon && !away.slime && away.marks === 1,
    JSON.stringify(away),
  );
  await E(`location.hash = '#/memory'`);
  await sleep(600);
  await left('switched from Slimes, on Memory');
  await setLook('slimes');
  await sleep(300);
  const back = await markOf('__kept');
  h.check(
    '... and is a slime again after the change back, still off the page',
    back.off && back.slime && !back.icon && back.marks === 1,
    JSON.stringify(back),
  );
  const shown = await E(
    `(() => { document.body.append(window.__kept); const r = window.__kept.querySelector('.empty-slime').getBoundingClientRect(); window.__kept.remove(); return [Math.round(r.width), Math.round(r.height)]; })()`,
  );
  h.check('... and is drawn when the page shows it', shown[0] > 40 && shown[1] > 40, JSON.stringify(shown));
}

async function theSwitchIsInstant(c) {
  const { h, E, open } = c;
  // From inside the page: how long until the next frame, and until every card
  // in view is whole (its slime drawn, or its Professional head).
  const timed = (to) =>
    E(`(async () => {
    const { setLook } = await import('/app/look.js');
    const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    const inView = () => [...document.querySelectorAll('.ag-box')].filter((b) => { const r = b.getBoundingClientRect(), v = document.querySelector('.ag-cv').getBoundingClientRect(); return r.right > v.left && r.left < v.right && r.bottom > v.top && r.top < v.bottom; });
    const whole = (b) => ${
      to === 'slimes'
        ? "(() => { const m = b.querySelector('.sl-pic > .mascot'); if (!m || !m.querySelector('svg.m-svg')) return false; const s = window.MascotGL.of(m); return (s && s.state === 'gl') || getComputedStyle(m.querySelector('svg.m-svg')).opacity === '1'; })()"
        : "!!b.querySelector('.pr-head') && !b.querySelector('.sl-body')"
    };
    await frame();
    const t0 = performance.now();
    setLook('${to}');
    await frame();
    const next = performance.now() - t0;
    let cards = inView();
    while ((!cards.length || !cards.every(whole)) && performance.now() - t0 < 3000) { await frame(); cards = inView(); }
    return { next: Math.round(next), whole: Math.round(performance.now() - t0), cards: cards.length, left: cards.filter((b) => !whole(b)).length };
  })()`);
  await E(`location.hash = '#/agents'`);
  h.check('back on the canvas in Professional', await open('professional'));
  await sleep(800);
  const first = await timed('slimes');
  console.log('first switch to Slimes: ' + JSON.stringify(first));
  h.check(
    'first switch to Slimes after a start in Professional: next frame within 100 ms, every card in view whole within 250 ms',
    first.cards > 3 && first.left === 0 && first.next <= 100 && first.whole <= 250,
    JSON.stringify(first),
  );
  await h.until(`window.MascotGL.state().painted > 3`, 20000);
  await sleep(800);
  for (let i = 1; i <= 2; i++) {
    const away = await timed('professional');
    h.check(
      `switch ${i} to Professional: next frame within 100 ms, every card whole within 250 ms`,
      away.left === 0 && away.next <= 100 && away.whole <= 250,
      JSON.stringify(away),
    );
    await sleep(800);
    const back = await timed('slimes');
    h.check(
      `switch ${i} to Slimes: next frame within 100 ms, every card whole within 250 ms`,
      back.left === 0 && back.next <= 100 && back.whole <= 250,
      JSON.stringify(back),
    );
    await h.until(`window.MascotGL.state().painted > 3`, 20000);
    await sleep(800);
  }
  h.check(
    'after the switches the slimes are painted on the canvas again',
    await h.until(`window.MascotGL.state().painted > 3 && window.MascotGL.state().lost === 0`, 20000),
    await E(`JSON.stringify(window.MascotGL.state())`),
  );
}

async function aPressAfterSeveralChanges(c) {
  const { h, E } = c;
  // A press on a slime of the Agents page: it jumps, and nothing opens.
  const point = await E(
    `(() => { for (const box of document.querySelectorAll('.ag-box')) { const m = box.querySelector('.sl-pic > .mascot'); if (!m) continue; const r = m.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height * 0.6; if (m.contains(document.elementFromPoint(x, y))) { window.__pressed = box; return [x, y]; } } return null; })()`,
  );
  h.check('a slime of the Agents page is there to press', !!point);
  if (point) {
    await h.click(point[0], point[1]);
    const jumping = await h.until(
      `(() => { const m = window.__pressed.querySelector('.mascot'), jump = m.querySelector('.m-jump'); return m.classList.contains('m-joy') && m.querySelectorAll('.m-heart').length > 0 && m.getAnimations({ subtree: true }).some((a) => a.playState === 'running' && a.effect && a.effect.target === jump); })()`,
      2000,
      30,
    );
    h.check('after several changes a press on a slime makes it jump, with hearts', jumping);
    await sleep(600);
    const after = await E(`({ hash: location.hash, selected: window.__pressed.classList.contains('is-selected') })`);
    h.check('... and opens nothing', after.hash === '#/agents' && !after.selected, JSON.stringify(after));
  }
}

async function theLibraryAndAnEmptyStateAfterThem(c) {
  const { h, E, emptyOff, markOf, setLook, whole, tiles, reopened } = c;
  // The library, whole; an empty state off the page, back after more changes.
  const lib = await reopened();
  h.check('after several changes the library is whole', whole(lib, tiles), JSON.stringify(lib));
  await E(`location.hash = '#/agents'`);
  await emptyOff('__later');
  for (const to of ['professional', 'slimes', 'professional', 'slimes']) {
    await setLook(to);
    await sleep(500);
  }
  const later = await markOf('__later');
  h.check(
    'after several changes an empty state off the page is a slime',
    later.off && later.slime && later.marks === 1,
    JSON.stringify(later),
  );
}

async function professionalHoldsNothingAfterThem(c) {
  const { h, E, left, setLook } = c;
  // Under Professional again: the System page and a document page, visited
  // under Slimes, hold nothing of them.
  await E(`location.hash = '#/system'`);
  await h.until(`document.body.dataset.section === 'system'`, 15000);
  await sleep(600);
  await E(`location.hash = '#/agents/task/T-99'`);
  h.check('the document page draws a slime under Slimes', await h.until(`!!document.querySelector('.ag-doc .mascot')`, 12000));
  await setLook('professional');
  await sleep(600);
  await left('after several changes, on a document page');
  await E(`location.hash = '#/system'`);
  h.check('System opens', await h.until(`document.body.dataset.section === 'system'`, 15000));
  await sleep(600);
  await left('after several changes, on System');
}

// A request a check holds: of a lost path, or once of a file of the engine that fails.
function answer(c, { requestId, request }) {
  let gone;
  if (c.lost || !c.failing) {
    const url = new URL(request.url);
    // an address with a new query is another one, unless that is lost too
    gone = !!c.lost && url.pathname === c.lost && (!url.search || c.lostAgain);
  } else {
    gone = request.url.endsWith(c.failing) && !c.engine.includes('500 ' + c.failing);
    if (gone) c.engine.push('500 ' + c.failing);
  }
  c.h.page(gone ? 'Fetch.fulfillRequest' : 'Fetch.continueRequest', { requestId, ...(gone ? { responseCode: 500 } : {}) }).catch(() => {});
}

// A request the browser has stopped: kept for release() while a check holds the try at a new
// address, to look at the page while it loads, else answered.
function paused(c, params) {
  const url = new URL(params.request.url);
  if (c.holding && url.pathname === c.lost && url.search) c.held.push(params.requestId);
  else answer(c, params);
}

// What the checks count of a request.
function note(c, address) {
  const url = new URL(address);
  const at = url.pathname;
  c.fetched.add(at);
  if (SLIMES_ONLY.test(at)) c.late.push(at + url.search);
  if (at.startsWith('/theme/pics/')) c.pictures++;
  if (at.startsWith('/slimes/engine/')) c.engine.push(at.slice('/slimes/engine/'.length));
}

async function startLookServers(h, bin) {
  const emptySrv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const synthDir = writeSynthPack(path.join(h.work, 'synth-theme'));
  const synthCfg = h.writeConfig('synth-slimes', {
    version: 1,
    source: { kind: 'demo' },
    theme: { dir: synthDir },
    bots: [
      { id: 'conductor', name: 'Conductor', role: 'coordinator' },
      { id: 'scribe', name: 'Scribe', parent: 'conductor', role: 'builder' },
    ],
  });
  const srv = await h.serve(bin, ['-config', synthCfg, '-no-containers']);
  return { emptySrv, srv };
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const { emptySrv, srv } = await startLookServers(h, bin);
  // pictures: of the slimes, asked for; failing: a file of the engine answered with 500, once;
  // lost: a path answered with 500 each time (at the addresses its check intercepts); late: the
  // addresses asked for of what only Slimes draws with
  const c = {
    h,
    E,
    pictures: 0,
    failing: '',
    lost: '',
    late: /** @type {string[]} */ ([]),
    fetched: new Set(),
    holding: false,
    held: /** @type {string[]} */ ([]),
    engine: /** @type {string[]} */ ([]),
  };
  await h.browser({
    ready: false,
    ignoreLog: (t) =>
      t.includes('ERR_CONNECTION_REFUSED') ||
      t.includes('/api/stack') ||
      (!!c.failing && t.includes('/slimes/engine/' + c.failing)) ||
      (!!c.lost && t.includes(c.lost)) ||
      (!!c.lost && t.includes('status of 500')),
    onMessage: (m) => {
      if (m.method === 'Fetch.requestPaused') paused(c, m.params);
      else if (m.method === 'Network.requestWillBeSent') note(c, m.params.request.url);
    },
  });
  await h.page('Network.enable');
  await h.page('Page.addScriptToEvaluateOnNewDocument', { source: CENSUS_SCRIPT });
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { if (!sessionStorage.getItem('look-init')) { sessionStorage.setItem('look-init', '1'); localStorage.removeItem('agent-monitor.look'); localStorage.removeItem('agent-monitor.agents.mode'); } } catch (e) {}`,
  });
  await h.viewport(1512, 982);
  const canvasReady = `!document.documentElement.hasAttribute('data-veil') && document.body.dataset.section === 'agents' && document.querySelectorAll('.ag-box').length > 3`;
  const look = () => E(`document.documentElement.getAttribute('data-look')`);
  const skin = () => E(`document.querySelector('.ag-cv').dataset.skin`);

  Object.assign(c, { bin, srv, canvasReady, look, skin });
  await withoutSlimeDesigns(c, emptySrv);
  await theChoiceInPreferences(c);

  await professionalPreferencesAndAgents(c);
  await theHoverCards(c);
  await theDocumentsAndPages(c);
  await anEmptyDraftsFolder(c);
  await theLibraryUnderProfessional(c);
  await professionalFetchesNoSlimes(c);

  await slimesComeBack(c);

  await professionalCostsNothing(c);

  await theEngineIsAskedForOnce(c);

  await aChangeMadeInAnotherWindow(c);

  await whatDoesNotCome(c);

  await aStartInSlimes(c);
  await theLibraryOpenedAgain(c);
  await anEmptyStateOffThePage(c);

  await theSwitchIsInstant(c);

  await aPressAfterSeveralChanges(c);
  await theLibraryAndAnEmptyStateAfterThem(c);
  await professionalHoldsNothingAfterThem(c);
});
