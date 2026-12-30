// The steps of drag.txt, as window.__play: each gesture goes out to the drive,
// which sends it to the web view as mouse events. On the diagram a drag from a
// thing pans it and a press opens a card; in Memory the reader over the table
// and over the map is widened and narrowed by its edge, with the frames of the
// drag counted. After play-lib.js.
const { sleep, until, pointOf } = window.__t;
/** The first element of the selector. */
const q = (s) => document.querySelector(s);
const box = (s) => q(s).getBoundingClientRect();
/** The width the reader has. */
const wide = () => Math.round(box('.mem-sidepanel').width);
/** The line of an expectation, held or not. */
const said = (good, line) => (good ? { ok: line } : { fail: line });
/** The button of that word in the switch between table and map. */
const show = (view) =>
  /** @type {HTMLElement} */ ([...document.querySelectorAll('.mem-seg-btn')].find((b) => b.textContent === view)).click();

/** Goes to Memory and opens the first note over the table; returns whether it did. */
async function* open() {
  location.hash = '#/memory';
  if (!(await until(() => q('.mem-c3') && q('.mem-c3')._mem3.probe().notes > 0, 20000))) {
    yield { fail: 'memory: no notes' };
    return false;
  }
  if (!q('.mem-main').matches('.is-right-closed')) q('.mem-sidebar-btn[title="Hide the reader"]').click();
  show('Table');
  await sleep(600);
  const row = pointOf('.mem-table tbody tr .mem-td-t');
  if (!row) {
    yield { fail: 'memory: no row to press' };
    return false;
  }
  yield { press: row };
  if (!(await until(() => q('.mem-main.is-peek .mem-r-title'), 6000))) {
    yield { fail: 'memory: the note did not open over the table' };
    return false;
  }
  await sleep(500);
  return true;
}
/** A point of the edge: 3 px off the middle of the handle, so that it is grabbed without aiming. */
const grab = () => {
  const p = pointOf('.mem-resize-r');
  return /** @type {number[]} */ (p && [p[0] - 3, p[1]]);
};
/** Whether over the table it still ends where the reader starts; the map lies under it. */
const beside = (view) => view === 'Map' || Math.abs(box('.mem-table-wrap').right - box('.mem-sidepanel').left) < 1.5;

/** The reader over the table, then over the map, is made wider and narrower by its edge. */
async function* reader() {
  if (!(yield* open())) return;
  for (const view of ['Table', 'Map']) {
    show(view);
    await sleep(600);
    const usual = wide();
    if (yield* wider(view, usual)) yield* narrower(view, usual);
  }
}

