#!/usr/bin/env node
// Headless browser check of how the Agents diagram makes room and fits, on the
// program's INVENTED demo data with invented names and tasks added:
//
//   fit      Professional: Fit grows a small team up to 150 % where the window has the room, painted at that zoom
//   empty    the details panel leaves out a section with nothing in it, and one that fills while it is open appears
//   tip      the hover box goes when a card is opened and stays shut until the pointer has left the card
//   cross    closing the panel with its cross brings no hover box where the pointer is not; closing by a key does
//   beside   a card opened under the panel comes to stand beside it, no farther than that, and the diagram goes back
//            on close; at five window sizes and three zooms
//   second   a second card opened while the panel is open: on close the diagram goes back to the first place
//   corner   a card under the zoom buttons does not count as free: opened, it moves off them, the shorter way
//   held     the diagram does not move by itself while the mouse or a finger holds it, nor right after
//   late     what comes while a change of the window waits for that: a second one, the owner's own next move
//   follow   the same as the panel is made wider, the window smaller and the data read again; what the owner moved stays
//   names    the names of the cards of a kind have one size at every zoom, in both looks; one very long name is cut
//   hostile  a name made of markup stays words in its place, in both looks; so does an address escaped wrongly
//   lines    a line runs straight into its arrow and meets the straight part of the card's edge, in both looks
//
//   node test/browser/agents-view.mjs [--out DIR] [--chrome PATH] [--theme light] [--only NAME[,NAME]]

import { Harness, sleep, setAppearance } from './lib/harness.mjs';
import { linesData } from './lib/lines-check.mjs';

const READY = `!document.documentElement.hasAttribute('data-veil') && document.body.dataset.section === 'agents' && document.querySelectorAll('.ag-box').length > 0`;
const VIEW = `(() => { const m = new DOMMatrix(document.querySelector('.ag-world').style.transform); return { x: m.e, y: m.f, k: m.a }; })()`;
const TIP = `(() => { const t = document.querySelector('.ag-tip'); return t.hidden ? '' : t.textContent.slice(0, 40); })()`;
const LONG = 'Northernmost-lighthouse-keeper-of-the-long-coast';

// Every section works on this: the page, and ways to load it with other data.
function bench(h, base) {
  const E = (x) => h.evaluate(x);
  const open = async (look, theme) => {
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url: base });
    await h.until(`document.querySelectorAll('.ag-box').length > 0`, 25000);
    await E(
      `(localStorage.clear(), localStorage.setItem('agent-monitor.look', '"${look}"'), ${setAppearance(theme)}, location.reload(), true)`,
    );
    await sleep(400);
    await h.until(READY, 25000);
    await sleep(700);
    h.pointer = null;
  };
  // The diagram read again with both answers as `change(body, url)` makes them. The
  // stream is held from then on: it brings the work feed whole, past fetch, every few
  // seconds, and the program's own would take the made-up one's place.
  const change = async (fn) => {
    await E(`(async () => {
      (await import('/app/store.js')).holdForTest(true);
      window.__change = ${fn};
      if (!window.__real) {
        window.__real = window.fetch;
        window.fetch = async (url, options) => {
          const got = await window.__real(url, options), which = /\\/api\\/v3\\/pipeline/.test(url) ? 'pipeline' : /\\/api\\/work/.test(url) ? 'work' : '';
          if (!which || !got.ok) return got;
          return new Response(JSON.stringify(window.__change(await got.json(), which)), { status: 200, headers: { 'content-type': 'application/json' } });
        };
      }
      const [d, w] = await Promise.all([import('/v3/data.js'), import('/v3/work-store.js')]);
      await Promise.all([d.refresh(), w.refresh()]); await Promise.all([d.refresh(), w.refresh()]);
    })()`);
    await sleep(500);
  };
  const press = async (sel) => {
    const at = await h.center(sel);
    await h.click(at[0], at[1]);
  };
  const fit = async () => {
    await press('.ag-btn[aria-label^="Fit"]');
    await sleep(700);
  };
  // To that zoom, with this card in the middle of the diagram's window, or as far aside as `off` says (px).
  const zoomTo = async (k, id = '', off = [0, 0]) => {
    await E(`(() => { const cv = document.querySelector('.ag-cv'), v = cv.getBoundingClientRect(), k0 = ${VIEW}.k;
      const say = (o) => cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: v.x + v.width / 2, clientY: v.y + v.height / 2, ...o }));
      say({ ctrlKey: true, deltaY: -Math.log(${k} / k0) / 0.01 });
      const b = document.querySelector('.ag-box' + (${JSON.stringify(id)} && '[data-id="${id}"]')).getBoundingClientRect();
      if (${JSON.stringify(id)}) say({ shiftKey: true, deltaX: b.x + b.width / 2 - v.x - v.width / 2 - ${off[0]} || 0.01, deltaY: b.y + b.height / 2 - v.y - v.height / 2 - ${off[1]} }); })()`);
    await sleep(600);
  };
  return { E, open, change, press, fit, zoomTo };
}

async function checkFit(h, b, theme) {
  const { E } = b;
  const few = `(body, which) => which === 'work' ? body : { ...body, lanes: body.lanes.slice(0, 3).map((l) => ({ ...l, tasks: (l.tasks || []).slice(0, 2) })) }`;
  const seen = [];
  for (const [w, tall] of [
    [1920, 1200],
    [1440, 900],
    [1100, 720],
  ]) {
    await h.viewport(w, tall);
    await b.open('professional', theme);
    await b.change(few);
    await b.fit();
    const got = await E(
      `(() => { const v = ${VIEW}, m = (s) => new DOMMatrix(document.querySelector(s).style.transform), l = document.querySelector('.ag-world'), cv = document.querySelector('.ag-cv'); return { k: +v.k.toFixed(3), painted: +(m('.ag-drawing').a / v.k).toFixed(4), room: +Math.min((cv.clientWidth - 56) / l.offsetWidth, (cv.clientHeight - 56) / l.offsetHeight).toFixed(3) }; })()`,
    );
    seen.push({ w, ...got });
    await h.shot(`view-fit-${theme}-${w}`);
  }
  h.check(
    'professional: Fit fills the room up to 150 %, and is painted at that zoom',
    seen[0].k > 1.4 && seen.every((s) => Math.abs(s.k - Math.min(1.5, s.room)) < 0.01 && s.painted === 1),
    JSON.stringify(seen),
  );
}

async function checkEmpty(h, b, theme) {
  const { E } = b;
  const said = () =>
    E(
      `(() => { const p = document.querySelector('.ag-drawer'); return { open: !p.hidden, heads: [...p.querySelectorAll('h3')].map((n) => n.textContent), none: [...p.querySelectorAll('.ag-dr-none')].map((n) => n.textContent) }; })()`,
    );
  const north = (tasks, more = '') =>
    `(body, which) => { const asked = ${JSON.stringify(tasks)}.filter((t) => t.needs_owner).map((t) => ({ ...t.needs_owner, task: t.task, coordinator: 'North' })); if (which === 'work') return { ...body, needs_owner: [...body.needs_owner.filter((q) => q.coordinator !== 'North'), ...asked], vault: { ...body.vault, pending: ${more ? `[{ request: 'VR-1', requester: 'North', role: 'read-logs', tier: 1 }]` : '[]'} } }; for (const l of body.lanes) { if (l.name === 'North') l.tasks = ${JSON.stringify(tasks)}; if (l.kind === 'orchestrator') for (const t of l.tasks || []) t.children = ${more ? `['T-900']` : '[]'}; } return body; }`;
  const task = { task: 'T-900', title: 'An invented task', state: 'active', steps: [] };
  await h.viewport(1440, 900);
  await b.open('professional', theme);
  await b.change(north([]));
  await b.press('.ag-box[data-id="c:North"] .ag-open');
  await sleep(500);
  const bare = await said();
  h.check(
    'an idle coordinator: no empty section, no "No question", no count of 0',
    bare.open && !bare.heads.length && !bare.none.length,
    JSON.stringify(bare),
  );
  await h.shot(`view-panel-bare-${theme}`);
  await b.change(north([task]));
  const one = await said();
  await b.change(north([{ ...task, needs_owner: { question: 'Go on?', options: ['yes', 'no'] } }], 'more'));
  const all = await said();
  h.check(
    'what fills while the panel is open appears, in its place',
    one.heads.join() === 'Open tasks (1)' &&
      /^What it needs from you,Open tasks \(1\),Orders it was given \(\d+\),Vault requests \(1\)$/.test(all.heads.join()) &&
      !all.none.length,
    JSON.stringify([one, all]),
  );
  await h.shot(`view-panel-full-${theme}`);
  await b.change(north([task]));
  const less = await said();
  h.check('and goes when it is empty again', less.heads.join() === 'Open tasks (1)', JSON.stringify(less));
  // A worker without a task or a note.
  await b.change(`(body) => body`);
  await E(
    `(async () => { const real = window.fetch; window.fetch = async (url, o) => { const got = await real(url, o); if (!/\\/api\\/v3\\/job\\//.test(url)) return got; const j = await got.json(); return new Response(JSON.stringify({ ...j, last_note: '', journal: [] }), { status: 200, headers: { 'content-type': 'application/json' } }); }; })()`,
  );
  await b.change(
    `(body, which) => { if (which === 'pipeline') for (const l of body.lanes) for (const t of l.tasks || []) for (const s of t.steps || []) s.last_note = ''; return body; }`,
  );
  await b.press('.ag-dr-close');
  await sleep(500);
  await b.press('.ag-box[data-type="worker"][data-state="running"] .ag-open');
  await h.until(`!!document.querySelector('.ag-drawer:not([hidden]) [data-key="This job"]')`, 5000);
  const worker = await said();
  h.check(
    'a worker without a note: no empty section either',
    worker.heads.join() === 'Task,This job' && !worker.none.length,
    JSON.stringify(worker),
  );
}

