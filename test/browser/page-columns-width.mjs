#!/usr/bin/env node
// Headless browser check of the width of the two right columns that are part of
// their page: the details column of a task, worker or coordinator document, and
// the sidebar of a PR preview's Conversation tab, on the program's INVENTED demo
// data.
//
//   node test/browser/page-columns-width.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It checks: each column's left edge has a drag handle (a separator with its
// value, limits and a name) that widens and narrows it by the mouse, the arrow
// keys, Home, End, Enter and a double click; nothing navigates or scrolls; at
// its smallest nothing in it is cut, and its largest leaves the text beside it
// its room; the width stays after a reload, a worker's column has one of its
// own, and the handle stays through a document read again; no handle where the
// column goes under the text, or on a document with no column; no console error.

import { Harness, sleep } from './lib/harness.mjs';

async function theHandle(ctx) {
  const { h, E, open, state, p } = ctx;
  await open(p.hash, p.column);
  await E(`localStorage.removeItem('agent-monitor.${p.key}')`);
  await open(p.hash, p.column);
  const first = await state(p);
  h.check(
    `${p.name}: a handle on its left edge, at its usual width of ${p.usual} px`,
    first.shown && first.width === p.usual && first.now === p.usual && first.min === p.min && first.kept === null,
    JSON.stringify(first),
  );
  const said = await E(
    `(() => { const e = [...document.querySelectorAll('${p.edge}')].find((n) => n.getClientRects().length); return [e.getAttribute('role'), e.getAttribute('aria-orientation'), e.getAttribute('aria-label'), e.tabIndex].join(); })()`,
  );
  h.check(
    `${p.name}: the handle is a named vertical separator the keyboard reaches`,
    said === `separator,vertical,Resize the ${p.said},0`,
    said,
  );
  Object.assign(ctx, { first });
}

async function underThePointer(ctx) {
  const { h, E, edgeAt, p } = ctx;
  const [x, y] = await edgeAt(p);
  await h.move(x, y, 3);
  await sleep(200);
  const look = await E(
    `(() => { const e = document.elementFromPoint(${x}, ${y}); return { over: e.matches('.side-resize'), cursor: getComputedStyle(e).cursor, line: getComputedStyle(e, '::after').backgroundColor }; })()`,
  );
  h.check(
    `${p.name}: under the pointer the edge shows its line and cursor`,
    look.over && look.cursor === 'col-resize' && look.line !== 'rgba(0, 0, 0, 0)',
    JSON.stringify(look),
  );
  Object.assign(ctx, { x, y });
}

async function pressedAndDraggedOut(ctx) {
  const { h, state, same, drag, p, first, x, y } = ctx;
  await h.click(x, y);
  await sleep(600);
  const pressed = await state(p);
  h.check(
    `${p.name}: a press on the edge changes and keeps nothing`,
    same(first, pressed) && pressed.width === p.usual && pressed.kept === null,
    JSON.stringify(pressed),
  );
  await drag(p, -80);
  const wide = await state(p);
  h.check(
    `${p.name}: dragged out, it is 80 px wider, the text 80 px narrower, and the width is kept`,
    wide.width === p.usual + 80 && wide.kept === String(p.usual + 80) && wide.textWidth === first.textWidth - 80 && same(first, wide),
    JSON.stringify([first, wide]),
  );
}

async function theKeys(ctx) {
  const { h, E, theme, state, same, cut, focusEdge, p, first } = ctx;
  await focusEdge(p);
  const by = async (k) => {
    await h.key(k);
    await sleep(120);
    return state(p);
  };
  const narrow = await by('Home');
  h.check(`${p.name}: Home gives its smallest width`, narrow.width === p.min && same(first, narrow), JSON.stringify(narrow));
  const lost = await cut(p);
  h.check(`${p.name}: at its smallest nothing in it is cut`, lost.length === 0, JSON.stringify(lost.slice(0, 6)));
  const shot = async (size) => {
    await E(`document.activeElement.blur()`);
    await h.move(700, 20, 2);
    await sleep(150);
    await h.shot(`${p.shot}-${size}-${theme}-1440`);
    await focusEdge(p);
  };
  await shot('narrow');
  const step = await by('ArrowLeft');
  const over = await by('End');
  h.check(
    `${p.name}: the arrow moves it 16 px; End widens it to ${p.most} px at the most, leaving the text ${p.rest} px`,
    step.width === p.min + 16 && over.width === over.max && over.max <= p.most && over.textWidth >= p.rest && same(first, over),
    JSON.stringify([step, over]),
  );
  await shot('wide');
  const usual = await by('Enter');
  h.check(`${p.name}: Enter brings the usual width back`, usual.width === p.usual && usual.kept === null, JSON.stringify(usual));
  await shot('usual');
  Object.assign(ctx, { by });
}

