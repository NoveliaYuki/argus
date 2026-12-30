#!/usr/bin/env node
// Headless browser check of the opened documents of the Agents page, on
// invented data: what a coordinator's page marks after a worker's page,
// the reports that a job's result and a task's evidence name, the list of a
// task's reports, how a document that does not exist says so, and the details
// column that folds to a strip.
//
//   node test/browser/docs-panel.mjs [--out DIR] [--chrome PATH] [--theme light]

import { Harness } from './lib/harness.mjs';

// A coordinator's page after a worker's page.
async function openAfterWorker({ h, E, open }) {
  const running = await E(`(async () => {
    const lanes = (await (await fetch('/api/v3/pipeline')).json()).lanes.filter((l) => l.kind === 'coordinator');
    for (const l of lanes) for (const t of l.tasks) for (const s of t.steps || []) if (s.status === 'running') return { lane: l.name, job: s.job };
  })()`);
  await open('#/agents/job/' + running.job, `!!document.querySelector('.dc-jobpane')`);
  h.check('a worker’s page marks that worker', await E(`document.querySelectorAll('.dc-step[aria-current="true"]').length === 1`));
  await open(
    '#/agents/coordinator/' + running.lane,
    `document.querySelector('.dc').dataset.kind === 'coordinator' && !!document.querySelector('.dc-step')`,
  );
  const marked = await E(`[...document.querySelectorAll('.dc-step')].map((n) => [n.getAttribute('href'), n.getAttribute('aria-current')])`);
  h.check(
    'a coordinator’s page opened after it lists that worker and marks none as open',
    marked.some(([href]) => href.endsWith(running.job)) && marked.every(([, on]) => on !== 'true'),
    JSON.stringify(marked),
  );
}

// The names on the page that are links to a report.
const names = `[...document.querySelectorAll('.dc-report')].filter((n) => n.checkVisibility()).map((n) => [n.textContent, n.getAttribute('href')])`;
const PROFILE = 'reports/index-build-profile.md';

// The reports that a job and a task name.
async function reportList({ h, E, open }) {
  await open('#/agents/task/T-40', `!!document.querySelector('.dc-rail .dc-lesson')`);
  const list = await E(
    `[...document.querySelectorAll('.dc-sec')].filter((n) => /^Reports/.test(n.querySelector('h3').textContent)).map((n) => [n.querySelector('h3').textContent, ...[...n.querySelectorAll('.dc-lesson')].map((a) => a.innerText)])`,
  );
  h.check(
    'a task lists the reports of its jobs, the newest first, with title and date',
    list.length === 1 &&
      list[0].length === 3 &&
      /^The index build after the change\n.*\d.* · J-\d+$/.test(list[0][1]) &&
      /^Where the index build spends its time\n.*\d/.test(list[0][2]),
    JSON.stringify(list),
  );
  const gone = await E(`[${names}.map(([n]) => n), document.querySelector('.dc-dm').textContent.includes('docs/search.md updated')]`);
  h.check('a name whose file is gone stays text', gone[1] && !gone[0].includes('docs/search.md'), JSON.stringify(gone));
  await h.shot('docs-panel-task');
}

