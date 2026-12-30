#!/usr/bin/env node
// The pages on a phone (412x839 and 863x360 CSS px with touch), dark and
// light, on invented data and an invented container runtime.
//
//   node test/browser/mobile-pages.mjs [--out DIR] [--chrome PATH]
//                                      [--only [SIZE][/THEME]]
//
// --only narrows a run while repairing: SIZE 412, 863 or 1100, THEME dark or light.
// Either may be left empty (--only /light).
//
// It checks: Memory held upright opens with the map alone, its filters and
// reader are sheets closed by a button on screen or a swipe; every control on
// every page and in the panel of an agent is at least 44 px for a finger; a
// container's view shows its title, log and buttons; the budget's labels do
// not overlap and no table or date is cut off; a long press (and a tap on a
// chart) shows what only a hover showed; a task page has even margins; on a
// wider touch screen (863x360 and 1100x720) the 44 px back button stays clear
// of a task, a document, a container and a draft; at the end, pull to refresh
// (lib/pull-check.mjs). What the system's back closes is checked by
// mobile-back.mjs.

import path from 'node:path';
import { Harness, sleep, setAppearance } from './lib/harness.mjs';
import { FakeRuntime } from './lib/fake-runtime.mjs';
import { fakeStacks } from './lib/back-check.mjs';
import { phonePage } from './lib/phone-page.mjs';
import { PHONES } from './lib/touch.mjs';
import { backPlace } from './lib/back-place.mjs';
import { pulls } from './lib/pull-check.mjs';

async function theAgentsPage(c, tag, upright) {
  const { h, E, open, targets } = c;
  await open('#/agents');
  h.check(`${tag}: the page sees a finger`, await E(`matchMedia('(pointer: coarse)').matches && matchMedia('(hover: none)').matches`));
  if (!upright) {
    const rail = await E(
      `[...document.querySelectorAll('#rail .rail-link')].filter((a) => { const r = a.getBoundingClientRect(); return r.height < 43.5 || r.bottom > innerHeight + 0.5 || !a.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 3)); }).map((a) => a.getAttribute('aria-label'))`,
    );
    h.check(`${tag}: every button of the rail is whole on screen`, rail.length === 0, rail.join(', '));
  }
  await targets('Agents, ' + tag);
}

async function anAgentsPanel(c, tag) {
  const { h, E, open, rest, targets } = c;
  await E(`import('/app/look.js').then((m) => m.setLook('professional'))`);
  await open('#/agents');
  await h.until(`!!document.querySelector('.ag-box .ag-need')`, 8000);
  await E(`document.querySelector('.ag-box .ag-need').closest('.ag-box').querySelector('.ag-open').click()`);
  await h.until(`!!document.querySelector('.ag-drawer:not([hidden]) .ag-dr-q input')`, 8000);
  await rest();
  await targets('the panel of an agent that asks, ' + tag);
  const free = await E(
    `(() => { const d = document.querySelector('.ag-drawer:not([hidden])'); const c = d.querySelector('.ag-dr-close').getBoundingClientRect(); return [...d.querySelectorAll('.ag-dr-head > *')].map((n) => n.getBoundingClientRect()).every((r) => r.right <= c.left + 0.5 || r.top >= c.bottom - 0.5); })()`,
  );
  h.check(`${tag}: the panel's close button covers nothing of its head`, free);
  await h.shot(`agent-${tag.replace(/ /g, '-')}`);
  await E(`import('/app/look.js').then((m) => m.setLook('slimes'))`);
}

async function aTaskPage(c, tag) {
  const { h, E, task, open, targets } = c;
  await open('#/agents/task/' + task);
  await h.until(`!!document.querySelector('.dc-md')`, 8000);
  const m = await E(
    `(() => { const b = document.querySelector('.section.is-current .dc-cols'); const s = b.parentElement.getBoundingClientRect(); const kids = [...b.querySelectorAll('.dc-md, .dc-sec, .dc-needs')].map((n) => n.getBoundingClientRect()); return [Math.round(Math.min(...kids.map((r) => r.left)) - s.left), Math.round(s.right - Math.max(...kids.map((r) => r.right)))]; })()`,
  );
  h.check(`${tag}: a task page has the same margin left and right`, Math.abs(m[0] - m[1]) <= 1, JSON.stringify(m));
  await targets('a task, ' + tag);
  await h.shot(`task-${tag.replace(/ /g, '-')}`);
}

