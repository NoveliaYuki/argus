#!/usr/bin/env node
// Headless browser check of two fingers, the wheel and a pinch on the Agents
// diagram, on the program's INVENTED demo data, in both looks:
//
//   moves    the view moves by exactly the deltas, both ways at once, and does not zoom; lines, Shift and Alt
//   zoom     Command or Control with a wheel; a pinch as a wheel with Control and as gesture events, never twice
//   runout   a scroll that began over a panel or elsewhere moves nothing; a scroll stays what it began as
//   panel    an open panel scrolls by itself
//   kept     a view moved so stays through a change of the team, a closed panel and a new start
//   hover    the tip and the hover are gone while it moves and come back where the pointer is then
//   limit    a drag, a run-out, every zoom, the arrow keys and a saved view leave a card in sight
//   press    a press right after still makes a slime jump
//
//   node test/browser/agents-hands.mjs [--out DIR] [--chrome PATH] [--theme light]

import { Harness, sleep, setAppearance } from './lib/harness.mjs';
import { PHONES, fingers, phoneTab } from './lib/touch.mjs';

const READY = `!document.documentElement.hasAttribute('data-veil') && document.body.dataset.section === 'agents' && document.querySelectorAll('.ag-box').length > 3`;
const VIEW = `(() => { const m = new DOMMatrix(document.querySelector('.ag-world').style.transform); return { x: m.e, y: m.f, k: m.a }; })()`;
const RUN = 250; // ms: longer than the diagram takes to say that a scroll is over
// What the page dispatches: a turn of the wheel or of two fingers, and a pinch as WebKit tells it.
const IN_PAGE = `window.__say = (how, on = '.ag-cv') => {
  const n = document.querySelector(on), r = document.querySelector('.ag-cv').getBoundingClientRect();
  const at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  const { type, ...told } = how;
  const e = type
    ? Object.assign(new Event(type, { bubbles: true, cancelable: true }), at, told)
    : new WheelEvent('wheel', { bubbles: true, cancelable: true, ...at, ...how });
  n.dispatchEvent(e);
  return e.defaultPrevented;
};`;

const near = (a, b, by = 0.6) => Math.abs(a - b) <= by;
const at = (v, x, y, k) => near(v.x, x) && near(v.y, y) && near(v.k, k, 1e-4);
// The view after a zoom by f about a place of the diagram's window.
const zoomed = (v, f, [mx, my]) => ({ k: v.k * f, x: mx - (mx - v.x) * f, y: my - (my - v.y) * f });
const is = (got, want) => at(got, want.x, want.y, want.k);

function bench(h, base, theme) {
  const E = (x) => h.evaluate(x);
  const ready = async () => {
    await sleep(300);
    await h.until(READY, 25000);
    await E(IN_PAGE);
    await sleep(900);
    h.pointer = null;
  };
  const open = async (look) => {
    await h.page('Page.navigate', { url: base });
    await h.until(`document.querySelectorAll('.ag-box').length > 0`, 25000);
    await E(
      `(localStorage.clear(), localStorage.setItem('agent-monitor.look', '"${look}"'), ${setAppearance(theme)}, location.reload(), true)`,
    );
    await ready();
  };
  const view = () => E(VIEW);
  // Events one after the other in one go, as one scroll; then the view.
  const say = async (...hows) => {
    await sleep(RUN);
    await E(`${JSON.stringify(hows)}.forEach((o) => window.__say(o)), true`);
    await sleep(RUN);
    return view();
  };
  const fit = async () => {
    await E(`document.querySelector('.ag-btn[aria-label^="Fit"]').click(), true`);
    await sleep(700);
  };
  const middle = () => E(`(() => { const n = document.querySelector('.ag-cv'); return [n.clientWidth / 2, n.clientHeight / 2]; })()`);
  return { h, E, open, ready, view, say, fit, middle };
}