async function checkTip(h, b, theme) {
  const { E } = b;
  await h.viewport(1440, 900);
  await b.open('professional', theme);
  // The app's web view gives a link no focus at a click, so no lost focus shuts the box there: as here.
  await E(`document.addEventListener('mousedown', (e) => { if (e.target.closest('.ag-box')) e.preventDefault(); }, true)`);
  await b.zoomTo(1, 'c:North', [-350, 0]);
  const at = await h.center('.ag-box[data-id="c:North"] .ag-name');
  await h.move(5, 5, 1);
  await h.move(at[0], at[1], 4);
  await sleep(200);
  const before = await E(TIP);
  await h.click(at[0], at[1]);
  await sleep(150);
  const opened = await E(TIP);
  await h.move(at[0] + 12, at[1] + 3, 3);
  await sleep(300);
  const within = await E(TIP);
  // A new reading and a second click on the card do not bring it back.
  await b.change(`(body) => body`);
  await h.click(at[0] + 12, at[1] + 3);
  await sleep(2000);
  const later = await E(TIP);
  await h.shot(`view-tip-${theme}`);
  h.check(
    'the hover box goes on opening and stays shut while the pointer is on the card',
    /North/.test(before) && !opened && !within && !later,
    JSON.stringify({ before, opened, within, later }),
  );
  await E(
    `(() => { window.__seen = []; const n = document.querySelector('.ag-box[data-id="c:North"]'); for (const t of ['pointerenter', 'pointerleave', 'focusin']) n.addEventListener(t, (e) => __seen.push([t, e.clientX, e.clientY, n.matches(':hover')])); })()`,
  );
  await h.key('Escape');
  await sleep(600);
  const closed = await E(TIP);
  h.check(
    'nor does closing the panel bring it back under a pointer that never left',
    !closed,
    JSON.stringify([closed, at, await E(`__seen`), await E(PLACE('c:North'))]),
  );
  await h.move(5, 5, 4);
  await sleep(100);
  await h.move(at[0], at[1], 4);
  await sleep(200);
  const again = await E(TIP);
  h.check('once the pointer has left the card it answers again', /North/.test(again), again);
  // A card that the moving diagram brings under the resting pointer says nothing by itself.
  await h.move(5, 5, 1);
  await b.fit();
  const far = await E(
    `[...document.querySelectorAll('.ag-box')].map((n) => ({ id: n.dataset.id, r: n.getBoundingClientRect().right })).sort((m, n) => n.r - m.r)[0].id`,
  );
  await b.zoomTo(1, far, [450, 0]);
  const p = await h.center(`.ag-box[data-id="${far}"] .ag-name`);
  await h.move(p[0], p[1], 4);
  await h.click(p[0], p[1]);
  await sleep(900);
  const moved = await E(TIP);
  h.check('no other hover box comes up as the diagram makes room', !moved, moved);
}

const COORD_LINK = '.ag-box[data-id="c:North"] .ag-open';
// The hover box, and whether the card's link has the focus and shows it.
const focusOf = (h) =>
  h.evaluate(
    `({ tip: ${TIP}, focused: document.activeElement === document.querySelector('${COORD_LINK}'), visible: document.activeElement.matches(':focus-visible') })`,
  );
// The panel of a free card opened by the keyboard, the pointer elsewhere.
async function openedByKey(h, b, theme) {
  await b.open('professional', theme);
  await b.zoomTo(1, 'c:North', [-350, 0]);
  await b.E(`document.querySelector('${COORD_LINK}').focus()`);
  await h.key('Enter');
  await sleep(500);
  await h.move(5, 5, 2);
}

async function checkShutByCross(h, b, theme) {
  const { E } = b;
  // Opened by the pointer or by the keyboard, the panel shut with its cross by the pointer. The app's web
  // view gives the cross no focus at that click but the page's main area, which holds the panel: as here.
  const cross = {};
  for (const by of ['pointer', 'key', 'web view']) {
    await b.open('professional', theme);
    await b.zoomTo(1, 'c:North', [-350, 0]); // free: nothing moves, so nothing takes a box away
    if (by === 'web view')
      await E(
        `document.querySelector('.ag-dr-close').addEventListener('mousedown', (e) => { e.preventDefault(); document.getElementById('main').focus({ preventScroll: true }); })`,
      );
    if (by === 'key') {
      await E(`document.querySelector('${COORD_LINK}').focus()`);
      await h.key('Enter');
    } else await b.press('.ag-box[data-id="c:North"] .ag-name');
    await sleep(500);
    await b.press('.ag-dr-close');
    await sleep(600);
    cross[by] = await focusOf(h);
  }
  h.check(
    'shut with the cross, no hover box comes up over the card the pointer is not on; the focus is back',
    Object.values(cross).every((c) => !c.tip && c.focused),
    JSON.stringify(cross),
  );
  await h.shot(`view-cross-${theme}`);
}

// Shut by a key, the pointer elsewhere: the card with the focus says its facts.
async function checkShutByKey(h, b, theme) {
  const { E } = b;
  const keys = {};
  // The cross has the focus; after a click in the panel the app's web view gives it to the main area.
  for (const [name, key, main] of [
    ['Escape', 'Escape', false],
    ['Enter', 'Enter', false],
    ['Escape, main area', 'Escape', true],
  ]) {
    await openedByKey(h, b, theme);
    if (main) await E(`document.getElementById('main').focus({ preventScroll: true })`);
    const at = await E(`document.activeElement.id || document.activeElement.className`);
    await h.key(key);
    await sleep(600);
    keys[name] = { at, ...(await focusOf(h)) };
  }
  h.check(
    'shut by a key, the card with the focus says its facts',
    Object.values(keys).every((c) => /North/.test(c.tip) && c.focused) && keys['Escape, main area'].at === 'main',
    JSON.stringify(keys),
  );
}

// A focus that is not the panel's stays where it is.
async function checkFocusOutside(h, b, theme) {
  const { E } = b;
  await openedByKey(h, b, theme);
  const elsewhere = `[...document.querySelectorAll('a[href], button')].find((n) => n.offsetWidth && !n.closest('.ag-stage'))`;
  await E(`(window.__elsewhere = ${elsewhere}).focus()`);
  const had = await E(`document.activeElement === __elsewhere`);
  await h.key('Escape');
  await sleep(600);
  const left = await E(`({ shut: document.querySelector('.ag-drawer').hidden, stays: document.activeElement === __elsewhere })`);
  h.check('shut by a key, a focus outside the panel stays where it is', had && left.shut && left.stays, JSON.stringify({ had, ...left }));
}

async function checkCross(h, b, theme) {
  await h.viewport(1440, 900);
  await checkShutByCross(h, b, theme);
  await checkShutByKey(h, b, theme);
  await checkFocusOutside(h, b, theme);
}

