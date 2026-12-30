#!/usr/bin/env node
// Headless browser check of the width of the Agents page's details drawer, on
// the program's INVENTED demo data.
//
//   node test/browser/agents-drawer-width.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It checks: the drawer's left edge has a drag handle (a separator with its
// value, limits and a name) that widens and narrows it by the mouse, the arrow
// keys, Shift, Home, End, Enter and a double click; the diagram behind keeps
// its place and nothing opens, closes or pans; the width stops at its smallest
// and leaves the diagram its room, stays after a reload, and is held back but
// not forgotten in a smaller window; the handle stays over the whole height of
// a scrolled drawer; one layout a frame in a drag; no handle on a phone; no
// console error.

import { Harness, sleep } from './lib/harness.mjs';

async function theHandle(c) {
  const { h, E, theme, EDGE, open, card, state } = c;
  await open();
  await E(`localStorage.removeItem('agent-monitor.v3.agents.drawerW')`);
  await open();
  await card();
  const first = await state();
  h.check(
    'the open drawer has a handle on its left edge, at its usual width of 400 px',
    first.shown && first.width === 400 && first.now === 400 && first.min === 300 && first.kept === null,
    JSON.stringify(first),
  );
  const said = await E(
    `(() => { const e = document.querySelector('${EDGE}'); return [e.getAttribute('role'), e.getAttribute('aria-orientation'), e.getAttribute('aria-label'), e.getAttribute('aria-controls'), e.tabIndex].join(); })()`,
  );
  h.check(
    'the handle is a named vertical separator the keyboard reaches',
    said === 'separator,vertical,Resize the details,ag-drawer,0',
    said,
  );
  await h.shot(`agents-drawer-width-default-${theme}-1440`);
  Object.assign(c, { first });
}

async function theEdgeUnderThePointer(c) {
  const { h, E, theme, EDGE, state, same, grab, first } = c;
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
  await h.shot(`agents-drawer-width-hover-${theme}-1440`);

  await h.click(x, y);
  await sleep(150);
  const pressed = await state();
  h.check(
    'a press on the edge changes, opens, closes and keeps nothing',
    same(first, pressed) && pressed.width === 400 && pressed.kept === null,
    JSON.stringify(pressed),
  );
  await sleep(600);
}

async function theDraggedWidths(c) {
  const { h, E, theme, PANEL, state, same, drag, first } = c;
  await drag(-160);
  const wide = await state();
  h.check(
    'dragged out, the drawer is 160 px wider and keeps the width',
    wide.width === 560 && wide.now === 560 && wide.kept === '560',
    JSON.stringify(wide),
  );
  h.check('the diagram behind keeps its place and nothing opens or closes', same(first, wide), JSON.stringify([first, wide]));
  await h.shot(`agents-drawer-width-wide-${theme}-1440`);
  await drag(600);
  const narrow = await state();
  h.check(
    'dragged in, it stops at 300 px; the diagram has not moved',
    narrow.width === 300 && narrow.kept === '300' && same(first, narrow),
    JSON.stringify(narrow),
  );
  await h.shot(`agents-drawer-width-narrow-${theme}-1440`);
  // (An id's box is as tall as a title that wraps beside it: the lines of its own text are counted.)
  const ids = await E(
    `[...document.querySelectorAll('${PANEL} .ag-dr-qhead b, ${PANEL} .ag-dr-task b')].map((b) => { const r = document.createRange(); r.selectNodeContents(b); return r.getClientRects().length === 1; })`,
  );
  h.check('at its narrowest every task id is whole, on one line', ids.length > 1 && ids.every(Boolean), JSON.stringify(ids));
  await drag(-1200);
  const far = await state();
  h.check(
    'dragged far out, it stops at 760 px or leaves 380 px of the diagram',
    far.width === Math.min(760, far.stage - 380) && far.max === far.width && same(first, far),
    JSON.stringify(far),
  );
  Object.assign(c, { far });
}

