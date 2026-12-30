#!/usr/bin/env node
// Headless browser check of the widths of the Memory page's two side panels
// (Filters on the left, Reader on the right), on the program's INVENTED demo notes.
//
//   node test/browser/memory-resize.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// The reader over the table or the map is checked in memory-reader-width.mjs.
//
// It checks: each panel has a drag handle (a separator with its value, limits
// and a name); dragging it with the mouse changes the panel's width and the
// map takes or gives the room; the width stops at a smallest and a largest
// value and always leaves the map room; the arrow keys, Shift, Home, End and
// Enter move and reset it; a double click resets it; the width stays after a
// reload; a collapsed panel has no handle; a window narrower than 900 px (800
// and 700 checked) docks by no saved width and shows no handle, and from 900 px
// the map keeps 380 px with the largest saved widths; no console error.

import { Harness, sleep } from './lib/harness.mjs';

async function openThePanels(ctx) {
  const { h } = ctx;
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const themeName = h.opts.theme || 'dark';
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false });
  await h.viewport(1512, 982);
  const settled = `!document.documentElement.hasAttribute('data-veil')`;
  const sel = (q) => JSON.stringify(q);
  const width = (q) => E(`Math.round(document.querySelector(${sel(q)}).getBoundingClientRect().width)`);
  const pref = (k) => E(`localStorage.getItem('agent-monitor.v3.memory.${k}')`);
  const clearPrefs = () =>
    E(`['leftW', 'rightW', 'left', 'right'].forEach((k) => localStorage.removeItem('agent-monitor.v3.memory.' + k))`);
  const open = async () => {
    await h.page('Page.navigate', { url: srv.base + '#/memory' });
    await E(`location.reload()`);
    return h.until(
      `${settled} && document.body.dataset.section === 'memory' && !!document.querySelector('.mem-c3') && document.querySelector('.mem-c3')._mem3.probe().notes > 0`,
      20000,
    );
  };
  const L = '.mem-left',
    R = '.mem-side',
    HL = '.mem-resize-l',
    HR = '.mem-resize-r',
    MAP = '.mem-center';
  const drag = async (handle, dx) => {
    const [x, y] = await h.center(handle);
    await h.move(x, y, 2);
    await h.mouse('mousePressed', x, y);
    await h.mouse('mouseMoved', x + dx / 2, y, { buttons: 1 });
    await h.mouse('mouseMoved', x + dx, y, { buttons: 1 });
    await h.mouse('mouseReleased', x + dx, y);
    h.pointer = [x + dx, y];
    await sleep(120);
  };
  const near = (a, b, d = 2) => Math.abs(a - b) <= d;
  Object.assign(ctx, { E, themeName, srv, settled, sel, width, pref, clearPrefs, open, L, R, HL, HR, MAP, drag, near });
}