// The whole card, with the tag that hangs on it, and the panel, in px of the diagram's window; under: it lies
// (partly) under the zoom buttons.
const PLACE = (id) =>
  `(() => { const o = document.querySelector('.ag-cv').getBoundingClientRect(), n = document.querySelector('.ag-box[data-id="${id}"]'), p = document.querySelector('.ag-drawer');
  const all = [n, ...n.querySelectorAll('.ag-need')].map((e) => e.getBoundingClientRect());
  const edge = p.hidden ? o.width : p.getBoundingClientRect().left - o.left;
  const z = document.querySelector('.ag-controls').getBoundingClientRect(), under = Math.min(...all.map((r) => r.left)) < z.right - 0.5 && Math.max(...all.map((r) => r.bottom)) > z.top + 0.5;
  return { left: Math.min(...all.map((r) => r.left)) - o.left, right: Math.max(...all.map((r) => r.right)) - o.left, top: Math.min(...all.map((r) => r.top)) - o.top, bottom: Math.max(...all.map((r) => r.bottom)) - o.top, edge, tall: o.height, under, view: ${VIEW} }; })()`;
const free = (p) => p.left >= -0.5 && p.right <= p.edge + 0.5 && p.top >= -0.5 && p.bottom <= p.tall + 0.5 && !p.under;
const sameView = (a, b) => Math.abs(a.x - b.x) < 1.01 && Math.abs(a.y - b.y) < 1.01 && Math.abs(a.k - b.k) < 0.001;
// Clicks the middle of what is seen of the card.
const spotOf = (id) =>
  `(() => { const o = document.querySelector('.ag-cv').getBoundingClientRect(), n = document.querySelector('.ag-box[data-id="${id}"]'), r = n.getBoundingClientRect();
  for (const fy of [0.5, 0.25, 0.75]) for (const fx of [0.5, 0.25, 0.75, 0.1, 0.9]) { const x = r.left + r.width * fx, y = r.top + r.height * fy; if (x > o.left && x < o.right && y > o.top && y < o.bottom && n.contains(document.elementFromPoint(x, y)) && !document.elementFromPoint(x, y).closest('.ag-need')) return [x, y]; } return null; })()`;

const click = async (h, id) => {
  const at = await h.evaluate(spotOf(id));
  if (at) await h.click(at[0], at[1]);
  return !!at;
};
const shut = async (b) => {
  await b.press('.ag-dr-close');
  await sleep(700);
};

// What is wrong with the diagram's move, from where the card was, to beside the panel, and after the panel closed.
function badMove(was, is, back) {
  const bad = [];
  const wasFree = !was.under && [was.left, is.edge - was.right, was.top, is.tall - was.bottom].every((v) => v >= 0);
  if (!free(is)) bad.push('not free ' + JSON.stringify(is));
  if (wasFree && !sameView(was.view, is.view)) bad.push('moved though free');
  if (!wasFree && was.right > is.edge && is.view.k === was.view.k && is.edge - is.right > 40) bad.push('too far ' + (is.edge - is.right));
  if (!sameView(was.view, back.view)) bad.push('not back ' + JSON.stringify([was.view, back.view]));
  return { wasFree, bad };
}

// Opens these cards one after the other, fitted (k 0) or each at that zoom to the right of the middle and low.
async function openEach(h, b, { k, ids, w, tall, shot }, seen) {
  for (const id of ids) {
    if (k) await b.zoomTo(k, id, [w * 0.32, tall * 0.2]);
    const was = await b.E(PLACE(id));
    if (!(await click(h, id))) continue;
    await sleep(650);
    const is = await b.E(PLACE(id));
    if (shot && id === ids.at(-1)) {
      await h.move(4, 4, 1); // a picture makes the page think of the pointer at half its place
      await h.shot(shot);
    }
    await shut(b);
    const { wasFree, bad } = badMove(was, is, await b.E(PLACE(id)));
    seen[wasFree ? 'still' : 'covered']++;
    seen.wrong.push(...bad.map((t) => `${w} ${k} ${id}: ${t}`));
  }
}

async function checkBeside(h, b, theme) {
  const seen = { covered: 0, still: 0, wrong: /** @type {string[]} */ ([]) };
  for (const [w, tall] of [
    [1100, 720],
    [1440, 900],
    [1920, 1200],
    [800, 700],
    [1000, 420],
  ]) {
    await h.viewport(w, tall);
    await b.open('professional', theme);
    const all = await b.E(`[...document.querySelectorAll('.ag-box')].map((n) => n.dataset.id)`);
    await b.fit();
    const some = all.filter((_, i) => i % 4 === 0 || i > all.length - 4);
    await openEach(h, b, { k: 0, ids: some, w, tall, shot: `view-beside-${theme}-${w}` }, seen);
    for (const k of [0.4, 2.2]) await openEach(h, b, { k, ids: [all[0], all[4], all.at(-1)], w, tall, shot: '' }, seen);
  }
  h.check(
    'the card that is opened stands whole beside the panel, nothing moves for a free one, and on close the diagram is back',
    !seen.wrong.length && seen.covered > 10 && seen.still > 10,
    JSON.stringify({ ...seen, wrong: seen.wrong.slice(0, 5), n: seen.wrong.length }),
  );
}

async function checkSecond(h, b, theme) {
  const { E } = b;
  await h.viewport(1440, 900);
  await b.open('professional', theme);
  const ids = await E(`[...document.querySelectorAll('.ag-box')].map((n) => n.dataset.id)`);
  await b.zoomTo(1.8, ids.at(-1), [500, 0]);
  const set = await E(VIEW);
  await click(h, ids.at(-1));
  await sleep(700);
  const first = await E(VIEW);
  // Another card that is not whole beside the panel, but has something to click.
  let other = '';
  for (const id of ids.slice(0, -1)) {
    if (free(await E(PLACE(id))) || !(await E(spotOf(id)))) continue;
    other = id;
    break;
  }
  if (other) await click(h, other);
  await sleep(700);
  const is = await E(other ? PLACE(other) : PLACE(ids.at(-1)));
  await shut(b);
  const back = await E(VIEW);
  h.check(
    'a second card moves the diagram on, and on close it is back at the first place',
    !!other && !sameView(set, first) && !sameView(first, is.view) && free(is) && sameView(set, back),
    JSON.stringify({ other, set, first, second: is.view, back }),
  );
}

async function checkCorner(h, b, theme) {
  const { E } = b;
  await h.viewport(1440, 900);
  await b.open('professional', theme);
  const id = await E(`[...document.querySelectorAll('.ag-box')].map((n) => n.dataset.id).at(-1)`);
  const room = await E(
    `(() => { const o = document.querySelector('.ag-cv').getBoundingClientRect(), z = document.querySelector('.ag-controls').getBoundingClientRect(); return { w: o.width, h: o.height, x: z.right - o.left, y: z.top - o.top }; })()`,
  );
  await b.zoomTo(1, id);
  const size = await E(PLACE(id));
  const w = size.right - size.left,
    h1 = size.bottom - size.top;
  // Where the card's middle is put: its foot a little in the buttons, so up is the shorter way; then its side a
  // little over their end, so to the right is.
  const cases = {
    up: [Math.max(room.x / 2, w / 2 + 12), room.y + 10 - h1 / 2],
    right: [room.x - 10 + w / 2, room.h - 3 - h1 / 2],
  };
  const seen = {};
  let ok = true;
  for (const [way, [x, y]] of Object.entries(cases)) {
    await b.zoomTo(1, id, [x - room.w / 2, y - room.h / 2]);
    const was = await E(PLACE(id));
    await click(h, id);
    await sleep(700);
    const is = await E(PLACE(id));
    await h.shot(`view-corner-${way}-${theme}`);
    await shut(b);
    const back = await E(PLACE(id));
    const dx = is.view.x - was.view.x,
      dy = is.view.y - was.view.y;
    ok &&= was.under && free(is) && sameView(was.view, back.view) && (way === 'up' ? !dx && dy < 0 : dx > 0 && !dy);
    seen[way] = { under: [was.under, is.under], by: [dx, dy], back: sameView(was.view, back.view) };
  }
  h.check('a card under the zoom buttons is moved off them, the shorter way, and back on close', ok, JSON.stringify(seen));
  await checkGap(h, b);
}