async function aDraft(c, tag) {
  const { h, E, open, press, rest, targets } = c;
  await open('#/pr-previews');
  await targets('PR previews, ' + tag);
  await press('.pr-row-link');
  await h.until(`!!document.querySelector('.markdown-body')`, 8000);
  await rest();
  await targets('a draft, ' + tag);
  await press('.section-head:not([hidden]) .section-title', 800);
  h.check(
    `${tag}: a long press on the title in the bar says it whole`,
    await E(
      `(() => { const t = document.getElementById('tooltip'), n = document.querySelector('.section-head:not([hidden]) .section-title'); return !!t && !t.hidden && t.textContent === n.textContent; })()`,
    ),
  );
  const anchors = await E(
    `[...document.querySelectorAll('.markdown-body .anchor')].map((a) => [Number(getComputedStyle(a).opacity), a.getBoundingClientRect().left >= 0 && a.getBoundingClientRect().right <= innerWidth])`,
  );
  if (anchors.length)
    h.check(
      `${tag}: a heading's anchor shows without a hover, on screen`,
      anchors.every(([o, on]) => o === 1 && on),
      JSON.stringify(anchors.slice(0, 3)),
    );
  await h.shot(`draft-${tag.replace(/ /g, '-')}`);
}

async function theUsagePage(c, tag) {
  const { h, E, open, press, targets, barSays, noOverflow } = c;
  await open('#/usage');
  await h.until(`!!document.querySelector('#v3u-gauge svg')`, 8000);
  const labels = await E(
    `[...document.querySelectorAll('#v3u-gauge .v3u-mark-label')].map((t) => { const r = t.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, s: t.textContent }; })`,
  );
  const over = labels.flatMap((a, i) =>
    labels
      .slice(i + 1)
      .filter((b) => a.l < b.r && b.l < a.r && a.t < b.b - 1 && b.t < a.b - 1)
      .map((b) => a.s + ' / ' + b.s),
  );
  h.check(`${tag}: the budget's labels do not overlap`, labels.length === 5 && over.length === 0, labels.length + ' ' + over.join('; '));
  for (const percent of [50, 75, 90, 100]) {
    await barSays(
      `${tag}: a touch on the ${percent} % pin says its mark`,
      `#v3u-gauge .v3u-pin[data-chart-tip^="${percent} %"]`,
      new RegExp(`^${percent} % of the budget[\\d,]+ tokens`),
    );
  }
  // What a long press says is not selected by it, nor offered in a callout.
  const held = (sel) => E(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((n) => getComputedStyle(n).webkitUserSelect)`);
  const pins = await held('#v3u-gauge .v3u-pin');
  h.check(
    `${tag}: a long press on a chart's mark selects nothing`,
    pins.length > 0 && pins.every((s) => s === 'none'),
    JSON.stringify(pins),
  );
  h.check(`${tag}: Usage does not scroll sideways`, await noOverflow());
  await targets('Usage, ' + tag);
  await press('#v3u-daily .v3u-hit');
  h.check(
    `${tag}: a touch on a day of the chart says its numbers`,
    await E(`(() => { const t = document.querySelector('.v3o-tip'); return !!t && !t.hidden && /tokens/.test(t.textContent); })()`),
  );
  await h.shot(`usage-${tag.replace(/ /g, '-')}`);
  await barSays(
    `${tag}: a touch on the cache read bar says that it is not counted`,
    '.v3u-row[data-chart-tip^="Cache read"]',
    /not counted/,
  );
  await barSays(
    `${tag}: a touch on a top task's bar says its kinds`,
    '.v3u-row[data-chart-tip*="cache write"][data-chart-tip*="not counted"]:not([data-chart-tip^="Cache"])',
    /cache write/,
  );
  Object.assign(c, { held });
}