async function aDoubleClickAndAReload(ctx) {
  const { h, open, state, same, edgeAt, drag, p, first } = ctx;
  await drag(p, -60);
  const [dx, dy] = await edgeAt(p);
  await h.dblclick(dx, dy);
  await sleep(200);
  const reset = await state(p);
  h.check(
    `${p.name}: a double click on the edge brings the usual width back`,
    reset.width === p.usual && reset.kept === null && same(first, reset),
    JSON.stringify(reset),
  );
  await drag(p, -40);
  await open(p.hash, p.column);
  const again = await state(p);
  h.check(`${p.name}: the width stays after a reload`, again.width === p.usual + 40 && again.now === p.usual + 40, JSON.stringify(again));
}

async function underTheText(ctx) {
  const { h, theme, open, state, p } = ctx;
  await h.viewport(1100, 800);
  await open(p.hash, p.column);
  const under = await state(p);
  h.check(
    `${p.name}: at 1100 px it goes under the text, with no handle, and the width is not forgotten`,
    !under.shown && under.under && !under.sideways && under.kept === String(p.usual + 40),
    JSON.stringify(under),
  );
  await h.shot(`${p.shot}-stacked-${theme}-1100`);
}

async function atTheNarrowestSideBySide(ctx) {
  const { h, E, theme, open, focusEdge, p, by } = ctx;
  await h.viewport(1150, 800);
  await open(p.hash, p.column);
  await focusEdge(p);
  const small = await by('End');
  h.check(
    `${p.name}: at 1150 px it never widens past the text's room or its usual width`,
    small.shown && !small.sideways && (small.textWidth >= p.rest || small.width === p.usual),
    JSON.stringify(small),
  );
  await h.shot(`${p.shot}-wide-${theme}-1150`);
  await h.viewport(1440, 900);
  await E(`localStorage.removeItem('agent-monitor.${p.key}')`);
}

// The details column of a document page; each kind of document changes some of it.
const DOC = {
  edge: '.dc-resize',
  column: '.dc-rail',
  text: '.dc-main',
  scroller: '.dc-scroll',
  said: 'details',
  most: 760,
  rest: 480,
  shot: 'page-columns-width',
};

