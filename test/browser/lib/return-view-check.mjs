// A return to the page fits the view once, to the team of now: what was read
// while the page was away is drawn before the fit, and the first data read
// after the return is fitted as well, both without a move on the way. What is
// read later holds still or glides. A view the owner moved and an open panel
// stay. Two coordinators of the invented team come and go, by what the page is
// answered.

import { sleep } from './harness.mjs';

// The pipeline is answered without the last two coordinators where the tab said
// so when it was asked, and late where it said that.
const ANSWERS = `
  const asked = window.fetch;
  window.fetch = async (...args) => {
    const pipeline = String(args[0]).includes('/api/v3/pipeline');
    const cut = pipeline && sessionStorage.getItem('cut'), slow = pipeline && sessionStorage.getItem('slow');
    const res = await asked(...args);
    if (slow) await new Promise((r) => setTimeout(r, 1500));
    if (!cut || !res.ok) return res;
    const body = await res.json();
    const gone = body.lanes.filter((l) => l.kind !== 'orchestrator').slice(-2);
    body.lanes = body.lanes.filter((l) => !gone.includes(l));
    return new Response(JSON.stringify(body), { status: res.status, headers: { 'Content-Type': 'application/json' } });
  };
`;
const VIEW = `document.querySelector('.ag-world').style.transform`;
const CARDS = `document.querySelectorAll('.ag-box').length`;
const READ = `(await import('/v3/data.js')).refresh()`;
const PANEL = `!!document.querySelector('.ag-drawer:not([hidden])')`;
const zoomOf = (/** @type {string} */ view) => view.split('scale')[1];
// Opens the card that reaches farthest to the right, where the panel comes.
const OPEN_LAST = `[...document.querySelectorAll('.ag-box')]
  .reduce((a, b) => (b.getBoundingClientRect().right > a.getBoundingClientRect().right ? b : a))
  .querySelector('.ag-open').click()`;
// The card of the open panel by its name, and whether it is whole left of it.
const BESIDE = `(() => {
  const panel = document.querySelector('.ag-drawer:not([hidden])');
  const name = panel?.querySelector('h2')?.textContent || '';
  const card = [...document.querySelectorAll('.ag-box')].find((b) => b.dataset.id === name || b.dataset.id.endsWith(':' + name));
  return { name, free: !!card && card.getBoundingClientRect().right <= panel.getBoundingClientRect().left + 1 };
})()`;
// The views the page shows for a while, each once: looked at after each frame.
const watch = (/** @type {number} */ ms) => `const seen = [], end = performance.now() + ${ms};
  while (performance.now() < end) {
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    if (!document.querySelector('.section-agents3').hidden && ${VIEW} !== seen[seen.length - 1]) seen.push(${VIEW});
  }
  return seen;`;
// None is holding still and many are a glide; one is a jump, and two or three are jumps too.
const noJump = (/** @type {string[]} */ views) => !views.length || views.length > 3;

/**
 * What the checks of a return do with the page.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} base
 */
const pageOf = (h, base) => ({
  // Loads the page anew, in that look and with the view nobody moved; says the view.
  async load(/** @type {boolean} */ cut, look = 'slimes') {
    await h.evaluate(
      `sessionStorage.${cut ? "setItem('cut', '1')" : "removeItem('cut')"}; sessionStorage.removeItem('slow');
      localStorage.setItem('agent-monitor.look', '"${look}"'); localStorage.removeItem('agent-monitor.agents.view3')`,
    );
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url: base });
    const drawn = look === 'slimes' ? '.ag-box .mascot' : '.ag-box .ag-open';
    await h.until(`!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('${drawn}')`, 25000);
    await sleep(800);
    return h.evaluate(VIEW);
  },
  async leave() {
    await h.evaluate(`location.hash = '#/usage'`);
    await sleep(500);
  },
  // Reads the team, without the two coordinators or with them.
  async read(/** @type {boolean} */ cut) {
    await h.evaluate(
      `(async () => { sessionStorage.${cut ? "setItem('cut', '1')" : "removeItem('cut')"}; sessionStorage.removeItem('slow'); await ${READ}; })()`,
    );
    await sleep(800);
  },
  // Comes back and says the views seen for that long.
  back: (/** @type {number} */ ms) => h.evaluate(`(async () => { location.hash = '#/agents'; ${watch(ms)} })()`),
});

/** @typedef {ReturnType<typeof pageOf>} Page */
/** @typedef {{ few: string, all: string }} Views the first views of the two teams */

// The data read while away, and what is read after a return with nothing under way.
async function fitsOnce(/** @type {import('./harness.mjs').Harness} */ h, /** @type {Page} */ page, /** @type {Views} */ { few, all }) {
  await page.leave();
  await page.read(true);
  const meanwhile = await page.back(2600);
  h.check(
    'a team read while the page was away is fitted at once on return, as a first view of it',
    few !== all && meanwhile.length === 1 && meanwhile[0] === few,
    JSON.stringify({ all, few, meanwhile }),
  );
  const small = await h.evaluate(CARDS);
  const next = await h.evaluate(`(async () => { sessionStorage.removeItem('cut'); ${READ}; ${watch(1500)} })()`);
  const grown = await h.evaluate(CARDS);
  h.check(
    'where the data was current at the return, what is read after it holds still or glides',
    grown > small && next[0] === few && noJump(next.slice(1)),
    JSON.stringify({ all, few, small, grown, next }),
  );
}