/** Starts noting the gaps between frames; the function returned stops it and gives them, sorted. */
const frameGaps = () => {
  const gaps = [];
  let last = 0,
    on = true;
  const frame = (now) => {
    if (last) gaps.push(now - last);
    last = now;
    if (on) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return () => {
    on = false;
    return gaps.sort((a, b) => a - b);
  };
};

/** The edge shows under the pointer and widens the reader by 150 px; false with no handle. */
async function* wider(view, usual) {
  const p = grab();
  if (!p) {
    yield { fail: view + ': no handle on the overlay' };
    return false;
  }
  yield { move: [p[0] - 80, p[1], p[0], p[1], 8] };
  await sleep(500);
  yield said(
    getComputedStyle(q('.mem-resize-r')).cursor === 'col-resize' &&
      getComputedStyle(q('.mem-resize-r'), '::after').backgroundColor !== 'rgba(0, 0, 0, 0)',
    view + ': under the pointer the edge shows its line and cursor',
  );
  const stop = frameGaps();
  yield { drag: [p[0], p[1], p[0] - 150, p[1], 30] };
  await sleep(900);
  const gaps = stop();
  yield said(
    Math.abs(wide() - usual - 150) <= 2 && beside(view),
    view + ': a drag of the edge by 150 px took the reader from ' + usual + ' to ' + wide() + (beside(view) ? '' : ', the table under it'),
  );
  yield {
    say:
      view +
      ': frames of the drag, median and 95th percentile ms ' +
      [gaps[gaps.length >> 1], gaps[Math.floor(gaps.length * 0.95)]].map(Math.round).join(' '),
  };
  return true;
}

/** The reader is narrowed by 260 px, keeping the place of what is read, then set back to its usual width. */
async function* narrower(view, usual) {
  // what is read stays at the top as the lines break anew (the demo notes are short: paragraphs are added)
  const md = q('.mem-md'),
    r = q('.mem-reader');
  md.replaceChildren(
    ...Array.from({ length: 30 }, (_, i) =>
      Object.assign(document.createElement('p'), {
        textContent: 'Paragraph ' + i + '. ' + 'invented words that break into other lines '.repeat(8),
      }),
    ),
  );
  r.scrollTop += md.children[15].getBoundingClientRect().top - r.getBoundingClientRect().top + 20;
  await sleep(400);
  const at = () => [...md.children].findIndex((c) => c.getBoundingClientRect().bottom > r.getBoundingClientRect().top + 1);
  const read = at();
  let p = grab();
  yield { drag: [p[0], p[1], p[0] + 260, p[1], 26] };
  await sleep(900);
  yield said(
    at() === read && beside(view) && Math.abs(wide() - usual + 110) <= 2,
    view + ': narrowed to ' + wide() + ', paragraph ' + at() + ' of ' + read + ' still at the top',
  );
  p = grab();
  yield { double: p };
  await sleep(900);
  yield said(wide() === usual && beside(view), view + ': a double click on the edge set the usual width, ' + wide());
}

const at = () => {
  const m = new DOMMatrix(document.querySelector('.ag-world').style.transform);
  return [m.e, m.f];
};
const opened = () => !!document.querySelector('.ag-doc:not([hidden]), .ag-drawer:not([hidden])');
const fit = async () => {
  document.querySelector('.ag-btn[aria-label^="Fit"]').click();
  await sleep(600);
};
/** A drag from what the selector names moves the diagram all the way and opens nothing. */
async function* from(name, sel) {
  await fit();
  const p = pointOf(sel);
  if (!p) {
    yield {
      fail:
        name +
        ': no ' +
        sel +
        ' to drag from ' +
        JSON.stringify([
          innerWidth,
          innerHeight,
          [...document.querySelectorAll(sel)].map((n) => {
            const r = n.getBoundingClientRect(),
              t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return [Math.round(r.x), Math.round(r.y), Math.round(r.width), t && t.getAttribute('class')];
          }),
        ]),
    };
    return;
  }
  const before = at(),
    hash = location.hash;
  yield { drag: [p[0], p[1], p[0] + 120, p[1] - 80, 10] };
  await sleep(900);
  const now = at(),
    by = [now[0] - before[0], now[1] - before[1]];
  const good = Math.abs(by[0] - 120) < 2 && Math.abs(by[1] + 80) < 2 && !opened() && location.hash === hash;
  const line = name + ': a drag from ' + sel + ' moved ' + by.map(Math.round).join(',');
  yield good ? { ok: line } : { fail: line + ' of 120,-80, opened ' + opened() + ' ' + location.hash };
}
/** A press without movement on a card's words or name opens it; false with none to press. */
async function* opens(name) {
  await fit();
  const p = pointOf(name === 'slimes' ? '.ag-box[data-type="worker"] .sl-text' : '.ag-box[data-type="worker"] .ag-name');
  if (!p) {
    yield { fail: name + ': no card to press' };
    return false;
  }
  yield { press: p };
  const open = await until(opened, 6000);
  yield open ? { ok: name + ': a press without movement opens the card' } : { fail: name + ': the card did not open' };
  return true;
}

const look = await import('/app/look.js');
const targets = {
  professional: ['.ag-box[data-type="worker"] .ag-open', '.ag-box .ag-name', '.ag-llabel'],
  slimes: ['.ag-box[data-type="worker"] .mascot', '.ag-box .sl-text', '.ag-llabel'],
};

async function* steps() {
  location.hash = '#/agents';
  for (const name of ['professional', 'slimes']) {
    look.setLook(name);
    await sleep(1500);
    for (const sel of targets[name]) yield* from(name, sel);
    if (!(yield* opens(name))) continue;
    location.hash = '#/agents';
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(800);
  }
  look.setLook('professional');
  yield* reader();
}

window.__play = steps();
return 'ready';