async function aFirstVisit(ctx) {
  const { h, E, srv, settled, clearPrefs } = ctx;
  await h.page('Page.navigate', { url: srv.base + '#/memory' });
  await h.until(`${settled} && document.body.dataset.section === 'memory'`, 20000);
  await clearPrefs();
  // a first visit: the page is built with nothing laid out for the handles, also with kept widths,
  // and the panels are drawn from the first frame at the widths they keep
  const firstVisit = async (vw, kept) => {
    await h.viewport(vw, 800);
    await h.page('Page.navigate', { url: srv.base + '#/agents' });
    await clearPrefs();
    await E(`Object.entries(${JSON.stringify(kept)}).forEach(([k, v]) => localStorage.setItem('agent-monitor.v3.memory.' + k, v))`);
    await E(`location.reload()`);
    await sleep(400);
    await h.until(`${settled} && document.body.dataset.section === 'agents'`, 20000);
    // Reads of resize.js until the first report of a size, which comes after the browser's own layout.
    await E(`(() => { window.__reads = 0; window.__asked = 0; window.__laid = false; window.__w = [];
      const rect = Element.prototype.getBoundingClientRect, Observer = window.ResizeObserver;
      window.__real = () => { Element.prototype.getBoundingClientRect = rect; window.ResizeObserver = Observer; delete document.fonts.ready; };
      window.ResizeObserver = class extends Observer { constructor(told) { super((...a) => { window.__laid = true; told(...a); }); } };
      Element.prototype.getBoundingClientRect = function () { if (!window.__laid && /resize\\.js/.test(new Error().stack)) window.__reads++; return rect.call(this); };
      const ready = document.fonts.ready;
      Object.defineProperty(document.fonts, 'ready', { configurable: true, get: () => { if (/createMap3D/.test(new Error().stack)) window.__asked++; return ready; } });
      // what each frame showed, looked at once it is drawn
      const look = () => requestAnimationFrame(() => setTimeout(() => {
        const l = document.querySelector('.mem-left'), r = document.querySelector('.mem-side');
        if (window.__laid && l && r) window.__w.push(l.offsetWidth + ' ' + r.offsetWidth);
        if (window.__w.length < 40) look();
      }, 0));
      look(); })()`);
    await E(`location.hash = '#/memory'`);
    await h.until(`window.__w.length >= 40 && document.querySelector('.mem-c3')._mem3.probe().notes > 0`, 20000);
    return E(
      `(window.__real(), { reads: window.__reads, asked: window.__asked, frames: [...new Set(window.__w)], end: document.querySelector('.mem-left').offsetWidth + ' ' + document.querySelector('.mem-side').offsetWidth })`,
    );
  };
  const early = await firstVisit(1512, {});
  h.check('making the handles on a first visit lays nothing out', early.reads === 0, String(early.reads));
  h.check(
    'making the map on a first visit does not ask for the fonts promise, which lays the page out',
    early.asked === 0,
    String(early.asked),
  );
  const kept = await firstVisit(1300, { leftW: '420', rightW: '640' });
  h.check('a first visit with kept widths lays nothing out either', kept.reads === 0, String(kept.reads));
  h.check(
    'kept widths held back by the window stand from the first frame drawn: the panels never jump',
    kept.frames.length === 1 && kept.frames[0] === kept.end && kept.end !== '420 640',
    JSON.stringify(kept),
  );
  await clearPrefs();
}

async function whatAHandleSays(ctx) {
  const { h, E, sel, open } = ctx;
  await h.viewport(1100, 800);
  await open();
  await sleep(300);
  const limits = () =>
    E(`(() => { const main = document.querySelector('.mem-main'), r = document.querySelector('.mem-resize-r');
    return { said: Number(r.getAttribute('aria-valuemax')), now: Number(r.getAttribute('aria-valuenow')), drawn: Math.round(document.querySelector('.mem-side').getBoundingClientRect().width),
      is: Math.min(960, Math.floor(innerWidth * 0.7), Math.floor(main.getBoundingClientRect().width - document.querySelector('.mem-left').getBoundingClientRect().width - 380)) }; })()`);
  const follows = async (toggle) => {
    await E(`document.querySelector(${sel(toggle)}).click()`);
    await sleep(300);
    return limits();
  };
  const open0 = await limits();
  const closed1 = await follows('.mem-collapse');
  const open1 = await follows('.mem-left > .mem-strip');
  h.check(
    "closing and opening the filters renews the limit and the value the reader's handle says",
    [open0, closed1, open1].every((s) => s.said === s.is && s.now === s.drawn) && closed1.said > open0.said && open1.said === open0.said,
    JSON.stringify([open0, closed1, open1]),
  );
  await h.viewport(1512, 982);
}