async function openTheDemo(ctx) {
  const { h } = ctx;
  const bin = h.build();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false, ignoreLog: (t) => t.includes('404') });
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__errors = []; addEventListener('error', (e) => window.__errors.push(String(e.message)));`,
  });
  await h.viewport(1440, 900);

  Object.assign(ctx, { srv });
}

// What the steps do to a column and read of it.
function addColumnTools(ctx) {
  const { h, E, srv } = ctx;
  const ready = (column) =>
    `!document.documentElement.hasAttribute('data-veil') && !document.querySelector('.dc-loading') && !!document.querySelector('${column} h3')`;
  const open = async (hash, column) => {
    await h.page('Page.navigate', { url: srv.base + hash });
    await E(`location.reload()`);
    await sleep(300);
    await h.until(ready(column), 20000);
    await sleep(500);
  };
  const state = (p) =>
    E(`(() => { const c = document.querySelector('${p.column}'), r = c.getBoundingClientRect(), t = document.querySelector('${p.text}').getBoundingClientRect(), e = [...document.querySelectorAll('${p.edge}')].find((n) => n.getClientRects().length), s = c.closest('${p.scroller}');
    return { width: Math.round(r.width), left: Math.round(r.left), textWidth: Math.round(t.width), hash: location.hash, scroll: s ? s.scrollTop : 0, selected: String(getSelection()), sideways: document.documentElement.scrollWidth > innerWidth,
      shown: !!e, now: Number(e && e.getAttribute('aria-valuenow')), max: Number(e && e.getAttribute('aria-valuemax')), min: Number(e && e.getAttribute('aria-valuemin')),
      under: r.top >= t.bottom, kept: localStorage.getItem('agent-monitor.${p.key}') }; })()`);
  const same = (a, b) => a.hash === b.hash && a.scroll === b.scroll && a.selected === b.selected && !b.sideways;
  const cut = (p) =>
    E(`(() => { const c = document.querySelector('${p.column}'), cr = c.getBoundingClientRect(), out = [];
    for (const n of c.querySelectorAll('*')) {
      const r = n.getBoundingClientRect();
      if (n.matches('.side-resize') || !r.width || !r.height || n.closest('svg')) continue;
      const name = n.tagName + '.' + n.getAttribute('class') + ' ' + n.textContent.slice(0, 30);
      const box = n.parentElement.closest('pre, .dc-log, [class*="scroll"]');
      if (box && c.contains(box) && box !== c) continue; // what scrolls inside is read by scrolling
      if (r.right > cr.right + 0.5 || r.left < cr.left - 0.5) out.push('outside: ' + name);
      else if ((n.matches('button') || ['hidden', 'clip'].includes(getComputedStyle(n).overflowX)) && getComputedStyle(n).textOverflow !== 'ellipsis' && n.scrollWidth > n.clientWidth + 1) out.push('cut: ' + name);
    }
    return out; })()`);
  const edgeAt = (p) =>
    E(
      `(() => { const e = [...document.querySelectorAll('${p.edge}')].find((n) => n.getClientRects().length), r = e.getBoundingClientRect(); return [r.left + r.width / 2, Math.min(r.top + r.height / 2, innerHeight / 2)]; })()`,
    );
  const focusEdge = (p) =>
    E(`[...document.querySelectorAll('${p.edge}')].find((n) => n.getClientRects().length).focus({ preventScroll: true })`);
  const drag = async (p, dx) => {
    const [x, y] = await edgeAt(p);
    await h.move(x, y, 2);
    await h.mouse('mousePressed', x, y);
    await h.mouse('mouseMoved', x + dx / 2, y, { buttons: 1 });
    await h.mouse('mouseMoved', x + dx, y, { buttons: 1 });
    await h.mouse('mouseReleased', x + dx, y);
    h.pointer = [x + dx, y];
    await sleep(150);
  };

  Object.assign(ctx, { ready, open, state, same, cut, edgeAt, focusEdge, drag });
}

// One column: the mouse, the keys, the limits, the captures and the reload.
async function oneColumn(shared, p) {
  const ctx = { ...shared, p };
  await theHandle(ctx);
  await underThePointer(ctx);
  await pressedAndDraggedOut(ctx);
  await theKeys(ctx);
  await aDoubleClickAndAReload(ctx);
  await underTheText(ctx);
  await atTheNarrowestSideBySide(ctx);
}

async function theColumnsOfTheDocuments(ctx) {
  await oneColumn(
    ctx,
    Object.assign({}, DOC, {
      name: 'a task’s details',
      hash: '#/agents/task/T-99',
      key: 'v3.docs.railW',
      usual: 380,
      min: 300,
      shot: 'task-column',
    }),
  );
  await oneColumn(
    ctx,
    Object.assign({}, DOC, {
      name: 'a worker’s column',
      hash: '#/agents/job/J-91',
      key: 'v3.docs.jobRailW',
      usual: 560,
      min: 420,
      shot: 'job-column',
    }),
  );
  await oneColumn(
    ctx,
    Object.assign({}, DOC, {
      name: 'a coordinator’s details',
      hash: '#/agents/coordinator/North',
      key: 'v3.docs.railW',
      usual: 380,
      min: 300,
      shot: 'coordinator-column',
    }),
  );
}

// One kept width for a kind of column, through other documents.
async function oneKeptWidthForAKind(ctx) {
  const { h, E, open, state, drag, ready } = ctx;
  await open('#/agents/task/T-99', '.dc-rail');
  await drag(DOC, -100);
  const step = async (hash, column) => {
    await E(`location.hash = '${hash}'`);
    await h.until(`location.hash === '${hash}' && ${ready(column)}`, 12000);
    await sleep(600);
  };
  await step('#/agents/job/J-91', '.dc-rail');
  const job = await state(Object.assign({}, DOC, { key: 'v3.docs.jobRailW' }));
  h.check('a worker’s column keeps a width of its own', job.shown && job.width === 560 && job.kept === null, JSON.stringify(job));
  await step('#/agents/coordinator/North', '.dc-rail');
  const other = await state(Object.assign({}, DOC, { key: 'v3.docs.railW' }));
  h.check(
    'the next document’s column has the width a task’s was given',
    other.shown && other.width === 480 && other.now === 480,
    JSON.stringify(other),
  );
  Object.assign(ctx, { step });
}

async function readAgainOrWithoutAColumn(ctx) {
  const { h, E, focusEdge, step } = ctx;
  // A worker's document is read again every few seconds: the answer is changed
  // here, so that the page is patched, which drops the mark set on its columns.
  await step('#/agents/job/J-91', '.dc-rail');
  await focusEdge(DOC);
  await E(`window.__edge = document.activeElement; document.querySelector('.dc-cols').dataset.mark = '1';
    const real = window.fetch;
    window.fetch = async (...a) => {
      const r = await real(...a);
      if (!String(a[0]).includes('/api/v3/job/')) return r;
      const d = await r.json();
      return new Response(JSON.stringify(Object.assign(d, { read: Date.now() })), { status: r.status, headers: { 'Content-Type': 'application/json' } });
    }; 0`);
  const patched = await h.until(`!document.querySelector('.dc-cols').dataset.mark`, 15000);
  const stays = await E(
    `({ same: document.activeElement === window.__edge && window.__edge.isConnected, edges: document.querySelectorAll('.dc-resize').length, width: Math.round(document.querySelector('.dc-rail').getBoundingClientRect().width) })`,
  );
  h.check(
    'a document read again keeps the handle and the focus on it',
    patched && stays.same && stays.edges === 1 && stays.width === 560,
    JSON.stringify([patched, stays]),
  );
  await E(`location.hash = '#/agents/job/J-4040'`);
  await h.until(`!!document.querySelector('.dc-error')`, 12000);
  await sleep(300);
  h.check('a document with no column has no handle', await E(`!document.querySelector('.dc-resize')`), '');
  await E(`localStorage.removeItem('agent-monitor.v3.docs.railW')`);
}

async function theDraftsSidebar(ctx) {
  const { h, E, srv } = ctx;
  await h.page('Page.navigate', { url: srv.base + '#/pr-previews' });
  await h.until(`!!document.querySelector('.pr-row-link')`, 15000);
  const draft = await E(`document.querySelector('.pr-row-link').getAttribute('href')`);
  await oneColumn(ctx, {
    name: 'the draft’s sidebar',
    hash: draft,
    edge: '.pr-side-resize',
    column: '.pr-side-col',
    text: '.pr-conversation',
    scroller: '.section-body',
    said: 'draft details',
    key: 'prSideW',
    usual: 272,
    min: 220,
    most: 560,
    rest: 600,
    shot: 'pr-sidebar',
  });
}

Harness.main(async (h) => {
  const ctx = { h, E: (x) => h.evaluate(x), theme: h.opts.theme || 'dark' };
  await openTheDemo(ctx);
  addColumnTools(ctx);
  await theColumnsOfTheDocuments(ctx);
  await oneKeptWidthForAKind(ctx);
  await readAgainOrWithoutAColumn(ctx);
  await theDraftsSidebar(ctx);
  const { E } = ctx;
  const errors = await E(`window.__errors`);
  h.check(
    'no console error, exception or CSP violation on the page',
    h.problems.length === 0 && errors.length === 0,
    JSON.stringify([h.problems.slice(0, 3), errors.slice(0, 3)]),
  );
});
