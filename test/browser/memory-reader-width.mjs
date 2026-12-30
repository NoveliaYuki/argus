#!/usr/bin/env node
// Headless browser check of the width of the Memory page's reader while it lies
// over the table or the map, on 200 INVENTED notes served by a stand-in asys.
//
//   node test/browser/memory-reader-width.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It checks: the overlay has the drag handle of the docked reader on its left
// edge, found under the pointer across its whole breadth; the mouse, the arrow
// keys, Home, End, Enter and a double click move and reset it; the docked and
// the overlay reader share one kept width; the limits leave the table or the map
// a usable part, also while the filters are dragged; the Table view fits its
// columns into the room beside the reader, live, with nothing under it; in little
// room its title has about half, at a step's edge its columns do not flicker and its headings keep
// their words until their own step; the map
// keeps its size and place; the note's text stays where it was read; a phone's
// sheet has no handle; and the frames of a drag with 200 notes.

import { writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';
import { writeSynthPack } from './lib/synth-pack.mjs';

const NOTES = 200;
const LONG = 'invented-0000';

// Invented notes: every kind, confidence and status, nine owners, forty days.
function invented() {
  let s = 11;
  const rnd = (n) => (s = (s * 16807) % 2147483647) % n;
  const kinds = ['decision', 'lesson', 'result', 'artefact', 'state'];
  const owners = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', 'Gum', 'Hazel', 'Ivy'];
  const nodes = [];
  for (let i = 0; i < NOTES; i++) {
    const owner = owners[rnd(owners.length)],
      ns = i % 4 === 0 ? 'common/policy' : i % 4 === 1 ? 'topics/a-rather-long-made-up-topic-' + rnd(5) : 'agents/' + owner.toLowerCase();
    const day = new Date(Date.UTC(2026, 10, 1) + rnd(40) * 86400000).toISOString().slice(0, 10);
    nodes.push({
      id: 'invented-' + String(i).padStart(4, '0'),
      title: 'Invented note ' + i + ' about a matter that was made up for this check',
      kind: kinds[rnd(5)],
      namespace: ns,
      scope: ns,
      owner,
      date: i ? day : '2026-12-20',
      confidence: ['measured', 'estimated', 'unsourced'][rnd(3)],
      status: i && rnd(10) === 0 ? 'superseded' : 'active',
      excerpt: 'Invented.',
      task: null,
      topic: null,
    });
  }
  const names = [...new Set(nodes.map((n) => n.namespace))];
  return {
    schema: 1,
    generated_at: '2026-12-21T10:00:00Z',
    namespaces: names.map((name) => ({ name, count: nodes.filter((n) => n.namespace === name).length })),
    nodes,
    edges: [],
  };
}

const WORDS =
  'the made up matter was looked at from every side and nothing about it is true so that the lines of this paragraph have something to break at'.split(
    ' ',
  );
const para = (i) =>
  `Paragraph ${i}. ` + Array.from({ length: 30 + (i % 5) * 14 }, (_, k) => WORDS[(i * 7 + k) % WORDS.length]).join(' ') + '.';
const BODY =
  Array.from({ length: 40 }, (_, i) => (i % 10 === 5 ? '## Heading ' + i + '\n\n' : '') + para(i)).join('\n\n') +
  '\n\n```\nan invented line of code that is a good deal longer than the reader is wide, so it scrolls sideways inside its box\n```\n\n' +
  para(41);

// The monitor on the invented notes, read from a stand-in asys.
async function serveNotes(h) {
  const bin = h.build();
  const dir = h.tempDir('memory-reader-width');
  const data = path.join(dir, 'graph.json'),
    asys = path.join(dir, 'asys'),
    bots = path.join(dir, 'bots'),
    notesDir = path.join(dir, 'notes');
  mkdirSync(notesDir, { recursive: true });
  mkdirSync(bots, { recursive: true });
  const all = invented();
  writeFileSync(data, JSON.stringify(all));
  for (const n of all.nodes)
    writeFileSync(
      path.join(notesDir, n.id),
      JSON.stringify({ ...n, superseded_by: null, body: n.id === LONG ? BODY : 'An invented note about a made-up matter.' }),
    );
  writeFileSync(asys, `#!/bin/sh\ncase "$2" in graph) cat '${data}';; read) cat '${notesDir}'/"$3";; esac\n`);
  chmodSync(asys, 0o755);
  const synthDir = writeSynthPack(path.join(h.work, 'synth-theme'));
  const cfg = h.writeConfig('reader-width', {
    version: 1,
    source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir: bots },
    theme: { dir: synthDir },
    bots: [{ id: 'a', name: 'A' }],
    work: { asys: { bin: asys } },
  });
  const srv = await h.serve(bin, ['-config', cfg, '-no-containers']);
  // the stand-in knows the notes only: the Pipeline's reading is refused
  await h.browser({ ready: false, ignoreLog: (text) => text.includes('/api/v3/pipeline') });
  return srv;
}