async function theSystemPage(c, tag) {
  const { h, E, open, targets, barSays, noOverflow, cutOff, held } = c;
  await open('#/system');
  await barSays(`${tag}: a touch on a bar of the deaths says what its class is`, '#v3s-deaths-chart .v3u-row', /\(\w+\)/);
  await h.until(`!!document.querySelector('#v3s-vault')`, 8000);
  const cut = await cutOff();
  h.check(`${tag}: nothing on System is cut off at a card's edge (dates whole)`, cut.length === 0 && (await noOverflow()), cut.join('; '));
  const chips = await E(
    `[...document.querySelectorAll('#v3s-log li .v3o-chip')].map((c) => Math.round(c.closest('li').getBoundingClientRect().right - c.getBoundingClientRect().right))`,
  );
  h.check(
    `${tag}: a kind's chip in the log is as wide as its word, not the row`,
    chips.length > 0 && chips.every((room) => room > 40),
    JSON.stringify(chips.slice(0, 6)),
  );
  await E(`document.querySelector('.v3s-each').open = true`);
  const clamps = await E(`[...document.querySelectorAll('.v3s-clamp')].map((n) => [n.offsetHeight, n.scrollHeight > n.clientHeight])`);
  h.check(
    `${tag}: a death's cause is 44 px high to touch, two whole lines where it is cut`,
    clamps.length > 0 && clamps.every(([high, cutShort]) => high >= 44 && (!cutShort || high === 44)),
    JSON.stringify(clamps.slice(0, 6)),
  );
  const causes = await held('.v3s-clamp');
  h.check(
    `${tag}: a long press on a death's cause selects nothing`,
    causes.length > 0 && causes.every((s) => s === 'none'),
    JSON.stringify(causes.slice(0, 6)),
  );
  await E(`document.querySelector('.v3s-each').open = false`);
  await targets('System, ' + tag);
  await h.shot(`system-${tag.replace(/ /g, '-')}`);
}

async function aContainer(c, tag, upright) {
  const { h, E, ctr, open, press, rest, targets, inWindow } = c;
  await open('#/containers', ctr.base);
  await h.until(`document.querySelectorAll('.ctr-row').length === 6`, 10000);
  await targets('Containers, ' + tag);
  const clipped = await E(
    `[...document.querySelectorAll('.ctr-row .ctr-meta')].flatMap((m) => { const b = m.getBoundingClientRect(); return [...m.querySelectorAll('.ctr-link, .ctr-copy-url')].filter((n) => { const r = n.getBoundingClientRect(); return r.width && r.top < b.bottom - 1 && (r.bottom > b.bottom + 0.5 || r.right > b.right + 0.5); }).map((n) => n.textContent || n.getAttribute('aria-label')); })`,
  );
  h.check(`${tag}: a row's port link and its copy button are not clipped`, clipped.length === 0, clipped.join('; '));
  await press('.ctr-row[data-id="' + 'a1'.repeat(6) + '"] .ctr-name');
  await h.until(`document.querySelectorAll('.ctr-log-lines .ctr-line').length > 0`, 8000);
  await rest();
  const parts = [
    '.section-head[data-page="containers"] .section-title',
    '.ctr-log-lines .ctr-line:last-child',
    '.ctr-run-stop',
    '.ctr-run-restart',
    '.section-head[data-page="containers"] .page-back',
    upright ? '#tb-more' : '#tb-refresh',
  ];
  const off = [];
  for (const p of parts) if (!(await inWindow(p))) off.push(p);
  h.check(`${tag}: a container's view has its title, log and buttons on screen`, off.length === 0, off.join(', '));
  const bar = await E(
    `(() => { const q = ['.section-head[data-page="containers"] .section-title', '.section-head[data-page="containers"] .page-back', '.ctr-run-stop', '.ctr-run-restart', '.ctr-run-pill', '#work-chip', '#tb-refresh', '#tb-more', '.topbar .live']; const boxes = q.map((s) => { const n = document.querySelector(s); const r = n && n.getClientRects().length ? n.getBoundingClientRect() : null; return r && r.width ? { s, r } : null; }).filter(Boolean); const out = boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.r.left < b.r.right - 1 && b.r.left < a.r.right - 1 && a.r.top < b.r.bottom - 1 && b.r.top < a.r.bottom - 1).map((b) => a.s + ' over ' + b.s)); const t = document.querySelector(q[0]); if (innerWidth < innerHeight && (t.scrollWidth > t.clientWidth + 1 || t.scrollHeight > t.clientHeight + 1)) out.push('the name is cut short'); return out; })()`,
  );
  h.check(`${tag}: nothing in the bar of a container's view overlaps, and at 412 px the name is whole`, bar.length === 0, bar.join('; '));
  await targets('a container, ' + tag);
  await h.shot(`container-${tag.replace(/ /g, '-')}`);
}