async function reportOpened({ h, E, open }) {
  await open('#/agents/task/T-40', `!!document.querySelector('.dc-rail .dc-lesson')`);
  const from = await E(`[...document.querySelectorAll('.dc-rail .dc-lesson')].pop().getAttribute('href')`);
  const job = from.split('/')[3];
  await open('#/agents/job/' + job, `!!document.querySelector('.dc-jobpane') && ${names}.length > 0`);
  h.check(
    'a result’s report name is a link',
    (await E(names)).some(([n, to]) => n === PROFILE && to === from),
    JSON.stringify(await E(names)),
  );
  await E(`[...document.querySelectorAll('.dc-report')].find((n) => n.textContent === '${PROFILE}').click()`);
  await h.until(`document.querySelector('.dc').dataset.kind === 'report' && !!document.querySelector('.dc-md table')`, 12000);
  const page = await E(`(() => ({
    hash: location.hash, title: document.querySelector('.section-head:not([hidden]) .section-title').textContent, h1: document.querySelectorAll('.dc-md h1').length,
    back: document.querySelector('.topbar .dc-back').getAttribute('aria-label'), facts: document.querySelector('.dc-facts').innerText, raw: !!document.querySelector('#topbar .dc-raw'),
  }))()`);
  h.check(
    'it opens the report in the document page, with its title, the way back and Raw',
    page.hash === from &&
      page.title === 'Where the index build spends its time' &&
      !page.h1 &&
      page.back === 'Back to ' + job &&
      page.raw &&
      page.facts.includes(PROFILE),
    JSON.stringify(page),
  );
  await h.shot('docs-panel-report');
  await E(`document.querySelector('#topbar .dc-raw').click()`);
  h.check('Raw shows its source', await E(`/^# Where the index/.test((document.querySelector('.dc-rawtext') || {}).textContent || '')`));
  await E(`document.querySelector('#topbar .dc-raw').click()`);
  await E(`document.querySelector('.topbar .dc-back').click()`);
  h.check(
    'Back leads to the worker',
    await h.until(`location.hash === '#/agents/job/${job}' && !!document.querySelector('.dc-jobpane')`, 8000),
  );
}

async function reportInEvidence({ h, E, open }) {
  await open('#/agents/task/T-39', `!!document.querySelector('.dc-dm')`);
  const evidence = await E(
    `(() => { const a = document.querySelector('.dc-dm .dc-report'); return a && [a.textContent, a.parentElement.textContent, a.getAttribute('href')]; })()`,
  );
  h.check(
    'a report named in a task’s evidence is a link inside its line',
    !!evidence &&
      evidence[0] === 'docs/handbook/retries.md' &&
      /, 64 lines$/.test(evidence[1]) &&
      evidence[2] === '#/agents/report/T-39/docs%2Fhandbook%2Fretries.md',
    JSON.stringify(evidence),
  );
  await open('#/agents/task/T-41', `!!document.querySelector('.dc-rail .dc-sec')`);
  h.check(
    'a task without reports lists none',
    await E(`![...document.querySelectorAll('.dc-sech')].some((n) => /^Reports/.test(n.textContent))`),
  );
}

// A task's list takes no evidence, and no job of T-39 names a report: what it
// lists is named in its delivered line.
async function reportDelivered({ h, E, open }) {
  await open('#/agents/task/T-39', `!!document.querySelector('.dc-md')`);
  const came = await h.until(`!!document.querySelector('.dc-rail .dc-lesson')`, 8000);
  const rows = await E(`[...document.querySelectorAll('.dc-rail .dc-lesson')].map((a) => a.innerText)`);
  h.check(
    'a report named in a task’s delivered line is listed',
    came && rows.length === 1 && /^How retries work\n.*\d.* · T-39$/.test(rows[0]),
    JSON.stringify(rows),
  );
  await h.shot('docs-panel-delivered');
  await E(`document.querySelector('.dc-rail .dc-lesson')?.click()`);
  h.check(
    'and it opens from the list',
    await h.until(
      `document.querySelector('.dc').dataset.kind === 'report' && document.querySelectorAll('.dc-md li').length === 3 && location.hash === '#/agents/report/T-39/docs%2Fhandbook%2Fretries.md'`,
      8000,
    ),
  );
}

// The open report is followed like any document: asked for, not sent again.
async function reportUnchanged({ h, E, open }) {
  await open('#/agents/report/T-39/docs%2Fhandbook%2Fretries.md', `!!document.querySelector('.dc-md li')`);
  await E(`(() => {
    const real = window.fetch;
    window.answers = [];
    window.article = document.querySelector('.dc-md');
    window.unfake = () => (window.fetch = real);
    window.fetch = async (url, o) => {
      const res = await real(url, o);
      const stamp = new URL(url, location.href).searchParams.get('have');
      if (String(url).includes('/api/v3/document/')) window.answers.push([!!stamp && o.headers['If-None-Match'] === '"' + stamp + '"', res.status]);
      return res;
    };
  })()`);
  const came = await h.until(`window.answers.length > 0`, 15000);
  await new Promise((done) => setTimeout(done, 300));
  const after = await E(
    `[window.answers, document.querySelector('.dc-md') === window.article, document.getElementById('live-text').textContent]`,
  );
  h.check(
    'the report shown is asked for with its stamp, answered 304, and stays as drawn',
    came && after[0].every(([had, status]) => had && status === 304) && after[1] && after[2] !== 'Not updated',
    JSON.stringify(after),
  );
  await E(`window.unfake()`);
}