// The page opened with the panels as given, and a note opened on it.
function pageTools(h, E, srv) {
  const KEY = 'agent-monitor.v3.memory.';
  const pref = (k) => E(`localStorage.getItem('${KEY}${k}')`);
  const settled = `!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('.mem-c3') && document.querySelector('.mem-c3')._mem3.probe().notes === ${NOTES}`;
  // The page anew with the panels as given: by default the filters folded and the reader hidden.
  const open = async (vw, vh, prefs = {}) => {
    await h.viewport(vw, vh);
    await h.page('Page.navigate', { url: srv.base + '#/agents' });
    const kept = { view: '"table"', left: 'false', right: 'false', ...prefs };
    await E(`(() => { Object.keys(localStorage).filter((k) => k.startsWith('${KEY}')).forEach((k) => localStorage.removeItem(k));
      Object.entries(${JSON.stringify(kept)}).forEach(([k, v]) => v != null && localStorage.setItem('${KEY}' + k, v)); })()`);
    await h.page('Page.navigate', { url: srv.base + '#/memory' });
    await E(`location.reload()`);
    await sleep(300);
    h.pointer = null;
    const ok = await h.until(settled, 30000);
    await sleep(300);
    return ok;
  };
  const read = async () => {
    await E(`location.hash = '#/memory/${LONG}'`);
    const ok = await h.until(
      `!!document.querySelector('.mem-r-title') && document.querySelector('.mem-md').textContent.includes('Paragraph 39')`,
      10000,
    );
    await sleep(250);
    return ok;
  };
  return { pref, open, read };
}

// The reader, its handle and the pointer on its edge.
function handleTools(h, E) {
  const geo = () =>
    E(`(() => {
    const b = (q) => document.querySelector(q).getBoundingClientRect(), main = b('.mem-main'), p = b('.mem-sidepanel'), left = b('.mem-left'), wrap = b('.mem-table-wrap'), t = document.querySelector('.mem-table'), w = document.querySelector('.mem-table-wrap');
    const th = [...t.querySelectorAll('th')].pop().getBoundingClientRect(), c = b('.mem-center');
    return { w: Math.round(p.width), x: p.left, main: main.width, filters: left.width, wrapR: wrap.right, wrapW: wrap.width, table: t.offsetWidth, room: w.clientWidth, scroll: t.classList.contains('is-scroll'), steps: t.className,
      lastR: th.right, centerL: c.left, centerW: c.width, peek: document.querySelector('.mem-main').matches('.is-peek'), sideScroll: document.documentElement.scrollWidth > innerWidth };
  })()`);
  const handle = () =>
    E(`(() => { const n = [...document.querySelectorAll('.mem-resize-r')][0];
    return { shown: !!n && n.getClientRects().length > 0, role: n.getAttribute('role'), tab: n.tabIndex, name: n.getAttribute('aria-label'), now: Number(n.getAttribute('aria-valuenow')), min: Number(n.getAttribute('aria-valuemin')), max: Number(n.getAttribute('aria-valuemax')) }; })()`);
  // Where the pointer finds the handle: points across its breadth, at the top, middle and foot of the edge.
  const found = () =>
    E(`(() => { const p = document.querySelector('.mem-sidepanel').getBoundingClientRect(), n = document.querySelector('.mem-resize-r'), out = [];
    for (const dx of [-5, -2, 0, 2, 4]) for (const y of [p.top + 12, p.top + p.height / 2, p.bottom - 12]) {
      const at = document.elementFromPoint(p.left + dx, y);
      if (at !== n || getComputedStyle(at).cursor !== 'col-resize') out.push([dx, Math.round(y), at && at.className && String(at.className.baseVal ?? at.className)]);
    } return out; })()`);
  const edge = () =>
    E(
      `(() => { const p = document.querySelector('.mem-sidepanel').getBoundingClientRect(); return [p.left + 1, p.top + p.height / 2]; })()`,
    );
  const drag = async (dx, mid) => {
    const [x, y] = await edge();
    await h.move(x, y, 2);
    await h.mouse('mousePressed', x, y);
    await h.mouse('mouseMoved', x + dx / 2, y, { buttons: 1 });
    await sleep(80);
    const half = mid ? await geo() : null;
    await h.mouse('mouseMoved', x + dx, y, { buttons: 1 });
    await h.mouse('mouseReleased', x + dx, y);
    h.pointer = [x + dx, y];
    await sleep(150);
    return half;
  };
  return { geo, handle, found, edge, drag };
}

// What the table shows beside the reader, and whether it fits there.
function tableTools(h, E) {
  const near = (a, b, d = 1.5) => Math.abs(a - b) <= d;
  // Nothing of the table lies under the reader: its box ends at the reader's edge, and a table that does not scroll fits it.
  const beside = (g) => near(g.wrapR, g.x) && (g.scroll || (g.table <= g.room && g.lastR <= g.x + 0.5));
  // the table keeps at least so many px of the page, and nothing scrolls sideways
  const usable = (g, least) => g.x - g.centerL >= least - 0.5 && beside(g) && !g.sideScroll;
  const limit = (g, vw) => Math.max(260, Math.min(960, Math.floor(vw * 0.7), Math.floor(g.main - g.filters - 380)));

  // What the table shows: the columns in view, those past its edge, the title's share of its place.
  const cols = () =>
    E(`(() => { const w = document.querySelector('.mem-table-wrap'), t = w.querySelector('.mem-table'), edge = w.getBoundingClientRect().left + w.clientWidth;
    const heads = [...t.querySelectorAll('thead th')].filter((th) => th.offsetWidth), td = t.querySelector('tbody td[data-key="date"]'), year = td.querySelector('.mem-year');
    return { room: w.clientWidth, shown: heads.map((th) => th.dataset.key), off: heads.filter((th) => th.getBoundingClientRect().right > edge + 0.5).map((th) => th.dataset.key),
      scroll: t.classList.contains('is-scroll'), share: Math.round(heads[0].offsetWidth / w.clientWidth * 100) / 100, shortDate: !!year && year.getBoundingClientRect().width <= 1, told: td.title, steps: t.className }; })()`);
  // In little room the title has about half of the table and nothing is cut or out of view.
  const roomy = async (where, least = []) => {
    const c = await cols();
    h.check(
      `${where}: the title has about half of the table, every column shown is whole and beside the reader`,
      !c.scroll && !c.off.length && c.share >= 0.46 && ['title', 'date', ...least].every((k) => c.shown.includes(k)),
      JSON.stringify(c),
    );
    return c;
  };
  const shadow = () => E(`getComputedStyle(document.querySelector('.mem-sidepanel')).boxShadow`);
  return { near, beside, limit, usable, roomy, shadow };
}