// Real turns of two fingers, as the browser takes them.
async function moves({ h, E, view, say, fit }, look) {
  await fit();
  const [x, y] = await E(
    `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  await E(`document.querySelector('.ag-cv').addEventListener('wheel', (e) => (window.__deltas = [e.deltaX, e.deltaY]), true)`);
  const wrong = [];
  for (const [across, down] of [
    [0, 90],
    [70, 0],
    [-60, -44],
    [36, -80],
  ]) {
    const was = await view();
    await h.mouse('mouseWheel', x, y, { deltaX: across, deltaY: down });
    await sleep(RUN);
    const got = await view();
    // What the event carried: the browser may hand the page a part of what was sent.
    const [dx, dy] = await E(`window.__deltas`);
    const ways = !!dx === !!across && !!dy === !!down && dx * across >= 0 && dy * down >= 0;
    if (!ways || !at(got, was.x - dx, was.y - dy, was.k)) wrong.push({ dx, dy, was, got });
  }
  h.check(
    `${look}: two fingers move the view by exactly the deltas, up, sideways and diagonally, with no zoom`,
    !wrong.length,
    JSON.stringify(wrong),
  );
  let was = await view();
  let got = await say(...Array(5).fill({ deltaX: 3, deltaY: -7 }));
  h.check(`${look}: each event of a scroll is one step`, at(got, was.x - 15, was.y + 35, was.k), JSON.stringify({ was, got }));
  was = got;
  got = await say({ deltaMode: 1, deltaX: -1, deltaY: 3 });
  h.check(`${look}: a wheel that counts in lines moves by lines`, at(got, was.x + 32, was.y - 96, was.k), JSON.stringify({ was, got }));
  was = got;
  got = await say({ deltaY: 90, shiftKey: true });
  h.check(`${look}: with Shift the wheel moves sideways`, at(got, was.x - 90, was.y, was.k), JSON.stringify({ was, got }));
  was = got;
  got = await say({ deltaY: 40, altKey: true });
  h.check(`${look}: with Alt it moves too`, at(got, was.x - 40, was.y, was.k), JSON.stringify({ was, got }));
}

async function zooms({ h, view, say, fit, middle }, look) {
  await fit();
  const mid = await middle();
  let was = await view();
  let got = await say({ deltaY: -100, metaKey: true });
  h.check(`${look}: Command and the wheel zoom about the pointer`, is(got, zoomed(was, Math.exp(0.16), mid)), JSON.stringify({ was, got }));
  was = got;
  got = await say({ deltaY: 20, ctrlKey: true });
  h.check(`${look}: a pinch told as a wheel with Control zooms`, is(got, zoomed(was, Math.exp(-0.2), mid)), JSON.stringify({ was, got }));
}

async function pinches({ h, E, view, say, fit, middle }, look) {
  await fit();
  const mid = await middle();
  const was = await view();
  await sleep(RUN);
  const taken = await E(
    `[{ type: 'gesturestart', scale: 1 }, { type: 'gesturechange', scale: 1.1 }, { type: 'gesturechange', scale: 1.21 }].map((o) => window.__say(o))`,
  );
  let got = await view();
  h.check(
    `${look}: a pinch told as gestures zooms by its scale about the pointer, and the page does not`,
    is(got, zoomed(was, 1.21, mid)) && taken.every(Boolean),
    JSON.stringify({ was, got, taken }),
  );
  got = await say({ deltaY: -10, ctrlKey: true });
  h.check(`${look}: the wheel with Control that comes with it is not taken twice`, is(got, zoomed(was, 1.21, mid)), JSON.stringify(got));
  let now = got;
  got = await say({ deltaX: 20, deltaY: 30 });
  h.check(`${look}: two fingers that move while they pinch do both`, at(got, now.x - 20, now.y - 30, now.k), JSON.stringify({ now, got }));
  const ended = await E(`window.__say({ type: 'gestureend', scale: 1.21 })`);
  now = got;
  got = await say({ deltaY: 10, ctrlKey: true });
  h.check(
    `${look}: after the pinch the wheel with Control zooms again`,
    ended && is(got, zoomed(now, Math.exp(-0.1), mid)),
    JSON.stringify(got),
  );
}

async function runOut({ h, E, view, say, fit, middle }, look) {
  await fit();
  const mid = await middle();
  let was = await view();
  for (const where of ['.ag-stage', 'body']) {
    await sleep(RUN);
    await E(`window.__say({ deltaY: 30 }, '${where}'), window.__say({ deltaY: 30 }), window.__say({ deltaY: 30, ctrlKey: true }), true`);
    const got = await view();
    h.check(
      `${look}: a scroll that began outside the diagram (${where}) moves and zooms nothing`,
      is(got, was),
      JSON.stringify({ was, got }),
    );
  }
  let got = await say({ deltaY: 30 });
  h.check(`${look}: the next scroll over the diagram moves it`, at(got, was.x, was.y - 30, was.k), JSON.stringify({ was, got }));
  was = got;
  got = await say({ deltaY: 20 }, { deltaY: 20, metaKey: true });
  h.check(
    `${look}: what runs on of a move does not zoom when Command goes down`,
    at(got, was.x, was.y - 40, was.k),
    JSON.stringify({ was, got }),
  );
  was = got;
  got = await say({ deltaY: -20, metaKey: true }, { deltaY: -20 });
  h.check(
    `${look}: what runs on of a zoom does not move when Command is let go`,
    is(got, zoomed(was, Math.exp(0.064), mid)),
    JSON.stringify(got),
  );
}

// A scroll begun less than a pause after another is taken at once: its pointer
// has moved, or it is larger than what ran on before it.
async function newScroll({ h, E, view, fit, middle }, look) {
  await fit();
  const mid = await middle();
  const [x, y] = await E(
    `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
  );
  const turn = async (...says) => {
    await sleep(RUN);
    await E(`${says.join(', ')}, true`);
    await sleep(RUN);
    return view();
  };
  const elsewhere = `window.__say({ deltaY: 30 }, '.ag-stage')`;
  const here = (how) => `window.__say(${JSON.stringify(how)})`;
  let was = await view();
  let got = await turn(elsewhere, here({ deltaY: 10, clientX: x + 40, clientY: y }));
  h.check(
    `${look}: a scroll over the diagram right after one elsewhere is taken at once`,
    at(got, was.x, was.y - 10, was.k),
    JSON.stringify({ was, got }),
  );
  was = got;
  got = await turn(elsewhere, ...[28, 20, 20, 4].map((deltaY) => here({ deltaY })));
  h.check(`${look}: what runs on under a resting pointer and only gets smaller moves nothing`, is(got, was), JSON.stringify({ was, got }));
  got = await turn(elsewhere, ...[28, 20, 36, 12].map((deltaY) => here({ deltaY })));
  h.check(`${look}: two steps of a run-out handed as one move nothing`, is(got, was), JSON.stringify({ was, got }));
  got = await turn(elsewhere, ...[2, 3, 4].map((deltaY) => here({ deltaY })));
  h.check(`${look}: a turn that grows twice is a new scroll`, at(got, was.x, was.y - 4, was.k), JSON.stringify({ was, got }));
  was = got;
  got = await turn(elsewhere, here({ deltaY: 4 }), here({ deltaY: 9 }));
  h.check(`${look}: a larger turn under a resting pointer is a new scroll`, at(got, was.x, was.y - 9, was.k), JSON.stringify({ was, got }));
  was = got;
  got = await turn(here({ deltaY: 20 }), here({ deltaY: -100, metaKey: true, clientX: x + 30, clientY: y }));
  h.check(
    `${look}: a Command wheel right after a move zooms`,
    is(got, zoomed({ k: was.k, x: was.x, y: was.y - 20 }, Math.exp(0.16), [mid[0] + 30, mid[1]])),
    JSON.stringify({ was, got }),
  );
}