async function theHandles(ctx) {
  const { h, E, themeName, width, open, L, R, MAP, near } = ctx;
  h.check('the Memory page opens', await open());
  await sleep(400);

  const aria = await E(
    `['.mem-resize-l', '.mem-resize-r'].map((q) => { const n = document.querySelector(q); return [n.getAttribute('role'), n.getAttribute('aria-orientation'), n.tabIndex, n.getAttribute('aria-label'), Number(n.getAttribute('aria-valuenow')), Number(n.getAttribute('aria-valuemin')), Number(n.getAttribute('aria-valuemax'))]; })`,
  );
  const w0 = { l: await width(L), r: await width(R), m: await width(MAP) };
  h.check(
    'each panel has a drag handle: a keyboard-reachable separator with its name, value and limits',
    aria.every(
      (a) => a[0] === 'separator' && a[1] === 'vertical' && a[2] === 0 && /^Resize the /.test(a[3]) && a[5] < a[4] && a[4] <= a[6],
    ) &&
      near(aria[0][4], w0.l) &&
      near(aria[1][4], w0.r),
    JSON.stringify(aria),
  );
  await h.shot(`memory-resize-default-${themeName}-1512x982`);
  Object.assign(ctx, { w0 });
}

async function aPressWithoutMoving(ctx) {
  const { h, width, pref, L, R, HL, HR, drag, near, w0 } = ctx;
  await drag(HL, 0);
  await drag(HR, 0);
  h.check(
    'a press and release on a handle without moving changes and stores nothing',
    (await pref('leftW')) === null && (await pref('rightW')) === null && near(await width(L), w0.l) && near(await width(R), w0.r),
    JSON.stringify([await pref('leftW'), await pref('rightW')]),
  );
}

async function draggingTheFilters(ctx) {
  const { h, themeName, width, pref, L, HL, MAP, drag, near, w0 } = ctx;
  await drag(HL, 70);
  const a1 = { l: await width(L), m: await width(MAP) };
  h.check(
    'dragging the filters handle right widens the panel by the distance and the map gives it up',
    near(a1.l, w0.l + 70) && near(a1.m, w0.m - 70),
    JSON.stringify([w0, a1]),
  );
  h.check('the dragged width is kept in the browser', Number(await pref('leftW')) === a1.l, String(await pref('leftW')));
  await drag(HL, -240);
  h.check('the filters stop at the smallest width (180 px)', (await width(L)) === 180, String(await width(L)));
  await drag(HL, 900);
  const big = await width(L);
  h.check('the filters stop at the largest width (420 px)', big === 420, String(big));
  await h.shot(`memory-resize-wide-filters-${themeName}-1512x982`);
  Object.assign(ctx, { big });
}

async function draggingTheReader(ctx) {
  const { h, width, pref, R, HL, HR, MAP, drag, near, big } = ctx;
  await drag(HL, 180 - big);
  const r0 = await width(R),
    m0 = await width(MAP);
  await drag(HR, -90);
  const b1 = { r: await width(R), m: await width(MAP) };
  h.check(
    'dragging the reader handle left widens the reader by the distance and the map gives it up',
    near(b1.r, r0 + 90) && near(b1.m, m0 - 90),
    JSON.stringify([r0, b1]),
  );
  h.check('the reader width is kept in the browser', Number(await pref('rightW')) === b1.r, String(await pref('rightW')));
  await drag(HR, 450);
  h.check('the reader stops at the smallest width (260 px)', (await width(R)) === 260, String(await width(R)));
  await drag(HR, -1000);
  const rmax = await width(R),
    mmax = await width(MAP);
  h.check(
    'the reader stops at its largest width and the map keeps at least 380 px',
    rmax <= 960 && mmax >= 380 && rmax >= 860,
    JSON.stringify([rmax, mmax]),
  );
  Object.assign(ctx, { rmax });
}

async function bothPanelsAtTheirLimits(ctx) {
  const { h, themeName, width, R, HL, HR, drag, rmax } = ctx;
  await drag(HR, rmax - 400);
  await drag(HL, 140);
  await h.shot(`memory-resize-both-${themeName}-1512x982`);
  await drag(HL, -900);
  await drag(HR, -1000);
  await h.shot(`memory-resize-wide-reader-${themeName}-1512x982`);
  await drag(HR, (await width(R)) - 400);
  await drag(HL, 140);
}