// What the parts below do to the page and read of it.
function toolsOf(h, srv) {
  const E = (x) => h.evaluate(x);
  const theme = h.opts.theme || 'dark';
  return { h, E, theme, ...pageTools(h, E, srv), ...handleTools(h, E), ...tableTools(h, E) };
}

// The overlay as it opens over the table, and its handle.
async function firstOver({ h, theme, open, read, geo, handle, found, near, beside, limit, shadow }) {
  h.check(
    '1440: the page opens on 200 notes and a note opens over the table',
    (await open(1440, 900)) && (await read()) && (await geo()).peek,
  );
  const g0 = await geo(),
    h0 = await handle();
  h.check(
    'the overlay has a handle: a keyboard-reachable separator with its name, value and limits',
    h0.shown &&
      h0.role === 'separator' &&
      h0.tab === 0 &&
      h0.name === 'Resize the reader' &&
      near(h0.now, g0.w) &&
      h0.min === 260 &&
      h0.max === limit(g0, 1440),
    JSON.stringify([h0, g0.w]),
  );
  const lost = await found();
  h.check(
    'the handle is found under the pointer across 10 px of the edge, top to foot, with its cursor',
    lost.length === 0,
    JSON.stringify(lost.slice(0, 4)),
  );
  h.check('the table fits into the room beside the reader, nothing under it', beside(g0), JSON.stringify(g0));
  h.check('beside the table the reader casts no shadow on its last column', (await shadow()) === 'none', await shadow());
  await h.shot(`memory-reader-width-table-default-${theme}-1440`);
  return g0;
}

// The line of the edge under the pointer, and a press without a drag.
async function edgePressed({ h, theme, pref, geo, edge, near }, g0) {
  const [x, y] = await edge();
  await h.move(x, y, 3);
  const lit = await h.until(
    `(() => { const n = document.querySelector('.mem-resize-r'), p = document.createElement('i'); p.style.backgroundColor = 'var(--v3-accent)'; document.body.append(p);
    const a = getComputedStyle(p).backgroundColor; p.remove(); return getComputedStyle(n, '::after').backgroundColor === a; })()`,
    3000,
    50,
  );
  h.check('under the pointer the edge shows its line in the accent colour', lit);
  await h.shot(`memory-reader-width-table-hover-${theme}-1440`);
  await h.mouse('mousePressed', x, y);
  await h.mouse('mouseReleased', x, y);
  await sleep(100);
  h.check(
    'a press and release without movement changes and stores nothing',
    (await pref('rightW')) === null && near((await geo()).w, g0.w),
  );
}

// Dragged a little, to its least and to its largest width. Returns the largest.
async function draggedOver({ h, theme, pref, geo, drag, near, beside, limit, usable, roomy }, g0) {
  const half = await drag(-170, true);
  const g1 = await geo();
  h.check(
    'dragging left widens the reader by the distance and the width is kept',
    near(g1.w, g0.w + 170, 2) && Number(await pref('rightW')) === g1.w,
    JSON.stringify([g0.w, g1.w, await pref('rightW')]),
  );
  h.check(
    'half-way through the drag the table already fits beside the reader',
    !!half && near(half.w, g0.w + 85, 2) && beside(half),
    JSON.stringify(half),
  );
  h.check('after the drag the table fits beside the reader', beside(g1), JSON.stringify(g1));
  await drag(1000);
  const gmin = await geo();
  h.check(
    'the reader stops at its smallest width, 260 px, and the table takes the room',
    gmin.w === 260 && beside(gmin) && gmin.wrapW > g1.wrapW,
    JSON.stringify(gmin),
  );
  await h.shot(`memory-reader-width-table-narrow-${theme}-1440`);
  await drag(-1300);
  const gmax = await geo();
  h.check(
    'the reader stops at its largest width, past the 640 px of before, and the table keeps at least 380 px',
    gmax.w === limit(gmax, 1440) && gmax.w >= 900 && usable(gmax, 380),
    JSON.stringify(gmax),
  );
  await h.shot(`memory-reader-width-table-wide-${theme}-1440`);
  {
    const c = await roomy('1440, the reader at its widest over the table', ['kind', 'owner', 'confidence', 'status']);
    h.check('there Namespace has left the room to the title', !c.shown.includes('namespace'), JSON.stringify(c));
  }
  return gmax.w;
}

