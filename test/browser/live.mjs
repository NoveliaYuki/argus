#!/usr/bin/env node
// Headless browser checks that the pages are live: a live setup on invented
// files (a work command, a stand-in for the agent system's program and its
// home folder), and every change must reach the page it belongs to.
//
//   node test/browser/live.mjs [--strict] [--stale] [--out DIR] [--chrome PATH]
//
// --stale runs only the checks of what goes stale on an open page or loses the
// reader's place (a full run has them too).
//
// Every kind is changed five times; the median time to the screen must be under
// 1 s, and under 100 ms with --strict (a quiet machine; `make freshness`).
//
// It checks, and prints the time of each: a change of the work feed, of the
// agents, of a task, of the memory, of the usage, of the system state, of a
// draft, of a job's log and journal and of a coordinator's lessons shows on its
// page, after a pushed event and at most one request; the open worker and
// coordinator panels of the Professional look follow their data (the running
// time counts on its own, focus, selection and scroll stay); a failed reread of the open note is tried
// again and then said; a fresh page on a
// quiet server asks nothing in 40 s, also after a restart; a feed the server
// cannot follow is still asked at its own rate; the feed's age is that of the
// server's last reading; no request in 30 quiet seconds; a restart of the server (the stream is back within 2 s, few
// tries while it is down, an old token is replaced after one refusal); a burst
// of 20 changes a second (a card that did not change stays, with its
// selection; no scroll is lost; typed text stays).

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep, repo } from './lib/harness.mjs';

const DEADLINE = 30000;
const LIMIT = process.argv.includes('--strict') ? 100 : 1000;
const ROUNDS = 5;
const KINDS = ['work', 'pipeline', 'memory', 'usage', 'system'];
// 'job' is followed only while the document of a working job is read.
const HEARD = [...KINDS, 'job'];

async function thePageOpens(c) {
  const { h, E, srv } = c;
  const opening = Date.now();
  await h.page('Page.navigate', { url: srv.base + '#/agents' });
  h.check(
    'the page opens connected',
    await h.until(
      `!document.documentElement.hasAttribute('data-veil') && !!document.body.dataset.section && import('/app/store.js').then((m) => m.store.connected)`,
      DEADLINE,
    ),
  );
  await E(`Promise.all([import('/app/store.js'), import('/v3/work-store.js')]).then(([m, w]) => {
    window.__stamps = {};
    window.__runs = [];
    window.__pushes = [];
    for (const n of ${JSON.stringify(HEARD)}) m.onStream(n, () => { window.__stamps[n] = (window.__stamps[n] || 0) + 1; });
    m.onStream('pushes', (d) => window.__pushes.push(d.names));
    m.onStream('snapshot', (s) => window.__runs.push({ epoch: s.epoch, at: Date.now() }));
    w.onWork((s) => { document.body.dataset.feed = (s.data && s.data.marker) || ''; });
    return true;
  })`);
  Object.assign(c, { opening });
}