// The same move in invented numbers, where one way would leave the card against the panel or the top, and
// where the card is too large for either way. The strip is 600 x 500, the buttons' corner at 200, 440; a gap is 12.
async function checkGap(h, b) {
  const got = await b.E(`import('/v3/beside.js').then(({ placeBeside }) => {
    const s = { w: 600, h: 500, corner: { x: 200, y: 440 } };
    const to = (x, y, w, tall) => placeBeside({ x, y, k: 1 }, { x: 0, y: 0, w, h: tall }, s);
    return {
      end: to(190, 380, 384, 100), // aside is shorter, and would leave 4 px at the strip's end
      top: to(10, 40, 100, 424), // up is shorter, and would leave 4 px at the top
      flush: to(190, 40, 384, 424), // neither way has room for the gap: the shorter one all the same
      large: to(10, 20, 500, 450), // too large for either way
    };
  })`);
  const { large } = got;
  const moved = [got.end, got.top, got.flush].map((v) => [v.x, v.y, v.k].join()).join(' ');
  h.check(
    "off the zoom buttons the gap stays at the strip's end and the top where there is room for it",
    moved === '190,328,1 212,40,1 212,40,1',
    JSON.stringify(got),
  );
  const box = { left: large.x, right: large.x + 500 * large.k, top: large.y, bottom: large.y + 450 * large.k };
  h.check(
    'a card too large to move either way is made smaller, to stand whole above the buttons',
    large.k < 1 && box.left >= 11.5 && box.right <= 588.5 && box.top >= 11.5 && box.bottom <= 428.5,
    JSON.stringify({ large, box }),
  );
}

// The first lanes only: a fitted view slides the cards that stay along, to the right.
const FEWER = `(body, which) => which === 'work' ? body : { ...body, lanes: body.lanes.slice(0, 3) }`;
// One more lane before the others: every card of a lane moves along the diagram.
const WIDER = `(body, which) => which === 'work' ? body : { ...body, lanes: [body.lanes[0], { ...body.lanes[1], name: 'Aardvark', tasks: [] }, ...body.lanes.slice(1)] }`;
const SAME = `(body) => body`;
// (Four more: the fitted demo team has room beside it for one, its cards being high.)
const MANY = `(body, which) => which === 'work' ? body : { ...body, lanes: [body.lanes[0], ...['Aardvark', 'Abbey', 'Acorn', 'Adder'].map((name) => ({ ...body.lanes[1], name, tasks: [] })), ...body.lanes.slice(1)] }`;

// A fitted view and the panel on a card that was free already, so that nothing was moved for it; then a
// reading takes lanes away, held, or within the moment after the release.
async function checkLanes(h, b, theme) {
  const { E } = b;
  const all = `Object.fromEntries([...document.querySelectorAll('.ag-box')].map((n) => { const r = n.getBoundingClientRect(); return [n.dataset.id, [r.left, r.right]]; }))`;
  await h.viewport(1440, 900);
  // The panel kept 700 px wide, so that cards in the middle stand near its edge.
  const fitAll = async () => {
    await b.open('professional', theme);
    await E(`(localStorage.setItem('agent-monitor.v3.agents.drawerW', '700'), location.reload(), true)`);
    await sleep(400);
    await h.until(READY, 25000);
    await sleep(700);
    h.pointer = null;
    await b.fit();
  };
  await fitAll();
  const before = await E(all);
  await b.change(FEWER);
  const after = await E(all);
  // The card: free beside the panel now, and past its edge once the view has fitted fewer lanes.
  const edge = await E(`document.querySelector('.ag-cv').getBoundingClientRect().right - 700`);
  const id = Object.keys(after)
    .filter((i) => before[i] && before[i][1] < edge - 20 && after[i][1] > edge + 20)
    .at(0);
  const what = 'lanes gone while held or just let go: a card that was free beside the panel is free again, as without a hold';
  if (!id) {
    h.check(what, false, 'no card goes past the edge as lanes go: ' + JSON.stringify({ edge, before, after }));
    return;
  }
  const seen = {};
  for (const when of ['no hold', 'held', 'just let go']) {
    await fitAll();
    const fitted = await E(VIEW);
    await click(h, id);
    await sleep(700);
    const open = { card: await E(PLACE(id)), view: await E(VIEW) };
    const at = await E(
      `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + 12, r.top + r.height / 2]; })()`,
    );
    if (when !== 'no hold') {
      await h.move(at[0], at[1], 2);
      await h.mouse('mousePressed', at[0], at[1]);
      if (when === 'just let go') await h.mouse('mouseReleased', at[0], at[1]);
    }
    await b.change(FEWER);
    if (when === 'held') await h.mouse('mouseReleased', at[0], at[1]);
    await sleep(1200);
    const end = await E(PLACE(id));
    seen[when] = { still: sameView(fitted, open.view), was: free(open.card), free: free(end), right: end.right, edge: end.edge };
  }
  h.check(
    what,
    Object.values(seen).every((s) => s.still && s.was && s.free),
    JSON.stringify({ id, ...seen }),
  );
}

// The window made smaller while the diagram is held: a fitted view, a view the owner moved, and a card
// beside the panel. Nothing moves until it is let go; then each does what it does for that change at once.
async function checkSmaller(h, b, theme) {
  const { E } = b;
  const room = () => E(`(() => { const n = document.querySelector('.ag-cv'); return [n.clientWidth, n.clientHeight]; })()`);
  const at = () =>
    E(`(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + 12, r.top + r.height / 2]; })()`);
  const seen = {};
  for (const what of ['fitted', 'moved', 'card']) {
    await h.viewport(1440, 900);
    await b.open('professional', theme);
    await b.fit();
    let id = '';
    if (what === 'moved') await b.zoomTo(1);
    if (what === 'card') {
      id = await E(`[...document.querySelectorAll('.ag-box')].map((n) => n.dataset.id).at(-1)`);
      await b.zoomTo(1, id, [500, 0]);
      await click(h, id);
      await sleep(700);
    }
    const [x, y] = await at();
    await h.move(x, y, 2);
    await h.mouse('mousePressed', x, y);
    const was = { view: await E(VIEW), room: await room() };
    await h.viewport(1100, 720);
    await sleep(500);
    const held = await E(VIEW);
    await h.mouse('mouseReleased', x, y);
    await sleep(150);
    const after = await E(VIEW);
    await sleep(1200);
    seen[what] = { was, held, after, last: await E(VIEW), room: await room() };
    if (what === 'card') seen[what].card = await E(PLACE(id));
  }
  const stayed = Object.values(seen).every((s) => sameView(s.was.view, s.held) && sameView(s.was.view, s.after));
  const { moved, fitted, card } = seen;
  // The moved view keeps its zoom and its middle.
  const middle = {
    k: moved.was.view.k,
    x: moved.was.view.x + (moved.room[0] - moved.was.room[0]) / 2,
    y: moved.was.view.y + (moved.room[1] - moved.was.room[1]) / 2,
  };
  h.check(
    'a smaller window moves nothing while the diagram is held nor right after; let go, the view makes up for it',
    stayed && !sameView(fitted.was.view, fitted.last) && sameView(middle, moved.last) && free(card.card),
    JSON.stringify({ ...seen, middle }),
  );
}

// The size of the diagram's window.
const ROOM = `(() => { const n = document.querySelector('.ag-cv'); return [n.clientWidth, n.clientHeight]; })()`;
// The diagram's window made 300 px narrower from within the page, after so many ms; the view two frames later.
const narrow = (ms) =>
  `new Promise((done) => setTimeout(() => { document.querySelector('.ag-canvas').style.right = '300px'; requestAnimationFrame(() => requestAnimationFrame(() => done(${VIEW}))); }, ${ms}))`;
// Where a place of the view goes in a zoom by 1.3 about `mid`.
const about = (v, mid) => mid - (mid - v) * 1.3;