async function paintedInThePointersFrame(ctx) {
  const { h, E, width, R, HR, near } = ctx;
  const [x, y] = await h.center(HR);
  const start = await width(R);
  await h.move(x, y, 2);
  await h.mouse('mousePressed', x, y);
  // Asked for after the handle's own listener, so this runs after what that one left for
  // the frame, and before the frame is painted.
  await E(`(() => { window.__painted = null;
    document.querySelector('.mem-resize-r').addEventListener('pointermove', () => requestAnimationFrame(() => { window.__painted = Math.round(document.querySelector('.mem-side').getBoundingClientRect().width); }), { once: true }); })()`);
  await h.mouse('mouseMoved', x - 24, y, { buttons: 1 });
  await h.until('window.__painted !== null', 3000);
  const painted = await E('window.__painted');
  h.check('the new width is in the frame of the pointer event, not the one after', near(painted, start + 24), `${painted}, from ${start}`);
  await h.mouse('mouseReleased', x - 24, y);
  h.pointer = [x - 24, y];
  await sleep(120);
}

async function aReleaseToldLate(ctx) {
  const { h, E, width, pref, L, R, HL, HR } = ctx;
  for (const [handle, panel, dx] of /** @type {[string, string, number][]} */ ([
    [HL, L, 40],
    [HR, R, -40],
  ])) {
    const [x, y] = await h.center(handle);
    await h.move(x, y, 2);
    await h.mouse('mousePressed', x, y);
    await h.mouse('mouseMoved', x + dx, y, { buttons: 1 });
    await h.lateRelease(x + dx, y);
    const at = await width(panel);
    await h.mouse('mouseMoved', x + 3 * dx, y);
    await sleep(120);
    const then = {
      at,
      now: await width(panel),
      dragging: await E(`!!document.querySelector('.is-dragging, .is-resizing')`),
      kept: Number(await pref(handle === HL ? 'leftW' : 'rightW')),
    };
    h.check(
      `a release told without a pointerup ends the drag of ${handle}, and its width is kept`,
      then.now === at && then.kept === at && !then.dragging,
      JSON.stringify(then),
    );
  }
}

async function aContextMenuTakesTheRelease(ctx) {
  const { h, E, sel, width, L, R, HL, HR } = ctx;
  for (const [handle, panel, dx] of /** @type {[string, string, number][]} */ ([
    [HL, L, 30],
    [HR, R, -30],
  ])) {
    const [x, y] = await h.center(handle);
    await h.move(x, y, 2);
    await h.mouse('mousePressed', x, y, { modifiers: 2 });
    await E(`document.querySelector(${sel(handle)}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), 1`);
    const at = await width(panel);
    await h.mouse('mouseMoved', x + dx, y, { buttons: 1 });
    await h.mouse('mouseMoved', x + 2 * dx, y, { button: 'none' });
    await sleep(120);
    const then = { at, now: await width(panel), dragging: await E(`!!document.querySelector('.is-dragging, .is-resizing')`) };
    h.check(`a context menu ends the drag of ${handle}`, then.now === at && !then.dragging, JSON.stringify(then));
    await h.mouse('mouseReleased', x + 2 * dx, y);
    h.pointer = [x + 2 * dx, y];
  }
}