// A reading that is under way at the return and answered well after it, and one
// asked for behind it, as a push or Refresh does, with the other team.
async function endsWithIt(/** @type {import('./harness.mjs').Harness} */ h, /** @type {Page} */ page, /** @type {Views} */ { few, all }) {
  await page.read(true);
  const small = await h.evaluate(CARDS);
  await page.leave();
  await h.evaluate(`(async () => {
    sessionStorage.removeItem('cut');
    sessionStorage.setItem('slow', '1');
    (await import('/v3/data.js')).refresh();
  })()`);
  const later = await h.evaluate(`(async () => {
    const data = await import('/v3/data.js');
    location.hash = '#/agents';
    sessionStorage.setItem('cut', '1');
    data.refresh();
    ${watch(4500)}
  })()`);
  const last = await h.evaluate(CARDS);
  h.check(
    'data that is only there after the return is fitted at once, as a first view of it',
    later[0] === few && later[1] === all,
    JSON.stringify({ all, few, later }),
  );
  h.check(
    'a reading queued behind the one of the return does not stretch it: its team holds still or glides',
    last === small && noJump(later.slice(2)),
    JSON.stringify({ all, few, small, last, later }),
  );
}

// The same reading landing while the window is hidden, where it is drawn as it
// lands (data.js). Only what the page is told of the window is changed.
async function fitsHidden(/** @type {import('./harness.mjs').Harness} */ h, /** @type {Page} */ page, /** @type {Views} */ { few, all }) {
  await page.read(true);
  await page.leave();
  await h.evaluate(`(async () => {
    sessionStorage.removeItem('cut');
    sessionStorage.setItem('slow', '1');
    (await import('/v3/data.js')).refresh();
  })()`);
  const views = await h.evaluate(`(async () => {
    location.hash = '#/agents';
    setTimeout(() => Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }), 300);
    ${watch(3500)}
  })()`);
  await h.evaluate(`delete document.hidden, sessionStorage.removeItem('slow'), true`);
  h.check(
    'data that lands after the return while the window is hidden is fitted too',
    views.length === 2 && views[0] === few && views[1] === all,
    JSON.stringify({ all, few, views }),
  );
}

// A view the owner moved.
async function keepsMoved(/** @type {import('./harness.mjs').Harness} */ h, /** @type {Page} */ page) {
  const all = await page.load(false);
  const whole = await h.evaluate(CARDS);
  await h.evaluate(`document.querySelector('.ag-btn[aria-label="Zoom in"]').click()`);
  await sleep(800);
  const mine = await h.evaluate(VIEW);
  await page.leave();
  await page.read(true);
  const moved = await page.back(1500);
  const left = await h.evaluate(CARDS);
  h.check(
    'a view the owner moved stays through a leave and a return with another team',
    mine !== all && left < whole && moved.length === 1 && moved[0] === mine,
    JSON.stringify({ mine, moved, whole, left }),
  );
}

// An open panel, which the Professional look has.
async function keepsPanel(/** @type {import('./harness.mjs').Harness} */ h, /** @type {Page} */ page) {
  const wide = await page.load(false, 'professional');
  const narrow = await page.load(true, 'professional');
  await h.evaluate(OPEN_LAST);
  await sleep(900);
  const beside = await h.evaluate(VIEW);
  const opened = await h.evaluate(BESIDE);
  await page.leave();
  await page.read(false);
  // The diagram may glide, at its zoom, to keep the card beside the panel.
  const kept = await page.back(1500);
  const after = await h.evaluate(BESIDE);
  h.check(
    'an open panel stays through a leave and a return with another team, its card beside it at the same zoom',
    beside !== narrow &&
      !!opened.name &&
      after.name === opened.name &&
      after.free &&
      kept[0] === beside &&
      kept.every((v) => zoomOf(v) === zoomOf(beside)),
    JSON.stringify({ narrow, beside, opened, after, kept: [kept[0], kept.at(-1), kept.length] }),
  );
  await h.evaluate(`document.querySelector('.ag-dr-close').click()`);
  await sleep(900);
  const closed = await h.evaluate(VIEW);
  h.check(
    'closing that panel then gives the first view of the team of now',
    wide !== narrow && closed === wide && !(await h.evaluate(PANEL)),
    JSON.stringify({ wide, narrow, beside, closed }),
  );
}

/**
 * Leaves the page and comes back to another team.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} base the check's server of invented data
 */
export async function checkReturnView(h, base) {
  const answers = await h.page('Page.addScriptToEvaluateOnNewDocument', { source: ANSWERS });
  const page = pageOf(h, base);
  await h.page('Page.navigate', { url: base });
  const views = { few: await page.load(true), all: await page.load(false) };
  await fitsOnce(h, page, views);
  await endsWithIt(h, page, views);
  await fitsHidden(h, page, views);
  await keepsMoved(h, page);
  await keepsPanel(h, page);
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier: answers.identifier });
  await h.evaluate(
    `sessionStorage.clear(); localStorage.setItem('agent-monitor.look', '"slimes"'); localStorage.removeItem('agent-monitor.agents.view3')`,
  );
}