// What the steps of a waiting change work on.
function lateBench(h, b, theme) {
  const { E } = b;
  const key = (k) =>
    E(`document.querySelector('.ag-cv').dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true }))`);
  const smaller = async (w, tall) => {
    await h.viewport(w, tall);
    await h.until(`${ROOM}[0] < ${w} && ${ROOM}[1] < ${tall}`, 3000);
    await E(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))`);
  };
  // A moved view at 1440 x 900, held at its left edge; what it has to be once the room is another one.
  const start = async () => {
    await h.viewport(1440, 900);
    await b.open('professional', theme);
    await b.fit();
    await b.zoomTo(1);
    const [x, y] = await E(
      `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + 12, r.top + r.height / 2]; })()`,
    );
    await h.move(x, y, 2);
    await h.mouse('mousePressed', x, y);
    const view = await E(VIEW),
      room = await E(ROOM);
    const middle = async () => {
      const now = await E(ROOM);
      return { k: view.k, x: view.x + (now[0] - room[0]) / 2, y: view.y + (now[1] - room[1]) / 2, w: now[0], h: now[1] };
    };
    return { view, middle, release: () => h.mouse('mouseReleased', x, y) };
  };
  return { h, b, E, key, smaller, start };
}

async function twiceSmaller({ E, smaller, start }) {
  const twice = await start();
  await smaller(1300, 820);
  await smaller(1100, 720);
  await twice.release();
  await sleep(1200);
  return { want: await twice.middle(), got: await E(VIEW) };
}

// Right after the release the page itself makes the room smaller, well within the half second.
async function smallerAfterRelease({ E, start }) {
  const after = await start();
  await after.release();
  const seen = { still: sameView(after.view, await E(narrow(0))) };
  await sleep(1200);
  return Object.assign(seen, { want: await after.middle(), got: await E(VIEW) });
}

// A zoom by a key right after the release goes about the middle of the new room.
async function keyZoomAfterRelease({ E, key, smaller, start }) {
  const zoom = await start();
  await smaller(1100, 720);
  await zoom.release();
  await key('+');
  await sleep(1200);
  const m = await zoom.middle();
  return { want: { k: m.k * 1.3, x: about(m.x, m.w / 2), y: about(m.y, m.h / 2) }, got: await E(VIEW) };
}

// The room changes while a zoom is on its way: it ends as far aside as the middle has gone.
async function zoomUnderWay({ b, E, start }) {
  const way = await start();
  await way.release();
  await sleep(900);
  const [w0, h0] = await E(ROOM);
  await b.E(`document.querySelector('.ag-btn[aria-label="Zoom in"]').click()`);
  const then = await E(narrow(60));
  await sleep(1200);
  const [w1] = await E(ROOM);
  return {
    under: then.k < 1.29 && w1 < w0,
    want: { k: 1.3, x: about(way.view.x, w0 / 2) + (w1 - w0) / 2, y: about(way.view.y, h0 / 2) },
    got: await E(VIEW),
  };
}

// Fit is made for the new room already: an arrow key after it moves that far and no farther.
async function arrowAfterFit({ E, key, smaller, start }) {
  const fitted = await start();
  await smaller(1100, 720);
  await fitted.release();
  await key('f');
  await key('ArrowLeft');
  const arrow = await E(VIEW);
  await sleep(1200);
  return { want: arrow, got: await E(VIEW) };
}

// What else can come while a change of the window waits: a second one, a release before it, and the owner's
// own next move in the half second after the release. The view has its zoom and its middle in the end, and
// what the owner did is done in the new room.
async function checkLate(h, b, theme) {
  const c = lateBench(h, b, theme);
  const seen = {};
  seen.twice = await twiceSmaller(c);
  seen.after = await smallerAfterRelease(c);
  seen.zoom = await keyZoomAfterRelease(c);
  seen.way = await zoomUnderWay(c);
  seen.fit = await arrowAfterFit(c);

  h.check(
    'a change of the window that waits: two are made up for together, and one from right after the release',
    sameView(seen.twice.want, seen.twice.got) && seen.after.still && sameView(seen.after.want, seen.after.got),
    JSON.stringify({ twice: seen.twice, after: seen.after }),
  );
  h.check(
    'a zoom under way when the window changes ends about the same place, not where it would have without the change',
    seen.way.under && sameView(seen.way.want, seen.way.got),
    JSON.stringify(seen.way),
  );
  h.check(
    'what the owner does before it is made up for is done in the new room, and nothing moves it after',
    sameView(seen.zoom.want, seen.zoom.got) && sameView(seen.fit.want, seen.fit.got),
    JSON.stringify({ zoom: seen.zoom, fit: seen.fit }),
  );
  await checkLateStep(h, b, theme);
}

// A view nobody moved, held while the window gets smaller, and a zoom before the wait after the release
// ends: a wheel step or the + key, sent by the page itself as the release reaches it. With a card open the
// diagram stands beside its panel.
async function checkLateStep(h, b, theme) {
  const { E } = b;
  const MIDDLE = `(() => { const n = document.querySelector('.ag-cv'); return [n.clientWidth / 2, n.clientHeight / 2]; })()`;
  const WHEEL = `cv.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, metaKey: true, deltaY: -100, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }))`;
  const PLUS = `cv.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true }))`;
  // A bare place of the diagram, one that the smaller window has too.
  const EMPTY = `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect();
    for (let y = r.top + 40; y < 600; y += 20) for (let x = r.left + 12; x < 700; x += 20) { const n = document.elementFromPoint(x, y); if (n.closest('.ag-cv') && !n.closest('.ag-box, .ag-llabel, .ag-hit, .ag-controls')) return [x, y]; }
    return null; })()`;
  const zoomed = (v, k, [mx, my]) => ({ k: v.k * k, x: mx - (mx - v.x) * k, y: my - (my - v.y) * k });
  const run = async (panel, send) => {
    await h.viewport(1440, 900);
    await b.open('professional', theme);
    await b.fit();
    const fitted = await E(VIEW);
    if (panel) {
      await click(h, await E(`[...document.querySelectorAll('.ag-box')].map((n) => n.dataset.id).at(-1)`));
      await sleep(900);
    }
    const [x, y] = await E(EMPTY);
    await h.move(x, y, 2);
    await h.mouse('mousePressed', x, y);
    await h.viewport(1100, 720);
    await h.until(`document.querySelector('.ag-cv').clientWidth < 1100`, 3000);
    await sleep(100);
    const held = await E(VIEW);
    await E(`(() => { window.__step = null; addEventListener('pointerup', () => {
      const cv = document.querySelector('.ag-cv'), r = cv.getBoundingClientRect(), got = { seen: ${VIEW} };
      ${send};
      got.at = ${VIEW};
      setTimeout(() => { got.done = ${VIEW}; window.__step = got; }, 450);
    }, { once: true }); })()`);
    await h.mouse('mouseReleased', x, y);
    await h.until(`!!window.__step`, 5000);
    await sleep(900);
    return { fitted, held, ...(await E(`window.__step`)), last: await E(VIEW), middle: await E(MIDDLE) };
  };
  const byWheel = Math.exp(100 * 0.0016);
  for (const [name, send, by] of [
    ['a wheel step', WHEEL, byWheel],
    ['the + key', PLUS, 1.3],
  ]) {
    const got = await run(true, send);
    const want = zoomed(got.held, by, got.middle);
    h.check(
      `beside a panel, ${name} before the change is made up for starts from what is seen: no jump, and nothing moves it after`,
      !sameView(got.fitted, got.held) && sameView(got.seen, got.held) && sameView(got.done, want) && sameView(got.last, want),
      JSON.stringify({ ...got, want }),
    );
  }
  const made = await run(false, '');
  const stepped = await run(false, WHEEL);
  const expected = zoomed(made.last, byWheel, stepped.middle);
  h.check(
    'a wheel step before the change is made up for is a step from the zoom of the new room, not of the old one',
    Math.abs(made.last.k - made.held.k) > 0.02 && sameView(stepped.at, expected) && sameView(stepped.last, expected),
    JSON.stringify({ held: made.held, made: made.last, got: stepped, want: expected }),
  );
}

// The last card opened beside the panel, and what the diagram is told of the pointer from then on (__told).
async function openLast(h, b, theme) {
  await b.open('professional', theme);
  const id = await b.E(`[...document.querySelectorAll('.ag-box')].map((n) => n.dataset.id).at(-1)`);
  await b.zoomTo(1, id, [500, 0]);
  await click(h, id);
  await sleep(700);
  await b.E(
    `(() => { window.__told = []; const cv = document.querySelector('.ag-cv'); for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'mousedown', 'mouseup']) cv.addEventListener(t, () => __told.push(t), true); })()`,
  );
  return id;
}

// A place on the empty left of the diagram.
const leftOf = (b) =>
  b.E(`(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + 40, r.top + r.height / 2]; })()`);

// The other ways a hold ends: two fingers lifted one after the other, and a pointer the browser cancels.
async function checkEndings(h, b, theme) {
  const { E } = b;
  await h.viewport(1440, 900);
  const [x, y] = await leftOf(b);
  const touch = (type, ...ids) => h.page('Input.dispatchTouchEvent', { type, touchPoints: ids.map((id) => ({ x: x + id * 60, y, id })) });
  const fingers = (on) => h.page('Emulation.setTouchEmulationEnabled', { enabled: on, maxTouchPoints: 5 });
  // The cancelled finger goes first: a touch sent after the pinch reached the page as no event.
  const ways = {
    cancel: {
      hold: async () => {
        await fingers(true);
        await touch('touchStart', 0);
      },
      end: async () => {
        await touch('touchCancel');
        await fingers(false);
      },
      told: 'pointerdown,pointercancel',
    },
    pinch: {
      hold: async () => {
        await fingers(true);
        await touch('touchStart', 0);
        await touch('touchStart', 0, 1);
      },
      // The second finger goes: one still holds. Then that one.
      half: () => touch('touchMove', 0),
      end: async () => {
        await touch('touchEnd');
        await fingers(false);
      },
      told: 'pointerdown,pointerdown,pointerup,pointerup',
    },
  };
  for (const [name, way] of Object.entries(ways)) {
    const id = await openLast(h, b, theme);
    await way.hold();
    await sleep(100);
    const down = await E(VIEW);
    await b.change(WIDER);
    let half = down;
    if (way.half) {
      await way.half();
      await sleep(900);
      half = await E(VIEW);
    }
    const covered = !free(await E(PLACE(id)));
    await way.end();
    await sleep(150);
    const after = await E(VIEW);
    await sleep(1200);
    const end = await E(PLACE(id)),
      told = (await E(`__told`)).filter((t) => t.startsWith('pointer')).join();
    h.check(
      `${name}: nothing moves until the last finger's hold has ended; then the card is made free`,
      covered && sameView(down, half) && sameView(down, after) && free(end) && told === way.told,
      JSON.stringify({ covered, down, half, after, end, told }),
    );
  }
}