// Holds every answer about a task's reports until window.release() is called.
// From window.still() on no task is read again, so that a later reading of the
// same task does not draw what the answer on its way should have drawn.
const HOLD = `(() => {
  const real = window.fetch, held = [];
  let still = false;
  window.held = () => held.length;
  window.still = () => (still = true);
  window.release = () => held.splice(0).forEach((go) => go());
  const hold = (list, url, o) => new Promise((ok) => list.push(() => ok(real(url, o))));
  const tasks = [];
  window.unfake = () => { window.fetch = real; tasks.splice(0).forEach((go) => go()); };
  window.fetch = (url, o) => {
    if (String(url).includes('/api/v3/documents/')) return hold(held, url, o);
    return still && String(url).includes('/api/v3/task/') ? hold(tasks, url, o) : real(url, o);
  };
})()`;

async function reportListAfterReturn({ h, E, open }) {
  const drawn = `document.querySelector('.dc').dataset.kind === 'task' && !!document.querySelector('.dc-md')`;
  await E(HOLD);
  await open('#/agents/task/T-40', drawn);
  const asked = await h.until(`window.held() > 0`, 8000);
  await open(
    '#/agents/orchestrator',
    `document.querySelector('.dc').dataset.kind === 'orchestrator' && !!document.querySelector('.dc-head')`,
  );
  await open('#/agents/task/T-40', drawn);
  await new Promise((done) => setTimeout(done, 500));
  h.check('its list of reports is still on its way', asked && !(await E(`!!document.querySelector('.dc-rail .dc-lesson')`)));
  await E(`window.still()`);
  await new Promise((done) => setTimeout(done, 500));
  await E(`window.release()`);
  h.check(
    'a task left and opened again while its list of reports was on its way shows the list',
    await h.until(`document.querySelectorAll('.dc-rail .dc-lesson').length === 2`, 3000),
  );
  await E(`window.unfake()`);
}

// The list's section as it reads: its title, its reports and its note.
const listedNow = `(() => { const s = [...document.querySelectorAll('.dc-rail .dc-sec')].find((n) => /^Reports/.test(n.querySelector('h3').textContent));
  return s ? [s.querySelector('h3').textContent, s.querySelectorAll('.dc-lesson').length, (s.querySelector('.dc-none') || {}).innerText || ''] : null; })()`;

// What the server says of a list is read again with each reading of the task.
async function reportListPartial({ h, E, open }) {
  await E(`(() => {
    const real = window.fetch;
    window.listed = { documents: [], partial: true };
    window.unfake = () => (window.fetch = real);
    window.fetch = (url, o) => String(url).includes('/api/v3/documents/') ? Promise.resolve(new Response(JSON.stringify(window.listed), { headers: { 'content-type': 'application/json' } })) : real(url, o);
  })()`);
  await open('#/agents/task/T-40', `document.querySelector('.dc').dataset.kind === 'task' && !!document.querySelector('.dc-md')`);
  const reads = async (want) => {
    const came = await h.until(`JSON.stringify(${listedNow}) === ${JSON.stringify(JSON.stringify(want))}`, 15000);
    return [came, JSON.stringify(await E(listedNow))];
  };
  h.check('a list of which not every job was read says so', ...(await reads(['Reports', 0, 'Not every job was read yet.'])));
  await h.shot('docs-panel-partial');
  await E(`window.listed = { documents: [{ job: 'J-1', name: 'a.md', title: 'An invented report', date: null }] }`);
  h.check('it is asked for again and then reads whole', ...(await reads(['Reports · 1', 1, ''])));
  await E(`window.listed = { documents: [], last: 100 }`);
  h.check('a list that leaves out older jobs says so', ...(await reads(['Reports', 0, 'From the last 100 jobs only.'])));
  await h.shot('docs-panel-older');
  await E(`window.listed = { documents: [] }`);
  h.check('a report that is gone leaves it, and with the last one the section', ...(await reads(null)));
  await E(`window.unfake()`);
}

