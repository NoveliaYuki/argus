#!/usr/bin/env node
// Headless browser check of the width of the Containers section's "Add from
// repository" panel, with an invented container runtime and fake git and
// docker programs.
//
//   node test/browser/containers-panel-width.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It checks: the panel's left edge has a drag handle (a separator with its
// value, limits and a name) that widens and narrows it by the mouse, the arrow
// keys, Shift, Home, End, Enter and a double click, on its first step and on a
// stack's options; a press or a drag opens, closes and scrolls nothing; at its
// smallest nothing in it is cut, and its largest leaves the list its room; the
// width stays after a reload, and is held back but not forgotten in a smaller
// window; no handle where the panel fills the window; and, with a scroll bar
// that takes room, that a long list's rows become one line at their own width
// beside it, and that the panel changes between beside the rows and over them
// once as its edge walks past where they get too narrow; that opened anew, after
// the page was left or reloaded, it stands the same way at the same width, and
// only on its way back beside the rows asks more of them; no console error.

import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Harness, socketRoot, sleep } from './lib/harness.mjs';
import { FakeRuntime } from './lib/fake-runtime.mjs';
import { fakeStacks } from './lib/back-check.mjs';

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const theme = h.opts.theme || 'dark';
  const sockDir = mkdtempSync(path.join(socketRoot(), 'ampw-'));
  const fake = new FakeRuntime(path.join(sockDir, 'colima.sock'));
  // A port this check keeps busy, so that the form shows its warning and button.
  const busy = net.createServer();
  try {
    await /** @type {Promise<void>} */ (new Promise((r) => busy.listen(0, '0.0.0.0', r)));
    await fake.start();
    await check(h, E, theme, fake, /** @type {import('node:net').AddressInfo} */ (busy.address()).port);
  } finally {
    busy.close();
    await fake.stop();
    rmSync(sockDir, { recursive: true, force: true });
  }
});