// The overlay over the table, 1440. Returns its usual and its largest width.
async function overTable(t) {
  const g0 = await firstOver(t);
  await edgePressed(t, g0);
  return { usual: g0.w, widest: await draggedOver(t, g0) };
}

// The keyboard and the double click.
async function byKeys({ h, E, pref, geo, edge, near }, { usual, widest }) {
  await E(`document.querySelector('.mem-resize-r').focus()`);
  await h.key('Enter');
  const def = (await geo()).w;
  h.check(
    'Enter brings back the usual width and forgets the kept one',
    def === usual && (await pref('rightW')) === null,
    `${def} vs ${usual}`,
  );
  await h.key('ArrowLeft');
  h.check('Arrow Left widens the overlay by 16 px', near((await geo()).w, def + 16), String((await geo()).w));
  await h.key('ArrowRight', { shift: true });
  h.check('Shift + Arrow Right narrows it by 64 px', near((await geo()).w, def - 48), String((await geo()).w));
  await h.key('Home');
  h.check('Home goes to the smallest width', (await geo()).w === 260);
  await h.key('End');
  h.check('End goes to the largest width', (await geo()).w === widest, String((await geo()).w));
  {
    const [x, y] = await edge();
    await h.dblclick(x, y);
    await sleep(200);
    h.check(
      'a double click on the edge sets the usual width back',
      (await geo()).w === def && (await pref('rightW')) === null,
      String((await geo()).w),
    );
  }
}

// One width, docked and over.
async function oneWidth({ h, E, theme, geo, handle, drag, near, beside, roomy }) {
  await drag(-90);
  const over = (await geo()).w;
  await E(`[...document.querySelectorAll('.mem-sidebar-btn')].find((b) => b.textContent.trim() === 'Dock').click()`);
  await sleep(300);
  const docked = await geo();
  h.check(
    'docked, the reader has the width set as an overlay, and the handle still',
    !docked.peek && near(docked.w, over) && (await handle()).shown && beside({ ...docked, wrapR: docked.x }),
    JSON.stringify([over, docked]),
  );
  h.check('docked, the table ends where the reader begins', near(docked.wrapR, docked.x, 1.5), JSON.stringify(docked));
  await drag(-1300);
  await h.shot(`memory-reader-width-docked-wide-${theme}-1440`);
  await roomy('1440, the reader docked at its widest', ['confidence', 'status']);
  await drag((await geo()).w - over);
  await drag(-60);
  const docked2 = (await geo()).w;
  await E(`document.querySelector('.mem-sidebar-btn.mem-hide').click()`);
  await sleep(200);
  await E(`document.querySelector('.mem-table tbody tr[data-id="${LONG}"]').click()`);
  await sleep(300);
  const back = await geo();
  h.check(
    'hidden and opened again, the overlay has the width set while docked',
    back.peek && near(back.w, docked2),
    JSON.stringify([docked2, back.w]),
  );
}

// The filters dragged beside it.
async function besideFilters({ h, E, geo, drag, beside }) {
  await E(`document.querySelector('.mem-left > .mem-strip').click()`);
  await sleep(300);
  await drag(-1300);
  const beforeF = await geo();
  const [fx, fy] = await h.center('.mem-resize-l');
  await h.move(fx, fy, 2);
  await h.mouse('mousePressed', fx, fy);
  await h.mouse('mouseMoved', fx + 150, fy, { buttons: 1 });
  await h.mouse('mouseReleased', fx + 150, fy);
  h.pointer = [fx + 150, fy];
  await sleep(200);
  const afterF = await geo();
  h.check(
    'dragging the filters wider beside a wide overlay holds the overlay back: the table keeps 380 px',
    afterF.filters > beforeF.filters + 100 && afterF.x - afterF.centerL >= 379.5 && beside(afterF),
    JSON.stringify([beforeF, afterF]),
  );
}

// The note's text stays where it was read.
async function placeKept({ h, E, open, read, drag }) {
  await open(1440, 900);
  await read();
  const top = () =>
    E(`(() => { const r = document.querySelector('.mem-reader'), box = r.getBoundingClientRect(), ps = [...r.querySelectorAll('.mem-md > *')];
    const at = ps.find((p) => p.getBoundingClientRect().bottom > box.top + 1), b = at.getBoundingClientRect();
    return { i: ps.indexOf(at), frac: (box.top - b.top) / b.height }; })()`);
  await E(
    `(() => { const r = document.querySelector('.mem-reader'), p = r.querySelectorAll('.mem-md > p')[22]; r.scrollTop += p.getBoundingClientRect().top - r.getBoundingClientRect().top + p.getBoundingClientRect().height * .4; })()`,
  );
  await sleep(200);
  const t0 = await top();
  const tops = [];
  for (const dx of [-300, 400, -100]) {
    await drag(dx);
    tops.push(await top());
  }
  h.check(
    'the paragraph read stays at the top through drags both ways',
    tops.every((t) => t.i === t0.i && Math.abs(t.frac - t0.frac) < 0.25),
    JSON.stringify([t0, ...tops]),
  );
}