// A pinch whose end is never told holds nothing back for long.
async function lostPinch({ h, E, view, say, fit, middle }, look) {
  await fit();
  const mid = await middle();
  await E(`[{ type: 'gesturestart', scale: 1 }, { type: 'gesturechange', scale: 1.1 }].forEach((o) => window.__say(o))`);
  await sleep(1400);
  const was = await view();
  const got = await say({ deltaY: 10, ctrlKey: true });
  h.check(
    `${look}: after a pinch that lost its end the wheel with Control zooms again`,
    is(got, zoomed(was, Math.exp(-0.1), mid)),
    JSON.stringify({ was, got }),
  );
  await E(`window.__say({ type: 'gestureend', scale: 1.1 })`);
}

const drawer = async ({ h }) => {
  const p = await h.center('.ag-box[data-id="c:North"] .ag-open');
  await h.click(...p);
  await h.until(`!document.querySelector('.ag-drawer').hidden`, 5000);
  await sleep(900);
};

async function panel(c) {
  const { h, E, view, open } = c;
  await h.viewport(1440, 420);
  await open('professional');
  await drawer(c);
  const was = await view();
  const p = await h.center('.ag-dr-scroll');
  await h.mouse('mouseWheel', p[0], p[1], { deltaX: 0, deltaY: 80 });
  await sleep(RUN);
  const scrolled = await E(`document.querySelector('.ag-dr-scroll').scrollTop`);
  const got = await view();
  h.check('an open panel scrolls by itself and moves no diagram', scrolled > 0 && is(got, was), JSON.stringify({ scrolled, was, got }));
  const q = await E(
    `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + 200, r.top + r.height / 2]; })()`,
  );
  await h.mouse('mouseWheel', p[0], p[1], { deltaX: 0, deltaY: 80 });
  await h.mouse('mouseWheel', q[0], q[1], { deltaX: 0, deltaY: 30 });
  await sleep(RUN);
  const next = await view();
  h.check('a real scroll on the diagram right after one on the panel moves it', next.y < got.y - 5, JSON.stringify({ got, next }));
  // Dragged far to the right: a card stays in sight left of the panel.
  await drag(h, q, [600, 0], 5);
  const beside = await E(SIGHT);
  h.check('beside an open panel a card stays in sight left of it', beside.seen > 0, JSON.stringify(beside));
  await h.viewport(1440, 900);
}