// Answers a task's reports with window.listed, noting when in window.asks. From
// window.still() on the task is not read again, so only the page's own quick
// asking can ask for the list.
const COUNTED = `(() => {
  const real = window.fetch, tasks = [], headers = { 'content-type': 'application/json' };
  let still = false;
  window.asks = [];
  window.fails = 0;
  window.listed = { documents: [], partial: true, unread: 9 };
  window.still = () => (still = true);
  window.unfake = () => { window.fetch = real; tasks.splice(0).forEach((go) => go()); };
  window.fetch = (url, o) => {
    if (String(url).includes('/api/v3/documents/')) {
      window.asks.push(Date.now());
      return Promise.resolve(new Response(JSON.stringify(window.listed), { headers, status: window.fails || 200 }));
    }
    return still && String(url).includes('/api/v3/task/') ? new Promise((ok) => tasks.push(() => ok(real(url, o)))) : real(url, o);
  };
})()`;
const HIDE = `Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange'))`;
const SHOW = `delete document.hidden; document.dispatchEvent(new Event('visibilitychange'))`;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// A list that is not whole is asked for again soon; one on the screen about
// every 5 s while the stream is up, and not at all for a task that was left or
// in a hidden page.
async function reportListSoon({ h, E, open }) {
  const drawn = `document.querySelector('.dc').dataset.kind === 'task' && !!document.querySelector('.dc-md')`;
  await open('#/agents/task/T-39', drawn);
  await E(COUNTED);
  await open('#/agents/task/T-40', drawn);
  await E(`window.still()`);
  const came = await h.until(`window.asks.length >= 2`, 4000);
  const soon = await E(`window.asks[1] - window.asks[0]`);
  h.check('a list that is not whole is asked for again soon', came && soon < 3000, String(soon));
  await E(`window.listed = { documents: [{ job: 'J-1', name: 'a.md', title: 'An invented report', date: null }] }`);
  await h.until(`!!document.querySelector('.dc-rail .dc-lesson')`, 8000);
  await E(`window.asks.length = 0`);
  const more = await h.until(`window.asks.length >= 3`, 18000);
  const gaps = await E(`window.asks.slice(1).map((at, i) => at - window.asks[i])`);
  h.check(
    'a list on the screen is asked for every 5 s, the stream up',
    more && gaps.every((g) => g > 4000 && g < 6500),
    JSON.stringify(gaps),
  );
  await E(HIDE);
  await wait(300);
  const hidden = await E(`window.asks.length`);
  await wait(6000);
  h.check('a hidden page does not ask', (await E(`window.asks.length`)) === hidden);
  await E(SHOW);
  await open('#/agents/orchestrator', `document.querySelector('.dc').dataset.kind === 'orchestrator'`);
  const left = await E(`window.asks.length`);
  await wait(6000);
  h.check('nor is one asked for a task that was left', left > 0 && (await E(`window.asks.length`)) === left);
  await E(`window.unfake()`);
}

// A list that came back empty is asked for like any other, so that a task's
// first report shows within about 5 s.
async function reportListEmpty({ h, E, open }) {
  const drawn = `document.querySelector('.dc').dataset.kind === 'task' && !!document.querySelector('.dc-md')`;
  await open('#/agents/task/T-39', drawn);
  await E(COUNTED);
  await E(`window.listed = { documents: [] }`);
  await open('#/agents/task/T-40', drawn);
  await E(`window.still()`);
  await h.until(`window.asks.length >= 1`, 4000);
  await E(`window.asks.length = 0`);
  const more = await h.until(`window.asks.length >= 3`, 18000);
  const gaps = await E(`window.asks.slice(1).map((at, i) => at - window.asks[i])`);
  h.check('a list that came back empty is asked for every 5 s', more && gaps.every((g) => g > 4000 && g < 6500), JSON.stringify(gaps));
  await E(`window.listed = { documents: [{ job: 'J-1', name: 'a.md', title: 'An invented report', date: null }] }`);
  const from = Date.now();
  const shown = await h.until(`!!document.querySelector('.dc-rail .dc-lesson')`, 8000);
  const took = Date.now() - from;
  h.check('and a first report shows within about 5 s', shown && took < 6500, took + ' ms');
  await E(`window.unfake()`);
}

