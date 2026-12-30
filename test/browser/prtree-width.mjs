#!/usr/bin/env node
// Headless browser check of the width of the file tree in a PR preview's Files
// changed tab, on an invented draft.
//
//   node test/browser/prtree-width.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It checks: the tree's right edge has a drag handle (a separator with its
// value, limits and a name), clear of the list's scroll bar, that widens and
// narrows it by the mouse, the arrow keys, Shift, Home, End, Enter and a double
// click; a press on it opens, closes and jumps nowhere; the width stops at its
// smallest and leaves the diff its room, stays after a reload, and is held back
// but not forgotten in a smaller window; a hidden tree takes no room; no handle
// where the tree is a drawer; no console error.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';

function writeADraft(ctx) {
  const { h } = ctx;
  const E = (x) => h.evaluate(x);
  const theme = h.opts.theme || 'dark';
  const drafts = path.join(h.work, 'drafts');
  const draft = path.join(drafts, 'tree');
  mkdirSync(draft, { recursive: true });
  const names = Array.from({ length: 40 }, (_, i) => `web/sections/part-${String(i).padStart(2, '0')}-with-a-rather-long-file-name.js`);
  const patch = names
    .map(
      (f) =>
        `diff --git a/${f} b/${f}\nindex 1111111..2222222 100644\n--- a/${f}\n+++ b/${f}\n@@ -1,3 +1,3 @@\n const a = 1;\n-const before = 'an invented line, long enough to be cut in one half of a split view';\n+const after = 'an invented line, long enough to be cut in one half of a split view';\n export { a };\n`,
    )
    .join('');
  writeFileSync(path.join(draft, 'body.md'), '## Summary\n\nAn invented change.\n');
  writeFileSync(path.join(draft, 'diff.patch'), patch);
  writeFileSync(
    path.join(draft, 'draft.json'),
    JSON.stringify({
      format: 'pr-draft/1',
      title: 'web: an invented change to many files',
      repo: 'example/sample',
      base: 'main',
      head: 'web/many',
      commit: 'abc1234def5678abc1234def5678abc1234def56',
      state: 'ready',
      created: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    }),
  );
  Object.assign(ctx, { E, theme, drafts });
}