// Frames of a drag with 200 notes in the table.
async function dragFrames({ h, E, open, read, edge }) {
  await open(1440, 900);
  await read();
  const own = await E(
    `new Promise((done) => { const gaps = []; let last = 0; const step = (now) => { if (last) gaps.push(now - last); last = now; if (gaps.length < 60) requestAnimationFrame(step); else done(gaps.sort((a, b) => a - b)[56]); }; requestAnimationFrame(step); })`,
  );
  await h.page('Performance.enable');
  const styling = async () => (await h.page('Performance.getMetrics')).metrics.find((m) => m.name === 'RecalcStyleDuration').value * 1000;
  // The button is pressed for real; the moves are then told inside the page, so that the width changes in every
  // frame (moves sent from outside arrive far apart). Twice: one move a frame, and four, as a fast pointer tells.
  for (const each of [1, 4]) await dragAtAPace({ h, E, edge, styling, own }, each);
}

// One drag with this many moves told in every frame, and what it cost.
async function dragAtAPace({ h, E, edge, styling, own }, each) {
  const slow = Math.max(1, own / 17);
  const how = each === 1 ? 'one move a frame' : each + ' moves a frame';
  const [x, y] = await edge();
  await h.move(x, y, 2);
  await h.mouse('mousePressed', x, y);
  const styled = await styling();
  const got = await E(`new Promise((done) => {
    const n = document.querySelector('.mem-resize-r'), main = document.querySelector('.mem-main'), gaps = [];
    let writes = 0, last = 0, told = 0, frames = 0;
    const watch = new MutationObserver((all) => { writes += all.length; });
    watch.observe(main, { attributes: true, attributeFilter: ['style'] });
    const step = (now) => {
      if (last) gaps.push(now - last);
      last = now;
      for (let i = 0; i < ${each}; i++) n.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: ${x} - 200 + 250 * Math.cos(++told / ${each} / 25), clientY: ${y}, bubbles: true }));
      if (++frames < 180) requestAnimationFrame(step);
      else requestAnimationFrame(() => setTimeout(() => { watch.disconnect(); done({ told, writes, gaps }); }, 0));
    };
    requestAnimationFrame(step);
  })`);
  const style = ((await styling()) - styled) / got.gaps.length;
  await h.mouse('mouseReleased', x, y);
  h.pointer = [x, y];
  await sleep(200);
  const gaps = got.gaps.sort((a, b) => a - b);
  const stat = {
    told: got.told,
    writes: got.writes,
    frames: gaps.length + 1,
    median: gaps[gaps.length >> 1],
    p95: gaps[Math.floor(gaps.length * 0.95)],
    worst: gaps[gaps.length - 1],
    own,
    style,
  };
  const nums = Object.fromEntries(Object.entries(stat).map(([k, v]) => [k, Math.round(v * 10) / 10]));
  console.log(`drag over the table of 200 notes, ${how}: ` + JSON.stringify(nums));
  h.check(
    `${how}: a new width styles the reader's side, not the table's thousands of elements (under 4 ms a frame)`,
    style < 4 * slow,
    JSON.stringify(nums),
  );
  h.check(
    `${how}: the width is written once a frame`,
    stat.writes <= stat.frames + 1 && stat.writes >= stat.frames * 0.9,
    JSON.stringify(nums),
  );
  h.check(
    `${how}: a drag with 200 notes draws smoothly, the median frame within 1/30 s and the 95th percentile within 51 ms`,
    // 51 ms: three frames of a 60 Hz screen are 50.1
    stat.median <= 34 * slow && stat.p95 <= 51 * slow,
    JSON.stringify(nums),
  );
}

// The map keeps its size and place.
async function overMap({ h, E, theme, open, read, geo, handle, found, drag, near, shadow }) {
  await open(1440, 900, { view: '"map"' });
  await read();
  const canvas = () =>
    E(
      `(() => { const r = document.querySelector('.mem-c3-canvas').getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(); })()`,
    );
  const c0 = await canvas(),
    m0 = await geo();
  h.check(
    'over the map the handle is there and found',
    (await handle()).shown && (await found()).length === 0,
    JSON.stringify(await found()),
  );
  h.check('over the map the reader keeps its shadow', (await shadow()) !== 'none');
  await drag(-250);
  const c1 = await canvas(),
    m1 = await geo();
  await h.shot(`memory-reader-width-map-wide-${theme}-1440`);
  await drag(1000);
  h.check(
    'dragging over the map changes the reader only: the map keeps its size and place',
    near(m1.w, m0.w + 250, 2) && c1 === c0 && (await canvas()) === c0,
    JSON.stringify([c0, c1, m0.w, m1.w]),
  );
  h.check('over the map the reader leaves at least 380 px of it', m1.x - m1.centerL >= 379.5);
}