// The open report shows within about 5 s that its file was written anew, and
// that it is gone.
async function reportFollowed({ h, E, open }) {
  await open('#/agents/report/T-39/docs%2Fhandbook%2Fretries.md', `!!document.querySelector('.dc-md li')`);
  await E(`(() => {
    const real = window.fetch, headers = { 'content-type': 'application/json' };
    window.answer = [200, { id: 'T-39', title: 'Rewritten', date: null, md: 'Written anew.', stamp: 'two' }];
    window.unfake = () => (window.fetch = real);
    window.fetch = (url, o) => String(url).includes('/api/v3/document/')
      ? Promise.resolve(new Response(JSON.stringify(window.answer[1]), { headers, status: window.answer[0] }))
      : real(url, o);
  })()`);
  const text = `(document.querySelector('.dc-md') || {}).textContent`;
  h.check('a report written anew shows within about 5 s', await h.until(`${text} === 'Written anew.'`, 7000), await E(text));
  await E(`window.answer = [404, { error: 'no such report' }]`);
  const gone = await h.until(`!!document.querySelector('.dc-error') && !document.querySelector('.dc-md')`, 7000);
  h.check(
    'and one that was deleted says it was not found',
    gone && (await E(`/was not found/.test(document.querySelector('.dc-error').innerText)`)),
  );
  h.check('without counting as unread data', (await E(`document.getElementById('live-text').textContent`)) !== 'Not updated');
  await E(`window.unfake()`);
}

// A first list that does not come is asked for again.
async function reportListFailed({ h, E, open }) {
  const drawn = `document.querySelector('.dc').dataset.kind === 'task' && !!document.querySelector('.dc-md')`;
  await open('#/agents/task/T-39', drawn);
  await E(COUNTED);
  await E(`window.fails = 502; window.listed = { error: 'no' }`);
  await open('#/agents/task/T-40', drawn);
  await E(`window.still()`);
  await E(`window.fails = 0; window.listed = { documents: [{ job: 'J-1', name: 'a.md', title: 'An invented report', date: null }] }`);
  h.check('a first list that failed is asked for again', await h.until(`!!document.querySelector('.dc-rail .dc-lesson')`, 7000));
  await E(`window.unfake()`);
}

// A page that is refused the reports, as over the remote route, names them in
// plain words and asks no more. It stays so for as long as the page lives, so
// this runs after the other checks of the reports.
async function reportRefused({ h, E, open }) {
  const drawn = `document.querySelector('.dc').dataset.kind === 'task' && !!document.querySelector('.dc-md')`;
  const links = `document.querySelectorAll('.dc-report, .dc-rail a[href^="#/agents/report/"]').length`;
  const evidence = `document.querySelector('.dc-dm').textContent.includes('docs/handbook/retries.md')`;
  // The list and the links are drawn before the list is refused at its next asking.
  await open('#/agents/task/T-40', `${drawn} && !!document.querySelector('.dc-rail .dc-lesson')`);
  const had = await E(links);
  await E(`${COUNTED}; window.fails = 403; window.listed = { error: 'not available from this device' }`);
  const gone = await h.until(`window.asks.length >= 1 && ${links} === 0 && ${listedNow} === null`, 8000);
  h.check('a list and links read before a refusal go with it', had > 0 && gone, JSON.stringify([had, await E(links), await E(listedNow)]));
  await open('#/agents/task/T-39', drawn);
  const plain = await h.until(`${links} === 0 && ${evidence}`, 4000);
  h.check('a refused page names a report in plain words', plain && (await E(listedNow)) === null, String(await E(links)));
  await h.shot('docs-panel-refused');
  await wait(6000);
  const job = `!!document.querySelector('.dc-jobpane') && document.querySelector('.dc-jobpane').textContent.includes('${PROFILE}')`;
  await open('#/agents/job/J-111', job);
  const left = await E(`[...document.querySelectorAll('.dc-report, .dc-rail a[href^="#/agents/report/"]')].map((a) => a.outerHTML)`);
  h.check('so does the next document it opens', left.length === 0, JSON.stringify([left, await E(`window.asks.length`)]));
  h.check('and it asks for no list again', (await E(`window.asks.length`)) === 1, String(await E(`window.asks.length`)));
  await E(`window.unfake()`);
}