async function kept(c) {
  const { h, E, view, say, open, ready } = c;
  await open('professional');
  await drawer(c);
  const moved = await say({ deltaX: 45, deltaY: -25 });
  await E(`document.querySelector('.ag-dr-close').click(), true`);
  await sleep(700);
  let got = await view();
  h.check('moved by two fingers beside a panel, the view stays when the panel closes', is(got, moved), JSON.stringify({ moved, got }));
  const boxes = () => E(`document.querySelectorAll('.ag-box').length`);
  const before = await boxes();
  await E(`(async () => {
    (await import('/app/store.js')).holdForTest(true);
    const real = window.fetch;
    window.fetch = async (url, options) => {
      const got = await real(url, options);
      if (!/\\/api\\/v3\\/pipeline/.test(url) || !got.ok) return got;
      const body = await got.json();
      return new Response(JSON.stringify({ ...body, lanes: body.lanes.slice(0, 2) }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const d = await import('/v3/data.js');
    await d.refresh(); await d.refresh();
  })()`);
  await sleep(900);
  got = await view();
  const after = await boxes();
  h.check('the view stays when the team changes', after !== before && is(got, moved), JSON.stringify({ before, after, moved, got }));
  await h.page('Page.reload');
  await ready();
  got = await view();
  h.check(
    'and it is where it was at the next start',
    near(got.x, moved.x, 1) && near(got.y, moved.y, 1) && near(got.k, moved.k, 0.002),
    JSON.stringify({ moved, got }),
  );
}

// The cards in sight: 80 px of their width and 60 px of their height, or all of
// a smaller one, in what no panel covers; and the most that any card shows.
const SIGHT = `(() => {
  const v = document.querySelector('.ag-cv').getBoundingClientRect(), d = document.querySelector('.ag-drawer');
  const right = d && !d.hidden ? Math.min(v.right, d.getBoundingClientRect().left) : v.right;
  let seen = 0, most = [0, 0];
  for (const n of document.querySelectorAll('.ag-box')) {
    const r = n.getBoundingClientRect();
    const w = Math.min(r.right, right) - Math.max(r.left, v.left), h = Math.min(r.bottom, v.bottom) - Math.max(r.top, v.top);
    if (r.width && w >= Math.min(80, r.width) - 1 && h >= Math.min(60, r.height) - 1) { seen++; most = [Math.max(most[0], Math.round(w)), Math.max(most[1], Math.round(h))]; }
  }
  return { seen, most };
})()`;

// The diagram dragged by (dx, dy) from that place, `times` times over.
async function drag(h, from, by, times = 1) {
  const [x, y] = from,
    [dx, dy] = by;
  for (let i = 0; i < times; i++) {
    await h.mouse('mousePressed', x, y, { button: 'left', clickCount: 1 });
    await h.mouse('mouseMoved', x + dx / 2, y + dy / 2, { button: 'left', buttons: 1 });
    await h.mouse('mouseMoved', x + dx, y + dy, { button: 'left', buttons: 1 });
    await h.mouse('mouseReleased', x + dx, y + dy, { button: 'left', clickCount: 1 });
    await sleep(RUN);
  }
}

// A place of the diagram's background near its top left, and its window.
const CORNER = `(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left + 6, r.top + 6, r.left, r.top]; })()`;

async function limit({ h, E, view, say, fit, ready }, look) {
  await fit();
  const [x, y, left, top] = await E(CORNER);
  const [w, high] = await E(`(() => { const n = document.querySelector('.ag-cv'); return [n.clientWidth, n.clientHeight]; })()`);
  for (const [from, by] of [
    [
      [x, y],
      [700, 450],
    ],
    [
      [left + w - 60, top + high - 60],
      [-700, -450],
    ],
  ]) {
    await fit();
    const was = await view();
    await drag(h, from, by, 6);
    const got = await E(SIGHT);
    const now = await view();
    h.check(
      `${look}: dragging far ${by[0] > 0 ? 'down and right' : 'up and left'} stops with a card in sight`,
      got.seen > 0 && (now.x - was.x) * by[0] > 0 && Math.abs(now.x - was.x) > 300,
      JSON.stringify({ got, was, now }),
    );
  }
  await fit();
  await sleep(RUN);
  const run = await E(`Array.from({ length: 40 }, () => {
    window.__say({ deltaY: 90 });
    return ${VIEW}.y;
  })`);
  const still = await E(SIGHT);
  const back = run.filter((v, i) => i && v > run[i - 1] + 0.1).length;
  h.check(
    `${look}: a run-out stops with a card in sight and does not bounce`,
    still.seen > 0 && !back && run.at(-1) === run.at(-2),
    JSON.stringify({ still, back, run: run.slice(-8) }),
  );
  const corner = { clientX: left + 6, clientY: top + 6 };
  await fit();
  await drag(h, [x, y], [500, 350]);
  await say(...Array(8).fill({ deltaY: -100, metaKey: true, ...corner }));
  await sleep(900);
  let got = await E(SIGHT);
  h.check(`${look}: a zoom into an empty corner ends with a card in sight`, got.seen > 0, JSON.stringify(got));
  await fit();
  await drag(h, [x, y], [500, 350]);
  await E(
    `[{ type: 'gesturestart', scale: 1 }, { type: 'gesturechange', scale: 4 }, { type: 'gestureend', scale: 4 }].forEach((o) => window.__say({ ...o, ...${JSON.stringify(corner)} }))`,
  );
  await sleep(900);
  got = await E(SIGHT);
  h.check(`${look}: a pinch into an empty corner ends with a card in sight`, got.seen > 0, JSON.stringify(got));
  await E(`(localStorage.setItem('agent-monitor.agents.view3', '{"x":-9000,"y":-7000,"k":1}'), location.reload(), true)`);
  await ready();
  got = await E(SIGHT);
  h.check(`${look}: a view saved out of sight opens with a card in it`, got.seen > 0, JSON.stringify({ got, view: await view() }));
}

