#!/usr/bin/env node
// Headless browser check of the back button on every detail page of the Agents
// page (a coordinator's, the Orchestrator's, a worker's, a task's, the error
// card of a missing one), on the program's invented demo data, in the
// Professional and Slimes looks, dark and light: it is a round button with an
// arrow and no word, "Back to Agents" its name and tooltip, with no border, a
// faint ground and the secondary text colour; it stands on the page under the
// bar, left of the content, and the title stays where it was on the page
// behind; hover gives a stronger ground and the primary text colour; a keyboard
// focus ring; click, Enter and Space go back, so do Escape (also while the
// tooltip shows) and the mouse's back button, on every one of these pages (the
// Orchestrator's, the top card's, included); the button walks the browser
// history (no new entry; forward returns to the page).
//
//   node test/browser/agents-backlink.mjs [--out DIR] [--chrome PATH] [--theme light]

import { Harness, sleep } from './lib/harness.mjs';

const PAGES = [
  ['coordinator', '#/agents/coordinator/North'],
  ['orchestrator', '#/agents/orchestrator'],
  ['worker', '#/agents/job/J-91'],
  ['task', '#/agents/task/T-99'],
  ['missing', '#/agents/job/J-4040'],
];

const CANVAS = `!document.documentElement.hasAttribute('data-veil') && document.body.dataset.section === 'agents' && !document.querySelector('.ag-canvas').hidden && document.querySelectorAll('.ag-box').length > 3`;
const ON_CANVAS = `location.hash === '#/agents' && !document.querySelector('.ag-canvas').hidden`;
const DOC_SHOWN = `!!document.querySelector('.topbar .dc-back') && !document.querySelector('.dc-loading')`;
const SIDES = `(() => { const s = getComputedStyle(document.querySelector('.dc-back')); return ['Top', 'Right', 'Bottom', 'Left'].map((k) => s['border' + k + 'Width'] + '/' + s['border' + k + 'Style']).join(); })()`;
const PLACE = `(() => { const b = document.querySelector('.dc-back').getBoundingClientRect(); const bar = document.getElementById('topbar').getBoundingClientRect(); const main = document.getElementById('main').getBoundingClientRect(); const t = document.querySelector('.section-head:not([hidden]) .section-title').getBoundingClientRect(); const text = [...document.querySelectorAll('.dc .dc-fact, .dc .dc-chips > *, .dc-cols > * > *')].filter((n) => n.getClientRects().length).map((n) => n.getBoundingClientRect().left); return { underBar: b.top >= bar.bottom, strip: b.left >= main.left && b.right <= Math.min(...text), size: [b.width, b.height], title: Math.round(t.left), titles: [...document.querySelectorAll('.section-head h1, .dc-title h1')].filter((n) => n.getClientRects().length).length }; })()`;

// What a colour or a token is, in the page's own terms.
const px = (css, prop) =>
  `(() => { const p = document.createElement('i'); p.style.cssText = ${JSON.stringify(prop + ':' + css)}; document.body.append(p); const v = getComputedStyle(p)[${JSON.stringify(prop === 'background' ? 'backgroundColor' : prop)}]; p.remove(); return v; })()`;
const alpha = (css) => Number((/\/\s*([\d.]+)\)$/.exec(css) || [0, 1])[1]);
const onDoc = (hash) => `location.hash === '${hash}' && !!document.querySelector('.topbar .dc-back')`;
const onPage = (page) => `location.hash === '#/${page}' && !document.getElementById('section-${page}').hidden`;
const scroller = (page) =>
  `[...document.querySelectorAll('#section-${page}, #section-${page} *')].find((n) => n.scrollHeight > n.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(n).overflowY))`;
const backName = ({ E }) =>
  E(`(() => { const b = document.querySelector('.topbar .dc-back'); return b ? b.getAttribute('aria-label') : ''; })()`);

// Opens a page from the canvas; returns where the title stood on the canvas.
async function openFromCanvas({ h, E }, hash) {
  await E(`location.hash = '#/agents'`);
  await h.until(CANVAS, 8000);
  const behind = await E(`Math.round(document.querySelector('.section-head:not([hidden]) .section-title').getBoundingClientRect().left)`);
  await E(`location.hash = '${hash}'`);
  await h.until(DOC_SHOWN, 12000);
  await sleep(400);
  return behind;
}

const arrived = async ({ h, E }, tag, what, expr) => h.check(tag + what, await h.until(expr, 8000), await E(`location.hash`));

// The browser's own back and forward buttons, as a mouse with side buttons sends them.
async function sideButton(h, button) {
  const buttons = button === 'back' ? 8 : 16;
  await h.page('Input.dispatchMouseEvent', { type: 'mousePressed', x: 5, y: 700, button, buttons, clickCount: 1, pointerType: 'mouse' });
  await h.page('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: 5,
    y: 700,
    button,
    buttons: 0,
    clickCount: 1,
    pointerType: 'mouse',
  });
}