async function startThePanel(ctx) {
  const { h, E, sock } = ctx;
  const bin = h.build();
  const stacks = fakeStacks(h);
  const cfg = h.writeConfig('panel-width', {
    version: 1,
    source: { kind: 'demo' },
    containers: { socket: sock, stacks: stacks.config },
    bots: [{ id: 'a', name: 'A', role: 'coordinator' }],
  });
  const srv = await h.serve(bin, ['-config', cfg], 0, Object.assign({ DOCKER_HOST: '' }, stacks.env));
  // Scroll bars that take room: they narrow the rows and the panel's content.
  await h.browser({ ready: false, scrollbars: true });
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__errors = []; addEventListener('error', (e) => window.__errors.push(String(e.message)));`,
  });
  await h.viewport(1440, 900);
  const PANEL = '.stk-panel',
    EDGE = '.stk-resize';
  const ready = `!document.documentElement.hasAttribute('data-veil') && document.querySelectorAll('#section-containers .ctr-row').length > 3 && !document.querySelector('.stk-trigger').hidden`;
  const open = async () => {
    await h.page('Page.navigate', { url: srv.base + '#/containers' });
    await E(`location.reload()`);
    await sleep(300);
    await h.until(ready, 20000);
    await sleep(300);
  };
  const panel = async () => {
    await h.click(...(await h.center('.stk-trigger')));
    await h.until(`!!document.querySelector('${PANEL}:not([hidden]) .stk-url')`, 5000);
    await sleep(400);
  };
  Object.assign(ctx, { stacks, PANEL, EDGE, open, panel });
}

// What the panel says and cuts, and the pointer on its edge.
function panelTools(ctx) {
  const { h, E, PANEL, EDGE } = ctx;
  const state = () =>
    E(`(() => { const p = document.querySelector('${PANEL}'), r = p.getBoundingClientRect(), root = document.querySelector('#section-containers').getBoundingClientRect(), e = document.querySelector('${EDGE}'), list = document.querySelector('.ctr-scroll');
    return { open: !p.hidden, width: Math.round(r.width), root: Math.round(root.width), right: Math.round(root.right - r.right), hash: location.hash, history: history.length, list: list.scrollTop,
      picked: !!document.querySelector('.ctr-split.has-log'), stage: p.querySelector('.stk-stage').textContent.slice(0, 200), selected: String(getSelection()),
      shown: !!e && e.getClientRects().length > 0, now: Number(e && e.getAttribute('aria-valuenow')), max: Number(e && e.getAttribute('aria-valuemax')), min: Number(e && e.getAttribute('aria-valuemin')),
      kept: localStorage.getItem('agent-monitor.containers.stacksW') }; })()`);
  const same = (a, b) =>
    b.open &&
    a.right === b.right &&
    a.hash === b.hash &&
    a.history === b.history &&
    a.list === b.list &&
    a.picked === b.picked &&
    a.stage === b.stage &&
    a.selected === b.selected;
  // What the panel cuts: an element past its sides, or one that holds more than it shows.
  const cut = () =>
    E(`(() => { const p = document.querySelector('${PANEL}'), pr = p.getBoundingClientRect(), out = [];
    for (const n of p.querySelectorAll('*')) {
      const r = n.getBoundingClientRect();
      if (n.matches('${EDGE}') || !r.width || !r.height || n.closest('svg')) continue;
      const name = n.tagName + '.' + n.getAttribute('class') + ' ' + n.textContent.slice(0, 30);
      if (r.right > pr.right + 0.5 || r.left < pr.left - 0.5) out.push('outside: ' + name);
      else if (!n.matches('input') && (n.matches('button') || getComputedStyle(n).overflowX !== 'visible') && n.scrollWidth > n.clientWidth + 1) out.push('cut: ' + name);
    }
    return out; })()`);
  // Where the edge is grabbed: beside the panel's border, over the list.
  const grab = () =>
    E(
      `(() => { const r = document.querySelector('${EDGE}').getBoundingClientRect(), p = document.querySelector('${PANEL}').getBoundingClientRect(); return [p.left - 3, r.top + r.height / 2]; })()`,
    );
  const drag = async (dx) => {
    const [x, y] = await grab();
    await h.move(x, y, 2);
    await h.mouse('mousePressed', x, y);
    await h.mouse('mouseMoved', x + dx / 2, y, { buttons: 1 });
    await h.mouse('mouseMoved', x + dx, y, { buttons: 1 });
    await h.mouse('mouseReleased', x + dx, y);
    h.pointer = [x + dx, y];
    await sleep(150);
  };
  Object.assign(ctx, { state, same, cut, grab, drag });
}

async function theHandle(ctx) {
  const { h, E, theme, PANEL, EDGE, open, panel, state } = ctx;
  await open();
  await E(`localStorage.removeItem('agent-monitor.containers.stacksW')`);
  await open();
  await panel();
  const first = await state();
  h.check(
    'the open panel has a handle on its left edge, at its usual width of 440 px',
    first.shown && first.width === 440 && first.now === 440 && first.min === MIN && first.kept === null,
    JSON.stringify(first),
  );
  const said = await E(
    `(() => { const e = document.querySelector('${EDGE}'); return [e.getAttribute('role'), e.getAttribute('aria-orientation'), e.getAttribute('aria-label'), e.tabIndex, e.getAttribute('aria-controls') === document.querySelector('${PANEL}').id].join(); })()`,
  );
  h.check(
    'the handle is a named vertical separator of the panel that the keyboard reaches',
    said === 'separator,vertical,Resize the repositories,0,true',
    said,
  );
  await h.shot(`containers-panel-width-link-${theme}-1440`);
  Object.assign(ctx, { first });
}

async function underThePointer(ctx) {
  const { h, E, theme, EDGE, grab } = ctx;
  const [x, y] = await grab();
  await h.move(x, y, 3);
  await sleep(200);
  const look = await E(
    `(() => { const e = document.querySelector('${EDGE}'); return { over: document.elementFromPoint(${x}, ${y}) === e, cursor: getComputedStyle(e).cursor, line: getComputedStyle(e, '::after').backgroundColor }; })()`,
  );
  h.check(
    'under the pointer the edge shows its line and cursor',
    look.over && look.cursor === 'col-resize' && look.line !== 'rgba(0, 0, 0, 0)',
    JSON.stringify(look),
  );
  await h.shot(`containers-panel-width-hover-${theme}-1440`);
  Object.assign(ctx, { x, y });
}

async function aPressOnTheEdge(ctx) {
  const { h, state, same, first, x, y } = ctx;
  await h.click(x, y);
  await sleep(150);
  const pressed = await state();
  h.check(
    'a press on the edge changes, opens, closes and keeps nothing',
    same(first, pressed) && pressed.width === 440 && pressed.kept === null,
    JSON.stringify(pressed),
  );
}

async function theFirstStep(ctx) {
  const { h, state, same, cut, drag, first } = ctx;
  await sleep(600);
  await drag(-160);
  const wide = await state();
  h.check(
    'on the first step, dragged out, the panel is 160 px wider and keeps the width',
    wide.width === 600 && wide.now === 600 && wide.kept === '600' && same(first, wide),
    JSON.stringify(wide),
  );
  h.check('nothing is cut on the first step, dragged out', (await cut()).length === 0, JSON.stringify(await cut()));
  await drag(600);
  const least = await state();
  h.check(
    'on the first step, dragged in, it stops at its smallest',
    least.width === MIN && least.kept === String(MIN) && same(first, least),
    JSON.stringify(least),
  );
  h.check('at its smallest nothing is cut on the first step', (await cut()).length === 0, JSON.stringify(await cut()));
}

async function aStacksOptions(ctx) {
  const { h, E, busyPort, stacks, PANEL, EDGE, state, cut } = ctx;
  await E(
    `(() => { const u = document.querySelector('.stk-url'); u.value = 'https://github.com/acme/storefront'; document.querySelector('.stk-form .stk-primary').click(); })()`,
  );
  await h.until(`!!document.querySelector('.stk-options') && !!document.querySelector('.stk-stack')`, 10000);
  writeFileSync(
    path.join(stacks.config.dir, 'acme-storefront', 'compose.yaml'),
    `name: storefront
services:
  frontend:
    build: .
    image: invented/web
    ports:
      - "${busyPort}:8080"
    environment:
      PAYMENT_API_KEY: \${PAYMENT_API_KEY}
      FEATURE_FLAGS: \${FEATURE_FLAGS:-checkout}
  database:
    image: invented/db:16
    ports:
      - "15432:5432"
    environment:
      DATABASE_PASSWORD: \${DATABASE_PASSWORD:?needs a password}
  worker:
    image: invented/worker
    profiles: [jobs]
`,
  );
  await h.click(...(await h.center('.stk-stack-name')));
  await h.until(`document.querySelectorAll('.stk-portrow').length === 2 && !!document.querySelector('.stk-portrow.is-busy')`, 8000);
  await sleep(300);
  const form = await state();
  h.check(
    'a stack’s options open in the panel at the kept width, with the handle',
    form.shown && form.width === MIN && form.open,
    JSON.stringify(form),
  );
  const least2 = await cut();
  h.check('at its smallest nothing is cut in a stack’s options and the added repositories', least2.length === 0, JSON.stringify(least2));
  const tall = await E(
    `(() => { const b = document.querySelector('.stk-body'); b.scrollTop = 1e4; const p = document.querySelector('${PANEL}').getBoundingClientRect(), e = document.querySelector('${EDGE}').getBoundingClientRect(); const got = { scrolled: b.scrollTop, top: Math.round(e.top - p.top), bottom: Math.round(p.bottom - e.bottom) }; b.scrollTop = 0; return got; })()`,
  );
  h.check(
    'the handle stays over the whole height of a scrolled panel',
    tall.scrolled > 0 && tall.top === 0 && tall.bottom === 0,
    JSON.stringify(tall),
  );
}

async function draggedFarOut(ctx) {
  const { h, state, same, drag } = ctx;
  const options = await state();
  await drag(-1200);
  const far = await state();
  h.check(
    'dragged far out, it stops at 760 px or leaves 380 px of the list',
    far.width === Math.min(760, far.root - 380) && far.max === far.width && same(options, far),
    JSON.stringify(far),
  );
  h.check('the list keeps room for its names beside the widest panel', far.root - far.width >= 380, JSON.stringify(far));
  Object.assign(ctx, { options, far });
}

async function theKeys(ctx) {
  const { h, E, EDGE, state, same, options, far } = ctx;
  await E(`document.querySelector('${EDGE}').focus()`);
  const by = async (k, opts) => {
    await h.key(k, opts);
    await sleep(80);
    return state();
  };
  const keys = [
    await by('Home'),
    await by('ArrowLeft'),
    await by('ArrowLeft', { shift: true }),
    await by('ArrowRight'),
    await by('End'),
    await by('Enter'),
  ];
  h.check(
    'Home, the arrows, Shift, End and Enter move and reset it',
    keys.map((s) => s.width).join() === [MIN, MIN + 16, MIN + 80, MIN + 64, far.width, 440].join() && keys[5].kept === null,
    keys.map((s) => s.width).join() + ' kept ' + keys[5].kept,
  );
  h.check(
    'the keys on the handle leave the list and the panel as they are',
    keys.every((s) => same(options, s)),
    JSON.stringify(keys.map((s) => s.history)),
  );
}

async function aDoubleClick(ctx) {
  const { h, state, same, grab, drag, options } = ctx;
  await drag(-100);
  const [dx, dy] = await grab();
  await h.dblclick(dx, dy);
  await sleep(200);
  const reset = await state();
  h.check(
    'a double click on the edge brings the usual width back',
    reset.width === 440 && reset.kept === null && same(options, reset),
    JSON.stringify(reset),
  );
}

async function atThreeWidths(ctx) {
  const { h, E, theme, EDGE, cut } = ctx;
  for (const [w, height] of [
    [1440, 900],
    [1100, 800],
  ]) {
    await h.viewport(w, height);
    await sleep(300);
    await E(`document.querySelector('${EDGE}').focus()`);
    for (const [name, k] of [
      ['narrow', 'Home'],
      ['usual', 'Enter'],
      ['wide', 'End'],
    ]) {
      await h.key(k);
      await sleep(150);
      await E(`document.activeElement.blur(); document.querySelector('.stk-body').scrollTop = 0`);
      await h.move(w / 2, 20, 2);
      await sleep(150);
      const got = await cut();
      h.check(`at ${w} px, ${name}: nothing in the panel is cut`, got.length === 0, JSON.stringify(got));
      await h.shot(`containers-panel-width-${name}-${theme}-${w}`);
      await E(`document.querySelector('${EDGE}').focus()`);
    }
  }
}

async function closedAndReloaded(ctx) {
  const { h, E, PANEL, EDGE, open, panel, state, drag } = ctx;
  await h.viewport(1440, 900);
  await sleep(300);

  await E(`document.querySelector('${EDGE}').focus()`);
  await h.key('Enter');
  await drag(-60);
  await E(`document.querySelector('.section-head[data-page="containers"] .page-back').click()`);
  await h.until(`document.querySelector('${PANEL}').hidden`, 3000);
  await sleep(300);
  await h.click(...(await h.center('.stk-trigger')));
  await sleep(400);
  const reopened = await state();
  h.check('the width stays when the panel is closed and opened', reopened.width === 500 && reopened.now === 500, JSON.stringify(reopened));
  await open();
  await panel();
  const again = await state();
  h.check('the width stays after a reload', again.width === 500 && again.now === 500 && again.kept === '500', JSON.stringify(again));
}

async function inSmallerWindows(ctx) {
  const { h, E, theme, open, panel, state } = ctx;
  await E(`localStorage.setItem('agent-monitor.containers.stacksW', '760')`);
  await h.viewport(1100, 800);
  await open();
  await panel();
  const held = await state();
  h.check(
    'at 1100 px a wider kept width is held back, leaving 380 px, and not forgotten',
    held.width === held.root - 380 && held.kept === '760',
    JSON.stringify(held),
  );
  await h.viewport(1440, 900);
  await sleep(300);
  const back = await state();
  h.check('in a larger window the kept width is back', back.width === 760, JSON.stringify(back));
  await h.viewport(800, 800);
  await sleep(300);
  const small = await state();
  h.check(
    'at 800 px it leaves 200 px, and may always have its usual 440 px',
    small.shown && small.width === Math.max(440, small.root - 200) && small.kept === '760',
    JSON.stringify(small),
  );
  await h.shot(`containers-panel-width-held-${theme}-800`);
}

async function fillingTheWindow(ctx) {
  const { h, theme, open, panel, state } = ctx;
  for (const w of [600, 390]) {
    await h.viewport(w, 844);
    await open();
    await panel();
    const phone = await state();
    h.check(
      `at ${w} px the panel fills the window and has no handle`,
      phone.open && !phone.shown && phone.width === phone.root && phone.kept === '760',
      JSON.stringify(phone),
    );
    await h.shot(`containers-panel-width-phone-${theme}-${w}`);
  }
}

// Of a long list, one row with a port and one stopped: whether the name and its line stand side by
// side, how wide they and the state word's column are, whether the uptime shows whole, and the bar.
const rowsBesideTheBar = (ids) => `(() => {
  const s = document.querySelector('.ctr-scroll');
  const of = (id) => {
    const row = s.querySelector('.ctr-row[data-id^="' + id.slice(0, 12) + '"]'), box = (q) => row.querySelector(q).getBoundingClientRect();
    const name = box('.gh-row-title'), line = box('.gh-row-meta'), up = box('.ctr-uptime');
    return { oneLine: line.left >= name.right, name: Math.floor(name.width), line: Math.floor(line.width),
      word: Math.floor(box('.ctr-word').width), uptime: up.width > 0 && up.right <= line.right + 0.5 };
  };
  return { rows: s.clientWidth, bar: s.offsetWidth - s.clientWidth, linked: of('${ids[0]}'), stopped: of('${ids[1]}') };
})()`;

// Where a long list's rows become one line it is their own width that counts, beside the scroll bar.
async function aLongListBesideItsBar(ctx) {
  const { h, E, theme, fake, open } = ctx;
  const kept = fake.containers.length;
  const [linked, stopped] = fake.containers;
  const names = [linked.name, stopped.name];
  linked.name = 'web-frontend-with-a-rather-long-name-1';
  stopped.name = 'orders-db-with-a-rather-long-name-1';
  for (let i = 10; i < 22; i++)
    fake.containers.push({ ...stopped, Id: ('8' + i).repeat(21) + 'f', name: 'batch-job-with-a-rather-long-name-' + i });
  await h.viewport(1200, 600);
  await open();
  await h.until(
    `!!document.querySelector('#section-containers .ctr-list.is-compact') && document.querySelectorAll('#section-containers .ctr-row').length === ${kept + 12}`,
    15000,
  );
  const at = async (px) => {
    await h.viewport(1200, 600);
    await sleep(300);
    await h.viewport(1200 + px - (await E(`document.querySelector('.ctr-scroll').clientWidth`)), 600);
    await sleep(300);
    return E(rowsBesideTheBar([linked.Id, stopped.Id]));
  };
  let got = await at(1106);
  h.check(
    'at 1106px of rows beside a scroll bar, one line: a long name keeps 160px, its line 190px, the state word its column',
    got.rows === 1106 &&
      got.bar > 0 &&
      [got.linked, got.stopped].every((r) => r.oneLine && r.name >= 160 && r.line >= 190 && r.word >= 84 && r.uptime),
    JSON.stringify(got),
  );
  await h.shot(`containers-panel-width-rows-bar-${theme}`);
  got = await at(1105);
  h.check(
    'one pixel narrower beside the bar, the name stands over its line',
    got.rows === 1105 && got.bar > 0 && !got.linked.oneLine && !got.stopped.oneLine,
    JSON.stringify(got),
  );
  await aListThatStopsScrolling(ctx, at, [linked.Id, stopped.Id]);
  fake.containers.length = kept;
  [linked.name, stopped.name] = names;
}

// At the width where the rows are 1106px without the bar: the list stops scrolling, the width stays.
async function aListThatStopsScrolling({ h, E }, at, ids) {
  const { bar: scrolled } = await at(1106 - (await at(1106)).bar);
  await h.viewport(await E(`innerWidth`), 1600);
  await sleep(300);
  const got = await E(rowsBesideTheBar(ids));
  const left = await E(
    `(() => { const s = document.querySelector('.ctr-scroll'); return s.parentElement.style.paddingRight + s.style.marginRight; })()`,
  );
  h.check(
    'a list that stops scrolling at the same width gives the padding for its bar back: one line at 1106px',
    scrolled > 0 && got.rows === 1106 && !got.bar && !left && got.linked.oneLine && got.stopped.oneLine,
    JSON.stringify({ scrolled, left, got }),
  );
}

// Seven more containers of one project with a long name, whose group's header wraps only beside the
// panel, in a window just high enough that only there does the list scroll.
async function aListThatScrollsBesideOnly(ctx) {
  const { h, E, fake, open } = ctx;
  const now = new Date().toISOString();
  const more = { Image: 'invented/batch:1', State: 'running', Status: 'Up 2 minutes', started: now, Ports: [] };
  for (let i = 10; i < 17; i++)
    fake.containers.push({
      ...more,
      Id: ('9' + i).repeat(21) + 'f',
      name: 'batch-' + i,
      project: 'invented-reporting-storage-and-search-tools',
    });
  await E(`localStorage.removeItem('agent-monitor.containers.stacksW')`);
  await h.viewport(1000, 900);
  await open();
  // All of them, and the image's age read, which makes its row higher.
  await h.until(
    `document.querySelectorAll('#section-containers .ctr-row').length === ${fake.containers.length} && !!document.querySelector('.ctr-links-grid .ctr-age')`,
    15000,
  );
  await sleep(300);
  await h.viewport(1000, await E(JUST_HIGH_ENOUGH));
  await sleep(300);
}

// The window as high as the list over the whole width needs, and a few pixels more.
const JUST_HIGH_ENOUGH = `(() => { const s = document.querySelector('.ctr-scroll'); return Math.ceil(s.getBoundingClientRect().top + s.firstElementChild.offsetHeight + document.querySelector('.ctr-list').offsetHeight) + 22; })()`;

// The rows' room beside the open panel, were there no scroll bar, what was chosen, and the bar.
const roomBeside = ({ E, PANEL }) =>
  E(`new Promise((done) => { let n = 4; const tick = () => (--n ? requestAnimationFrame(tick) : done(look())); const look = () => {
    const sec = document.querySelector('#section-containers'), box = sec.querySelector('.ctr-box'), p = sec.querySelector('${PANEL}'), s = sec.querySelector('.ctr-scroll');
    return { room: Math.round(box.clientWidth - (box.getBoundingClientRect().right - sec.getBoundingClientRect().left - p.offsetLeft)), beside: sec.classList.contains('has-stk-room'), bar: s.offsetWidth - s.clientWidth };
  }; requestAnimationFrame(tick); })`);

// Drags the panel's edge from rows of 420px, a pixel at a time, to 350px and back: what was chosen at each step.
async function walkTheEdge(ctx) {
  const { h, EDGE } = ctx;
  const [x, y] = await h.center(EDGE);
  await h.mouse('mouseMoved', x, y, { button: 'none' });
  await h.mouse('mousePressed', x, y);
  let at = x;
  const to = async (px) => {
    await h.mouse('mouseMoved', px, y, { buttons: 1 });
    at = px;
    return roomBeside(ctx);
  };
  let got = await to(at - 1);
  got = await to(at - (got.room - 420));
  const walk = async (end, step) => {
    const seen = [got];
    for (let i = 0; i < 80 && (step < 0 ? got.room > end : got.room < end); i++) seen.push((got = await to(at + step)));
    return seen;
  };
  const narrower = await walk(350, -1);
  const wider = await walk(420, 1);
  await h.mouse('mouseReleased', at, y);
  return { narrower, wider };
}

function theChoiceChangesOnce({ h }, { narrower, wider }) {
  const changes = (seen) => seen.filter((s, i) => i && s.beside !== seen[i - 1].beside).length;
  const all = [...narrower, ...wider];
  const told = JSON.stringify({
    changes: [changes(narrower), changes(wider)],
    rooms: [narrower[0].room, narrower.at(-1).room, wider.at(-1).room],
    turned: all.filter((s, i) => i && s.beside !== all[i - 1].beside),
    bars: [...new Set(all.map((s) => s.bar))],
  });
  h.check(
    'with a scroll bar that takes room the walk goes from beside to over and back, the list scrolling beside only',
    narrower[0].beside &&
      !narrower.at(-1).beside &&
      wider.at(-1).beside &&
      all.some((s) => s.beside && s.bar > 0) &&
      all.some((s) => !s.beside && !s.bar),
    told,
  );
  h.check('it changes once on the way narrower and once on the way back', changes(narrower) === 1 && changes(wider) === 1, told);
}

// Where the rows beside the panel would be too narrow it lies over them: the scroll bar that only the
// list beside it has must not turn the choice back and forth.
async function aClassicScrollBar(ctx) {
  const { h, fake, panel } = ctx;
  await aListThatScrollsBesideOnly(ctx);
  await panel();
  theChoiceChangesOnce(ctx, await walkTheEdge(ctx));
  await h.shot(`containers-panel-width-bar-${ctx.theme}`);
  await aFreshOpenThatScrollsBesideOnly(ctx);
  fake.containers.length -= 7;
}

// Opened anew at 380px of rows the panel stands beside them, the list then scrolls, and its bar
// leaves too little: the panel lies over the rows, and stays so.
async function aFreshOpenThatScrollsBesideOnly(ctx) {
  const { h, E, panel } = ctx;
  const { sized } = await comingAndGoing(ctx);
  await sized(380);
  const off = await E(`innerWidth`);
  await h.viewport(off, await E(JUST_HIGH_ENOUGH));
  await sleep(300);
  // Each frame's choice and whether the list has a bar, where either changes.
  await E(`(() => { const seen = (window.__choices = []); const look = () => {
    const s = document.querySelector('.ctr-scroll'), now = (document.querySelector('#section-containers').classList.contains('has-stk-room') ? 'beside' : 'over') + (s.offsetWidth > s.clientWidth ? ' bar' : '');
    if (seen.at(-1) !== now) seen.push(now); if (seen.length < 40) requestAnimationFrame(look); }; look(); })()`);
  await panel();
  await sleep(1500);
  const seen = await E(`window.__choices.join()`);
  const sides = seen.split(',').map((x) => x.split(' ')[0]);
  h.check(
    'opened anew at 380px on a list that scrolls only beside the panel, it settles over the rows and stays',
    seen.includes('beside bar') && seen.endsWith(',over') && sides.filter((x, i) => x !== sides[i - 1]).join() === 'over,beside,over',
    seen,
  );
}

// The panel shut, the page left for another and entered again, and a window in which the rows beside
// the open panel, at its usual width, are `px` wide.
async function comingAndGoing(ctx) {
  const { h, E, PANEL, open, panel } = ctx;
  const shut = async () => {
    await E(`document.querySelector('.section-head[data-page="containers"] .page-back').click()`);
    await h.until(`document.querySelector('${PANEL}').hidden`, 3000);
    await sleep(300);
  };
  const leaveAndReturn = async () => {
    await E(`location.hash = '#/agents'`);
    await h.until(`!document.querySelector('#section-containers').clientWidth`, 5000);
    await sleep(300);
    await E(`location.hash = '#/containers'`);
    await h.until(`!!document.querySelector('#section-containers').clientWidth`, 5000);
    await sleep(300);
  };
  await E(`localStorage.removeItem('agent-monitor.containers.stacksW')`);
  await h.viewport(1000, 900);
  await open();
  await panel();
  const off = 1000 - (await roomBeside(ctx)).room;
  await shut();
  const sized = async (px) => {
    await h.viewport(off + px, 900);
    await sleep(300);
  };
  return { shut, leaveAndReturn, sized };
}

async function theSameChoiceHoweverOpened(ctx, { shut, leaveAndReturn, sized }) {
  const { h, open, panel } = ctx;
  for (const px of [371, 372, 380, 396]) {
    await sized(px);
    await panel();
    const fresh = await roomBeside(ctx);
    await leaveAndReturn();
    await panel();
    const entered = await roomBeside(ctx);
    await open();
    await panel();
    const seen = [fresh, entered, await roomBeside(ctx)];
    h.check(
      `opened at ${px}px of rows the panel ${px < 372 ? 'lies over' : 'stands beside'} them, also after the page was left and after a reload`,
      seen.every((s) => s.room === px && !s.bar && s.beside === px >= 372),
      JSON.stringify(seen),
    );
    await shut();
  }
}

// Narrowed under it and widened again while open, the panel asks more of the rows: until the page is left.
async function theStepOnlyOnTheWayBack(ctx, { leaveAndReturn, sized }) {
  const { h, panel } = ctx;
  await sized(380);
  await panel();
  const seen = [await roomBeside(ctx)];
  for (const px of [360, 380, 395, 396, 360, 380]) {
    await sized(px);
    seen.push(await roomBeside(ctx));
  }
  await leaveAndReturn();
  await panel();
  seen.push(await roomBeside(ctx));
  h.check(
    'an open panel that lay over the rows goes back beside them at 396px of rows, not at 380px; entered again it does at 380px',
    seen.map((s) => s.room + (s.beside ? ' beside' : ' over')).join() ===
      '380 beside,360 over,380 over,395 over,396 beside,360 over,380 over,380 beside',
    JSON.stringify(seen),
  );
}

async function howThePanelIsOpened(ctx) {
  const ways = await comingAndGoing(ctx);
  await theSameChoiceHoweverOpened(ctx, ways);
  await theStepOnlyOnTheWayBack(ctx, ways);
}

async function noConsoleError(ctx) {
  const { h, E } = ctx;
  const errors = await E(`window.__errors`);
  h.check(
    'no console error, exception or CSP violation on the page',
    h.problems.length === 0 && errors.length === 0,
    JSON.stringify([h.problems.slice(0, 3), errors.slice(0, 3)]),
  );
}

async function check(h, E, theme, fake, busyPort) {
  const ctx = { h, E, theme, fake, sock: fake.sock, busyPort };
  await startThePanel(ctx);
  panelTools(ctx);
  await theHandle(ctx);
  await underThePointer(ctx);
  await aPressOnTheEdge(ctx);
  await theFirstStep(ctx);
  await aStacksOptions(ctx);
  await draggedFarOut(ctx);
  await theKeys(ctx);
  await aDoubleClick(ctx);
  await atThreeWidths(ctx);
  await closedAndReloaded(ctx);
  await inSmallerWindows(ctx);
  await fillingTheWindow(ctx);
  await aLongListBesideItsBar(ctx);
  await aClassicScrollBar(ctx);
  await howThePanelIsOpened(ctx);
  await noConsoleError(ctx);
}

const MIN = 300;