async function theKeys(c) {
  const { h, E, EDGE, state, same, first, far } = c;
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
    keys.map((s) => s.width).join() === [300, 316, 380, 364, far.width, 400].join() && keys[5].kept === null,
    keys.map((s) => s.width).join() + ' kept ' + keys[5].kept,
  );
  h.check(
    'the keys on the handle do not pan the diagram',
    keys.every((s) => same(first, s)),
    JSON.stringify(keys.map((s) => s.view)),
  );
}

async function aDoubleClick(c) {
  const { h, state, same, grab, drag, first } = c;
  await drag(-100);
  const [dx, dy] = await grab();
  await h.dblclick(dx, dy);
  await sleep(200);
  const reset = await state();
  h.check(
    'a double click on the edge brings the usual width back',
    reset.width === 400 && reset.kept === null && same(first, reset),
    JSON.stringify(reset),
  );
}

async function oneLayoutAFrameAndAReload(c) {
  const { h, E, PANEL, EDGE, open, card, state, grab } = c;
  const [mx, my] = await grab();
  await h.move(mx, my, 2);
  await h.mouse('mousePressed', mx, my);
  const frame = await E(`new Promise((done) => requestAnimationFrame(async () => {
    const d = document.querySelector('${PANEL}'), e = document.querySelector('${EDGE}');
    let writes = 0;
    const seen = new MutationObserver((all) => { writes += all.length; });
    seen.observe(d, { attributes: true, attributeFilter: ['style'] });
    for (let i = 1; i <= 20; i++) e.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: ${mx} - i * 5, clientY: ${my}, bubbles: true }));
    requestAnimationFrame(() => requestAnimationFrame(() => { seen.disconnect(); done({ writes, width: Math.round(d.getBoundingClientRect().width) }); }));
  }))`);
  await h.mouse('mouseReleased', mx - 100, my);
  await sleep(150);
  h.check(
    'a drag writes the width once a frame, for where the pointer is last',
    frame.writes === 1 && frame.width === 500,
    JSON.stringify(frame),
  );

  await open();
  await card();
  const again = await state();
  h.check('the width stays after a reload', again.width === 500 && again.now === 500, JSON.stringify(again));
}

async function aScrolledDrawer(c) {
  const { h, E, PANEL, EDGE } = c;
  await h.viewport(1440, 420);
  await sleep(300);
  const long = await E(
    `(() => { const s = document.querySelector('.ag-dr-scroll'); if (!s) return null; s.scrollTop = 1e4; const d = document.querySelector('${PANEL}').getBoundingClientRect(), e = document.querySelector('${EDGE}').getBoundingClientRect(); return { scrolled: s.scrollTop, top: Math.round(e.top - d.top), bottom: Math.round(d.bottom - e.bottom) }; })()`,
  );
  h.check(
    'the handle stays over the whole height of a scrolled drawer',
    !!long && long.scrolled > 0 && long.top === 0 && long.bottom === 0,
    JSON.stringify(long),
  );
}

async function smallerWindows(c) {
  const { h, E, theme, open, card, state } = c;
  await E(`localStorage.setItem('agent-monitor.v3.agents.drawerW', '760')`);
  await h.viewport(1100, 800);
  await open();
  await card();
  const held = await state();
  h.check(
    'at 1100 px a wider kept width is held back, leaving 380 px, and not forgotten',
    held.width === held.stage - 380 && held.kept === '760',
    JSON.stringify(held),
  );
  await h.shot(`agents-drawer-width-held-${theme}-1100`);
  await h.viewport(1440, 900);
  await sleep(300);
  const back = await state();
  h.check('in a larger window the kept width is back', back.width === 760, JSON.stringify(back));
  await h.viewport(800, 800);
  await sleep(300);
  const small = await state();
  h.check(
    'at 800 px it may have its usual 400 px, and no more than that or all but 200 px',
    small.shown && small.width === Math.max(400, small.stage - 200) && small.kept === '760',
    JSON.stringify(small),
  );
  await h.shot(`agents-drawer-width-held-${theme}-800`);
}

