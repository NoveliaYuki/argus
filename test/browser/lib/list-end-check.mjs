// The containers list ends after a whole row, not through one: at every width
// and height, with a log open and without. A log under it takes the room that
// leaves: the gap between them is always the same.

import { sleep } from './harness.mjs';

// The box of the list as it stands: the rows its lower edge goes through, and
// whether a further row would have fitted in the room there is (the height the
// box takes when nothing ends it early).
const END = `(() => {
  const box = document.querySelector('.ctr-scroll'), ended = box.style.maxHeight, at = box.scrollTop;
  box.style.maxHeight = '';
  const room = box.getBoundingClientRect().height;
  box.style.maxHeight = ended;
  if (box.scrollTop !== at) box.scrollTop = at;
  const b = box.getBoundingClientRect();
  const rows = [...box.querySelectorAll('.ctr-list > li')].filter((li) => li.getClientRects().length).map((li) => [li.textContent.slice(0, 24), li.getBoundingClientRect()]);
  // (Where not even one row fits there is nothing to end after.)
  const one = rows.some(([, r]) => r.bottom <= b.bottom + 0.5) || (rows[0] && rows[0][1].bottom - b.top <= room);
  const cut = one ? rows.filter(([, r]) => r.top < b.bottom - 0.5 && r.bottom > b.bottom + 0.5).map(([name, r]) => name + ' by ' + Math.round(r.bottom - b.bottom)) : [];
  const next = rows.find(([, r]) => r.bottom > b.bottom + 0.5);
  const short = !!next && box.scrollTop === 0 && next[1].bottom - b.top <= room - 1;
  // (Beside the list the log has the height of the column.)
  const log = document.querySelector('.ctr-logside').getBoundingClientRect(), card = document.querySelector('.ctr-box').getBoundingClientRect();
  const gap = log.height && log.left < card.right ? log.top - card.bottom : null;
  if (gap !== null && Math.abs(gap - 16) > 0.6) cut.push('a gap of ' + Math.round(gap) + ' px over the log');
  return { over: box.scrollHeight > box.clientHeight + 1, cut, short, gap, log: log.top };
})()`;

// Looks at the list after every frame, as it was drawn: a list that is put
// right a frame later is a fault too. (A new window size that came since the
// frame is left to the next one.)
const WATCH = `(() => {
  const seen = window.__listFrames = { frames: 0, bad: [], tops: [], on: true };
  const now = () => innerWidth + 'x' + innerHeight;
  const frame = () => {
    const size = now(), after = new MessageChannel();
    after.port1.onmessage = () => {
      const box = document.querySelector('.ctr-scroll');
      if (size === now() && box.clientHeight && box.scrollTop === 0) {
        const got = ${END};
        seen.frames++;
        if (got.gap !== null && seen.tops.at(-1) !== got.log) seen.tops.push(got.log);
        if (got.cut.length || got.short) seen.bad.push(size + ' ' + (got.short ? 'a row too few ' : '') + got.cut.join());
      }
      if (seen.on) requestAnimationFrame(frame);
    };
    after.port2.postMessage(0);
  };
  requestAnimationFrame(frame);
  return true;
})()`;

// From here on no reading of the runtime comes in: the section's stream is
// opened anew and closed after its first reading. (A closed stream says
// nothing, so the section does not open another.) Returns what undoes it.
async function holdReadings(h, go) {
  const E = (x) => h.evaluate(x),
    hook = `document.getElementById('section-containers').__containers`;
  const reopen = async () => {
    await go('#/agents');
    await E(`(window.__viewWas = ${hook}.view, true)`);
    await go('#/containers');
    if (!(await h.until(`${hook}.view !== __viewWas`, 8000))) h.check('waited for a reading of the containers', false, 'not seen in 8 s');
  };
  await E(`(() => {
    const Native = window.EventSource;
    window.__held = [];
    window.EventSource = class extends Native { constructor(...a) { super(...a); if (this.url.includes('/api/containers/stream')) __held.push(this); } };
    window.__heldUndo = () => { window.EventSource = Native; };
    return true;
  })()`);
  await reopen();
  await E(`(__heldUndo(), __held.forEach((s) => s.close()), true)`);
  return reopen;
}

/**
 * What the steps share: the page, the two rows they open, and the moves.
 * @param {import('./harness.mjs').Harness} h
 * @param {any} ids
 */