// The reader over the table in a window this wide. Returns what the table shows with the reader at its widest.
async function smallWindow({ h, theme, open, read, geo, handle, found, drag, beside, usable, roomy }, vw) {
  await open(vw, 800);
  await read();
  const a = await geo(),
    k = await handle();
  h.check(
    `${vw}: the overlay has its handle, found, and the table fits beside it`,
    a.peek && k.shown && (await found()).length === 0 && beside(a),
    JSON.stringify([a, k]),
  );
  await h.shot(`memory-reader-width-table-default-${theme}-${vw}`);
  await roomy(`${vw}, the reader as first shown`);
  await drag(1000);
  const n = await geo();
  h.check(`${vw}: narrowed to 260 px, the table takes the room`, n.w === 260 && beside(n), JSON.stringify(n));
  await h.shot(`memory-reader-width-table-narrow-${theme}-${vw}`);
  await drag(-1300);
  const w = await geo();
  h.check(
    `${vw}: widened, the table keeps a usable part and the page does not scroll sideways`,
    w.w >= a.w && usable(w, vw < 900 ? 200 : 380),
    JSON.stringify(w),
  );
  await h.shot(`memory-reader-width-table-wide-${theme}-${vw}`);
  return roomy(`${vw}, the reader at its widest`);
}

async function smallWindows(t) {
  await smallWindow(t, 1100);
  const narrowest = await smallWindow(t, 800);
  t.h.check(
    '800: in the least room the date is short, the whole date in its tooltip, and the columns that left are not scrolled to',
    narrowest.shortDate && /^\d+ \w{3} \d{4}$/.test(narrowest.told) && narrowest.shown.join() === 'title,date',
    JSON.stringify(narrowest),
  );
}

// A kept width stands over a reload, and is held back in a smaller window without being forgotten.
async function keptWidth({ h, pref, open, read, geo, beside }) {
  await open(1440, 900, { rightW: '900' });
  await read();
  const k1 = (await geo()).w;
  await h.viewport(1100, 800);
  await sleep(400);
  const k2 = await geo();
  await h.viewport(1440, 900);
  await sleep(400);
  h.check(
    'a kept width stands over a reload, is held back in a smaller window and comes back with the room',
    k1 === 900 && k2.w < 900 && k2.x - k2.centerL >= 379.5 && beside(k2) && (await geo()).w === 900 && (await pref('rightW')) === '900',
    JSON.stringify([k1, k2.w, (await geo()).w]),
  );
}

// The table of atSteps: what it takes and gives back as its room is narrowed, and what flickers.
const THROUGH_THE_STEPS = `(async () => {
    const T = (await import('/v3/memory/table.js')).createTable({ onSort() {}, onSelect() {} });
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:0;top:100px;width:1100px;height:300px;z-index:99';
    box.append(T.root);
    document.querySelector('.mem').append(box);
    T.update(['common/policy', 'topics/a-rather-long-made-up-topic'].map((namespace, i) => ({ id: 'edge-' + i, title: 'Invented note ' + i + ' about a matter that was made up', kind: 'lesson', namespace, owner: 'Alder', date: '2026-03-05', confidence: 'measured', status: 'active' })), null, null, null);
    const t = box.querySelector('table'), said = () => t.className.replace('is-scroll', '').trim().split(' ').filter((c) => c && c !== 'mem-table');
    const to = async (w) => { box.style.width = w + 'px'; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); };
    // the headings in view that have a sign: whether each shows its word, and whether its sign
    const wide = (n) => !!n && n.getBoundingClientRect().width > 1;
    const heads = [], look = () => heads.push({ steps: said(), of: [...t.querySelectorAll('th')].filter((th) => th.offsetWidth && th.querySelector('.mem-sign')).map((th) => [th.dataset.key, wide(th.querySelector('.mem-td-word')), wide(th.querySelector('.mem-sign'))]) });
    await to(1100);
    look();
    const first = said().join(), edges = [], order = [], flicks = [];
    let was = first;
    for (let w = 1100; w >= 190; w -= 2) {
      await to(w);
      const now = said().join();
      if (now === was) continue;
      edges.push(w);
      was = now;
      order.push(now);
      look();
      let changes = 0;
      const watch = new MutationObserver(() => { const s = said().join(); if (s !== was) { changes++; was = s; } });
      watch.observe(t, { attributes: true, attributeFilter: ['class'] });
      for (let k = 0; k < 10; k++) { await to(w + 3); await to(w - 1); }
      watch.disconnect();
      if (changes) flicks.push([w, changes]);
      was = said().join();
    }
    const last = said();
    await to(1100);
    // each of these steps by itself, however many the table took at once
    for (const step of ['is-icons', 'is-shapes', 'is-signs']) { t.classList.add(step); look(); }
    t.classList.remove('is-icons', 'is-shapes', 'is-signs');
    const out = { edges, flicks, heads, last, back: said().join() === first, inOrder: order.every((s, i) => !i || s.startsWith(order[i - 1])) };
    box.remove();
    return out;
  })()`;

// The columns at a step's edge.
async function atSteps({ h, E, open }) {
  // A table of its own, its room set by hand: narrowed pixel by pixel to the least, then at each width where
  // the columns change it is moved 3 px to and fro, as a hand does that drags slowly.
  await open(1440, 900);
  const steps = await E(THROUGH_THE_STEPS);
  // a heading keeps its word through the step at which the cells show signs, and gives it up for its sign at the next
  const at = (step) => steps.heads.some((q) => q.steps.at(-1) === step && q.of.length === 4),
    says = (q, words) => q.of.every(([, word, sign]) => word === words && sign === !words);
  h.check(
    'the headings keep their words at is-shapes and before, and show their signs in place of them from is-signs on',
    at('is-shapes') && at('is-signs') && steps.heads.every((q) => says(q, !q.steps.includes('is-signs'))),
    JSON.stringify(steps.heads.slice(0, 5)),
  );
  h.check(
    "dragged slowly to and fro at a step's edge the columns do not flicker",
    steps.edges.length >= 5 && !steps.flicks.length,
    JSON.stringify(steps),
  );
  h.check(
    'narrowing takes the steps one after the other (words, spacing, Namespace shorter, gone, the date short, Confidence and Status, Kind and Owner), and the room given back returns them all',
    steps.inOrder && steps.back && steps.last.join() === 'is-icons,is-shapes,is-signs,is-tight,is-short,is-nons,is-day,is-nomarks,is-bare',
    JSON.stringify(steps),
  );
}