async function memoryHeldUpright(c, w, tag) {
  const { h, E, press, hash, sheet, targets, longPressTitle, longPressMark, swipeDown, inWindow } = c;
  const first = await E(
    `({ sheet: !!document.querySelector('.mem-main[data-sheet]'), facets: document.querySelector('.mem-facets').getClientRects().length, reader: document.querySelector('.mem-sidepanel').getClientRects().length, map: document.querySelector('.mem-center').getBoundingClientRect().width })`,
  );
  h.check(
    `${tag}: Memory opens with the map alone`,
    !first.sheet && !first.facets && !first.reader && first.map === w,
    JSON.stringify(first),
  );
  await targets('Memory, ' + tag);
  await h.shot(`memory-${tag.replace(/ /g, '-')}`);
  for (const [name, strip, close, head, body] of [
    ['filters', '.mem-left > .mem-strip', '.mem-collapse', '.mem-f-head', '.mem-f-body'],
    ['reader', '.mem-side > .mem-strip', '.mem-sidebar-btn[title="Close the reader"]', '.mem-sidebar', '.mem-reader'],
  ]) {
    await press(strip);
    await E(`document.querySelector('${body}').scrollTop = 1e6`);
    h.check(
      `${tag}: the ${name} sheet opens, its close button on screen with the sheet scrolled to its end`,
      (await sheet()) === name && (await inWindow(close)),
      await sheet(),
    );
    await targets(`the ${name} sheet, ${tag}`);
    await h.shot(`memory-${name}-${tag.replace(/ /g, '-')}`);
    await press(close);
    h.check(`${tag}: the ${name} sheet closes by its button`, (await sheet()) === '');
    await press(strip);
    await swipeDown(head);
    h.check(
      `${tag}: the ${name} sheet closes by a swipe down on its head, without a refresh`,
      (await sheet()) === '' && (await E(`!document.querySelector('.ptr') || document.querySelector('.ptr').dataset.state === 'idle'`)),
      await sheet(),
    );
  }
  // A long press names a note without opening it; a tap opens it in the sheet.
  await press('.mem-side > .mem-strip');
  await longPressTitle(tag);
  await press('.mem-recent-chip');
  h.check(
    `${tag}: a note chosen shows in the reader sheet`,
    (await sheet()) === 'reader' && /^#\/memory\/./.test(await hash()),
    (await sheet()) + ' ' + (await hash()),
  );
  await press('.mem-sidebar-btn[title="Close the reader"]');
  await longPressMark(tag);
}

async function memoryBesideItsPanels(c, tag) {
  const { h, E, press, targets, longPressTitle, longPressMark } = c;
  h.check(
    `${tag}: Memory shows its map beside the panels`,
    await E(`!document.querySelector('.mem-main.is-sheets') && document.querySelector('.mem-center').getBoundingClientRect().width > 200`),
  );
  await targets('Memory, ' + tag);
  await h.shot(`memory-${tag.replace(/ /g, '-')}`);
  // A page under 1000 px folds its side panels unasked: the reader is opened by its strip.
  await press('.mem-side > .mem-strip');
  await longPressTitle(tag);
  await longPressMark(tag);
}

async function theMemoryPage(c, w, tag, upright) {
  const { h, open } = c;
  await open('#/memory');
  await h.until(`!!document.querySelector('.mem-c3') && document.querySelector('.mem-c3')._mem3.probe().notes > 0`, 15000);
  if (upright) {
    await memoryHeldUpright(c, w, tag);
  } else {
    await memoryBesideItsPanels(c, tag);
  }
}