function context(h, ids) {
  const E = (x) => h.evaluate(x);
  const theme = h.opts.theme || 'dark';
  const go = async (hash) => {
    await E(`(location.hash = ${JSON.stringify(hash)}, true)`);
    await sleep(250);
  };
  const size = async (w, height) => {
    await h.viewport(w, height);
    await sleep(120);
  };
  const heights = [900, 830, 760, 700, 660, 620, 580, 540, 500, 460, 420];
  const seenRow = `(() => { const r = document.querySelector('.ctr-row[data-id="${ids[1]}"]').getBoundingClientRect(), b = document.querySelector('.ctr-scroll').getBoundingClientRect(); return r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5; })()`;
  const ports = (list) =>
    E(
      `(() => { const s = document.getElementById('section-containers').__containers; s.inject({ ...s.view, containers: s.view.containers.map((c) => ({ ...c, links: ${list} })) }); return true; })()`,
    );
  return { h, E, ids, theme, go, size, heights, seenRow, ports };
}

// Every width and height: the rows the list's end cuts, and at how many
// sizes the list had more than it shows.
async function sweepSizes(c) {
  const { E, size, heights } = c;
  const bad = [];
  let over = 0;
  await E(`(document.querySelector('.ctr-scroll').scrollTop = 0, true)`);
  await sleep(60);
  await E(WATCH);
  for (const w of [760, 1000, 1440]) {
    // Down and up again: a box that ended early takes its room back.
    for (const height of [...heights, ...heights.slice(0, -1).reverse()]) {
      await size(w, height);
      await E(`(document.querySelector('.ctr-scroll').scrollTop = 0, true)`);
      await sleep(30);
      const got = await E(END);
      if (got.over) over++;
      if (got.cut.length || got.short) bad.push(w + 'x' + height + ' ' + (got.short ? 'a row too few ' : '') + got.cut.join());
    }
  }
  return { bad, over };
}

// Readings that change what the rows hold, at a few sizes.
async function changeByReadings(c) {
  const { E, size } = c;
  await E(`(window.__viewBefore = document.getElementById('section-containers').__containers.view, true)`);
  for (const [w, height] of [
    [760, 540],
    [760, 620],
    [1440, 420],
  ]) {
    await size(w, height);
    for (const ports of ['[]', '[3000, 3001, 8080]']) {
      await E(
        `(() => { const s = document.getElementById('section-containers').__containers; s.inject({ ...s.view, containers: s.view.containers.map((c) => ({ ...c, links: ${ports} })) }); return true; })()`,
      );
      await sleep(60);
    }
  }
}

// Rows that go and come: the log under the list takes its new place at once.
async function checkRowsComeAndGo(c) {
  const { h, E, size } = c;
  const steps = [];
  await size(760, 900);
  for (const n of [2, 6, 1, 5, 6]) {
    // (Tried again when a reading of the runtime came in between and brought all rows back.)
    for (let tries = 0, own = false; !own && tries < 5; tries++) {
      const step = await E(`(async () => {
          const c = document.getElementById('section-containers').__containers, mine = { ...__viewBefore, containers: __viewBefore.containers.slice(0, ${n}) };
          __listFrames.tops = __listFrames.tops.slice(-1);
          c.inject(mine);
          for (let i = 0; i < 9; i++) await new Promise((r) => requestAnimationFrame(r));
          return { own: c.view === mine, tops: __listFrames.tops.slice() };
        })()`);
      own = step.own;
      if (own) steps.push(step.tops);
    }
  }
  h.check(
    'rows that go and come move the log under the list once, not there and back',
    steps.length === 5 && steps.every((s) => s.length <= 2) && steps.some((s) => s.length === 2),
    JSON.stringify(steps),
  );
}

// Rows that change their height by themselves; returns where the list then
// ends through a row.
async function changeByStyle(c) {
  const { E, size } = c;
  const late = [];
  for (const [w, height] of [
    [760, 540],
    [1440, 420],
  ]) {
    await size(w, height);
    for (const css of ['.ctr-row { padding-bottom: 13px !important; }', '']) {
      await E(
        `(() => { let s = document.getElementById('late-rows'); if (!s) { s = document.createElement('style'); s.id = 'late-rows'; document.head.append(s); } s.textContent = ${JSON.stringify(css)}; return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))); })()`,
      );
      const got = await E(END);
      if (got.cut.length || got.short) late.push(w + 'x' + height + ' ' + (got.short ? 'a row too few ' : '') + got.cut.join());
    }
  }
  return late;
}