// Tables of their own with the page's notes, their room (and the font of their words) set by hand, and
// what stands in one: the title's width, the columns, and the steps taken (the form of the words).
const OWN_TABLES = `
    const { createTable } = await import('/v3/memory/table.js');
    const nodes = (await (await fetch('/api/v3/memory/graph')).json()).nodes;
    const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const make = (room, words = {}) => {
      const T = createTable({ onSort() {}, onSelect() {} });
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;left:0;top:100px;height:300px;z-index:99;width:' + room + 'px';
      Object.assign(box.style, words);
      box.append(T.root);
      document.querySelector('.mem').append(box);
      T.update(nodes, null, null, null);
      return box;
    };
    const stands = (box) => {
      const t = box.querySelector('table'), shown = [...t.querySelectorAll('th')].filter((th) => th.offsetWidth);
      return { title: t.querySelector('th[data-key="title"]').offsetWidth, cols: shown.map((th) => th.dataset.key).join(), form: [...t.classList].filter((c) => c !== 'mem-table' && c !== 'is-scroll').join() };
    };
    const fresh = (room, words) => {
      const box = make(room, words), got = stands(box);
      box.remove();
      return got;
    };`;

// One table with its room run up and then down, and one opened fresh at each of those rooms.
const BY_ROOM = `(async () => {${OWN_TABLES}
    const box = make(180);
    const run = async (rooms) => {
      const got = [];
      for (const room of rooms) {
        box.style.width = room + 'px';
        await frames();
        got.push({ room, ...stands(box) });
      }
      return got;
    };
    const rooms = [];
    for (let room = 180; room <= 1800; room += 6) rooms.push(room);
    const up = await run(rooms), down = await run([...rooms].reverse());
    box.remove();
    return { up, down: down.reverse(), opened: rooms.map((room) => ({ room, ...fresh(room) })) };
  })()`;

// The tolerance between a widened and a narrowed table: a step is taken back only with SLACK (16 px,
// table.js) to spare. The rooms are 6 px apart, so the narrowed table shows the same at most 18 px less.
const SLACK = 16,
  APART = 6,
  BEHIND = Math.ceil(SLACK / APART);
const same = (a, b) => a.cols === b.cols && a.form === b.form;

// The title of the table by the room it has, however the table came to that room.
async function titleByRoom({ h, E, open }) {
  await open(1440, 900);
  const { up, down, opened } = await E(BY_ROOM);
  const narrower = (list) => list.filter((q, i) => i && q.title < list[i - 1].title);
  h.check(
    'the title is never narrower for more room, widening or narrowing',
    !narrower(up).length && !narrower(down).length,
    JSON.stringify([narrower(up), narrower(down)]),
  );
  const short = [...up, ...down].filter((q) => q.cols.includes('namespace') && q.title < 360);
  h.check(
    'the Namespace column stands only beside a title of 360 px or more',
    up.some((q) => q.cols.includes('namespace')) && !short.length,
    JSON.stringify(short.slice(0, 5)),
  );
  h.check(
    'the rooms reach both ends: every step taken at 180 px and none at 1800, so no edge is left out',
    down[0].form.includes('is-bare') && down.at(-1).form === '' && up.at(-1).form === '',
    JSON.stringify({ narrowest: down[0], widest: [down.at(-1), up.at(-1)] }),
  );
  const unlike = down.filter((q, i) => !same(q, opened[i]) || q.title !== opened[i].title);
  h.check(
    'a table opened fresh at a width shows the columns, words and title of one narrowed to it',
    !unlike.length,
    JSON.stringify(unlike.slice(0, 3).map((q) => [q, opened.find((o) => o.room === q.room)])),
  );
  const off = up.filter((q, i) => !down.slice(Math.max(0, i - BEHIND), i + 1).some((o) => same(q, o)));
  h.check(
    `a widened table shows the columns and words of a narrowed one, or what that one shows up to ${BEHIND * APART} px less room`,
    !off.length,
    JSON.stringify(off.slice(0, 5).map((q) => [q, down.find((o) => o.room === q.room)])),
  );
}