// From where only a little of one card is in sight: the zoom buttons, the keys
// and life size keep a card there, and the arrow keys go no farther.
async function limitKeys({ h, E, view, fit }, look) {
  const key = (name) =>
    E(
      `document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', shiftKey: true, bubbles: true, cancelable: true })), true`,
    );
  const click = (sel) => E(`document.querySelector('${sel}').click(), true`);
  const atLimit = async (farOut) => {
    await fit();
    // One after the other: a click before the last one's glide is over adds nothing.
    for (let i = 0; i < farOut; i++) (await click('.ag-btn[aria-label="Zoom out"]'), await sleep(450));
    await sleep(300);
    const [x, y] = await E(CORNER);
    await drag(h, [x, y], [700, 450], 6);
    return view();
  };
  const arrows = async () => {
    for (let i = 0; i < 3; i++) (await key('ArrowLeft'), await key('ArrowUp'));
  };
  for (const [name, farOut, act] of /** @type {[string, number, () => Promise<unknown>][]} */ ([
    ['the button Zoom in', 0, () => click('.ag-btn[aria-label="Zoom in"]')],
    ['the button Zoom out', 0, () => click('.ag-btn[aria-label="Zoom out"]')],
    ['the key +', 0, () => key('+')],
    ['the key -', 0, () => key('-')],
    ['life size by its button', 3, () => click('.ag-zoomword')],
    ['life size by the key 0', 3, () => key('0')],
    ['the arrow keys', 0, arrows],
  ])) {
    const was = await atLimit(farOut);
    const before = await E(SIGHT);
    await act();
    await sleep(900);
    const got = await E(SIGHT);
    const now = await view();
    h.check(
      `${look}: after ${name} at the limit a card is still in sight`,
      before.seen > 0 && got.seen > 0 && (act === arrows || now.k !== was.k),
      JSON.stringify({ before, got, was, now }),
    );
  }
}

// A wheel zoom into an empty corner, and the diagram out of the layout within its
// pause: with no size there is nothing to judge the view by. (The app's own pages
// keep a left diagram laid out, so the check takes it out itself.)
async function noSize({ h, E, view, fit }, look) {
  await fit();
  const [x, y, left, top] = await E(CORNER);
  await drag(h, [x, y], [500, 350]);
  const was = await E(`(() => {
    for (let i = 0; i < 8; i++) window.__say({ deltaY: -100, metaKey: true, clientX: ${left + 6}, clientY: ${top + 6} });
    const view = ${VIEW};
    document.querySelector('.ag-cv').style.display = 'none';
    return view;
  })()`);
  await sleep(900);
  const got = await view();
  await E(`(document.querySelector('.ag-cv').style.display = '', true)`);
  await sleep(700);
  h.check(`${look}: a diagram with no size is not brought back from a zoom`, is(got, was), JSON.stringify({ was, got }));
}

// Two fingers on a screen pinch every card out of sight: letting go brings one back.
async function touchPinch(h, base, look) {
  await phoneTab(h, base, PHONES[0], { look });
  const hand = fingers(h);
  const E = (x) => h.evaluate(x);
  const [left, top] = await E(`(() => { const r = document.querySelector('.ag-cv').getBoundingClientRect(); return [r.left, r.top]; })()`);
  for (let i = 0; i < 6; i++) {
    await hand.down(0, left + 20, top + 20);
    await hand.move({ 0: [left + 380, top + 500] });
    await hand.up();
  }
  await sleep(900);
  const before = await E(SIGHT);
  const was = await E(VIEW);
  await hand.down(0, left + 20, top + 20);
  await hand.down(1, left + 60, top + 60);
  await hand.move({ 0: [left + 10, top + 10], 1: [left + 260, top + 260] });
  await hand.up();
  await sleep(900);
  const got = await E(SIGHT);
  const now = await E(VIEW);
  h.check(
    `${look}: a pinch of two fingers into an empty corner ends with a card in sight`,
    before.seen > 0 && got.seen > 0 && now.k > was.k * 1.5,
    JSON.stringify({ before, got, was, now }),
  );
}