async function whatTheStalePagesRead(c) {
  const { E, put, touch, pipeline, work } = c;
  const iso = (back) => new Date(Date.now() - back * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const text = (sel) => E(`document.querySelector('${sel}')?.textContent || ''`);
  const lanes = copy(pipeline);
  const boss = lanes.lanes.find((l) => l.kind === 'orchestrator');
  const order = boss.tasks.find((t) => (t.children || []).length && !['done', 'cancelled'].includes(t.state));
  const lane = lanes.lanes.find((l) => l.kind !== 'orchestrator' && l.tasks.some((t) => t.task === order.children[0]));
  const child = lane.tasks.find((t) => t.task === order.children[0]);
  const feed = copy(work);
  feed.vault = { pending: [], passes: [{ pass: 'P-9', requester: lane.name, role: 'lamp-key', expires_in_s: 50 }] };
  const writeFeed = () => {
    feed.generated_at = iso(0);
    put('work.json', feed);
    touch('tasks/T-1.md');
  };
  // The system's status asks what its pipeline does, and the pages take the feed's.
  const writeLanes = () => {
    feed.needs_owner = lanes.lanes.flatMap((l) =>
      l.tasks.filter((t) => t.needs_owner).map((t) => ({ ...t.needs_owner, task: t.task, title: t.title, coordinator: l.name })),
    );
    put('pipeline.json', lanes);
    writeFeed();
  };
  writeLanes();
  Object.assign(c, { iso, text, lanes, lane, child, writeLanes, writeFeed });
}

async function aPassAndAChip(c) {
  const { h, E, has, child, writeLanes } = c;
  await E(`location.hash = '#/agents/orchestrator'`);
  h.check('the orchestrator document shows the pass', await h.until(has('.dc-main', 'expires in'), DEADLINE));
  const left = () => E(`/expires in (\\w+)/.exec(document.querySelector('.dc-main').textContent)?.[1] || ''`);
  const l1 = await left();
  await sleep(2500);
  const l2 = await left();
  h.check(`the time left on a pass counts down on its own (${l1} to ${l2})`, !!l1 && l1 !== l2);
  child.state = 'done';
  writeLanes();
  h.check("an order's task in another lane changes its chip", await h.until(has(`.dc-orderkids a[href$="${child.task}"]`, 'Done'), 4000));
}

// A stand-in for the page's requests, to give answers the rig cannot.
function pageStandIn(E) {
  const standIn = (path, body) =>
    E(`(() => {
      window.__fetch = window.__fetch || window.fetch;
      window.fetch = async (url, init) => {
        if (url !== '${path}') return window.__fetch(url, init);
        return (${body})(url, init);
      };
    })()`);
  const realFetch = () => E(`window.fetch = window.__fetch`);
  return { standIn, realFetch };
}

async function aPassOnTheSystemPage(c) {
  const { h, E, put, touch, status, has, text, lane, writeFeed } = c;
  const line = status('Stale line');
  const sys = (seconds) =>
    Object.assign({}, line, {
      vault: { pending: [], passes: [{ pass: 'P-9', requester: lane.name, role: 'lamp-key', expires_in_s: seconds }] },
    });
  put('status.json', sys(100));
  const { standIn, realFetch } = pageStandIn(E);
  // Before the first reading of the feed, then with it and nothing else new.
  await standIn(
    '/api/v3/system',
    `async (url, init) => {
      const d = await (await window.__fetch(url, init)).json();
      d.feed.fresh_s = null;
      return new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json' } });
    }`,
  );
  touch('state/cadences.json');
  await E(`location.hash = '#/system'`);
  h.check('the system page shows the pass', await h.until(has('#v3s-vault', 'P-9'), DEADLINE));
  h.check(
    'before the first reading the system page says none yet',
    await h.until(has('#v3s-feed', 'none yet'), 4000),
    await text('#v3s-feed'),
  );
  await realFetch();
  touch('state/cadences.json');
  h.check(
    'the first reading appears on the system page',
    await h.until(
      `!!document.querySelector('.v3s-feedage') && !document.querySelector('#v3s-feed').textContent.includes('none yet')`,
      4000,
    ),
    await text('#v3s-feed'),
  );
  await sleep(6000);
  const read = Date.now();
  writeFeed();
  await h.until(`import('/app/store.js').then((m) => (m.freshOf('work') || {}).checkedAt >= ${read - 100})`, DEADLINE);
  await sleep(1500);
  const age = await E(
    `import('/app/store.js').then((m) => ({ shown: document.querySelector('.v3s-feedage')?.textContent || '', real: Math.floor(m.freshOf('work').checkedAge / 1000) }))`,
  );
  h.check(
    `the feed's age on the system page is that of the last reading (${age.shown}; ${age.real} s)`,
    age.shown === 'a few seconds' ? age.real < 10 : /^\d+ s$/.test(age.shown) && Math.abs(parseInt(age.shown, 10) - age.real) <= 2,
    JSON.stringify(age),
  );
  put('status.json', sys(3000));
  touch('state/cadences.json');
  h.check(
    'a renewed pass counts from its new end',
    await h.until(`/^(49|50):/.test(document.querySelector('.v3s-expiry')?.textContent || '')`, 4000),
    await text('.v3s-expiry'),
  );
  Object.assign(c, { standIn, realFetch });
}

async function aQuestionInTheDocument(c) {
  const { h, E, put, touch, has, iso, child, writeLanes } = c;
  const asking = (question) => ({ question, options: ['Red', 'White'], since: c.since });
  c.since = iso(10);

  c.q = asking('Which paint?');
  const taskDoc = (title) => ({ schema: 1, task: child.task, title, md: '# Plan', needs_owner: c.q, steps: [], history: [] });
  const writeTask = (title) => {
    put('task.json', taskDoc(title));
    touch('tasks/T-1.md');
  };
  child.state = 'needs_owner';
  child.needs_owner = c.q;
  writeLanes();
  put('task.json', taskDoc('Paint the door'));
  await E(`location.hash = '#/agents/task/${child.task}'`);
  h.check('the question shows', await h.until(has('.dc-needs', 'Which paint?'), DEADLINE));
  const asked = () => E(`/asked (\\w+)/.exec(document.querySelector('.dc-needs-head')?.textContent || '')?.[1] || ''`);
  const a1 = await asked();
  await sleep(2500);
  const a2 = await asked();
  h.check(`the age of the question counts on its own (${a1} to ${a2})`, !!a1 && a1 !== a2);
  await E(`document.querySelector('.dc-options input[value="Red"]')?.click()`);
  writeTask('Paint the window');
  h.check(
    'the choice stays while the words are the same',
    (await h.until(has('.dc-title', 'Paint the window'), 4000)) &&
      (await E(`!!document.querySelector('.dc-options input[value="Red"]:checked')`)),
  );
  c.q = child.needs_owner = asking('Which brush?');
  writeLanes();
  writeTask('Paint the window');
  h.check(
    'a replaced question shows with nothing chosen',
    (await h.until(has('.dc-needs', 'Which brush?'), 4000)) && (await E(`!document.querySelector('.dc-options input:checked')`)),
  );
  await E(`document.querySelector('.dc-options input[value="White"]')?.click()`);
  c.q = child.needs_owner = null;
  child.state = 'active';
  writeLanes();
  writeTask('Paint the window');
  h.check('a dropped question goes from the document', await h.until(`!document.querySelector('.dc-needs')`, 4000));
  Object.assign(c, { asking });
}

// A running step of the demo's work, its job's answer and the way to write it anew.
function aRunningJob(c) {
  const { home, put, touch, iso, lanes } = c;
  const run = lanes.lanes
    .filter((l) => l.kind !== 'orchestrator')
    .flatMap((l) => (l.tasks || []).flatMap((t) => (t.steps || []).map((s) => ({ l, t, s }))))
    .find((x) => x.s.status === 'running');
  const job = {
    schema: 1,
    job: run.s.job,
    task: run.t.task,
    kind: 'build',
    status: 'running',
    started: iso(5),
    journal: [],
    last_note: 'Oil the hinge',
    log_tail: { stdout: 'first line\nsecond line\n' },
  };
  mkdirSync(path.join(home, 'runs', run.t.task, run.s.job), { recursive: true });
  const writeJob = () => {
    put('worker.json', job);
    touch(`runs/${run.t.task}/${run.s.job}/log.txt`);
  };
  put('worker.json', job);
  put('task.json', { schema: 1, task: run.t.task, title: run.t.title, md: '# Plan' });
  return { run, job, writeJob };
}

/** The open log takes new lines, and focus and the selection stay. */
async function theLogTakesNewLines(c, job, writeJob) {
  const { h, E, has } = c;
  await E(`(() => {
      const pre = document.querySelector('.dc-log');
      window.__pre = pre;
      pre.focus({ preventScroll: true });
      const r = document.createRange();
      r.setStart(pre.firstChild, 11);
      r.setEnd(pre.firstChild, 22);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    })()`);
  const kept = () =>
    E(
      `document.querySelector('.dc-log') === window.__pre && document.activeElement === window.__pre && String(getSelection()) === 'second line'`,
    );
  job.log_tail = { stdout: 'first line\nsecond line\nthird line\n' };
  writeJob();
  h.check('a new log line is added, focus and selection stay', (await h.until(has('.dc-log', 'third line'), 4000)) && (await kept()));
  job.log_tail = { stdout: 'second line\nthird line\nfourth line\n' };
  writeJob();
  h.check(
    'a tail that moved on keeps the selected line',
    (await h.until(has('.dc-log', 'fourth line'), 4000)) &&
      (await kept()) &&
      (await E(`!window.__pre.textContent.includes('first line') && document.querySelector('.dc-tab').textContent === 'Output · 3 lines'`)),
  );
  await E(`document.querySelector('.dc-tab').click()`);
  h.check('the log tab shows the newest text', await E(`document.querySelector('.dc-log').textContent.includes('fourth line')`));
}

/** Lines dropped from the start of the log leave the reader's line in place. */
async function theReadersLineStays(c, job, writeJob) {
  const { h, E, has } = c;
  const lines = (from) => Array.from({ length: 200 }, (_, i) => 'step ' + (from + i)).join('\n') + '\n';
  job.log_tail = { stdout: lines(0) };
  writeJob();
  await h.until(has('.dc-log', 'step 199'), 4000);
  // Where a line in the middle is inside the log box.
  const middle = () =>
    E(`(() => {
      const pre = document.querySelector('.dc-log');
      const i = pre.firstChild.data.indexOf('step 100\\n');
      const r = document.createRange();
      r.setStart(pre.firstChild, i);
      r.setEnd(pre.firstChild, i + 8);
      return Math.round(r.getBoundingClientRect().top - pre.getBoundingClientRect().top);
    })()`);
  await E(`(() => { const pre = document.querySelector('.dc-log'); pre.scrollTop = pre.scrollHeight / 2; })()`);
  const y1 = await middle();
  job.log_tail = { stdout: lines(40) };
  writeJob();
  const moved = await h.until(has('.dc-log', 'step 239'), 4000);
  const y2 = await middle();
  h.check(`lines dropped from the start leave the reader's line in place (${y1} to ${y2} px)`, moved && Math.abs(y1 - y2) <= 1);
}

async function theLogOfAJob(c) {
  const { h, E, has, text } = c;
  const { run, job, writeJob } = aRunningJob(c);
  await E(`location.hash = '#/agents/job/${run.s.job}'`);
  h.check('the log shows', await h.until(has('.dc-log', 'second line'), DEADLINE));
  const ranFor = () => text('.dc-worker');
  const w1 = await ranFor();
  await sleep(2100);
  h.check('the running time of the open document counts on its own', w1 !== (await ranFor()), w1);
  await theLogTakesNewLines(c, job, writeJob);
  await theReadersLineStays(c, job, writeJob);
  Object.assign(c, { logRun: run, job, writeLogJob: writeJob });
}

async function aQuestionInThePanel(c) {
  const { h, E, iso, lane, child, writeLanes, asking } = c;
  const press = async (sel) => {
    const at = await h.center(sel);
    if (at) await h.click(...at);
  };
  const chooseLook = async (id) => {
    await press('#prefs-button');
    await h.until(`!!document.querySelector('dialog.prefs[open] #look-${id}')`, DEADLINE);
    await press('#look-' + id);
    await press('.prefs-close');
    await h.until(`document.documentElement.dataset.look === '${id}' && !document.querySelector('dialog.prefs[open]')`, DEADLINE);
  };
  const openPanel = async (id) => {
    await E(`location.hash = '#/agents'`);
    await h.until(`!!document.querySelector('.ag-box[data-id="${id}"] .ag-open')`, DEADLINE);
    await E(`document.querySelector('.ag-box[data-id="${id}"] .ag-open')?.click()`);
  };
  await chooseLook('professional');
  // Asked at another time: what was chosen for the same words before is not kept for it.
  c.since = iso(5);
  child.state = 'needs_owner';
  c.q = child.needs_owner = asking('Which paint?');
  writeLanes();
  await openPanel('c:' + lane.name);
  const nothing = () => E(`!document.querySelector('.ag-drawer .ag-dr-q[data-task="${child.task}"] input:checked')`);
  h.check(
    'the panel shows the question',
    await h.until(
      `document.querySelector('.ag-drawer .ag-dr-q[data-task="${child.task}"]')?.textContent.includes('Which paint?')`,
      DEADLINE,
    ),
  );
  await E(`document.querySelector('.ag-drawer .ag-dr-q[data-task="${child.task}"] input[value="Red"]')?.click()`);
  c.q = child.needs_owner = asking('Which brush?');
  writeLanes();
  h.check(
    'the panel shows the replaced question with nothing chosen',
    (await h.until(
      `document.querySelector('.ag-drawer .ag-dr-q[data-task="${child.task}"]')?.textContent.includes('Which brush?')`,
      4000,
    )) && (await nothing()),
  );
  await E(`document.querySelector('.ag-drawer .ag-dr-q[data-task="${child.task}"] input[value="White"]')?.click()`);
  child.needs_owner = null;
  child.state = 'active';
  writeLanes();
  h.check(
    'a dropped question goes from the panel',
    await h.until(`!document.querySelector('.ag-drawer .ag-dr-q[data-task="${child.task}"]')`, 4000),
  );
  Object.assign(c, { chooseLook, openPanel });
}

async function wordsAlreadySent(c) {
  const { h, E, has, text, child, writeLanes, standIn, realFetch } = c;
  await standIn(
    '/api/work/answer',
    `async () => new Response('{"ok":true,"message":"Answered."}', { headers: { 'Content-Type': 'application/json' } })`,
  );
  const asks = `.ag-drawer .ag-dr-q[data-task="${child.task}"]`;
  const open = (question) => {
    child.state = 'needs_owner';
    child.needs_owner = { question, options: [], since: c.since };
    writeLanes();
  };
  open('What colour?');
  h.check('the panel shows a question without options', await h.until(has(asks, 'What colour?'), 4000));
  await E(`(() => {
      const words = document.querySelector('${asks} textarea');
      words.value = 'Green';
      words.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('${asks} .ag-dr-send').click();
    })()`);
  h.check('the answer in words is sent', await h.until(has(asks, 'Answered.'), 4000), await text(asks));
  open('What size?');
  h.check(
    'a new question does not carry the words already sent',
    (await h.until(has(asks, 'What size?'), 4000)) &&
      (await E(`document.querySelector('${asks} textarea').value === '' && document.querySelector('${asks} .ag-dr-send').disabled`)),
  );
  await realFetch();
  child.needs_owner = null;
  child.state = 'active';
  writeLanes();
}

async function theWorkerPanelReadsItsJob(c) {
  const { h, put, touch, has, logRun: run, writeLogJob: writeJob, job, chooseLook, openPanel } = c;
  await openPanel('w:' + run.s.job);
  h.check('the worker panel reads its job', await h.until(has('.ag-drawer', 'Oil the hinge'), DEADLINE));
  put('worker.json', 'not an answer');
  touch(`runs/${run.t.task}/${run.s.job}/log.txt`);
  h.check('the worker panel says when it can no longer read', await h.until(has('.ag-drawer .ag-dr-error', 'Could not read'), 6000));
  job.last_note = 'Trim the wick';
  writeJob();
  h.check(
    'and takes the words back once it reads again',
    await h.until(`${has('.ag-drawer', 'Trim the wick')} && !document.querySelector('.ag-drawer .ag-dr-error')`, 8000),
  );
  await chooseLook('slimes');
}

async function anOlderReading(c) {
  const { h, E, touch, graph, has, realFetch } = c;
  await E(`location.hash = '#/memory'`);
  await h.until(`!!document.querySelector('.mem-recent-list button')`, DEADLINE);
  const titled = (title) =>
    Object.assign({}, graph, { nodes: graph.nodes.concat({ ...graph.nodes[0], id: 'mem-order', title, date: '2999-01-01' }) });
  // The first reading of the graph waits until it is let go.
  await E(`(() => {
      window.__fetch = window.__fetch || window.fetch;
      window.__reads = 0;
      window.fetch = async (url, init) => {
        if (url !== 'api/v3/memory/graph') return window.__fetch(url, init);
        const n = ++window.__reads;
        if (n === 1) await new Promise((r) => { window.__late = r; });
        return new Response(n === 1 ? ${JSON.stringify(JSON.stringify(titled('Older title')))} : ${JSON.stringify(JSON.stringify(titled('Newer title')))}, { headers: { 'Content-Type': 'application/json' } });
      };
    })()`);
  await E(`document.getElementById('tb-refresh').click()`);
  await h.until('window.__reads === 1', 4000);
  touch('memory/index.sqlite');
  // Refresh and the pushes read one after the other: nothing overtakes, the change is read next.
  await sleep(500);
  const waited = await E('window.__reads');
  await E('window.__late()');
  const newer = await h.until(has('#section-memory', 'Newer title'), 4000);
  await sleep(500);
  h.check(
    'a change told while Refresh reads is read after it, and its notes stay',
    waited === 1 && newer && (await E(`${has('#section-memory', 'Newer title')} && !${has('#section-memory', 'Older title')}`)),
    JSON.stringify([waited, await E('window.__reads')]),
  );
  await realFetch();
}

async function aNoteOpenedAgain(c) {
  const { h, E, graph, has, text, realFetch } = c;
  const [one, two] = graph.nodes;
  const noteHash = (n) => '#/memory/' + encodeURIComponent(n.id);
  await E(`(() => {
      window.__reads = 0;
      window.fetch = async (url, init) => {
        if (!url.startsWith('api/v3/memory/note/')) return window.__fetch(url, init);
        let note = ${JSON.stringify({ ...two, body: 'The other note' })};
        if (url.endsWith('/${encodeURIComponent(one.id)}')) {
          const n = ++window.__reads;
          if (n === 1) await new Promise((r) => { window.__late = r; });
          note = Object.assign(${JSON.stringify(one)}, { body: n === 1 ? 'Old words' : 'New words' });
        }
        return new Response(JSON.stringify(note), { headers: { 'Content-Type': 'application/json' } });
      };
    })()`);
  const openNote = async (n, words) => {
    await E(`location.hash = '${noteHash(n)}'`);
    return h.until(has('#section-memory .mem-r-body', words), 4000);
  };
  await E(`location.hash = '${noteHash(one)}'`);
  await h.until('window.__reads === 1', 4000);
  await openNote(two, 'The other note');
  const fresh = await openNote(one, 'New words');
  await E('window.__late()');
  await sleep(500);
  await openNote(two, 'The other note');
  h.check(
    'a note opened again shows its newest reading, not one that arrived late',
    fresh && (await openNote(one, 'New words')),
    await text('#section-memory .mem-r-body'),
  );
  await realFetch();
}

/** What goes stale on an open page, or loses the reader's place. */
async function stale(c) {
  const { put, touch, pipeline, work, status } = c;
  await whatTheStalePagesRead(c);

  await aPassAndAChip(c);

  await aPassOnTheSystemPage(c);

  await aQuestionInTheDocument(c);

  await theLogOfAJob(c);

  await aQuestionInThePanel(c);

  await wordsAlreadySent(c);

  await theWorkerPanelReadsItsJob(c);

  await anOlderReading(c);

  await aNoteOpenedAgain(c);

  put('pipeline.json', pipeline);
  put('work.json', work);
  put('status.json', status('The first line'));
  touch('tasks/T-1.md');
}

async function aFreshPageOnAQuietServer(c) {
  const { h, E, requests, perPath, opening } = c;
  // The server says what it pushes right after the snapshot, so from the
  // first load on a page only has the 60 s fallback left.
  const askedFor = async (ms) => {
    const from = Date.now();
    await sleep(ms);
    return requests.filter((r) => r.at >= from).map((r) => r.method + ' ' + r.path);
  };
  const settled = opening + 3000;
  await sleep(Math.max(0, opening + 40000 - Date.now()));
  let early = requests.filter((r) => r.at >= settled).map((r) => r.method + ' ' + r.path);
  console.log('asked in the 40 s from opening: ' + JSON.stringify(perPath(opening)));
  console.log('work chip on the quiet page: ' + (await E(`import('/v3/work-store.js').then((w) => w.workChip().text)`)));
  h.check(`a fresh page on a quiet server asks nothing after its first load (${early.length})`, early.length === 0, JSON.stringify(early));
  // What was asked before the stream opened is read once more when it does.
  h.check(
    'from opening no path is asked more than twice',
    Object.values(perPath(opening)).every((n) => n <= 2),
    JSON.stringify(perPath(opening)),
  );

  // A stand-in for a server that follows nothing, so the page polls on timers.
  const pushes = (names) =>
    E(`import('/app/store.js').then((m) => { m.inject('pushes', { names: ${JSON.stringify(names)} }); return true; })`);
  await pushes([]);
  await E(`window.dispatchEvent(new Event('blur'))`);
  await sleep(300);
  early = await askedFor(7000);
  h.check(`a page seen but not in front keeps its own rate (${early.length})`, early.length > 0, JSON.stringify(early));
  await E(`window.dispatchEvent(new Event('focus'))`);
  await pushes(HEARD);
  await sleep(500);
}

async function theAgentsAndTheWorkFeed(c) {
  const { put, touch, pipeline, work, open, five, has, task } = c;
  await open('agents');
  await sleep(1500);
  await five('agents', 'pipeline', '/api/v3/pipeline', (i) => [
    has('#section-agents', 'Lantern keeper ' + i),
    () => {
      pipeline.lanes[pipeline.lanes.length - 1].name = 'Lantern keeper ' + i;
      put('pipeline.json', pipeline);
      touch('tasks/T-1.md');
    },
  ]);
  await five('task', 'pipeline', '/api/v3/pipeline', (i) => [
    has('#section-agents', 'Paint lighthouse ' + i),
    () => {
      task.title = 'Paint lighthouse ' + i;
      put('pipeline.json', pipeline);
      touch('tasks/T-1.md');
    },
  ]);
  await five('work feed', 'work', '/api/work', (i) => [
    `document.body.dataset.feed === 'feed-${i}'`,
    () => {
      work.marker = 'feed-' + i;
      put('work.json', work);
      touch('tasks/T-1.md');
    },
  ]);
}

async function theMemory(c) {
  const { h, put, touch, graph, today, open, five, has } = c;
  await open('memory');
  await h.until(`!!document.querySelector('.mem-recent-list button')`, DEADLINE);
  /** @type {(i: number) => [string, () => void]} */
  const memoryRound = (i) => [
    has('#section-memory', 'A note about tide ' + i),
    () => {
      graph.nodes.push({ ...graph.nodes[0], id: 'mem-tides-' + i, title: 'A note about tide ' + i, date: today });
      put('memory.json', graph);
      touch('memory/index.sqlite');
    },
  ];
  await five('memory', 'memory', '/api/v3/memory/graph', memoryRound);
  Object.assign(c, { memoryRound });
}

async function anEditedNote(c) {
  const { h, E, put, graph, gets, has, memoryRound } = c;
  const note = graph.nodes.find((n) => n.id === 'mem-tides-5');
  const writeNote = (body) => put('note-' + note.id + '.json', { schema: 1, ...note, body });
  writeNote('The first tide');
  await E(`location.hash = '#/memory/${note.id}'`);
  h.check('the note opens', await h.until(has('#section-memory .mem-r-body', 'The first tide'), DEADLINE));
  await sleep(3500);
  note.excerpt = 'An excerpt about neap tides';
  writeNote('The second, much higher tide');
  memoryRound(6)[1]();
  h.check(
    'an edited body and excerpt show in the open reader',
    await h.until(has('#section-memory .mem-r-body', 'much higher tide'), 8000),
  );
  await sleep(2000);
  // A read that fails; a note the server says is gone is said in its place instead.
  put('note-' + note.id + '.json', 'not an answer');
  const failing = Date.now();
  note.excerpt = 'An excerpt about spring tides';
  memoryRound(7)[1]();
  const told = await h.until(`document.getElementById('live-text').textContent === 'Not updated'`, 10000);
  const reads = gets('/api/v3/memory/note/' + note.id, failing);
  // The reason is said by the one status of the bar, not in the note.
  const bar =
    await E(`import('/app/store.js').then((m) => ({ unread: m.readFailures('memory').join('; '), live: document.getElementById('live-text').textContent,
    why: document.querySelector('#fresh-pop .fresh-why')?.textContent || '', page: document.querySelector('#section-memory').textContent }))`);
  h.check(
    `a failed reread of the open note is tried again, then said (${reads} reads), the note stays`,
    told &&
      reads === 2 &&
      !!bar.unread &&
      bar.why === bar.unread &&
      !bar.page.includes(bar.unread) &&
      (await E(has('#section-memory .mem-r-body', 'much higher tide'))),
    JSON.stringify([told, reads, bar.live, bar.why, bar.unread]),
  );
  const chip = await h.center('#live-text');
  if (chip) await h.click(...chip);
  await h.shot('note-unread');
  if (chip) await h.click(...chip);
  writeNote('The tide again');
}

async function theUsage(c) {
  const { h, put, touch, usage, open, five } = c;
  await open('usage');
  await h.until(`!!document.querySelector('#v3u-week-used')`, DEADLINE);
  await five('usage', 'usage', '/api/v3/usage', (i) => [
    `(document.querySelector('#v3u-week-used') || {}).textContent === '${(3 * (1000 + i)).toLocaleString('en-GB')}'`,
    () => {
      put('usage.json', usage(1000 + i));
      touch('state/usage.sqlite');
    },
  ]);
}

async function aBurstOfChanges(c) {
  const { h, E, put, touch, usage, gets } = c;
  await E(`(() => {
    const card = document.querySelector('#v3u-tasks-card') || document.createElement('div');
    card.__kept = true;
    const r = document.createRange();
    r.selectNodeContents(card.querySelector('.v3o-card-title') || card);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    const body = document.querySelector('.section.is-current .section-body') || document.createElement('div');
    body.scrollTop = 300;
    window.__scroll = body.scrollTop;
    window.__frames = 0;
    window.__draws = {};
    const tick = () => { window.__frames++; window.__burst = requestAnimationFrame(tick); };
    tick();
    new MutationObserver(() => { window.__draws[window.__frames] = (window.__draws[window.__frames] || 0) + 1; })
      .observe(document.querySelector('#v3u-week-used') || card, { subtree: true, childList: true, characterData: true });
  })()`);
  const burstStart = Date.now();
  for (let i = 1; i <= 40; i++) {
    put('usage.json', usage(2000 + i));
    touch('state/usage.sqlite');
    await sleep(50);
  }
  const last = (3 * 2040).toLocaleString('en-GB');
  h.check(
    'burst: the page ends at the last change',
    await h.until(`(document.querySelector('#v3u-week-used') || {}).textContent === '${last}'`, DEADLINE),
  );
  const b = await E(
    `(() => { cancelAnimationFrame(window.__burst); return { kept: !!document.querySelector('#v3u-tasks-card')?.__kept, selected: String(getSelection()), scroll: document.querySelector('.section.is-current .section-body')?.scrollTop, was: window.__scroll, most: Math.max(0, ...Object.values(window.__draws)) }; })()`,
  );
  h.check(
    'burst: at most one drawing per frame and one request per change',
    b.most <= 1 && gets('/api/v3/usage', burstStart) <= 40,
    JSON.stringify([b.most, gets('/api/v3/usage', burstStart)]),
  );
  h.check(
    'burst: the unchanged card stays, with its selection, and the scroll is kept',
    b.kept && b.selected === 'Top tasks by tokens' && b.was > 0 && b.scroll === b.was,
    JSON.stringify(b),
  );

  await E(`(() => {
    window.__week = document.querySelector('#v3u-week');
    const title = window.__week && window.__week.querySelector('.v3o-card-title');
    if (!title) return;
    const r = document.createRange();
    r.selectNodeContents(title);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  })()`);
  put('usage.json', usage(3000));
  touch('state/usage.sqlite');
  h.check(
    'a changed card is updated in place, with its selection',
    (await h.until(`(document.querySelector('#v3u-week-used') || {}).textContent === '9,000'`, DEADLINE)) &&
      (await E(`document.querySelector('#v3u-week') === window.__week && String(getSelection()) === 'This week against the budget'`)),
  );
}

async function theSystemLog(c) {
  const { h, put, touch, status, open, five, has } = c;
  await open('system');
  await h.until(`!!document.querySelector('#v3s-log')`, DEADLINE);
  await five('system', 'system', '/api/v3/system', (i) => [
    has('#v3s-log', 'Log line ' + i),
    () => {
      put('status.json', status('Log line ' + i));
      touch('state/cadences.json');
    },
  ]);
}

async function anOpenTaskDocument(c) {
  const { h, E, put, touch, has, task } = c;
  const doc = (title) => ({
    schema: 1,
    task: task.task,
    title,
    md: '# Plan\n\nThe lamp is trimmed.',
    needs_owner: { question: 'Which paint?', options: ['Red', 'White'] },
    steps: [],
    history: [],
  });
  put('task.json', doc('Paint the door'));
  await E(`location.hash = '#/agents/task/${task.task}'`);
  h.check('the task document opens', await h.until(has('.dc-title', 'Paint the door'), DEADLINE));
  await E(`(() => {
    const words = document.querySelector('.dc-words');
    if (words) { words.value = 'the red one'; words.dispatchEvent(new Event('input', { bubbles: true })); }
    window.__md = document.querySelector('.dc-md');
  })()`);
  put('task.json', doc('Paint the window'));
  touch('tasks/T-1.md');
  h.check('the open task document refreshes on the push', await h.until(has('.dc-title', 'Paint the window'), 3000));
  h.check(
    'it keeps the typed words and the unchanged text',
    await E(
      `document.querySelector('.dc-words')?.value === 'the red one' && !!window.__md && document.querySelector('.dc-md') === window.__md`,
    ),
  );
}

async function aWorkingJob(c) {
  const { h, E, home, put, touch, pipeline, five, has } = c;
  const run = pipeline.lanes
    .filter((l) => l.kind !== 'orchestrator')
    .flatMap((l) => (l.tasks || []).flatMap((t) => (t.steps || []).map((s) => ({ l, t, s }))))
    .find((x) => x.s.status === 'running');
  const jobId = run.s.job;
  const jobUrl = '/api/v3/job/' + jobId;
  mkdirSync(path.join(home, 'runs', run.t.task, jobId), { recursive: true });
  const jobDoc = {
    schema: 1,
    job: jobId,
    task: run.t.task,
    kind: 'build',
    status: 'running',
    model: 'example-model',
    started: new Date(Date.now() - 3700e3).toISOString(),
    last_note: 'Oil the hinge',
    journal: /** @type {{ ts: string, note: string }[]} */ ([]),
    log_tail: { stdout: 'log line 0' },
  };
  const writeJob = () => {
    put('worker.json', jobDoc);
    touch(`runs/${run.t.task}/${jobId}/log.txt`);
  };
  put('worker.json', jobDoc);
  put('task.json', { schema: 1, task: run.t.task, title: run.t.title, md: '# Plan' });
  await E(`location.hash = '#/agents/job/${jobId}'`);
  h.check('the job document opens', await h.until(has('.dc-log', 'log line 0'), DEADLINE));
  await sleep(2000);
  await five('job log', 'job', jobUrl, (i) => [
    has('.dc-log', 'log line ' + i),
    () => {
      jobDoc.log_tail = { stdout: 'log line ' + i };
      writeJob();
    },
  ]);
  h.check('the log tab counts one line as 1 line', await E(`document.querySelector('.dc-tab')?.textContent === 'Output · 1 line'`));
  await five('job journal', 'job', jobUrl, (i) => [
    has('.dc-jobpane', 'journal note ' + i),
    () => {
      jobDoc.journal.push({ ts: new Date().toISOString(), note: 'journal note ' + i });
      writeJob();
    },
  ]);
  Object.assign(c, { run, jobId, jobDoc, writeJob });
}

// The running time the open worker panel says.
const PANEL_TIME = `(document.querySelector('.ag-drawer [data-key="Running time"] .ag-dr-v') || {}).textContent`;

// What a person does with the Professional panel: choose the look, open it, hold a place in it.
function panelTools({ h, E }) {
  const press = async (sel) => {
    const at = await h.center(sel);
    if (at) await h.click(...at);
  };
  const chooseLook = async (id) => {
    await press('#prefs-button');
    await h.until(`!!document.querySelector('dialog.prefs[open] #look-${id}')`, DEADLINE);
    await press('#look-' + id);
    await press('.prefs-close');
    h.check(
      `the ${id} look is chosen in Preferences`,
      await h.until(`document.documentElement.dataset.look === '${id}' && !document.querySelector('dialog.prefs[open]')`, DEADLINE),
    );
  };
  const openPanel = async (id) => {
    await E(`location.hash = '#/agents'`);
    await h.until(`!!document.querySelector('.ag-box[data-id="${id}"] .ag-open')`, DEADLINE);
    await E(`document.querySelector('.ag-box[data-id="${id}"] .ag-open')?.click()`);
  };
  // Focus on a task's link and a selection in the name, in a short window so that the panel scrolls.
  const hold = () =>
    E(`(() => {
    const p = document.querySelector('.ag-drawer');
    window.__link = p && p.querySelector('a.ag-dr-task');
    window.__at = ['', 0];
    if (!window.__link) return window.__at;
    window.__link.focus({ preventScroll: true });
    const r = document.createRange();
    r.selectNodeContents(p.querySelector('h2'));
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    const s = p.querySelector('.ag-dr-scroll');
    s.scrollTop = 40;
    window.__at = [String(getSelection()), s.scrollTop];
    return window.__at;
  })()`);
  const held = () =>
    E(
      `!!window.__link && document.activeElement === window.__link && String(getSelection()) === window.__at[0] && window.__at[1] > 0 && document.querySelector('.ag-dr-scroll')?.scrollTop === window.__at[1]`,
    );
  return { chooseLook, openPanel, hold, held };
}

/** The open worker panel follows its job and keeps the reader's place. */
async function theWorkerPanel(c, { openPanel, hold, held }) {
  const { h, E, has, jobId, jobDoc, writeJob } = c;
  await openPanel('w:' + jobId);
  h.check('the worker panel opens', await h.until(has('.ag-drawer:not([hidden])', 'Oil the hinge'), DEADLINE));
  await h.shot('panel-worker-before');
  const first = await E(PANEL_TIME);
  await sleep(2100);
  const later = await E(PANEL_TIME);
  h.check(`the running time counts on its own (${first} to ${later})`, !!first && !!later && first !== later);
  await h.viewport(1440, 320);
  await sleep(300);
  await hold();
  jobDoc.last_note = 'Trim the wick';
  writeJob();
  h.check('the worker panel shows the latest note', await h.until(has('.ag-drawer .ag-dr-note', 'Trim the wick'), 3000));
  h.check('the worker panel keeps focus, selection and scroll', await held());
  await h.viewport(1440, 900);
  Object.assign(jobDoc, { status: 'succeeded', duration_s: 75 });
  writeJob();
  h.check(
    'the worker panel follows the state and stops the time',
    await h.until(`document.querySelector('.ag-drawer .ag-dr-state')?.textContent === 'Finished' && ${PANEL_TIME} === '1m 15s'`, 3000),
  );
  await h.shot('panel-worker-after');
}

/** The open coordinator panel follows its state and keeps the reader's place. */
async function theCoordinatorPanel(c, { openPanel, hold, held }) {
  const { h, put, touch, pipeline, has, run } = c;
  await openPanel('c:' + run.l.name);
  h.check('the coordinator panel opens', await h.until(has('.ag-drawer:not([hidden])', 'Open tasks'), DEADLINE));
  await h.shot('panel-coordinator-before');
  await h.viewport(1440, 320);
  await sleep(300);
  await hold();
  for (const t of run.l.tasks) {
    for (const s of t.steps || [])
      if (s.status === 'running') Object.assign(s, { status: 'succeeded', ended: new Date(Date.now() - 3600e3).toISOString() });
    // A task marked as stalled would keep the coordinator from reading as waiting.
    if (['planned', 'active', 'waiting', 'needs_owner'].includes(t.state)) Object.assign(t, { state: 'waiting', stalled: false });
  }
  run.l.tasks.push({ task: 'T-900', title: 'Polish the lens', state: 'waiting', steps: [] });
  put('pipeline.json', pipeline);
  touch('tasks/T-1.md');
  h.check(
    'the coordinator panel follows its state and lists',
    await h.until(
      `document.querySelector('.ag-drawer .ag-dr-state')?.textContent === 'Waiting' && ${has('.ag-drawer', 'Polish the lens')}`,
      3000,
    ),
  );
  h.check('the coordinator panel keeps focus, selection and scroll', await held());
  await h.viewport(1440, 900);
  await h.shot('panel-coordinator-after');
}

async function theOpenPanels(c) {
  // The open panels of the canvas follow their data.
  // Only the Professional look has the panel: it is chosen in Preferences, as a
  // person does, and given back after the panels.
  const tools = panelTools(c);
  await tools.chooseLook('professional');
  await theWorkerPanel(c, tools);
  await theCoordinatorPanel(c, tools);
  await tools.chooseLook('slimes');
}

async function theLessonsOfACoordinator(c) {
  const { h, E, graph, today, five, has, memoryRound, run } = c;
  // memoryRound writes the graph, the changed lesson with it, and tells of it.
  const lesson = { ...graph.nodes[0], id: 'mem-lesson', kind: 'lesson', owner: run.l.name, title: 'Lesson 0', date: today };
  graph.nodes.push(lesson);
  await E(`location.hash = '#/agents/coordinator/${encodeURIComponent(run.l.name)}'`);
  memoryRound(10)[1]();
  h.check('the lessons box opens', await h.until(has('.dc-lessons', 'Lesson 0'), DEADLINE));
  await sleep(1500);
  await five('lessons', 'memory', '/api/v3/memory/graph', (i) => [
    has('.dc-lessons', 'Lesson ' + i),
    () => {
      lesson.title = 'Lesson ' + i;
      memoryRound(10 + i)[1]();
    },
  ]);
}

async function theDrafts(c) {
  const { h, putDraft, open, five, has } = c;
  // Drafts, on the section's own stream.
  await open('pr-previews');
  h.check('the drafts open', await h.until(has('#section-pr-previews', 'Lamp draft 0'), DEADLINE));
  await sleep(1500);
  await five('drafts', '', '/api/prdrafts/stream', (i) => [
    has('#section-pr-previews', 'Lamp draft ' + i),
    () => putDraft('Lamp draft ' + i),
  ]);
  await open('memory');
}

async function theAgeOfTheFeed(c) {
  const { h, E, touch } = c;
  // The age of the feed is that of the server's last reading.
  // The page's own reading is made 50 s old: the age shown must still be the
  // time since the server read the feed (checkedAt of the freshness table).
  const poked = Date.now();
  touch('tasks/T-1.md');
  h.check(
    'the server says when it read the feed',
    await h.until(`import('/app/store.js').then((m) => (m.freshOf('work') || {}).checkedAt >= ${poked - 100})`, DEADLINE),
  );
  await sleep(3000);
  const age = await E(`Promise.all([import('/app/store.js'), import('/v3/work-store.js')]).then(([m, w]) => {
    w.workStore.at -= 50000;
    const chip = w.workChip();
    const since = Date.now() - (m.freshOf('work') || {}).checkedAt;
    w.workStore.at += 50000;
    return { text: chip.text, since: Math.floor(since / 1000) };
  })`);
  const shown = /live . (\d+)s ago/.exec(age.text);
  h.check(
    `the feed's age is that of the server's last reading (${age.text}; read ${age.since} s ago)`,
    !!shown && Math.abs(Number(shown[1]) - age.since) <= 2 && age.since < 20,
    JSON.stringify(age),
  );
}

async function typedTextStays(c) {
  const { h, E, put, touch, graph, today, open, has } = c;
  await open('memory');
  await E(`(() => { const i = document.querySelector('#mem-search'); if (i) { i.focus(); i.value = 'lamp'; } })()`);
  graph.nodes.push({ ...graph.nodes[0], id: 'mem-buoys', title: 'A note about buoys', date: today });
  put('memory.json', graph);
  touch('memory/index.sqlite');
  h.check(
    'typed text and its focus stay while the notes change',
    (await h.until(has('#section-memory', 'A note about buoys'), DEADLINE)) &&
      (await E(`document.activeElement.id === 'mem-search' && document.activeElement.value === 'lamp'`)),
  );
  await E(`document.activeElement.blur()`);
}

async function aQuietPage(c) {
  const { h, put, touch, work, requests, open } = c;
  await open('usage');
  work.marker = 'quiet';
  put('work.json', work);
  touch('tasks/T-1.md');
  await sleep(2000);
  const quiet = Date.now();
  await sleep(30000);
  const asked = requests.filter((r) => r.at >= quiet).map((r) => r.method + ' ' + r.path);
  h.check(`no request in 30 quiet seconds (${asked.length})`, asked.length === 0, JSON.stringify(asked));
}

async function aRestartOfTheServer(c) {
  const { h, E, bin, args, requests, gets, perPath, times } = c;
  const runs = await E('window.__runs.length');
  await h.stopChild(c.srv.child);
  const down = Date.now();
  await sleep(6000);
  const tries = gets('/api/stream', down);
  h.check(`down for 6 s: about one try a second (${tries})`, tries >= 3 && tries <= 8, String(tries));
  c.srv = await h.serve(bin, args, c.srv.port);
  const up = Date.now();
  const back = await h.until(`window.__runs.length > ${runs}`, DEADLINE, 50);
  times.restart = back ? (await E(`window.__runs[window.__runs.length - 1].at`)) - up : null;
  h.check(`restart: the stream is back ${times.restart} ms after the server`, back && /** @type {number} */ (times.restart) < 2000);
  await sleep(Math.max(0, up + 40000 - Date.now()));
  const early = requests.filter((r) => r.at >= up + 3000).map((r) => r.method + ' ' + r.path);
  console.log('asked in the 40 s from the restart: ' + JSON.stringify(perPath(up)));
  const said = await E('window.__pushes[window.__pushes.length - 1] || []');
  h.check(
    `after the restart the server says again what it pushes (${said.join(' ')})`,
    KINDS.every((k) => said.includes(k)),
  );
  h.check(
    `after the restart a quiet page asks nothing once it has read again (${early.length})`,
    early.length === 0,
    JSON.stringify(early),
  );
  h.check(
    'from the restart no path is asked more than twice',
    Object.values(perPath(up)).every((n) => n <= 2),
    JSON.stringify(perPath(up)),
  );
}

async function anOldToken(c) {
  const { h, E, bin, args, gets, times } = c;
  // An old token, with the stream held so that nothing else replaces it.
  await E(`import('/app/store.js').then(async (m) => { await m.token(); m.holdForTest(true); return true; })`);
  await h.stopChild(c.srv.child);
  c.srv = await h.serve(bin, args, c.srv.port);
  const posted = Date.now();
  const done = await E(`import('/app/store.js').then((m) => m.action('/api/refresh')).then((r) => !!r.sources, (e) => e.message)`);
  h.check(
    'an old token after a restart: one refusal, a new token, one retry that works',
    done === true && gets('/api/refresh', posted) === 2,
    JSON.stringify([done, gets('/api/refresh', posted)]),
  );
  await E(`import('/app/store.js').then((m) => { m.holdForTest(false); return true; })`);

  console.log('change to screen, median (ms): ' + JSON.stringify(times));
  h.check('no console error or exception', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
}

async function aFeedTheServerCannotFollow(c) {
  const { h, bin, dir, gets } = c;
  // A feed the server cannot follow keeps its own rate.
  // A work command with no home folder to watch: nothing tells of a change.
  await h.stopChild(c.srv.child);
  const bare = h.writeConfig('bare', {
    version: 1,
    source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir: path.join(dir, 'bots') },
    bots: [{ id: 'a', name: 'A' }],
    work: { command: [path.join(dir, 'workcmd')], interval: 5 },
  });
  const plain = await h.serve(bin, ['-config', bare, '-no-containers']);
  await h.page('Page.navigate', { url: plain.base + '#/agents' });
  h.check(
    'the page of the second server opens',
    await h.until(
      `location.port === '${plain.port}' && !document.documentElement.hasAttribute('data-veil') && !!document.body.dataset.section`,
      DEADLINE,
    ),
  );
  await sleep(3000);
  const from = Date.now();
  await sleep(16000);
  const polls = gets('/api/work', from);
  h.check(`an unfollowed feed is asked every 5 s (${polls} times in 16 s)`, polls >= 2 && polls <= 4, String(polls));
}

// A missing element never holds the text: the check then fails under its name.
const has = (sel, text) => `(document.querySelector('${sel}')?.textContent || '').includes('${text}')`;

// The folder the server reads, with the ways to write into it.
function rigFolder(h) {
  const dir = path.join(h.work, 'rig');
  const home = path.join(dir, 'home');
  for (const d of ['tasks', 'state', 'memory/store', 'receipts', 'vault/passes']) mkdirSync(path.join(home, d), { recursive: true });
  const put = (file, value) => writeFileSync(path.join(dir, file), typeof value === 'string' ? value : JSON.stringify(value));
  // A file of the home the server follows: any new content raises its events.
  let stamp = 0;
  const touch = (file) => put('home/' + file, 'x'.repeat(1 + (++stamp % 97)));
  for (const f of ['tasks/T-1.md', 'state/usage.sqlite', 'state/quota.json', 'state/cadences.json', 'memory/index.sqlite']) touch(f);

  mkdirSync(path.join(dir, 'drafts/lamp'), { recursive: true });
  // Written beside and renamed, as a draft's writer does.
  const putDraft = (title) => {
    put('drafts/lamp/new.tmp', {
      format: 'pr-draft/1',
      title,
      repo: 'example/sample',
      base: 'main',
      head: 'docs/lamp',
      commit: 'abc1234def5678abc1234def5678abc1234def56',
      state: 'ready',
      created: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    });
    renameSync(path.join(dir, 'drafts/lamp/new.tmp'), path.join(dir, 'drafts/lamp/draft.json'));
  };
  return { dir, home, put, touch, putDraft };
}

// Invented answers in the shapes the program gives: taken from a demo run.
async function demoAnswers(h, bin) {
  const demo = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const answer = async (p) => (await fetch(demo.base + p)).json();
  const pipeline = await answer('api/v3/pipeline');
  delete pipeline.source;
  const graph = await answer('api/v3/memory/graph');
  delete graph.origin;
  await h.stopChild(demo.child);
  const work = JSON.parse(readFileSync(path.join(repo, 'internal/work/demo_snapshot.json'), 'utf8'));
  return { pipeline, graph, work };
}

// Fills the folder with the answers, the stand-in commands and one draft;
// returns the answers that the steps edit.
function fillRig({ dir, put, putDraft }, { pipeline, graph, work }) {
  const today = new Date().toISOString().slice(0, 10);
  const tokens = (n) => ({ input: n, cache_write: n, cache_read: n, output: n, calls: 1 });
  const usage = (n) => ({
    rows: [
      { day: today, bot: 'North', ...tokens(n) },
      { task: 'T-1', ...tokens(500) },
    ],
  });
  const status = (text) => ({ notifications: [{ ts: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), kind: 'done', text }] });
  put('work.json', work);
  put('pipeline.json', pipeline);
  put('memory.json', graph);
  put('usage.json', usage(1000));
  put('status.json', status('The first line'));
  put('drafts/lamp/body.md', 'An invented change.\n');
  put('drafts/lamp/diff.patch', 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n');
  putDraft('Lamp draft 0');
  // No quota command: the week is then added up from the rows.
  put(
    'asys',
    '#!/bin/sh\n[ "$1 $2" = "auto quota" ] && exit 3\n[ "$1 $2" = "memory read" ] && exec cat "$(dirname "$0")/note-$3.json"\ncat "$(dirname "$0")/$1.json" 2>/dev/null || echo \'{"schema":1}\'\n',
  );
  put('workcmd', `#!/bin/sh\ncat '${path.join(dir, 'work.json')}'\n`);
  chmodSync(path.join(dir, 'asys'), 0o755);
  chmodSync(path.join(dir, 'workcmd'), 0o755);
  return { today, usage, status };
}

// The arguments of a server that reads the folder.
function rigArgs(h, { dir, home }) {
  const cfg = h.writeConfig('live', {
    version: 1,
    source: { orcaCommand: path.join(dir, 'no-such-orca'), botsDir: path.join(dir, 'bots') },
    bots: [{ id: 'a', name: 'A' }],
    prDrafts: { dir: path.join(dir, 'drafts') },
    work: { command: [path.join(dir, 'workcmd')], interval: 30, asys: { bin: path.join(dir, 'asys'), env: { ASYS_HOME: home } } },
  });
  return ['-config', cfg, '-no-containers'];
}

// The browser, with every request to the program's API noted.
async function watchedBrowser(h, requests) {
  await h.browser({
    ready: false,
    // The note reads fail on purpose once.
    ignoreLog: (t) =>
      /ERR_CONNECTION_REFUSED|ERR_INCOMPLETE_CHUNKED|ERR_EMPTY_RESPONSE|status of 403|status of 502|\/api\/v3\/memory\/note\//.test(t),
    onMessage: (m) => {
      if (m.method !== 'Network.requestWillBeSent') return;
      const u = new URL(m.params.request.url);
      if (u.pathname.startsWith('/api/')) requests.push({ at: Date.now(), method: m.params.request.method, path: u.pathname });
    },
  });
  await h.page('Network.enable');
  await h.viewport(1440, 900);
}

// What the page was asked for, and the way to another section.
function pageReaders({ h, E, requests }) {
  const gets = (p, since) => requests.filter((r) => r.path === p && r.at >= since).length;
  const open = async (section) => {
    await E(`location.hash = '#/${section}'`);
    return h.until(`document.body.dataset.section === '${section}'`, DEADLINE);
  };
  // The paths asked since `from`, with how often (the stream itself aside).
  const perPath = (from) =>
    requests.filter((r) => r.at >= from && r.path !== '/api/stream').reduce((all, r) => ({ ...all, [r.path]: (all[r.path] || 0) + 1 }), {});
  return { gets, open, perPath };
}

// The measured change and five of a kind; their medians are kept in times.
function changeTimers({ h, E, requests, gets }, times) {
  // change -> screen. seen: an expression that becomes true once the page shows it.
  const change = async (label, seen, write, event, url) => {
    await sleep(700);
    await E(`window.__seen = 0; (() => {
      let o = null;
      const look = () => { if (!window.__seen && (${seen})) { window.__seen = Date.now(); if (o) o.disconnect(); } };
      look();
      o = new MutationObserver(look);
      o.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    })()`);
    const stale = await E('window.__seen');
    // No event name: the change comes on a stream of its own.
    const before = await E(`window.__stamps['${event}'] || 0`);
    const start = Date.now();
    write();
    const ok = !stale && (await h.until('window.__seen > 0', DEADLINE));
    const ms = ok ? (await E('window.__seen')) - start : null;
    await sleep(500);
    const pushed = event ? (await E(`window.__stamps['${event}'] || 0`)) - before : 1;
    const asked = gets(url, start);
    if (!(ok && pushed >= 1 && asked <= 1))
      h.check(
        `${label}: after a pushed "${event}" and at most one request`,
        false,
        JSON.stringify({
          stale,
          ok,
          pushed,
          asked,
          requests: requests.filter((r) => r.at >= start).map((r) => r.path + ' +' + (r.at - start)),
        }),
      );
    return ms;
  };
  // Five changes of one kind: round(i) is [seen, write].
  const five = async (label, event, url, round) => {
    const all = [];
    for (let i = 1; i <= ROUNDS; i++) {
      const [seen, write] = round(i);
      all.push(await change(label, seen, write, event, url));
    }
    console.log(`${label}: ${JSON.stringify(all)}`);
    times[label] = [...all].sort((a, b) => (a ?? Infinity) - (b ?? Infinity))[2];
    h.check(
      `${label}: median of ${ROUNDS} changes on the page in ${times[label]} ms (limit ${LIMIT})`,
      times[label] != null && times[label] < LIMIT,
      JSON.stringify(all),
    );
  };
  return { change, five };
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const rig = rigFolder(h);
  const answers = await demoAnswers(h, bin);
  const data = fillRig(rig, answers);
  const args = rigArgs(h, rig);
  const srv = await h.serve(bin, args);
  const requests = [];
  await watchedBrowser(h, requests);
  const readers = pageReaders({ h, E, requests });
  const c = { h, E, bin, ...rig, args, srv, ...answers, ...data, has, requests, ...readers };
  await thePageOpens(c);

  if (process.argv.includes('--stale')) {
    await stale(c);
    h.check('no console error or exception', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
    return;
  }

  await aFreshPageOnAQuietServer(c);

  const times = {};
  const task = c.pipeline.lanes.find((l) => (l.tasks || []).length).tasks[0];
  Object.assign(c, { times, task, ...changeTimers(c, times) });
  await theAgentsAndTheWorkFeed(c);
  await theMemory(c);
  await anEditedNote(c);
  await theUsage(c);
  await aBurstOfChanges(c);
  await theSystemLog(c);
  await anOpenTaskDocument(c);
  await aWorkingJob(c);
  await theOpenPanels(c);
  await theLessonsOfACoordinator(c);
  await theDrafts(c);
  await theAgeOfTheFeed(c);
  await typedTextStays(c);
  await stale(c);
  await aQuietPage(c);
  await aRestartOfTheServer(c);
  await anOldToken(c);
  await aFeedTheServerCannotFollow(c);
});