async function theKeysOnTheFilters(ctx) {
  const { h, E, width, pref, clearPrefs, open, L, near } = ctx;
  await clearPrefs();
  await open();
  await sleep(300);
  const k0 = await width(L);
  await E(`document.querySelector('.mem-resize-l').focus()`);
  await h.key('ArrowRight');
  h.check('Arrow Right on the filters handle widens the panel by 16 px', near(await width(L), k0 + 16, 1), `${k0} -> ${await width(L)}`);
  await h.key('ArrowRight', { shift: true });
  h.check('Shift + Arrow Right moves it 64 px', near(await width(L), k0 + 80, 1), String(await width(L)));
  await h.key('ArrowLeft');
  h.check('Arrow Left narrows it by 16 px', near(await width(L), k0 + 64, 1), String(await width(L)));
  await h.key('Home');
  h.check('Home goes to the smallest width', (await width(L)) === 180);
  await h.key('End');
  h.check('End goes to the largest width', (await width(L)) === 420);
  // The line fades in over .12 s (transition on background-color), so wait for the settled colour
  // (the accent itself, fully opaque) instead of reading it mid-fade or just before it starts.
  const handleLine = `(() => {
    const h = document.querySelector('.mem-resize-l');
    const probe = document.createElement('span');
    probe.style.backgroundColor = 'var(--v3-accent)';
    document.body.appendChild(probe);
    const accent = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const now = getComputedStyle(h, '::after').backgroundColor;
    return { focused: document.activeElement === h, accent, now };
  })()`;
  const lineSettled = await h.until(
    `(() => { const s = ${handleLine}; return s.focused && s.accent !== 'rgba(0, 0, 0, 0)' && s.now === s.accent; })()`,
    3000,
    50,
  );
  h.check('the focused handle shows itself (a line in the accent colour)', lineSettled, JSON.stringify(await E(handleLine)));
  await h.key('Enter');
  h.check(
    'Enter brings back the usual width and forgets the saved one',
    (await width(L)) === k0 && (await pref('leftW')) === null,
    `${await width(L)} vs ${k0}; ${await pref('leftW')}`,
  );
}

async function theKeysOnTheReader(ctx) {
  const { h, E, width, pref, R, HR, drag, near } = ctx;
  await E(`document.querySelector('.mem-resize-r').focus()`);
  const kr = await width(R);
  await h.key('ArrowLeft');
  h.check('Arrow Left on the reader handle widens the reader by 16 px', near(await width(R), kr + 16, 1), `${kr} -> ${await width(R)}`);
  await h.key('ArrowRight', { shift: true });
  h.check('Shift + Arrow Right narrows the reader by 64 px', near(await width(R), kr - 48, 1), String(await width(R)));
  await drag(HR, -50);
  const wide = await width(R);
  const [dx, dy] = await h.center(HR);
  await h.dblclick(dx, dy);
  await sleep(150);
  h.check(
    'a double click on a handle resets the width',
    wide > kr && (await width(R)) === kr && (await pref('rightW')) === null,
    `${wide} -> ${await width(R)}`,
  );
  Object.assign(ctx, { kr });
}

async function afterAReload(ctx) {
  const { h, width, open, L, R, HL, HR, drag, near, kr } = ctx;
  await drag(HL, 55);
  await drag(HR, -75);
  const keep = { l: await width(L), r: await width(R) };
  await open();
  await sleep(400);
  const after = { l: await width(L), r: await width(R) };
  h.check(
    'after a reload both panels keep the widths that were set',
    near(after.l, keep.l) && near(after.r, keep.r) && keep.l > 200 && keep.r > kr + 50,
    JSON.stringify([keep, after]),
  );
  Object.assign(ctx, { keep });
}

async function aCollapsedPanel(ctx) {
  const { h, E, width, L, R, near, keep } = ctx;
  await E(`document.querySelector('.mem-collapse').click()`);
  await sleep(200);
  h.check(
    'a collapsed panel shows no handle and the other keeps its own',
    (await E(
      `document.querySelector('.mem-resize-l').offsetParent === null && document.querySelector('.mem-resize-r').offsetParent !== null`,
    )) && near(await width(R), keep.r),
  );
  await E(`document.querySelector('.mem-left > .mem-strip').click()`);
  await sleep(200);
  h.check('opened again, the panel has its saved width', near(await width(L), keep.l));
}