async function missing({ h, E, open }) {
  const bar = `document.getElementById('live-text').textContent`;
  for (const [hash, name] of [
    ['#/agents/task/T-4040', 'Task T-4040'],
    ['#/agents/job/J-4040', 'Worker J-4040'],
    ['#/agents/coordinator/Nobody', 'Coordinator Nobody'],
    ['#/agents/report/T-39/docs%2Fgone.md', 'Report docs/gone.md'],
  ]) {
    await open(hash, `!!document.querySelector('.dc-error')`);
    const said = await E(`(() => {
      const back = document.querySelector('.topbar .dc-back');
      return { card: document.querySelector('.dc-error').innerText, back: !!back && back.checkVisibility() && back.getAttribute('aria-label'), bar: ${bar} };
    })()`);
    h.check(
      name + ' does not exist: said once, with the way back, and the bar counts no unread data',
      said.card.match(/was not found/g).length === 1 &&
        said.card.includes(name) &&
        /^Back to /.test(said.back) &&
        said.bar !== 'Not updated',
      JSON.stringify(said),
    );
  }
  // One that could be read before and is gone since: what is shown is old, and the bar says that.
  await open('#/agents/task/T-99', `!!document.querySelector('.dc-md')`);
  await E(
    `(() => { const real = window.fetch; window.fetch = (url, o) => String(url).includes('/task/T-99') ? Promise.resolve(new Response('{"error":"gone"}', { status: 404, headers: { 'content-type': 'application/json' } })) : real(url, o); window.unfake = () => (window.fetch = real); })()`,
  );
  h.check('a shown document that is gone since counts as unread', await h.until(`${bar} === 'Not updated'`, 20000), await E(bar));
  await E(`window.unfake()`);
}