// A press whose release is never told, ended by the next one, on a zoom button; also with a click from the
// keyboard in between, which has no place and so no press.
async function checkUnheard(h, b, theme) {
  const { E } = b;
  const [x, y] = await leftOf(b);
  for (const between of ['', 'a key']) {
    await openLast(h, b, theme);
    await b.fit();
    const fitted = await E(VIEW);
    await E(`__told.length = 0`);
    await h.move(x, y, 2);
    await h.mouse('mousePressed', x, y);
    if (between) await E(`document.querySelector('.ag-cv').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))`);
    const [bx, by] = await h.center('.ag-btn[aria-label="Zoom in"]');
    await h.mouse('mousePressed', bx, by);
    const told = (await E(`__told`)).filter((t) => t.startsWith('mouse')).join();
    await sleep(700);
    await b.change(MANY);
    await sleep(700);
    const read = await E(VIEW);
    h.check(
      'a press whose release is never told holds the diagram no longer once another press follows' +
        (between && ', nor with a click from the keyboard between them'),
      told === 'mousedown,mousedown' && !sameView(fitted, read),
      JSON.stringify({ told, fitted, read }),
    );
    await h.mouse('mouseReleased', bx, by);
    h.pointer = [bx, by];
  }
}

// Presses on the empty left of the diagram, drags a little and keeps holding; gives the release.
async function holdEmpty(h, b, finger) {
  const [x, y] = await leftOf(b);
  if (finger) {
    await h.page('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const touch = (type, dx) => h.page('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }] });
    await touch('touchStart', 0);
    for (const dx of [-10, -20]) await touch('touchMove', dx);
    return async () => {
      await touch('touchEnd', -20);
      await h.page('Emulation.setTouchEmulationEnabled', { enabled: false });
    };
  }
  await h.move(x, y, 2);
  await h.mouse('mousePressed', x, y);
  for (const dx of [-10, -20]) await h.mouse('mouseMoved', x + dx, y, { buttons: 1 });
  return async () => {
    await h.mouse('mouseReleased', x - 20, y);
    h.pointer = [x - 20, y];
  };
}

// A card opened beside the panel, then held; the readings come meanwhile.
async function heldThrough(h, b, theme, finger, readings) {
  const { E } = b;
  await b.open('professional', theme);
  const id = await E(`[...document.querySelectorAll('.ag-box')].map((n) => n.dataset.id).at(-1)`);
  await b.zoomTo(1, id, [500, 0]);
  await click(h, id);
  await sleep(700);
  const release = await holdEmpty(h, b, finger);
  await sleep(100);
  const down = await E(VIEW);
  for (const r of readings) await b.change(r);
  const during = [await E(VIEW), await E(PLACE(id))];
  await release();
  await sleep(150);
  const after = await E(VIEW);
  await sleep(1200);
  return { down, during: during[0], after, last: await E(VIEW), card: during[1], end: await E(PLACE(id)) };
}

async function checkHeldCard(h, b, theme) {
  for (const finger of [false, true]) {
    const got = await heldThrough(h, b, theme, finger, [WIDER]);
    h.check(
      `${finger ? 'finger' : 'mouse'}: a reading moves nothing while the diagram is held nor right after; let go, the card is made free`,
      !free(got.card) && sameView(got.down, got.during) && sameView(got.down, got.after) && free(got.end),
      JSON.stringify(got),
    );
  }
  const undone = await heldThrough(h, b, theme, false, [WIDER, SAME]);
  h.check(
    'what is no longer needed once the diagram is let go is not done',
    free(undone.card) && sameView(undone.down, undone.last),
    JSON.stringify(undone),
  );
}

// A view nobody moved, pressed without a drag: it does not fit anew under the pointer either.
async function checkHeldFit(h, b, theme) {
  const { E } = b;
  const view = () => E(VIEW);
  await b.open('professional', theme);
  await b.fit();
  const fitted = await view();
  const at = await E(
    `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + 12, r.top + r.height / 2]; })()`,
  );
  await h.move(at[0], at[1], 2);
  await h.mouse('mousePressed', at[0], at[1]);
  await b.change(MANY);
  const during = await view();
  await h.mouse('mouseReleased', at[0], at[1]);
  await sleep(150);
  const after = await view();
  await sleep(1200);
  const last = await view();
  h.check(
    'a fitted view stays put while it is held, and fits once let go',
    sameView(fitted, during) && sameView(fitted, after) && !sameView(fitted, last),
    JSON.stringify({ fitted, during, after, last }),
  );
}

async function checkHeld(h, b, theme) {
  await h.viewport(1440, 900);
  await checkHeldCard(h, b, theme);
  await checkHeldFit(h, b, theme);
  await checkLanes(h, b, theme);
  await checkSmaller(h, b, theme);
  await checkEndings(h, b, theme);
  await checkUnheard(h, b, theme);
}

async function checkFollow(h, b, theme) {
  await h.viewport(1440, 900);
  await b.open('professional', theme);
  const last = await b.E(`[...document.querySelectorAll('.ag-box')].map((n) => n.dataset.id).at(-1)`);
  await checkWider(h, b, theme, last);
  await checkOwner(h, b, last);
}

// The panel's left edge dragged by dx: where the card stands before the release and after.
async function dragPanel(h, E, last, dx) {
  const [x, y] = await E(
    `(() => { const r = document.querySelector('.ag-dr-resize').getBoundingClientRect(), d = document.querySelector('.ag-drawer').getBoundingClientRect(); return [d.left - 4, r.top + r.height / 2]; })()`,
  );
  await h.move(x, y, 2);
  await h.mouse('mousePressed', x, y);
  for (let i = 1; i <= 8; i++) {
    await h.mouse('mouseMoved', x + (dx * i) / 8, y, { buttons: 1 });
    await sleep(16);
  }
  await sleep(50);
  const during = await E(PLACE(last));
  await h.mouse('mouseReleased', x + dx, y);
  h.pointer = [x + dx, y];
  await sleep(500);
  return [during, await E(PLACE(last))];
}

// The panel made wider, by the pointer and by a key, and narrower again.
async function checkPanelWidths(h, E, theme, last, read) {
  const [during, wide] = await dragPanel(h, E, last, -200);
  h.check(
    'as the panel is made wider the card stays beside it',
    free(during) && free(wide) && wide.edge < read.edge - 150,
    JSON.stringify([during, wide]),
  );
  await h.shot(`view-beside-wide-${theme}-1440`);
  const [, back] = await dragPanel(h, E, last, 150);
  h.check('nothing moves as it is made narrower: the card is free', sameView(wide.view, back.view), JSON.stringify([wide.view, back.view]));
  await E(`document.querySelector('.ag-dr-resize').focus()`);
  await h.key('End');
  await sleep(700);
  const end = await E(PLACE(last));
  h.check('a key that makes it as wide as it gets moves the card along', free(end) && end.edge < back.edge, JSON.stringify(end));
}