// A scroll while the diagram is held for a drag stays.
async function heldScroll({ h, E, view, fit }, look) {
  await fit();
  const [x, y] = await E(CORNER);
  const was = await view();
  await h.mouse('mousePressed', x, y, { button: 'left', clickCount: 1 });
  await h.mouse('mouseMoved', x + 30, y, { button: 'left', buttons: 1 });
  await E(`window.__say({ deltaX: 0, deltaY: 40 })`);
  await h.mouse('mouseMoved', x + 40, y, { button: 'left', buttons: 1 });
  await h.mouse('mouseReleased', x + 40, y, { button: 'left', clickCount: 1 });
  await sleep(RUN);
  const got = await view();
  h.check(`${look}: a scroll during a drag is kept by the next move`, at(got, was.x + 40, was.y - 40, was.k), JSON.stringify({ was, got }));
}

// What is lit and said now; `css`: how much of the diagram the stylesheet takes
// the pointer to be on.
const LIT = `(() => ({
  tip: !document.querySelector('.ag-tip').hidden,
  says: document.querySelector('.ag-tip b')?.textContent || '',
  hot: [...document.querySelectorAll('.ag-box.is-hot')].map((n) => n.dataset.id),
  on: document.querySelectorAll('.ag-llabel.on').length,
  css: document.querySelectorAll('.ag-box:hover, .ag-need:hover, .ag-llabel:hover').length,
}))()`;
// Two frames later: the browser says what is under a resting pointer with the next one.
const FRAMES = `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(${LIT}))))`;
// A point of each thing the pointer can rest on: two cards' words, a badge with its card's body, a chip,
// and a line where its chip is not, with room to shake up and down.
const SPOTS = `(() => {
  const mid = (n) => { const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const seen = (n, p) => n.contains(document.elementFromPoint(p.x, p.y));
  const words = [];
  for (const n of document.querySelectorAll('.ag-box[data-type="worker"] :is(.ag-name, .sl-name)')) {
    const box = n.closest('.ag-box'), p = mid(n);
    if (n.getBoundingClientRect().width && seen(box, p)) words.push({ ...p, id: box.dataset.id });
  }
  let need = null, chip = null;
  for (const n of document.querySelectorAll('.ag-need')) {
    const box = n.closest('.ag-box'), p = mid(n), r = box.getBoundingClientRect();
    const body = { x: r.left + r.width / 2, y: r.top + r.height * 0.6 };
    if (seen(n, p) && seen(box, body) && !n.contains(document.elementFromPoint(body.x, body.y))) { need = { ...p, id: box.dataset.id, body }; break; }
  }
  for (const n of document.querySelectorAll('.ag-llabel')) { const p = mid(n); if (seen(n, p)) { chip = p; break; } }
  let line = null;
  for (const n of document.querySelectorAll('.ag-hit')) {
    const r = n.getBoundingClientRect(), x = r.left + r.width / 2;
    // Off it a step to either side, so that a scroll to the side does not slide along it.
    const y = [0.2, 0.8, 0.5].map((f) => r.top + r.height * f).find((y) => [-6, 0, 6].every((d) => seen(n, { x, y: y + d })) && [-12, 12].every((d) => !seen(n, { x: x + d, y })));
    if (y !== undefined) { line = { x, y }; break; }
  }
  return { words, need, chip, line };
})()`;