async function aPhone(c) {
  const { h, E, theme, PANEL, EDGE, open } = c;
  await h.viewport(390, 844);
  await open();
  await E(`document.querySelector('.ag-box[data-id="c:North"] .ag-open').click()`);
  await sleep(400);
  const phone = await E(
    `(() => { const d = document.querySelector('${PANEL}'), s = document.querySelector('.ag-stage').getBoundingClientRect(); return { open: !d.hidden, width: Math.round(d.getBoundingClientRect().width), stage: s.width, shown: document.querySelector('${EDGE}').getClientRects().length > 0 }; })()`,
  );
  h.check(
    'a phone has no handle and the usual width',
    phone.open && !phone.shown && phone.width === Math.round(Math.min(400, phone.stage * 0.92)),
    JSON.stringify(phone),
  );
  await h.shot(`agents-drawer-width-phone-${theme}-390`);
}

async function theConsole(c) {
  const { h, E } = c;
  const errors = await E(`window.__errors`);
  h.check(
    'no console error, exception or CSP violation on the page',
    h.problems.length === 0 && errors.length === 0,
    JSON.stringify([h.problems.slice(0, 3), errors.slice(0, 3)]),
  );
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const theme = h.opts.theme || 'dark';
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false });
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('agent-monitor.look', '"professional"'); } catch (e) {}
    window.__errors = []; addEventListener('error', (e) => window.__errors.push(String(e.message)));`,
  });
  await h.viewport(1440, 900);
  const PANEL = '.ag-drawer',
    EDGE = '.ag-dr-resize';
  const ready = `!document.documentElement.hasAttribute('data-veil') && document.querySelectorAll('.ag-box').length > 3`;
  const open = async () => {
    await h.page('Page.navigate', { url: srv.base + '#/agents' });
    await E(`location.reload()`);
    await sleep(300);
    await h.until(ready, 20000);
    await sleep(500);
  };
  const card = async () => {
    const at = await h.center('.ag-box[data-id="c:North"] .ag-open');
    await h.click(...at);
    await h.until(`!document.querySelector('${PANEL}').hidden`, 5000);
    await sleep(200);
  };
  const state = () =>
    E(`(() => { const d = document.querySelector('${PANEL}'), r = d.getBoundingClientRect(), stage = document.querySelector('.ag-stage').getBoundingClientRect(), cv = document.querySelector('.ag-cv').getBoundingClientRect(), e = document.querySelector('${EDGE}');
    return { open: !d.hidden, width: Math.round(r.width), left: r.left, stage: Math.round(stage.width), view: document.querySelector('.ag-world').style.transform, cv: [cv.left, cv.top, cv.width, cv.height].join(), hash: location.hash,
      selected: [...document.querySelectorAll('.ag-box.is-selected')].map((b) => b.dataset.id).join(), doc: !!document.querySelector('.ag-doc:not([hidden])'),
      shown: !!e && e.getClientRects().length > 0, now: Number(e && e.getAttribute('aria-valuenow')), max: Number(e && e.getAttribute('aria-valuemax')), min: Number(e && e.getAttribute('aria-valuemin')),
      kept: localStorage.getItem('agent-monitor.v3.agents.drawerW') }; })()`);
  const same = (a, b) => a.view === b.view && a.cv === b.cv && a.hash === b.hash && a.selected === b.selected && a.open && b.open && !b.doc;
  // Where the edge is grabbed: beside the drawer's border, over the diagram.
  const grab = () =>
    E(
      `(() => { const r = document.querySelector('${EDGE}').getBoundingClientRect(), d = document.querySelector('${PANEL}').getBoundingClientRect(); return [d.left - 4, r.top + r.height / 2]; })()`,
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

  const c = { h, E, theme, PANEL, EDGE, open, card, state, same, grab, drag };
  await theHandle(c);

  await theEdgeUnderThePointer(c);

  await theDraggedWidths(c);

  await theKeys(c);

  await aDoubleClick(c);

  await oneLayoutAFrameAndAReload(c);

  await aScrolledDrawer(c);

  await smallerWindows(c);
  await aPhone(c);

  await theConsole(c);
});