async function aPhoneScreen(c, w, hgt, theme) {
  const { device } = c;
  const tag = `${w}x${hgt} ${theme}`;
  const upright = w < hgt;
  await device(w, hgt);
  await theAgentsPage(c, tag, upright);

  await anAgentsPanel(c, tag);

  await aTaskPage(c, tag);

  await aDraft(c, tag);

  await theUsagePage(c, tag);
  await theSystemPage(c, tag);

  await aContainer(c, tag, upright);

  await theMemoryPage(c, w, tag, upright);
}

async function theWiderScreens(c, theme, size) {
  const { h, E, ctr, task, device, open, press, rest } = c;
  for (const [w, hgt] of [
    [863, 360],
    [1100, 720],
  ].filter(([x]) => !size || String(x) === size)) {
    const tag = `${w}x${hgt} ${theme}`;
    await device(w, hgt);
    const clear = async (name) => {
      await rest();
      const bad = (await E(`matchMedia('(pointer: coarse)').matches`)) ? await E(backPlace(44)) : ['no finger'];
      h.check(`${tag}: the 44 px back button stays clear of a ${name}, also when scrolled`, bad.length === 0, bad.join('; '));
      await h.shot(`back-${name}-${tag.replace(/ /g, '-')}`);
    };
    await open('#/agents/task/' + task);
    await h.until(`!!document.querySelector('.dc-md')`, 8000);
    await clear('task');
    await open('#/agents/orchestrator');
    await h.until(`!!document.querySelector('.dc[data-kind="orchestrator"] .dc-scroll')`, 8000);
    await clear('document');
    await open('#/containers', ctr.base);
    await h.until(`document.querySelectorAll('.ctr-row').length === 6`, 10000);
    await press('.ctr-row[data-id="' + 'a1'.repeat(6) + '"] .ctr-name');
    await h.until(`document.querySelectorAll('.ctr-log-lines .ctr-line').length > 0`, 8000);
    await clear('container');
    await open('#/pr-previews');
    await press('.pr-row-link');
    await h.until(`!!document.querySelector('.markdown-body')`, 8000);
    await clear('draft');
  }
}

// Two programs, the demo and one with invented containers, and a phone on the first.
async function openThePhone(c) {
  const { h } = c;
  const bin = h.build();
  const sock = path.join(h.tempDir('ammp-'), 'colima.sock');
  const fake = new FakeRuntime(sock);
  await fake.start();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const stacks = fakeStacks(h);
  const cfg = h.writeConfig('phone', {
    version: 1,
    source: { kind: 'demo' },
    containers: { socket: sock, stacks: stacks.config },
    bots: [{ id: 'a', name: 'A', role: 'coordinator' }],
  });
  const ctr = await h.serve(bin, ['-config', cfg], 0, Object.assign({ DOCKER_HOST: '' }, stacks.env));
  await h.browser({ ready: false });
  const task = /** @type {RegExpMatchArray} */ (JSON.stringify(await (await fetch(srv.base + 'api/v3/pipeline')).json()).match(/T-\d+/))[0];

  const phone = await phonePage(h, srv.base);
  const { device, open, touch, at, press, rest, hash, sheet, targets } = phone;
  Object.assign(c, { srv, ctr, task, fake, phone, device, open, touch, at, press, rest, hash, sheet, targets });
}