// The list's end through every size and change, with a log open or none.
async function checkShape(c, log) {
  const { h, E, ids, go } = c;
  await h.viewport(1440, 900);
  await go(log ? '#/containers/' + ids[0] : '#/containers');
  const { bad, over } = await sweepSizes(c);
  const what = log ? 'with a log open' : 'with no log';
  await changeByReadings(c);
  if (log) await checkRowsComeAndGo(c);
  await E(`(document.getElementById('section-containers').__containers.inject(__viewBefore), true)`);
  const frames = await E(`(__listFrames.on = false, __listFrames)`);
  const late = await changeByStyle(c);
  h.check(
    'no frame of all these sizes and readings shows the containers list ending through a row, ' + what,
    frames.bad.length === 0 && frames.frames > 60,
    JSON.stringify([frames.frames, frames.bad.length, frames.bad.slice(0, 6)]),
  );
  h.check(
    'the containers list ends after a whole row when its rows change height by themselves, ' + what,
    late.length === 0,
    JSON.stringify(late),
  );
  h.check(
    'the containers list ends after a whole row, ' + what,
    bad.length === 0 && over > 0,
    JSON.stringify([over, bad.length, bad.slice(0, 6)]),
  );
}

// A log opened on a row far down: the row is brought into sight, and whole.
async function checkOpenedRow(c) {
  const { h, E, ids, go, seenRow, ports } = c;
  const bad = [],
    after = [],
    moved = [],
    compared = [];
  for (const [w, height] of [
    [760, 900],
    [760, 700],
    [1440, 620],
    [1440, 500],
  ]) {
    await h.viewport(w, height);
    await go('#/containers');
    await E(`(document.querySelector('.ctr-scroll').scrollTop = 0, true)`);
    await go('#/containers/' + ids[1]);
    const got = await E(END);
    const seen = await E(seenRow);
    if (got.cut.length || !seen) bad.push(w + 'x' + height + ' ' + (seen ? '' : 'the row is not in sight ') + got.cut.join());
    // Readings that change the height of the rows above it leave it in sight;
    // a list the user has scrolled since stays where it is.
    await E(`(window.__viewBefore = document.getElementById('section-containers').__containers.view, true)`);
    for (const list of ['[]', '[3000, 3001, 8080]']) {
      await ports(list);
      if (!(await E(seenRow))) after.push(w + 'x' + height + ' ' + list);
    }
    await scrolledStays(c, w, height, moved, compared);
    await E(`(document.getElementById('section-containers').__containers.inject(__viewBefore), true)`);
  }
  h.check('the opened row stays in sight when a reading changes the rows above it', after.length === 0, JSON.stringify(after));
  h.check(
    'a list the user has scrolled stays where it is when a reading changes its rows',
    moved.length === 0 && compared.length > 0,
    JSON.stringify([compared, moved]),
  );
  h.check("a log opened on a row far down shows that row whole at the list's end", bad.length === 0, JSON.stringify(bad));
}

async function scrolledStays(c, w, height, moved, compared) {
  const { E, ports } = c;
  // (Its top row keeps its place: the browser may move the list by the few
  // pixels that the rows above it grew. A list that fits whole has no place.)
  const top = `(() => { const s = document.querySelector('.ctr-scroll'), t = s.getBoundingClientRect().top + document.querySelector('.ctr-cols').offsetHeight; const li = [...s.querySelectorAll('.ctr-list > li')].find((l) => l.getBoundingClientRect().bottom > t + 4); return { id: li.dataset.id, at: li.getBoundingClientRect().bottom - t, room: s.scrollHeight - s.clientHeight }; })()`;
  await E(
    `(document.querySelector('.ctr-scroll').scrollTop = 20, new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`,
  );
  const from = await E(top);
  for (const list of ['[]', '[3000, 3001, 8080]']) {
    await ports(list);
    const now = await E(top);
    if (now.room <= 24) break;
    compared.push(w + 'x' + height);
    if (now.id !== from.id || Math.abs(now.at - from.at) > 3) moved.push(w + 'x' + height + ' ' + JSON.stringify([from, now]));
  }
}

async function checkAtRest(c) {
  const { h, E } = c;
  // At rest nothing is fitted: seconds that tick in an uptime do not change its
  // width. No reading comes meanwhile: it is fitted, and it brings back start
  // times whose uptime may grow (9s to 10s), which is fitted too.
  const rest = await E(`(async () => {
  const s = document.getElementById('section-containers').__containers, box = document.querySelector('.ctr-scroll'), list = box.querySelector('.ctr-list');
  const got = { ticks: 0, fits: 0, ended: false, alone: false, by: [] };
  const started = new Date(Date.now() - 150000).toISOString();
  const mine = { ...s.view, containers: s.view.containers.map((c) => (c.startedAt ? { ...c, startedAt: started } : c)) };
  s.inject(mine);
  got.ended = !!box.style.maxHeight;
  // (The frames in which rows that changed their height are fitted once more.)
  for (let i = 0; i < 5; i++) await new Promise((r) => requestAnimationFrame(r));
  const watch = new MutationObserver((all) => {
    if (all.some((m) => m.target === box && m.attributeName === 'style')) got.fits++;
    if (all.some((m) => m.type === 'childList' && m.target.classList.contains('ctr-uptime'))) got.ticks++;
  });
  watch.observe(box, { attributes: true, childList: true, subtree: true });
  // (Who asked for it: the fit reads the rows of the list.)
  const rows = Object.getOwnPropertyDescriptor(Element.prototype, 'children').get;
  Object.defineProperty(list, 'children', { configurable: true, get() { got.by.push(new Error().stack.split('\\n').slice(3, 6).map((l) => l.trim()).join(' < ')); return rows.call(this); } });
  await new Promise((r) => setTimeout(r, 4500));
  delete list.children;
  watch.disconnect();
  got.alone = s.view === mine;
  return got;
})()`);
  h.check(
    'at rest the containers list is not fitted again, also while uptimes count their seconds',
    rest.ended && rest.alone && rest.ticks > 0 && rest.fits === 0,
    JSON.stringify(rest),
  );
}