async function checkSmoothMove(h, E, last) {
  // Smoothly: many small steps, one way.
  await E(
    `(() => { window.__xs = []; const go = () => { __xs.push(${VIEW}.x); if (__xs.length < 60) requestAnimationFrame(go); }; requestAnimationFrame(go); })()`,
  );
  await click(h, last);
  await sleep(1300);
  const xs = await E(`__xs`);
  const steps = xs
    .slice(1)
    .map((x, i) => x - xs[i])
    .filter((d) => d);
  h.check(
    'it goes smoothly, one way, over many frames',
    steps.length > 6 && steps.every((d) => d < 0.6) && Math.max(...steps.map(Math.abs)) < Math.abs(xs.at(-1) - xs[0]) * 0.5,
    JSON.stringify(steps.map((d) => Math.round(d))),
  );
}

async function checkWider(h, b, theme, last) {
  const { E } = b;
  await b.zoomTo(1, last, [500, 0]);
  const set = await E(VIEW);
  await checkSmoothMove(h, E, last);
  await b.change(`(body) => body`);
  const read = await E(PLACE(last));
  h.check('a new reading leaves the card beside the panel', free(read), JSON.stringify(read));
  await checkPanelWidths(h, E, theme, last, read);
  await h.viewport(1100, 720);
  await sleep(700);
  const small = await E(PLACE(last));
  h.check('in a smaller window the card is still beside it', free(small), JSON.stringify(small));
  await h.viewport(1440, 900);
  await sleep(700);
  await E(`document.querySelector('.ag-dr-resize').focus()`);
  await h.key('Enter');
  await sleep(500);
  await shut(b);
  const home = await E(VIEW);
  h.check('and on close the diagram is where it was before all that', sameView(set, home), JSON.stringify([set, home]));
}

async function checkOwner(h, b, last) {
  const { E } = b;
  const world = () => E(VIEW);
  // The owner moves the diagram meanwhile: it is left there.
  await b.zoomTo(1, last, [500, 0]);
  await click(h, last);
  await sleep(700);
  const [x, y] = await E(
    `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + 30, r.top + r.height / 2]; })()`,
  );
  await h.move(x, y, 2);
  await h.mouse('mousePressed', x, y);
  await h.mouse('mouseMoved', x + 40, y + 30, { buttons: 1 });
  await h.mouse('mouseMoved', x + 80, y + 60, { buttons: 1 });
  await h.mouse('mouseReleased', x + 80, y + 60);
  h.pointer = [x + 80, y + 60];
  await sleep(400);
  const dragged = await world();
  await shut(b);
  const left = await world();
  h.check('moved by the owner meanwhile, it stays where the owner put it', sameView(dragged, left), JSON.stringify([dragged, left]));

  // A view that fits by itself stays one, and what is kept for the next start is not the place beside the panel.
  await b.fit();
  const home = await world();
  await click(h, last);
  await sleep(1200);
  const kept = await E(`localStorage.getItem('agent-monitor.agents.view3')`);
  await b.change(`(body) => body`);
  const fitted = await E(PLACE(last));
  await shut(b);
  const back = await world();
  h.check(
    'a fitted view makes room too, keeps it through a reading, is not kept as moved, and is back on close',
    free(fitted) && [null, 'null'].includes(kept) && sameView(home, back),
    JSON.stringify({ fitted, kept, home, back }),
  );
  // Back from a document the panel led to, the diagram is where it was.
  await click(h, last);
  await sleep(700);
  await E(`document.querySelector('.ag-dr-doc').click()`);
  await sleep(900);
  await E(`history.back()`);
  await sleep(900);
  const again = await world();
  h.check('back from the document the panel opened, the diagram is where it was', sameView(home, again), JSON.stringify([home, again]));
}

const NAMES = `(() => { const slimes = document.querySelector('.ag-cv').dataset.skin === 'slimes', kinds = {};
  for (const n of document.querySelectorAll('.ag-box')) {
    const name = n.querySelector(slimes ? '.sl-name' : '.ag-name'), of = (kinds[n.dataset.type] ||= { sizes: [], cut: [], out: 0 });
    const size = getComputedStyle(name).fontSize;
    if (name.textContent === ${JSON.stringify(LONG)}) of.long = parseFloat(size);
    else of.sizes.push(size);
    if (name.scrollWidth > name.clientWidth) of.cut.push(name.textContent);
    if (name.getBoundingClientRect().right > n.getBoundingClientRect().right) of.out++;
    of.dots = getComputedStyle(name).textOverflow;
  }
  return Object.fromEntries(Object.entries(kinds).map(([t, k]) => [t, { ...k, sizes: [...new Set(k.sizes)] }])); })()`;

// What is wrong with the names of one kind of card.
function badKind(kind, s) {
  const bad = [];
  if (s.sizes.length !== 1) bad.push(`${kind} ${s.sizes}`);
  if (s.out || s.dots !== 'ellipsis') bad.push(`${kind} out of the card`);
  if (s.cut.some((n) => n !== LONG)) bad.push(`${kind} cut ${s.cut}`);
  return bad;
}

// What is wrong with the names at this zoom; `long`: one coordinator has the very long name.
function badNames(got, k, long) {
  const bad = Object.entries(got).flatMap(([kind, s]) => badKind(kind, s));
  const { cut, sizes } = got.coordinator;
  if (cut.includes(LONG) !== long) bad.push('the very long name is not cut');
  if (long && got.coordinator.long !== parseFloat(sizes[0])) bad.push(`the very long name ${got.coordinator.long}, the others ${sizes}`);
  return bad.map((t) => k + ' ' + t);
}

async function checkNames(h, b, theme) {
  const rename = `(body, which) => { if (which === 'pipeline') { const l = body.lanes.filter((x) => x.kind !== 'orchestrator'); l[1].name = 'Northwest'; l[2].name = ${JSON.stringify(LONG)}; } return body; }`;
  await h.viewport(1440, 900);
  for (const look of ['professional', 'slimes']) {
    await b.open(look, theme);
    const wrong = [],
      seen = {};
    for (const long of [false, true]) {
      if (long) await b.change(rename);
      for (const k of [0.25, 0.35, 0.45, 0.54, 0.8, 1, 1.5, 2.2]) {
        await b.fit();
        await b.zoomTo(k);
        const got = await b.E(NAMES);
        wrong.push(...badNames(got, k, long));
        seen[k + (long ? ' long' : '')] = Object.values(got)
          .map((s) => s.sizes.join('/'))
          .join(' ');
        if ([0.35, 0.45, 0.8].includes(k)) await h.shot(`view-names-${look}-${theme}-${k * 100}${long ? '-long' : ''}`);
      }
    }
    h.check(
      `${look}: the names of all cards of a kind have one size at every zoom, and one very long name is cut`,
      !wrong.length,
      JSON.stringify({ wrong: wrong.slice(0, 6), seen }),
    );
  }
}

// The last 10 px of every line that ends in an arrow, from the tip back, in px of the diagram.
const ENDS = `(() => { const bad = []; let n = 0;
  const radius = parseFloat(getComputedStyle(document.querySelector('.ag-box')).borderBottomLeftRadius);
  const at = [...document.querySelectorAll('.ag-box')].map((b) => ({ type: b.dataset.type, x: b.offsetLeft, y: b.offsetTop, w: b.offsetWidth, h: b.offsetHeight }));
  for (const a of document.querySelectorAll('.ag-arrow')) {
    const [, x, y] = /translate\\(([\\d.-]+) ([\\d.-]+)\\)/.exec(a.getAttribute('transform')).map(Number), type = a.dataset.type;
    const ends = [...document.querySelectorAll('.ag-link[data-type="' + type + '"]')].flatMap((p) => { const len = p.getTotalLength(); return [[p, 0, 1], [p, len, -1]]; });
    const [p, from, dir] = ends.sort((m, k) => { const d = ([q, s]) => { const e = q.getPointAtLength(s); return Math.hypot(e.x - x, e.y - y); }; return d(m) - d(k); })[0];
    n++;
    let off = 0;
    for (let s = 0; s <= 8; s += 0.5) off = Math.max(off, Math.abs(p.getPointAtLength(from + dir * s).x - x));
    if (off > 0.25) bad.push(type + ' bends ' + off.toFixed(1) + ' px before its arrow');
    const card = at.find((c) => x > c.x && x < c.x + c.w && Math.abs((type === 'order' ? c.y : c.y + c.h) - y) < 1.5);
    if (!card) bad.push(type + ' ends at no card');
    else if (x - 4 < card.x + radius || x + 4 > card.x + card.w - radius) bad.push(type + ' ends at a round corner, ' + Math.round(x - card.x));
    // Nor a little step to the side on the way: a turn is a whole one or none.
    const other = p.getPointAtLength(from ? 0 : p.getTotalLength()), by = Math.abs(other.x - x);
    if (by > 0.25 && by < 12) bad.push('a step of ' + by.toFixed(1) + ' px');
  }
  return { bad: [...new Set(bad)], n }; })()`;