async function startTheTree(ctx) {
  const { h, E, drafts } = ctx;
  const bin = h.build();
  const cfg = h.writeConfig('tree-width', {
    version: 1,
    source: { kind: 'demo' },
    prDrafts: { dir: drafts },
    bots: [{ id: 'a', name: 'A' }],
  });
  const srv = await h.serve(bin, ['-config', cfg, '-no-containers']);
  await h.browser({ ready: false });
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__errors = []; addEventListener('error', (e) => window.__errors.push(String(e.message)));`,
  });
  await h.viewport(1440, 900);
  const PANEL = '.pr-tree',
    EDGE = '.pr-tree-resize';
  const ready = `!document.documentElement.hasAttribute('data-veil') && document.querySelectorAll('.pr-file').length === 40 && !!document.querySelector('.pr-tree-file')`;
  const open = async () => {
    await h.page('Page.navigate', { url: srv.base + '#/pr-previews/tree/files' });
    await E(`location.reload()`);
    await sleep(300);
    await h.until(ready, 20000);
    await sleep(500);
  };
  const state = () =>
    E(`(() => { const t = document.querySelector('${PANEL}'), l = document.querySelector('.pr-files-layout'), list = document.querySelector('.pr-files-list'), e = document.querySelector('${EDGE}'), body = document.querySelector('#section-pr-previews .section-body');
    return { width: Math.round(t.getBoundingClientRect().width), layout: Math.round(l.getBoundingClientRect().width), list: Math.round(list.getBoundingClientRect().width), hash: location.hash, scroll: body.scrollTop,
      active: document.querySelectorAll('.pr-tree-file.is-active').length, folded: document.querySelectorAll('.pr-tree li[aria-expanded="false"], .pr-file.is-collapsed').length, off: document.querySelector('.pr-files').classList.contains('is-tree-off'),
      shown: !!e && e.getClientRects().length > 0, now: Number(e && e.getAttribute('aria-valuenow')), max: Number(e && e.getAttribute('aria-valuemax')), min: Number(e && e.getAttribute('aria-valuemin')),
      kept: localStorage.getItem('agent-monitor.prTreeW'), sideways: document.documentElement.scrollWidth > innerWidth }; })()`);
  const same = (a, b) => a.hash === b.hash && a.scroll === b.scroll && a.active === b.active && a.folded === b.folded && a.off === b.off;
  const grab = () => h.center(EDGE);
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
  Object.assign(ctx, { PANEL, EDGE, open, state, same, grab, drag });
}

async function theHandle(ctx) {
  const { h, E, theme, EDGE, open, state } = ctx;
  await open();
  await E(`localStorage.removeItem('agent-monitor.prTreeW'); localStorage.removeItem('agent-monitor.prTreeOpen')`);
  await open();
  const first = await state();
  h.check(
    'the file tree has a handle on its right edge, at its usual width of 290 px',
    first.shown && first.width === 290 && first.now === 290 && first.min === 200 && first.kept === null,
    JSON.stringify(first),
  );
  const said = await E(
    `(() => { const e = document.querySelector('${EDGE}'); return [e.getAttribute('role'), e.getAttribute('aria-orientation'), e.getAttribute('aria-label'), e.getAttribute('aria-controls'), e.tabIndex].join(); })()`,
  );
  h.check(
    'the handle is a named vertical separator the keyboard reaches',
    said === 'separator,vertical,Resize the file tree,pr-tree,0',
    said,
  );
  await h.shot(`prtree-width-default-${theme}-1440`);
  Object.assign(ctx, { first });
}

async function underThePointer(ctx) {
  const { h, E, theme, EDGE, grab } = ctx;
  const [x, y] = await grab();
  await h.move(x, y, 3);
  await sleep(200);
  const look = await E(
    `(() => { const e = document.querySelector('${EDGE}'), r = e.getBoundingClientRect(), b = document.querySelector('.pr-tree-body'), br = b.getBoundingClientRect(); return { over: document.elementFromPoint(${x}, ${y}) === e, cursor: getComputedStyle(e).cursor, line: getComputedStyle(e, '::after').backgroundColor, clear: r.left >= br.right - 0.5, scrolls: b.scrollHeight > b.clientHeight, wider: b.scrollWidth - b.clientWidth }; })()`,
  );
  h.check(
    'under the pointer the edge shows its line and cursor, beside the scrolling list, not over it',
    look.over && look.cursor === 'col-resize' && look.line !== 'rgba(0, 0, 0, 0)' && look.clear && look.scrolls,
    JSON.stringify(look),
  );
  await h.shot(`prtree-width-hover-${theme}-1440`);
  Object.assign(ctx, { x, y });
}

async function aPressOnTheEdge(ctx) {
  const { h, state, same, first, x, y } = ctx;
  await h.click(x, y);
  await sleep(150);
  const pressed = await state();
  h.check(
    'a press on the edge changes, opens, closes and jumps nothing',
    same(first, pressed) && pressed.width === 290 && pressed.kept === null,
    JSON.stringify(pressed),
  );
  await sleep(600);
}

async function draggedOut(ctx) {
  const { h, theme, state, same, drag, first } = ctx;
  await drag(120);
  const wide = await state();
  h.check(
    'dragged out, the tree is 120 px wider, the diff takes the rest and nothing opens or jumps',
    wide.width === 410 && wide.list === first.list - 120 && wide.now === 410 && wide.kept === '410' && same(first, wide) && !wide.sideways,
    JSON.stringify(wide),
  );
  await h.shot(`prtree-width-wide-${theme}-1440`);
}

async function draggedIn(ctx) {
  const { h, theme, state, same, drag, first } = ctx;
  await drag(-600);
  const narrow = await state();
  h.check(
    'dragged in, it stops at 200 px',
    narrow.width === 200 && narrow.kept === '200' && same(first, narrow) && !narrow.sideways,
    JSON.stringify(narrow),
  );
  await h.shot(`prtree-width-narrow-${theme}-1440`);
}

async function draggedFarOut(ctx) {
  const { h, state, drag } = ctx;
  await drag(1200);
  const far = await state();
  h.check(
    'dragged far out, it stops at 560 px or leaves the diff 600 px',
    far.width === Math.min(560, far.layout - 616) && far.max === far.width && far.list >= 600 && !far.sideways,
    JSON.stringify(far),
  );
  Object.assign(ctx, { far });
}

// (The tree reaches below the window at the top of the page: a plain focus() would scroll to it.)
async function theKeys(ctx) {
  const { h, E, EDGE, state, same, first, far } = ctx;
  await E(`document.querySelector('${EDGE}').focus({ preventScroll: true })`);
  const by = async (k, opts) => {
    await h.key(k, opts);
    await sleep(80);
    return state();
  };
  const keys = [
    await by('Home'),
    await by('ArrowRight'),
    await by('ArrowRight', { shift: true }),
    await by('ArrowLeft'),
    await by('End'),
    await by('Enter'),
  ];
  h.check(
    'Home, the arrows, Shift, End and Enter move and reset it',
    keys.map((s) => s.width).join() === [200, 216, 280, 264, far.width, 290].join() && keys[5].kept === null,
    keys.map((s) => s.width).join() + ' kept ' + keys[5].kept,
  );
  h.check(
    'the keys on the handle do nothing else',
    keys.every((s) => same(first, s)),
    JSON.stringify(keys.map((s) => s.hash)),
  );
}

async function aDoubleClick(ctx) {
  const { h, state, same, grab, drag, first } = ctx;
  await drag(60);
  await h.dblclick(...(await grab()));
  await sleep(200);
  const reset = await state();
  h.check(
    'a double click on the edge brings the usual width back',
    reset.width === 290 && reset.kept === null && same(first, reset),
    JSON.stringify(reset),
  );
}

// Many moves of the pointer between two frames are one layout.
async function manyMovesAndAReload(ctx) {
  const { h, E, PANEL, EDGE, open, state, grab } = ctx;
  const [mx, my] = await grab();
  await h.move(mx, my, 2);
  await h.mouse('mousePressed', mx, my);
  const frame = await E(`new Promise((done) => requestAnimationFrame(async () => {
    const l = document.querySelector('.pr-files-layout'), e = document.querySelector('${EDGE}');
    let writes = 0;
    const seen = new MutationObserver((all) => { writes += all.length; });
    seen.observe(l, { attributes: true, attributeFilter: ['style'] });
    for (let i = 1; i <= 20; i++) e.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: ${mx} + i * 5, clientY: ${my}, bubbles: true }));
    requestAnimationFrame(() => requestAnimationFrame(() => { seen.disconnect(); done({ writes, width: Math.round(document.querySelector('${PANEL}').getBoundingClientRect().width) }); }));
  }))`);
  await h.mouse('mouseReleased', mx + 100, my);
  await sleep(150);
  h.check(
    'a drag writes the width once a frame, for where the pointer is last',
    frame.writes === 1 && frame.width === 390,
    JSON.stringify(frame),
  );

  await open();
  const again = await state();
  h.check('the width stays after a reload', again.width === 390 && again.now === 390, JSON.stringify(again));
}

// The tree stays by the reader down the page.
async function downThePage(ctx) {
  const { h, E, EDGE, grab } = ctx;
  await E(`document.querySelector('#section-pr-previews .section-body').scrollTop = 2000`);
  await sleep(300);
  const [sx, sy] = await grab();
  const stuck = await E(`document.elementFromPoint(${sx}, ${sy}) === document.querySelector('${EDGE}')`);
  h.check('the handle goes with the tree down the page', stuck, JSON.stringify([sx, sy]));
}

async function theTreeHidden(ctx) {
  const { h, E, state } = ctx;
  const button = `document.querySelector('.pr-files-bar [aria-controls="pr-tree"]')`;
  await E(`${button}.click()`);
  await sleep(200);
  const gone = await state();
  h.check('a hidden tree takes no room and has no handle', gone.off && !gone.shown && gone.list === gone.layout, JSON.stringify(gone));
  await E(`${button}.click()`);
  await sleep(200);
  const shown = await state();
  h.check('shown again it has the kept width', shown.width === 390 && shown.shown, JSON.stringify(shown));
  Object.assign(ctx, { button });
}

async function inSmallerWindows(ctx) {
  const { h, E, theme, open, state } = ctx;
  await E(`localStorage.setItem('agent-monitor.prTreeW', '560')`);
  await h.viewport(1100, 800);
  await open();
  const held = await state();
  h.check(
    'at 1100 px a wider kept width is held back, the diff keeping 600 px, and not forgotten',
    held.width === Math.max(290, held.layout - 616) && held.width < 560 && held.kept === '560' && !held.sideways,
    JSON.stringify(held),
  );
  await h.shot(`prtree-width-held-${theme}-1100`);
  await E(`[...document.querySelectorAll('.pr-files-bar button')].find((b) => b.textContent.trim() === 'Split')?.click()`);
  await sleep(300);
  await h.shot(`prtree-width-split-${theme}-1100`);
  await E(`[...document.querySelectorAll('.pr-files-bar button')].find((b) => b.textContent.trim() === 'Unified')?.click()`);
  await h.viewport(1440, 900);
  await sleep(300);
  const back = await state();
  h.check('in a larger window the kept width is back', back.width === Math.min(560, back.layout - 616), JSON.stringify(back));
  await h.viewport(820, 800);
  await sleep(300);
  const small = await state();
  h.check(
    'just above the drawer widths the tree has its usual 290 px at most',
    small.shown && small.width === 290 && small.max === 290 && !small.sideways,
    JSON.stringify(small),
  );
  await h.shot(`prtree-width-held-${theme}-820`);
}

async function asADrawer(ctx) {
  const { h, E, theme, PANEL, EDGE, open, button } = ctx;
  for (const [vw, vh] of [
    [800, 800],
    [390, 844],
  ]) {
    await h.viewport(vw, vh);
    await open();
    await E(`${button}.click()`);
    await sleep(400);
    const drawer = await E(
      `(() => { const t = document.querySelector('${PANEL}'); return { open: !!document.querySelector('.is-drawer-open'), width: Math.round(t.getBoundingClientRect().width), shown: document.querySelector('${EDGE}').getClientRects().length > 0 }; })()`,
    );
    h.check(
      `at ${vw} px the tree is a drawer at its own width, with no handle`,
      drawer.open && !drawer.shown && drawer.width === Math.round(Math.min(vw * 0.86, 340)),
      JSON.stringify(drawer),
    );
    await h.shot(`prtree-width-drawer-${theme}-${vw}`);
  }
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

Harness.main(async (h) => {
  const ctx = { h };
  writeADraft(ctx);
  await startTheTree(ctx);
  await theHandle(ctx);
  await underThePointer(ctx);
  await aPressOnTheEdge(ctx);
  await draggedOut(ctx);
  await draggedIn(ctx);
  await draggedFarOut(ctx);
  await theKeys(ctx);
  await aDoubleClick(ctx);
  await manyMovesAndAReload(ctx);
  await downThePage(ctx);
  await theTreeHidden(ctx);
  await inSmallerWindows(ctx);
  await asADrawer(ctx);
  await noConsoleError(ctx);
});