async function checkGrownUptime(c) {
  const { h, E, ids } = c;
  // An uptime that grows wider (59s to 1m 0s) takes room from the links of its
  // line: the row then shows what a row drawn with that uptime shows. Its line is
  // made as narrow as it takes for the two to differ.
  const grown = await E(`(async () => {
  const s = document.getElementById('section-containers').__containers, id = ${JSON.stringify(ids[0])}, view = s.view;
  const row = document.querySelector('.ctr-row[data-id="' + id + '"]'), line = row.querySelector('.ctr-meta'), cell = row.querySelector('.ctr-links-inline');
  const drawn = () => [...cell.querySelectorAll('.ctr-link-item')].map((n) => (n.hidden ? '-' : n.textContent)).join(' ') + ' ' + (cell.querySelector('.ctr-link-more:not([hidden])') || { textContent: '' }).textContent + (line.classList.contains('is-tight') ? ' tight' : '');
  const put = (ago) => {
    const mine = { ...view, containers: view.containers.map((c) => (c.id === id ? { ...c, links: [3000, 3001, 8080], startedAt: new Date(Date.now() - ago).toISOString() } : c)) };
    s.inject(mine);
    return mine;
  };
  let got = { ok: false, why: 'no width for which the two differ' };
  for (let less = 0; less < 600 && got.why; less += 4) {
    line.style.paddingRight = less + 'px';
    put(40500);
    const short = drawn();
    put(60500);
    const long = drawn();
    if (short === long) continue;
    const mine = put(57500), up = row.querySelector('.ctr-uptime'), seen = [up.textContent + ': ' + drawn()];
    for (let i = 0; i < 50 && !/1m/.test(up.textContent); i++) await new Promise((r) => setTimeout(r, 100));
    for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    seen.push(up.textContent + ': ' + drawn());
    got = { less, short, long, seen, alone: s.view === mine, ok: s.view === mine && /^Up 5\\ds: /.test(seen[0]) && seen[0].endsWith(': ' + short) && /^Up 1m \\ds: /.test(seen[1]) && seen[1].endsWith(': ' + long) };
  }
  line.style.paddingRight = '';
  return got;
})()`);
  h.check('an uptime that grows wider (59s to 1m 0s) fits the links of its row again', grown.ok, JSON.stringify(grown));
}

// Pictures of the list and of a log under it, at a narrow and a wide window.
async function pictures(c) {
  const { h, E, ids, theme, go } = c;
  for (const w of [760, 1440]) {
    await h.viewport(w, w === 760 ? 900 : 620);
    await go('#/containers');
    await E(`(document.querySelector('.ctr-scroll').scrollTop = 0, true)`);
    await go('#/containers/' + ids[0]);
    await h.shot('list-end-log-' + w + '-' + theme);
    await go('#/containers');
    await E(`(document.querySelector('.ctr-scroll').scrollTop = 0, true)`);
    await h.shot('list-end-' + w + '-' + theme);
  }
}

/**
 * Checks that the containers list ends after a whole row: at many sizes, with a
 * log open or none, while readings change its rows, with a row opened or the
 * list scrolled; at rest it is not fitted again.
 * @param {import('./harness.mjs').Harness} h
 * @param {any} ids a row near the top and the last one of the list
 */
export async function checkListEnd(h, ids) {
  const c = context(h, ids);
  const { go } = c;
  for (const log of [false, true]) await checkShape(c, log);
  await checkOpenedRow(c);
  await h.viewport(760, 540);
  await go('#/containers');
  const readAgain = await holdReadings(h, go);
  await checkAtRest(c);
  await checkGrownUptime(c);
  await readAgain();
  await pictures(c);
}