// Tables kept at one width while what their words measure changes, each against one opened afterwards.
const OTHER_MEASURES = `(async () => {${OWN_TABLES}
    const { look, setLook } = await import('/app/look.js');
    const WIDE = { fontFamily: "'Courier New', monospace", letterSpacing: '0.2em' }, PLAIN = { fontFamily: '', letterSpacing: '' }, was = look();
    const roomier = document.createElement('style');
    const cases = {
      // the font gets narrower: what was kept is too large, and nothing overflows
      narrower: { from: WIDE, change: (box) => Object.assign(box.style, PLAIN) },
      wider: { from: PLAIN, change: (box) => Object.assign(box.style, WIDE) },
      // the look changes what a cell takes, the words and the width stay
      look: {
        from: PLAIN,
        change: async () => {
          roomier.textContent = 'html[data-look="professional"] .mem-table td { padding-inline: 22px }';
          document.head.append(roomier);
          await setLook('professional');
        },
        back: () => setLook(was),
      },
      // the other way round: what was kept is too large, and nothing overflows
      plainer: {
        from: PLAIN,
        before: async () => {
          roomier.textContent = 'html[data-look="professional"] .mem-table td { padding-inline: 22px }';
          document.head.append(roomier);
          await setLook('professional');
        },
        change: () => setLook('slimes'),
        back: () => setLook(was),
      },
      // a face of the theme comes that the words' own font does not show
      face: {
        from: PLAIN,
        change: () => {
          roomier.textContent = '.mem-table td { padding-inline: 22px }';
          document.head.append(roomier);
          document.fonts.dispatchEvent(new Event('loadingdone'));
        },
      },
    };
    const out = {};
    await setLook('slimes');
    for (const [name, c] of Object.entries(cases)) {
      out[name] = [];
      for (const room of [700, 900, 1100, 1300]) {
        if (c.before) await c.before();
        const box = make(room, c.from);
        await frames();
        const before = stands(box);
        await c.change(box);
        await frames();
        const words = { fontFamily: box.style.fontFamily, letterSpacing: box.style.letterSpacing };
        out[name].push({ room, before, kept: stands(box), opened: fresh(room, words) });
        box.remove();
        roomier.remove();
        if (c.back) await c.back();
      }
    }
    await setLook(was);
    return out;
  })()`;

// A table of one width made a pixel wider: every class its table has had on the way.
const ONE_PIXEL = `(async () => {${OWN_TABLES}
    const box = make(700);
    await frames();
    const t = box.querySelector('table'), before = t.className, seen = [];
    const note = new MutationObserver((all) => seen.push(...all.map((r) => r.oldValue)));
    note.observe(t, { attributeFilter: ['class'], attributeOldValue: true });
    box.style.width = '701px';
    await frames();
    seen.push(...note.takeRecords().map((r) => r.oldValue), t.className);
    note.disconnect();
    box.remove();
    return { before, seen };
  })()`;

// While they hold, the measures are not taken again: the steps that stand are never taken off on the way.
async function measuredOnce({ h, E, open }) {
  await open(1440, 900);
  const { before, seen } = await E(ONE_PIXEL);
  const steps = before.split(' ').filter((c) => c.startsWith('is-') && c !== 'is-scroll');
  h.check(
    'a pixel more room is laid out from the kept measures: no step that stands is taken off to measure anew',
    steps.length > 0 && seen.every((c) => steps.every((s) => (c || '').split(' ').includes(s))),
    JSON.stringify({ before, seen }),
  );
}

// The measures the table keeps are taken again when they stop holding.
async function measuredAgain({ h, E, open }) {
  await open(1440, 900);
  const got = await E(OTHER_MEASURES);
  const holds = (name, what) =>
    h.check(
      what,
      got[name].some((q) => !same(q.before, q.opened)) && got[name].every((q) => same(q.kept, q.opened) && q.kept.title === q.opened.title),
      JSON.stringify(got[name]),
    );
  holds('narrower', 'after the words get a narrower font the table gives back the columns it had too little room for');
  holds('wider', 'after the words get a wider font the table takes the steps the wider words need');
  holds('look', 'another look has the table measured again at the same width');
  holds('plainer', 'a look whose cells take less gives the table back its columns at the same width');
  holds('face', 'a face that comes late has the table measured again at the same width');
}

// A phone's sheet has no handle.
async function onPhone({ h, E, theme, open, read }) {
  await open(390, 844, { rightW: '700' });
  await read();
  const phone = await E(
    `(() => { const p = document.querySelector('.mem-sidepanel').getBoundingClientRect(), n = document.querySelector('.mem-resize-r'); return { sheet: document.querySelector('.mem-main').dataset.sheet, w: Math.round(p.width), handle: n.getClientRects().length, wrap: Math.round(document.querySelector('.mem-table-wrap').getBoundingClientRect().width), stage: Math.round(document.querySelector('.mem-stage').getBoundingClientRect().width), scroll: document.documentElement.scrollWidth > innerWidth }; })()`,
  );
  h.check(
    'on a phone the reader is a sheet of the whole width, with no handle, and the table keeps the whole width',
    phone.sheet === 'reader' && phone.handle === 0 && phone.w >= 340 && phone.wrap === phone.stage && !phone.scroll,
    JSON.stringify(phone),
  );
  await h.shot(`memory-reader-width-phone-${theme}-390`);
}

Harness.main(async (h) => {
  const t = toolsOf(h, await serveNotes(h));
  const widths = await overTable(t);
  await byKeys(t, widths);
  await oneWidth(t);
  await besideFilters(t);
  await placeKept(t);
  await dragFrames(t);
  await titleByRoom(t);
  await measuredAgain(t);
  await measuredOnce(t);
  await overMap(t);
  await smallWindows(t);
  await keptWidth(t);
  await atSteps(t);
  await onPhone(t);
  h.check('no console error, exception or CSP violation on the page', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
});