async function hover({ h, E, open }, look) {
  await open(look);
  // Words of a worker's card, where the pointer rests.
  const p = await E(
    `(() => { for (const n of document.querySelectorAll('.ag-box[data-type="worker"] :is(.ag-name, .sl-name)')) { const r = n.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; if (r.width && n.closest('.ag-box').contains(document.elementFromPoint(x, y))) return { x, y, id: n.closest('.ag-box').dataset.id }; } return null; })()`,
  );
  await h.move(2, 2, 1);
  await h.move(p.x, p.y, 4);
  await h.until(`!document.querySelector('.ag-tip').hidden`, 3000);
  const step = (dy) => `window.__say({ clientX: ${p.x}, clientY: ${p.y}, deltaY: ${dy} })`;
  const resting = await E(LIT);
  await sleep(RUN);
  const moving = await E(`(${step(1)}, ${FRAMES})`);
  await sleep(600);
  const back = await E(LIT);
  h.check(
    `${look}: the tip and the hover go while the view moves and come back under the resting pointer`,
    resting.tip && !moving.tip && !moving.hot.length && back.tip && back.hot.join() === p.id,
    JSON.stringify({ resting, moving, back }),
  );
  const passed = await E(`new Promise((done) => {
    const seen = [];
    let n = 0;
    const frame = () => {
      const now = ${LIT};
      if (n > 2 && (now.tip || now.hot.length || now.css)) seen.push(now);
      if (n++ === 40) return done(seen);
      ${step(12)};
      requestAnimationFrame(() => setTimeout(frame));
    };
    frame();
  })`);
  h.check(`${look}: nothing that passes under the pointer meanwhile is lit`, !passed.length, JSON.stringify(passed.slice(0, 3)));
  await sleep(600);
  await E(`(${step(3000)}, true)`);
  await sleep(600);
  const away = await E(LIT);
  h.check(`${look}: with no card under it afterwards nothing is said`, !away.tip && !away.hot.length, JSON.stringify(away));
}

// A pointer that rests, one step of a scroll under it, and what is lit after.
function resting({ h, E }) {
  return {
    step: (p) => E(`window.__say({ clientX: ${p.x}, clientY: ${p.y}, deltaY: 1 })`),
    rest: async (p) => {
      await h.move(2, 2, 1);
      await h.move(p.x, p.y, 4);
      await sleep(300);
    },
    after: async () => {
      await sleep(600);
      return E(LIT);
    },
  };
}

// The pointer may move within the pause.
async function follows(c, look) {
  const { h, E, fit } = c;
  await fit();
  await sleep(600);
  const [a, b] = (await E(SPOTS)).words;
  const { step, rest, after } = resting(c);
  await rest(a);
  await step(a);
  await h.move(b.x, b.y, 1);
  let got = await after();
  h.check(
    `${look}: a pointer that moved to another card within the pause lights that card only`,
    got.hot.join() === b.id && got.tip,
    JSON.stringify({ a: a.id, b: b.id, got }),
  );
  await rest(a);
  await step(a);
  const [bx, by] = await E(CORNER);
  await h.move(bx, by, 1);
  got = await after();
  h.check(`${look}: a pointer that moved off the cards within the pause lights nothing`, !got.hot.length && !got.tip, JSON.stringify(got));
}

// The pointer may rest on a badge.
async function followsBadge(c, look) {
  const { h, E, fit } = c;
  await fit();
  await sleep(600);
  const { need } = await E(SPOTS);
  const { step, rest } = resting(c);
  await rest(need);
  const still = await E(LIT);
  await step(need);
  await h.until(`!document.querySelector('.ag-cv').classList.contains('scrolling') && !document.querySelector('.ag-tip').hidden`, 3000);
  const on = await E(LIT);
  await h.move(need.body.x, need.body.y, 2);
  await sleep(200);
  let got = await E(LIT);
  h.check(
    `${look}: from a badge that came back under the pointer to its card, the card stays lit`,
    on.hot.join() === need.id &&
      on.tip &&
      /needs you/.test(on.says) &&
      got.hot.join() === need.id &&
      !(got.tip && /needs you/.test(got.says)),
    JSON.stringify({ still, on, got }),
  );
}

// What a pointer rests on in noFrame: a badge's tip says that the worker needs
// you, a line's has its own title, as read there (the chip not under it). A line
// runs up and down: only a scroll to the side carries it away.
const RESTS = [
  { what: 'badge', spot: 'need', off: { deltaY: 300 }, its: 'needs you', onIt: () => true },
  { what: 'line', spot: 'line', off: { deltaX: 300 }, its: '', onIt: (lit) => lit.on > 0 && !lit.css },
];

// A page kept busy past the pause, with no frame in it, has the browser say
// nothing: the tip is said again only where the pointer is still on what it is
// about.
async function noFrame(c, look) {
  for (const on of RESTS) await noFrameOn(c, look, on);
}

// Whether the tip is up with that title, the pointer on what it is about.
const tipUp = (lit, title, onIt) => lit.tip && lit.says.includes(title) && onIt(lit);