async function aNarrowWindow(ctx) {
  const { h, E } = ctx;
  await h.viewport(1280, 800);
  await sleep(300);
  const n1 = await E(
    `(() => { const m = document.querySelector('.mem-center').getBoundingClientRect(); return { map: m.width, scrollX: document.documentElement.scrollWidth > innerWidth }; })()`,
  );
  h.check(
    'at 1280 px the saved widths still leave the map at least 380 px and no sideways scrolling',
    n1.map >= 380 && !n1.scrollX,
    JSON.stringify(n1),
  );
}

// The largest saved widths in a small window: the map still keeps 380 px, on load and when the window shrinks.
async function theLargestSavedWidths(ctx) {
  const { h, E, width, open, L, R, MAP } = ctx;
  await E(`localStorage.setItem('agent-monitor.v3.memory.leftW', '420'); localStorage.setItem('agent-monitor.v3.memory.rightW', '640')`);
  await h.viewport(1512, 982);
  await open();
  await sleep(300);
  const big0 = { l: await width(L), r: await width(R), m: await width(MAP) };
  h.check('the largest saved widths at 1512 px are kept as they are', big0.l === 420 && big0.r === 640, JSON.stringify(big0));
  for (const [vw, vh] of [
    [1300, 800],
    [1280, 800],
    [1100, 800],
    [900, 800],
  ]) {
    await h.viewport(vw, vh);
    await sleep(300);
    // below 1000 px both panels fold by themselves: opened by hand they are held back like at any width
    if (vw < 1000) {
      await h.key('[');
      await h.key(']');
      await sleep(300);
    }
    const s = {
      l: await width(L),
      r: await width(R),
      m: await width(MAP),
      scrollX: await E(`document.documentElement.scrollWidth > innerWidth`),
    };
    h.check(
      `shrinking the window to ${vw} px leaves the map at least 380 px (saved widths held back)`,
      s.m >= 380 && s.l >= 180 && s.r >= 260 && !s.scrollX,
      JSON.stringify(s),
    );
  }
}

async function growingTheWindowAgain(ctx) {
  const { h, themeName, width, open, L, R, MAP } = ctx;
  await h.shot(`memory-resize-saved-big-${themeName}-1100x800`);
  await h.viewport(1512, 982);
  await sleep(300);
  const big1 = { l: await width(L), r: await width(R) };
  h.check('growing the window again gives the saved widths back', big1.l === 420 && big1.r === 640, JSON.stringify(big1));
  await h.viewport(1300, 800);
  await open();
  await sleep(300);
  const load1 = { m: await width(MAP) };
  h.check('opened at 1300 px with the largest saved widths, the map keeps at least 380 px', load1.m >= 380, JSON.stringify(load1));
}

// Below 900 px the two smallest panels and the map's 380 px no longer fit: the saved widths have no effect and no handle shows.
async function underTheDockingWidth(ctx) {
  const { h, E, themeName, width, clearPrefs, open, L, R } = ctx;
  for (const [vw, vh] of [
    [800, 800],
    [700, 900],
  ]) {
    await E(`localStorage.setItem('agent-monitor.v3.memory.leftW', '420'); localStorage.setItem('agent-monitor.v3.memory.rightW', '640')`);
    await h.viewport(vw, vh);
    await open();
    await sleep(300);
    const saved = {
      l: await width(L),
      r: await width(R),
      hl: await E(`document.querySelector('.mem-resize-l').offsetParent === null`),
      hr: await E(`document.querySelector('.mem-resize-r').offsetParent === null`),
    };
    await clearPrefs();
    await open();
    await sleep(300);
    const plain = { l: await width(L), r: await width(R) };
    h.check(
      `at ${vw} px wide the saved widths have no effect and no handle is shown`,
      saved.l === plain.l && saved.r === plain.r && saved.hl && saved.hr,
      JSON.stringify([saved, plain]),
    );
    if (vw === 700) await h.shot(`memory-resize-narrow-${themeName}-700x900`);
  }
}