async function checkEnds(h, b, theme) {
  await h.viewport(1440, 900);
  for (const look of ['professional', 'slimes']) {
    await b.open(look, theme);
    const wrong = [];
    let arrows = 0;
    for (let n = 1; n <= 12; n++) {
      const d = linesData({}, { vault: {} }, n);
      await b.change(
        `(body, which) => which === 'pipeline' ? { ...body, lanes: ${JSON.stringify(d.pipeline.lanes)} } : { ...body, vault: { ...body.vault, pending: ${JSON.stringify(d.work.vault.pending)} } }`,
      );
      const got = await b.E(ENDS);
      arrows += got.n;
      if (got.bad.length || got.n !== 2 * n) wrong.push(n + ': ' + got.bad.slice(0, 3).join('; ') + ' of ' + got.n);
      if (n !== 5) continue;
      await b.zoomTo(2.2, 'orchestrator', [0, -150]);
      await h.shot(`view-lines-${look}-${theme}-220`);
      await b.fit();
      await h.shot(`view-lines-${look}-${theme}`);
    }
    h.check(
      `${look}: every line runs straight into its arrow, at the straight part of the card's edge`,
      !wrong.length && arrows === 156,
      JSON.stringify(wrong.slice(0, 5)),
    );
  }
}

// Markup, a style, a percent sign and a slash in a name: words on the card, in the panel, on its page and in
// its address, and nothing else.
const HOSTILE = '"><img src=x onerror="window.hurt=1"></svg><style>.ag-cv{display:none}</style>50% <b>&amp;/..';

const HOSTILE_LANE = `(body, which) => { if (which === 'pipeline') { const l = body.lanes.filter((x) => x.kind !== 'orchestrator')[1]; l.name = ${JSON.stringify(HOSTILE)}; for (const t of l.tasks || []) t.title = l.name; } return body; }`;
const MADE = `document.querySelectorAll('.ag-stage img, .ag-stage style, .ag-stage script, .ag-stage [onerror]').length`;
const same = (got, want) => JSON.stringify(got) === JSON.stringify(want);

async function hostileIn(h, b, look, theme) {
  const { E } = b;
  await b.open(look, theme);
  const made = await E(MADE);
  await b.change(HOSTILE_LANE);
  await b.fit();
  const card = await E(
    `(() => { const n = [...document.querySelectorAll('.ag-box')].find((x) => x.dataset.id === ${JSON.stringify('c:' + HOSTILE)}), name = [...n.querySelectorAll('.ag-name, .sl-name')].find((x) => x.offsetWidth), r = name.getBoundingClientRect(), o = n.getBoundingClientRect(); return { text: name.textContent, inside: r.left >= o.left - 1 && r.right <= o.right + 1 && r.top >= o.top - 1 && r.bottom <= o.bottom + 1, href: n.querySelector('.ag-open').getAttribute('href') }; })()`,
  );
  h.check(
    `${look}: a name made of markup is words on its card, in its place, with its own address`,
    same(card, { text: HOSTILE, inside: true, href: '#/agents/coordinator/' + encodeURIComponent(HOSTILE) }),
    JSON.stringify(card),
  );
  await click(h, 'c:' + HOSTILE.replaceAll('"', '\\\\"'));
  await sleep(700);
  if (look === 'professional') {
    const panel = await E(`document.querySelector('.ag-drawer:not([hidden]) h2')?.textContent`);
    h.check('professional: its panel says it as words', panel === HOSTILE, JSON.stringify(panel));
    await b.press('.ag-dr-doc');
    await sleep(700);
  }
  const page = await E(
    `({ doc: !document.querySelector('.ag-doc').hidden, title: document.querySelector('.ag-title').textContent, made: ${MADE}, hurt: 'hurt' in window })`,
  );
  await h.shot(`view-hostile-${look}-${theme}`);
  h.check(
    `${look}: its page opens and says it as words: nothing of it is made or run`,
    same(page, { doc: true, title: HOSTILE, made, hurt: false }),
    JSON.stringify(page),
  );
}

async function checkHostile(h, b, theme) {
  await h.viewport(1440, 900);
  for (const look of ['professional', 'slimes']) await hostileIn(h, b, look, theme);
  // An address that is escaped wrongly is read as it is written; the page goes on.
  await b.open('professional', theme);
  const read = [];
  for (const address of ['#/agents/coordinator/%', '#/agents/%E0%A4%A', '#/agents/coordinator/100%25', '#/agents']) {
    await b.E(`location.hash = ${JSON.stringify(address)}`);
    await sleep(500);
    read.push(await b.E(`document.querySelector('.ag-doc').hidden ? 'diagram' : document.querySelector('.ag-title').textContent`));
  }
  h.check(
    'an address that is escaped wrongly opens what it says, or the diagram',
    same(read, ['Coordinator %', 'diagram', 'Coordinator 100%', 'diagram']),
    JSON.stringify(read),
  );
}

// Lists and entries of wrong shapes, one level down in both answers: what is good is still drawn and said, and
// no card and no count is made of a lane without a name or a task without an id.
const WRONG_SHAPES = `(body, which) => { const bad = [null, 0, 'x', []];
  if (which === 'work') return { ...body, vault: { ...body.vault, pending: [...bad, ...(body.vault?.pending || [])], passes: 'x' } };
  const asks = { state: 'needs_owner', needs_owner: { question: 'Which?' } };
  return { ...body, lanes: [...bad, {}, { kind: 'coordinator', tasks: [] }, ...body.lanes.map((l, i) => ({ ...l, projects: {}, tasks: [...bad, {}, asks, ...(l.tasks || []).map((t) => ({ ...t, steps: [...bad, {}, ...(t.steps || [])], children: 'x', needs_owner: t.needs_owner && { ...t.needs_owner, options: {} } }))] }))] }; }`;
const DRAWN = `({ ids: [...document.querySelectorAll('.ag-box')].map((n) => n.dataset.id).sort(), count: document.querySelector('.ag-count').textContent,
  open: [...document.querySelectorAll('.ag-box[data-id^="c:"]')].map((n) => n.dataset.id + ' ' + n.querySelector('.ag-stack')?.getAttribute('aria-label')).sort() })`;

async function checkShapes(h, b, theme) {
  await h.viewport(1440, 900);
  for (const look of ['professional', 'slimes']) {
    await b.open(look, theme);
    const was = await b.E(DRAWN);
    await b.change(WRONG_SHAPES);
    await sleep(700);
    const is = await b.E(DRAWN);
    const pages = [];
    for (const address of [
      '#/agents/orchestrator',
      '#/agents/' + was.ids.find((id) => id.startsWith('c:')).replace('c:', 'coordinator/'),
    ]) {
      await b.E(`location.hash = ${JSON.stringify(address)}`);
      await sleep(700);
      pages.push(await b.E(`document.querySelector('.ag-doc').innerText.length`));
    }
    h.check(
      `${look}: with lists and entries of wrong shapes the good cards, the count and the pages are still drawn`,
      was.ids.length > 1 && same(is, was) && pages.every((n) => n > 100),
      JSON.stringify({ was, is, pages }),
    );
  }
}

const sections = {
  fit: checkFit,
  empty: checkEmpty,
  tip: checkTip,
  cross: checkCross,
  beside: checkBeside,
  second: checkSecond,
  corner: checkCorner,
  held: checkHeld,
  late: checkLate,
  follow: checkFollow,
  names: checkNames,
  hostile: checkHostile,
  shapes: checkShapes,
  lines: checkEnds,
};

Harness.main(async (h) => {
  const theme = h.opts.theme || 'dark';
  const srv = await h.serve(h.build(), ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false, ignoreLog: (t) => t.includes('/api/v3/memory/graph') });
  await h.viewport(1440, 900);
  const b = bench(h, srv.base);
  const only = h.opts.only ? h.opts.only.split(',') : Object.keys(sections);
  for (const name of only) await sections[name](h, b, theme);
  h.check('no console error', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
});