async function wearTheLook({ h, E }, name) {
  await E(
    `(localStorage.setItem('agent-monitor.look', '"${name}"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  await h.until(`document.querySelector('.ag-cv') && document.querySelector('.ag-cv').dataset.skin === '${name}'`, 8000);
}

// What the steps share: the harness, its evaluate and the ways back from a document.
function context(h) {
  const E = (x) => h.evaluate(x);
  const ways = {
    'the menu and its key': () => E(`window.dispatchEvent(new CustomEvent('argus:back'))`),
    Escape: () => h.key('Escape'),
    'the button': () => E(`document.querySelector('.topbar .dc-back').click()`),
  };
  return { h, E, ways };
}

async function theButtonAtRest({ h, E }, tag, behind) {
  const named = await E(
    `(() => { const n = document.querySelector('.dc-back'); return { arrow: !!n.querySelector('svg'), word: n.querySelector('span').getClientRects().length, label: n.getAttribute('aria-label'), tip: n.dataset.tip }; })()`,
  );
  h.check(
    tag + 'an arrow and no word, named after the page it goes back to',
    named.arrow && named.word === 0 && named.label === 'Back to Agents' && named.tip === 'Back to Agents',
    JSON.stringify(named),
  );
  h.check(
    tag + 'no border',
    (await E(SIDES)).split(',').every((x) => /^0px\//.test(x)),
    await E(SIDES),
  );
  const bg = await E(`getComputedStyle(document.querySelector('.dc-back')).backgroundColor`);
  h.check(
    tag + 'a faint round ground',
    alpha(bg) > 0 && alpha(bg) < 0.25 && (await E(`getComputedStyle(document.querySelector('.dc-back')).borderTopLeftRadius`)) === '50%',
    bg,
  );
  const col = await E(`getComputedStyle(document.querySelector('.dc-back')).color`);
  h.check(tag + 'the secondary text colour', col === (await E(px('var(--v3-text-2)', 'color'))), col);
  h.check(tag + 'a pointer cursor', (await E(`getComputedStyle(document.querySelector('.dc-back')).cursor`)) === 'pointer');
  const sp = await E(PLACE);
  h.check(
    tag + 'it stands on the page under the bar, left of the content, 32 px',
    sp.underBar && sp.strip && sp.size.join() === '32,32',
    JSON.stringify(sp),
  );
  h.check(tag + 'the title stands where it did on the page behind', sp.title === behind, sp.title + ', before ' + behind);
  h.check(tag + 'one title on the page', sp.titles === 1, JSON.stringify(sp));
  return bg;
}

async function theButtonHovered({ h, E }, tag, bg) {
  const c = await E(
    `(() => { const r = document.querySelector('.dc-back').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await h.move(c[0], c[1]);
  await sleep(250);
  const hv = await E(`(() => { const s = getComputedStyle(document.querySelector('.dc-back')); return [s.backgroundColor, s.color]; })()`);
  h.check(
    tag + 'hover gives a stronger ground and the primary text colour',
    alpha(hv[0]) > alpha(bg) && hv[1] === (await E(px('var(--v3-text)', 'color'))),
    JSON.stringify([hv, bg]),
  );
  h.check(
    tag + 'the tooltip names it',
    await h.until(
      `(() => { const t = document.getElementById('tooltip'); return !!t && !t.hidden && t.textContent === 'Back to Agents'; })()`,
      3000,
    ),
  );
  return c;
}

async function theWaysBack(ctx, { skin, name, hash, tag }, c) {
  const { h, E } = ctx;
  await h.key('Escape');
  await arrived(ctx, tag, 'Escape goes back at once while the tooltip shows', ON_CANVAS);
  await h.move(5, 700);
  await openFromCanvas(ctx, hash);
  await h.move(c[0], c[1]);
  if (h.opts.out) await h.shot('backlink-' + skin + '-' + name);
  await h.move(5, 700);
  await h.key('Tab');
  await E(`document.querySelector('.dc-back').focus()`);
  const ring = await E(
    `(() => { const s = getComputedStyle(document.querySelector('.dc-back')); return s.outlineStyle + ' ' + s.outlineWidth; })()`,
  );
  h.check(tag + 'a visible focus ring from the keyboard', /^solid 2px/.test(ring), ring);
  await E(`document.activeElement.blur()`);
  const entries = await E(`history.length`);
  await h.click(c[0], c[1]);
  await arrived(ctx, tag, 'a click goes back', ON_CANVAS);
  h.check(
    tag + 'the button goes back through the history and adds no entry',
    (await E(`history.length`)) === entries,
    (await E(`history.length`)) + ' of ' + entries,
  );
  await sleep(200);
  await sideButton(h, 'forward');
  await arrived(ctx, tag, 'the browser forward button returns to the page', onDoc(hash));
  await sideButton(h, 'back');
  await arrived(ctx, tag, 'the mouse back button goes back', ON_CANVAS);
  await h.move(5, 700);
  await openFromCanvas(ctx, hash);
  await E(`document.querySelector('.dc-back').focus()`);
  await h.key('Enter');
  await arrived(ctx, tag, 'Enter goes back', ON_CANVAS);
  await openFromCanvas(ctx, hash);
  await E(`document.querySelector('.dc-back').focus()`);
  await h.key(' ');
  await arrived(ctx, tag, 'Space goes back', ON_CANVAS);
  await openFromCanvas(ctx, hash);
  await E(`document.activeElement.blur()`);
  await h.key('Escape');
  await arrived(ctx, tag, 'Escape goes back', ON_CANVAS);
}

async function aDetailPage(ctx, skin, name, hash) {
  const tag = skin + ' ' + name + ': ';
  const behind = await openFromCanvas(ctx, hash);
  const bg = await theButtonAtRest(ctx, tag, behind);
  const c = await theButtonHovered(ctx, tag, bg);
  await theWaysBack(ctx, { skin, name, hash, tag }, c);
}

/** A document opened from another page goes back to that page and place. */
async function aTaskFromSystem(ctx) {
  const { h, E, ways } = ctx;
  await h.viewport(1512, 560);
  await E(`location.hash = '#/system'`);
  h.check('System has a task to open', await h.until(`!!document.querySelector('#section-system a[href^="#/agents/task/"]')`, 15000));
  await sleep(600);
  await E(`(${scroller('system')}).scrollTop = 150`);
  for (const [way, press] of Object.entries(ways)) {
    const place = await E(`(${scroller('system')}).scrollTop`);
    await E(`document.querySelector('#section-system a[href^="#/agents/task/"]').click()`);
    await h.until(DOC_SHOWN, 12000);
    await sleep(300);
    h.check(`a task opened from System names System (${way})`, (await backName(ctx)) === 'Back to System', await backName(ctx));
    await press();
    await h.until(onPage('system'), 5000);
    await sleep(300);
    h.check(
      `... and ${way} goes back to System, at the same place`,
      (await E(onPage('system'))) && place > 0 && (await E(`(${scroller('system')}).scrollTop`)) === place,
      JSON.stringify([await E('location.hash'), place]),
    );
  }
}

async function aSecondDocument(ctx) {
  const { h, E, ways } = ctx;
  await E(`document.querySelector('#section-system a[href^="#/agents/task/"]').click()`);
  await h.until(DOC_SHOWN, 12000);
  const first = await E('location.hash');
  await E(`location.hash = '#/agents/job/J-91'`);
  await h.until(`location.hash === '#/agents/job/J-91' && ${DOC_SHOWN}`, 12000);
  await ways['the menu and its key']();
  h.check('a second document goes back to the first', await h.until(`location.hash === '${first}'`, 5000), await E('location.hash'));
  await sleep(400);
  await ways['the menu and its key']();
  h.check('... and the first back to System', await h.until(onPage('system'), 5000), await E('location.hash'));
}

async function fromUsageAndMemory(ctx) {
  const { h, E, ways } = ctx;
  for (const [page, name] of [
    ['usage', 'Usage'],
    ['memory', 'Memory'],
  ]) {
    await E(`location.hash = '#/${page}'`);
    await h.until(onPage(page), 8000);
    await sleep(500);
    await E(`location.hash = '#/agents/task/T-99'`);
    await h.until(DOC_SHOWN, 12000);
    await sleep(300);
    h.check(`a document opened from ${name} names ${name}`, (await backName(ctx)) === 'Back to ' + name, await backName(ctx));
    await ways['the button']();
    h.check(`... and goes back to ${name}`, await h.until(onPage(page), 5000), await E('location.hash'));
  }
}

Harness.main(async (h) => {
  const bin = h.build();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await h.browser({
    ready: false,
    ignoreLog: (t) => t.includes('ERR_CONNECTION_REFUSED') || t.includes('/api/v3/memory/graph') || t.includes('404') || t.includes('500'),
  });
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.removeItem('agent-monitor.agents.mode'); localStorage.setItem('agent-monitor.slimes.system', 'false'); } catch (e) {}`,
  });
  await h.viewport(1512, 982);
  await h.page('Page.navigate', { url: srv.base });
  h.check('the page opens on the Agents canvas', await h.until(CANVAS, 25000));
  const ctx = context(h);
  for (const skin of ['professional', 'slimes']) {
    await wearTheLook(ctx, skin);
    for (const [name, hash] of PAGES) {
      await aDetailPage(ctx, skin, name, hash);
    }
  }
  await aTaskFromSystem(ctx);
  await aSecondDocument(ctx);
  await fromUsageAndMemory(ctx);
  h.check('no console error', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
});