const SIDE = `(() => {
  const box = (n) => { const r = n && n.checkVisibility() ? n.getBoundingClientRect() : null; return r && { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) }; };
  const strip = document.querySelector('.dc-strip'), fold = document.querySelector('.dc-fold'), at = document.activeElement;
  return { rail: box(document.querySelector('.dc-rail')), strip: box(strip), text: box(document.querySelector('.dc-main')), handle: [...document.querySelectorAll('.dc-resize')].filter((n) => n.checkVisibility()).length,
    at: at === strip ? 'strip' : at === fold ? 'button' : at === document.body ? '' : at.className, wide: innerWidth };
})()`;
const key = (h, k) => h.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true }))`);
const isFolded = (s) => !s.rail && !s.handle && !!s.strip && s.strip.width === 34 && s.strip.right === s.wide;
const isOpen = (s) => !!s.rail && s.handle === 1 && !s.strip;

async function foldEach({ h, E, open }) {
  for (const [name, hash] of [
    ['task', '#/agents/task/T-40'],
    ['worker', '#/agents/job/J-91'],
    ['coordinator', '#/agents/coordinator/North'],
    ['orchestrator', '#/agents/orchestrator'],
  ]) {
    await open(hash, `!!document.querySelector('.dc-rail')`);
    const before = await E(SIDE);
    await h.shot('docs-panel-open-' + name);
    await E(`document.querySelector('.dc-fold').click()`);
    const folded = await E(SIDE);
    await h.shot('docs-panel-folded-' + name);
    h.check(
      name + ': the button folds the column to the strip, which takes the focus, and the text takes the room',
      isOpen(before) && isFolded(folded) && folded.at === 'strip' && folded.text.width > before.text.width + 200,
      JSON.stringify([before, folded]),
    );
    await E(`document.querySelector('.dc-strip').click()`);
    const again = await E(SIDE);
    h.check(
      name + ': the strip opens it as it was, with the focus on the button',
      isOpen(again) && again.at === 'button' && again.rail.width === before.rail.width,
      JSON.stringify(again),
    );
  }
}

async function foldKept({ h, E, open }) {
  await open('#/agents/task/T-40', `!!document.querySelector('.dc-rail')`);
  await key(h, ']');
  h.check('the key ] folds the column', isFolded(await E(SIDE)), JSON.stringify(await E(SIDE)));
  await open(
    '#/agents/coordinator/North',
    `document.querySelector('.dc').dataset.kind === 'coordinator' && !!document.querySelector('.dc-rail')`,
  );
  h.check('the next document is folded too', isFolded(await E(SIDE)));
  await open('#/agents/job/J-91', `!!document.querySelector('.dc-jobpane')`);
  h.check('a worker’s column, with its job, is folded on its own', isOpen(await E(SIDE)));
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.until(`location.href === 'about:blank'`, 5000);
  await h.page('Page.navigate', { url: h.at + '#/agents/task/T-40' });
  await h.until(`!!document.querySelector('.dc-cols > .dc-rail')`, 20000);
  h.check('it is still folded after a restart', isFolded(await E(SIDE)), JSON.stringify(await E(SIDE)));
  await new Promise((done) => setTimeout(done, 6000));
  h.check('and after the document was read again', isFolded(await E(SIDE)));
  await open('#/agents/report/T-39/docs%2Fhandbook%2Fretries.md', `!!document.querySelector('.dc-md li')`);
  h.check('a report, which has no column, has no strip', !(await E(SIDE)).strip);
  await open('#/agents/task/T-40', `!!document.querySelector('.dc-cols > .dc-rail')`);
}

// In one column nothing stands beside the text: all of it is shown.
async function foldNarrow({ h, E }) {
  for (const [w, height] of [
    [1100, 720],
    [412, 915],
  ]) {
    await h.viewport(w, height);
    await new Promise((done) => setTimeout(done, 300));
    const s = await E(SIDE);
    await h.shot('docs-panel-' + w);
    h.check(
      w + ' wide: a folded column stands whole under the text, with no strip and no button',
      !!s.rail && !s.strip && !(await E(`document.querySelector('.dc-fold').checkVisibility()`)),
      JSON.stringify(s),
    );
  }
  await h.viewport(1440, 900);
  await new Promise((done) => setTimeout(done, 300));
  h.check('it is folded again in a wide window', isFolded(await E(SIDE)));
  await key(h, ']');
  h.check('the key ] opens the column', isOpen(await E(SIDE)));
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  await h.browser({ ready: false, ignoreLog: (t) => t.includes('status of 404') });
  await h.viewport(1440, 900);
  await h.page('Page.navigate', { url: srv.base + '#/agents' });
  await h.until(`!document.documentElement.hasAttribute('data-veil') && document.querySelectorAll('.ag-box').length > 3`, 25000);
  const open = async (hash, ready) => {
    await E(`location.hash = ${JSON.stringify(hash)}`);
    return h.until(`location.hash === ${JSON.stringify(hash)} && !document.querySelector('.dc-loading') && (${ready})`, 12000);
  };
  const t = { h, E, open };
  await openAfterWorker(t);
  await reportList(t);
  await reportOpened(t);
  await reportInEvidence(t);
  await reportDelivered(t);
  await reportUnchanged(t);
  await reportListAfterReturn(t);
  await reportListPartial(t);
  await reportListSoon(t);
  await reportListEmpty(t);
  await reportFollowed(t);
  await reportListFailed(t);
  await reportRefused(t);
  await missing(t);
  h.at = srv.base;
  await foldEach(t);
  await foldKept(t);
  await foldNarrow(t);
});