// What a finger does on the pages, and what it must find.
function addFingerProbes(c) {
  const { h, E, touch, at, press, rest } = c;
  // A chart's bar is focused by a tap and shows its tooltip, as on hover.
  const barSays = async (name, sel, words) => {
    await h.until(`!!document.querySelector(${JSON.stringify(sel)})`, 8000);
    await press(sel);
    const said = await E(`(() => { const t = document.querySelector('.v3o-tip'); return t && !t.hidden ? t.textContent : ''; })()`);
    h.check(name, words.test(said), said);
  };
  const longPressTitle = async (tag) => {
    const before = await E('location.hash');
    await press('.mem-recent-chip', 800);
    h.check(
      `${tag}: a long press shows a title's words and does not press`,
      (await E(
        `(() => { const t = document.getElementById('tooltip'); return !!t && !t.hidden && t.textContent === document.querySelector('.mem-recent-chip').title; })()`,
      )) && (await E('location.hash')) === before,
      await E('location.hash'),
    );
  };
  const longPressMark = async (tag) => {
    const mark = await E(
      `(() => { const m = document.querySelector('.mem-c3')._mem3; for (const x of m.marks()) { const r = m.nodeScreenRect(x.id); if (r && document.elementFromPoint(r.x, r.y) && document.elementFromPoint(r.x, r.y).classList.contains('mem-c3-canvas')) return [r.x, r.y]; } return null; })()`,
    );
    if (!mark) return h.check(`${tag}: a mark of the map can be touched`, false);
    const before = await E('location.hash');
    await press('.mem-c3-canvas', 800, mark);
    h.check(
      `${tag}: a long press on a mark of the map names it and opens nothing`,
      (await E(
        `!document.querySelector('.mem-c3 .mem-tip').hidden && document.querySelector('.mem-c3 .mem-tip').textContent.length > 0`,
      )) && (await E('location.hash')) === before,
      await E('location.hash'),
    );
  };
  const swipeDown = async (sel) => {
    const [x, y] = await at(sel);
    await touch('touchStart', x - 60, y);
    for (let i = 1; i <= 8; i++) {
      await touch('touchMove', x - 60, y + i * 20);
      await sleep(16);
    }
    await touch('touchEnd', x - 60, y + 160);
    await rest();
  };
  Object.assign(c, { barSays, longPressTitle, longPressMark, swipeDown });
}

// What a page on a phone shows whole.
function addPageProbes(c) {
  const { E } = c;
  const inWindow = (sel) =>
    E(
      `(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n) return false; const r = n.getBoundingClientRect(); if (!r.width || !r.height || r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) return false; const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return n.contains(top); })()`,
    );

  const noOverflow = () =>
    E(
      `(() => { const b = document.querySelector('.section.is-current .section-body'); return document.documentElement.scrollWidth <= innerWidth + 1 && b.scrollWidth <= b.clientWidth + 1; })()`,
    );
  // Text and controls inside the cards of Usage and System that reach past their card.
  const cutOff = () =>
    E(
      `[...document.querySelectorAll('.section.is-current .v3o-card')].flatMap((c) => { const cr = c.getBoundingClientRect(); return [...c.querySelectorAll('td, th, time, .v3o-chip, .v3s-cad-when, .v3s-log-text, dd')].filter((n) => { const r = n.getBoundingClientRect(); return r.width > 1 && (r.right > cr.right + 1 || r.left < cr.left - 1 || n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).display !== 'inline'); }).map((n) => c.id + ': ' + n.textContent.trim().slice(0, 30)); }).slice(0, 8)`,
    );

  Object.assign(c, { inWindow, noOverflow, cutOff });
}

async function inBothAppearances(c) {
  const { h, E, srv, ctr, device, open } = c;
  const [size = '', one = ''] = h.opts.only.split('/');
  for (const theme of ['dark', 'light'].filter((x) => !one || x === one)) {
    // Each of the two servers keeps its own choice of appearance.
    await device(...PHONES[0]);
    for (const base of [ctr.base, srv.base]) {
      await open('#/usage', base);
      await E(setAppearance(theme));
    }
    for (const [w, hgt] of PHONES.filter(([x]) => !size || String(x) === size)) {
      await aPhoneScreen(c, w, hgt, theme);
    }

    // A finger on a wider screen: the back button is bigger, and so is its room.
    await theWiderScreens(c, theme, size);
  }
}

Harness.main(async (h) => {
  const c = { h, E: (x) => h.evaluate(x) };
  await openThePhone(c);
  addFingerProbes(c);
  addPageProbes(c);
  await inBothAppearances(c);
  h.check('no console error', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 4)));
  await pulls(h, c.phone);
  await c.fake.stop();
});