async function noFrameOn(c, look, { what, spot, off, its, onIt }) {
  const { h, E, fit } = c;
  await fit();
  await sleep(600);
  const p = (await E(SPOTS))[spot];
  const { rest, after } = resting(c);
  const busy = (how) => `(() => {
    window.__say(${JSON.stringify({ clientX: p.x, clientY: p.y, ...how })});
    const end = performance.now() + 200;
    while (performance.now() < end);
    return true;
  })()`;
  await rest(p);
  const was = await E(LIT);
  const title = its || was.says;
  const rested = !!title && tipUp(was, title, onIt);
  await E(busy({ deltaY: 1 }));
  let got = await after();
  h.check(
    `${look}: the ${what}'s tip comes back after a short scroll with no frame in its pause`,
    rested && got.tip && got.says.includes(title),
    JSON.stringify({ was, got }),
  );
  await rest(p);
  // Every time the tip is said from here on, however briefly.
  await E(`(() => {
    const tip = document.querySelector('.ag-tip');
    window.__said = [];
    new MutationObserver(() => tip.hidden || window.__said.push(tip.textContent)).observe(tip, { attributeFilter: ['hidden'] });
    return true;
  })()`);
  // The tip is up again before the scroll, or there is nothing to say again.
  const again = await E(LIT);
  const up = tipUp(again, title, onIt);
  await E(busy(off));
  got = await after();
  const said = await E(`window.__said`);
  h.check(
    `${look}: and is not said of a ${what} that such a scroll carried away`,
    rested && up && !(got.tip && got.says.includes(title)) && !said.some((s) => s.includes(title)),
    JSON.stringify({ was, again, got, said }),
  );
}

// A chip and its line, and a press while the view still moves.
async function followsChip(c, look) {
  const { h, E, fit } = c;
  await fit();
  await sleep(600);
  const { words, chip } = await E(SPOTS);
  const [a] = words;
  const { step, rest, after } = resting(c);
  const [bx, by] = await E(CORNER);
  await rest(chip);
  const before = await E(LIT);
  await step(chip);
  const moving = await E(FRAMES);
  const back = await after();
  await h.move(bx, by, 2);
  await sleep(200);
  const got = await E(LIT);
  h.check(
    `${look}: a chip and its line are left while the view moves, come back, and are left again`,
    before.on > 0 && !moving.on && !moving.css && !moving.tip && back.on === before.on && back.tip && !got.on && !got.tip,
    JSON.stringify({ before, moving, back, got }),
  );
  // A press that the pause holds back from the cards still reaches its own.
  await rest(a);
  await E(`document.addEventListener('click', (window.__stay = (e) => e.preventDefault()))`);
  await step(a);
  await h.mouse('mousePressed', a.x, a.y, { button: 'left', clickCount: 1 });
  await h.mouse('mouseReleased', a.x, a.y, { button: 'left', clickCount: 1 });
  h.check(
    `${look}: a press right after a move, on a pointer that rested, reaches its card`,
    await h.until(`document.querySelector('.ag-box[data-id="${a.id}"]').matches('.is-selected')`, 2000, 30),
  );
  await E(`document.removeEventListener('click', window.__stay), document.querySelector('.ag-dr-close')?.click(), true`);
  await sleep(700);
}

async function press({ h, E, open, fit, say }) {
  await open('slimes');
  await fit();
  await say({ deltaX: 12, deltaY: 9 });
  const p = await E(
    `(() => { for (const m of document.querySelectorAll('.ag-box .mascot')) { const r = m.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height * 0.6; if (m.closest('.ag-box').contains(document.elementFromPoint(x, y))) return [x, y]; } return null; })()`,
  );
  await E(`window.__say({ deltaX: 6, deltaY: 4 })`); // the press comes while the view still moves
  await h.click(...p);
  h.check(
    'a press on a slime right after a move makes it jump',
    await h.until(`!!document.querySelector('.ag-box .mascot.m-joy')`, 3000, 30),
  );
}

Harness.main(async (h) => {
  const theme = h.opts.theme || 'dark';
  const srv = await h.serve(h.build(), ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false });
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__errors = []; addEventListener('error', (e) => window.__errors.push(String(e.message)));`,
  });
  await h.viewport(1440, 900);
  const c = bench(h, srv.base + '#/agents', theme);
  for (const look of ['professional', 'slimes']) {
    await c.open(look);
    await moves(c, look);
    await zooms(c, look);
    await pinches(c, look);
    await runOut(c, look);
    await newScroll(c, look);
    await lostPinch(c, look);
    await heldScroll(c, look);
    await hover(c, look);
    await h.shot(`agents-hands-${look}-${theme}`);
    await follows(c, look);
    await followsBadge(c, look);
    await noFrame(c, look);
    await followsChip(c, look);
    await limit(c, look);
    await limitKeys(c, look);
    await noSize(c, look);
  }
  await panel(c);
  await kept(c);
  await press(c);
  const errors = await c.E(`window.__errors`);
  // Last: each takes a tab of its own, with a phone's size and fingers.
  for (const look of ['professional', 'slimes']) await touchPinch(h, srv.base, look);
  h.check(
    'no console error on the page',
    h.problems.length === 0 && errors.length === 0,
    JSON.stringify([h.problems.slice(0, 3), errors.slice(0, 3)]),
  );
});