// Just at the edge: 900 px with the largest saved widths still gives the map 380 px and shows the handles.
async function atExactly900px(ctx) {
  const { h, E, width, open, L, R, MAP } = ctx;
  await E(`localStorage.setItem('agent-monitor.v3.memory.leftW', '420'); localStorage.setItem('agent-monitor.v3.memory.rightW', '640')`);
  await h.viewport(900, 800);
  await open();
  await sleep(300);
  await h.key('[');
  await h.key(']');
  await sleep(300);
  const edge = {
    l: await width(L),
    r: await width(R),
    m: await width(MAP),
    handles: await E(
      `document.querySelector('.mem-resize-l').offsetParent !== null && document.querySelector('.mem-resize-r').offsetParent !== null`,
    ),
    scrollX: await E(`document.documentElement.scrollWidth > innerWidth`),
  };
  h.check(
    'at 900 px wide, opened with the largest saved widths, the handles show and the map keeps 380 px',
    edge.handles && edge.m >= 380 && !edge.scrollX,
    JSON.stringify(edge),
  );
}

// The stored width is the drawn width (a window about 1200 px wide: the share limits 30% / 45% apply).
async function theStoredWidthIsTheDrawn(ctx) {
  const { h, E, sel, width, pref, clearPrefs, open, L, R, HL, HR, MAP, drag } = ctx;
  await clearPrefs();
  await h.viewport(1200, 800);
  await open();
  await sleep(300);
  const valNow = (q) => E(`Number(document.querySelector(${sel(q)}).getAttribute('aria-valuenow'))`);
  const valMax = (q) => E(`Number(document.querySelector(${sel(q)}).getAttribute('aria-valuemax'))`);
  await drag(HL, 900);
  const c1 = { drawn: await width(L), now: await valNow(HL), max: await valMax(HL), stored: Number(await pref('leftW')) };
  h.check(
    'at 1200 px the filters stop at 30% of the window and the stored and shown widths are the drawn width',
    c1.drawn <= 360 && c1.drawn === c1.now && c1.drawn === c1.stored,
    JSON.stringify(c1),
  );
  await drag(HR, -1000);
  const c2 = { drawn: await width(R), now: await valNow(HR), stored: Number(await pref('rightW')), map: await width(MAP) };
  h.check(
    'at 1200 px the reader stops at its limit and the stored and shown widths are the drawn width',
    c2.drawn <= 840 && c2.drawn === c2.now && c2.drawn === c2.stored,
    JSON.stringify(c2),
  );
  await E(`document.querySelector('.mem-resize-l').focus()`);
  await h.key('End');
  const c3 = { drawn: await width(L), now: await valNow(HL), stored: Number(await pref('leftW')) };
  h.check(
    'at 1200 px End leaves the stored, shown and drawn width the same',
    c3.drawn === c3.now && c3.drawn === c3.stored && c3.drawn <= 360,
    JSON.stringify(c3),
  );
}

async function noConsoleError(ctx) {
  const { h } = ctx;
  await h.viewport(1512, 982);
  await sleep(200);
  h.check('no console error, exception or CSP violation on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
}

Harness.main(async (h) => {
  const ctx = { h };
  await openThePanels(ctx);
  await aFirstVisit(ctx);
  await whatAHandleSays(ctx);
  await theHandles(ctx);
  await aPressWithoutMoving(ctx);
  await draggingTheFilters(ctx);
  await draggingTheReader(ctx);
  await bothPanelsAtTheirLimits(ctx);
  await paintedInThePointersFrame(ctx);
  await aReleaseToldLate(ctx);
  await aContextMenuTakesTheRelease(ctx);
  await theKeysOnTheFilters(ctx);
  await theKeysOnTheReader(ctx);
  await afterAReload(ctx);
  await aCollapsedPanel(ctx);
  await aNarrowWindow(ctx);
  await theLargestSavedWidths(ctx);
  await growingTheWindowAgain(ctx);
  await underTheDockingWidth(ctx);
  await atExactly900px(ctx);
  await theStoredWidthIsTheDrawn(ctx);
  await noConsoleError(ctx);
});
