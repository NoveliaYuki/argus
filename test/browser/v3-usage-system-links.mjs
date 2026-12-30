#!/usr/bin/env node
// What Usage and System name can be opened and stands in its place, on invented
// answers over the demo data (the protocol's Fetch domain answers them): the
// ids of the top tasks and jobs are links, the notification log has no empty
// column and links every well-formed id, a cause keeps its words, the vault's
// tables share their columns, and no pass is said once.
//
//   node test/browser/v3-usage-system-links.mjs [--out DIR] [--chrome PATH] [--theme light]

import { Harness, sleep } from './lib/harness.mjs';
import { BROKEN } from './lib/broken.mjs';

const LOG =
  'J-91 died on T-40; T-999999 and J-999999 are gone, XT-5 and T-1a are no ids; (J-92), J-93. wrote runs/T-41/J-94.log and J-95.md; swept (died=0); exit 1: done )';
const MARKUP = 'J-91 wrote <img src=x onerror="window.marked=1"> and <b>stopped</b>';

// The first cell of each row of a card's table, and what is linked in it.
const firstCells = (card) =>
  `[...document.querySelectorAll('${card} tbody tr:not(.v3u-group)')].map((tr) => ({
    text: tr.children[0].textContent, name: tr.dataset.name ?? null,
    links: [...tr.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.getAttribute('title'), a.tabIndex]),
  }))`;

const linksTo = (row, kind, id) => row.links.some(([href, , tab]) => href === `#/agents/${kind}/${id}` && tab === 0);

async function topTables({ h, E, stubs, live, week, key, go, reload, shot }) {
  const big = { input: 9e6, cache_write: 9e6, cache_read: 9e6, output: 9e6, calls: 9 };
  const jobsToday = [
    { job: 'J-91', ...big },
    { job: 'lantern-sweep', ...big, calls: 1 },
  ];
  stubs['/api/v3/usage'] = { ...live, tasks: [{ task: 'T-40', ...big }], jobs_week: null, jobs_today: jobsToday };
  stubs['/api/v3/usage'].rows = live.rows.filter((r) => !r.bot.startsWith('worker:'));
  await go('usage', `!!document.querySelector('#v3u-jobs-card tbody tr')`);
  for (const [card, kind, id] of [
    ['#v3u-tasks-card', 'task', 'T-40'],
    ['#v3u-jobs-card', 'job', 'J-91'],
  ]) {
    const [row] = await E(firstCells(card));
    h.check(
      `top ${kind}s: the id is a link that keys reach, its tooltip the title the Agents page read`,
      row.name === id && linksTo(row, kind, id) && !!row.links[0][1],
      JSON.stringify(row),
    );
  }
  const other = (await E(firstCells('#v3u-jobs-card'))).find((r) => r.text.includes('lantern-sweep'));
  h.check('what is not an id stays text', !!other && !other.links.length, JSON.stringify(other));
  await E(`document.querySelector('#v3u-tasks-card tbody a')?.focus()`);
  await h.key('Enter');
  h.check('...and Enter opens the task', await h.until(`location.hash === '#/agents/task/T-40'`, 5000));

  stubs['/api/v3/usage'] = null;
  const past = structuredClone(week);
  past.week.usage.top_tasks = [{ task: 'T-7001', title: 'Count the lanterns', tokens: 900 }];
  past.week.usage.top_jobs = [{ job: 'J-7002', task: 'T-7001', tokens: 800 }];
  stubs['/api/v3/reports/weeks/' + key] = past;
  // The week with its tasks' kinds, and one that kept only what each counted.
  for (const [tasks, columns] of [
    ['kinds', 7],
    ['sums', 2],
  ]) {
    if (tasks === 'kinds') past.week.usage.tasks = [{ task: 'T-7001', done_at: null, ...big }];
    else delete past.week.usage.tasks;
    await reload(
      'usage/' + key,
      `document.querySelector('.v3u').dataset.week === '${key}' && !!document.querySelector('#v3u-jobs-card tbody tr')`,
    );
    const [task] = await E(firstCells('#v3u-tasks-card'));
    h.check(
      `a past week’s top tasks (${tasks}): a link with the week’s title`,
      (await E(`document.querySelectorAll('#v3u-tasks-card thead th').length`)) === columns &&
        linksTo(task, 'task', 'T-7001') &&
        task.links[0][1] === 'Count the lanterns',
      JSON.stringify(task),
    );
  }
  const jobs = await E(firstCells('#v3u-jobs-card'));
  h.check(
    'a past week’s top jobs: the job and its task are links',
    linksTo(jobs[0], 'job', 'J-7002') && linksTo(jobs[0], 'task', 'T-7001'),
    JSON.stringify(jobs[0]),
  );
  await shot('past-top', '#v3u-tasks-card');
  stubs['/api/v3/reports/weeks/' + key] = null;
}

async function theLog({ h, E, stubs, sys, reload, shot }) {
  const note = (kind, text) => ({ ts: sys.generated_at, kind, text });
  const lines = [note('death', LOG), note('daily', 'Daily sweep done'), note('daily', MARKUP)];
  const titles = { 'T-40': 'Count the lanterns', 'J-91': 'Sweep the quay' };
  stubs['/api/v3/system'] = { ...sys, mode: 'live', notifications: lines, titles };
  // Opened straight from its address: nothing has read the pipeline.
  await reload('system', `!!document.querySelector('#v3s-log li')`);
  const s = await E(`[...document.querySelectorAll('#v3s-log li')].map((li) => {
    const time = li.querySelector('time').getBoundingClientRect(), text = li.querySelector('.v3s-log-text');
    const first = li.querySelector('.v3o-chip') ?? text;
    return { gap: Math.round(first.getBoundingClientRect().left - time.right), text: text.textContent, title: text.title,
      links: [...text.querySelectorAll('a')].map((a) => a.getAttribute('href')),
      titles: [...text.querySelectorAll('a')].map((a) => a.getAttribute('title')) };
  })`);
  h.check(
    'the log has no empty column: its text starts beside the time',
    s.every((r) => r.gap < 70),
    JSON.stringify(s),
  );
  h.check(
    'every id that stands alone is a link at once, what is no id stays text',
    String(s[0].links) ===
      '#/agents/job/J-91,#/agents/task/T-40,#/agents/task/T-999999,#/agents/job/J-999999,#/agents/job/J-92,#/agents/job/J-93',
    JSON.stringify(s[0]),
  );
  h.check(
    'a link of the log has its title on the first look, as the answer says it; an unknown one its id alone',
    JSON.stringify(s[0].titles.slice(0, 3)) === JSON.stringify(['Sweep the quay', 'Count the lanterns', null]),
    JSON.stringify(s[0]),
  );
  const named = sys.notifications.flatMap((n) => n.text.match(/\b[TJ]-\d+\b/g) ?? []);
  h.check(
    '...and the demo answer names the tasks and jobs of its log',
    named.length > 5 && named.every((id) => sys.titles?.[id]),
    JSON.stringify([named, sys.titles]),
  );
  const inside = await E(`[document.querySelectorAll('#v3s-log img, #v3s-log b').length, window.marked ?? null]`);
  h.check(
    'markup in a line with a link is read as text',
    s[2].text === MARKUP && s[2].links.length === 1 && String(inside) === '0,',
    JSON.stringify([s[2], inside]),
  );
  h.check(
    'a line of the log loses only its lone bracket, the tooltip has the whole line',
    s[0].text === LOG.replace(' )', '').replace('died=0', 'died: 0') && s[0].title === LOG,
    JSON.stringify(s[0]),
  );
  await shot('log', '#v3s-notifications');
  await E(`document.querySelector('#v3s-log a[href$="T-999999"]')?.click()`);
  const gone = `document.querySelector('.dc-error')?.innerText`;
  await h.until(`/was not found/.test(${gone})`, 8000);
  h.check('a link to what is gone opens to say it was not found', /T-999999 was not found/.test(await E(gone)), await E(gone));
}

async function causes({ h, E, stubs, failures, go, shot }) {
  const report = structuredClone(failures);
  const [first] = report.failures.causes;
  const written = ['exit <n>: done )', 'exit <n>: <sys>: killed', 'exit <n>: <sys>:<n>'];
  report.failures.causes = written.map((cause) => ({ ...first, cause, example: '' }));
  stubs['/api/v3/reports/failures'] = report;
  await E(`location.hash = '#/agents'`);
  await go('system', `!!document.querySelector('.v3s-why summary')`);
  await h.until(`document.querySelector('.v3s-why summary').textContent.startsWith('exit')`, 8000);
  const s = await E(`[...document.querySelectorAll('.v3s-why summary')].map((n) => [n.textContent, n.title])`);
  h.check(
    'causes: every word stays, the exit part alone where none follows, the whole in the tooltip',
    String(s.map(([t]) => t)) === 'exit …: done,exit …: …: killed,exit …' && s[0][1] === 'exit …: done )' && !!s[2][1],
    JSON.stringify(s),
  );
  await shot('causes', '#v3s-deaths');
  stubs['/api/v3/reports/failures'] = null;
}

// Where the headings of the three columns that the vault's tables share begin.
const COLUMNS = `[...document.querySelectorAll('#v3s-vault table')].map((t) => {
  const th = [...t.querySelectorAll('thead th')];
  return { heads: th.map((c) => c.textContent), at: th.slice(0, 3).map((c) => Math.round(c.getBoundingClientRect().left)),
    over: t.parentElement.scrollWidth - t.parentElement.clientWidth,
    spills: [...t.querySelectorAll('th, td')].filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.textContent),
    broken: ${BROKEN}(t) };
})`;

async function vault({ h, E, stubs, sys, go, shot }) {
  const ask = (request, tier, role, requester) => ({ request, role, tier, requester, task: 'T-40', since: sys.generated_at });
  const vault = {
    pending: [ask('V-1', 3, 'deploy', 'North'), ask('V-20381', 1, 'harbour-ledger-production-writer', 'meadow-lantern-keeper')],
    passes: [{ pass: 'P-1', role: 'read', requester: 'orchestrator-of-the-quay', expires_in_s: 900 }],
    revoke_failed: [{ pass: 'P-90210', role: 'harbour-ledger-reader', requester: 'South', ttl_ends: sys.generated_at }],
  };
  stubs['/api/v3/system'] = { ...sys, mode: 'live', vault };
  await E(`location.hash = '#/agents'`);
  await go('system', `!!document.querySelector('#v3s-vault table')`);
  for (const w of [1100, 1149, 1440, 2200]) {
    await h.viewport(w, 900);
    await sleep(300);
    const t = await E(COLUMNS);
    h.check(
      `vault at ${w}: its tables have their common columns at the same places, nothing spills, no short word is cut`,
      t.length === 4 &&
        new Set(t.map((x) => String(x.at))).size === 1 &&
        t.every((x) => x.over <= 0 && !x.spills.length && !x.broken.length),
      JSON.stringify(t),
    );
    await shot('vault-' + w, '#v3s-vault');
  }
  await h.viewport(1440, 900);
  stubs['/api/v3/system'] = { ...sys, mode: 'live', vault: { pending: [], passes: [], revoke_failed: [] } };
  await E(`location.hash = '#/agents'`);
  await go('system', `!!document.querySelector('#v3s-vault') && !document.querySelector('#v3s-vault table')`);
  const said = await E(`document.querySelector('#v3s-vault').textContent`);
  h.check('no pass in use is said once', said.match(/pass/gi).length === 1 && /No pass is active\./.test(said), said);
  await shot('vault-empty', '#v3s-vault');
  stubs['/api/v3/system'] = null;
}

// Every table of the System page: how far it reaches past its box, and what
// short is cut in it.
const TABLES = `[...document.querySelectorAll('#section-system table')].map((t) => ({
  name: t.querySelector('caption').textContent,
  over: t.parentElement.scrollWidth - t.parentElement.clientWidth,
  cut: ${BROKEN}(t),
}))`;

async function everyTable({ h, E, stubs, sys, go, shot }) {
  const long = 'harbour/north/quay/lantern/ledger/of/the/boats/that/came/in/entries.md';
  const blocked = (actor, rule, detail) => ({ ts: sys.generated_at, actor, rule, detail });
  const denials = [
    blocked('North', 'protected-path', `write to ${long} was refused, and the same for ${long}`),
    blocked('J-91', 'no-force-push', 'git push --force origin harbour-ledger-of-the-north-quay-and-every-boat-moored-there'),
    blocked('meadow-lantern-keeper', 'vault-only', 'read of a secret outside the vault'),
  ];
  const ask = (request, role, requester) => ({ request, role, tier: 3, requester, task: 'T-40', since: sys.generated_at });
  const vault = {
    pending: [
      ask('V-20381', 'harbour-ledger-production-writer', 'South'),
      ask('V-7', 'deploy-token', 'orchestrator'),
      ask('V-9', 'registry-read', 'North'),
    ],
    passes: [
      { pass: 'P-90210', role: 'harbour-ledger-reader', requester: 'North', expires_in_s: 900 },
      { pass: 'P-8', role: 'staging-deploy', requester: 'orchestrator', expires_in_s: 900 },
    ],
    revoke_failed: [{ pass: 'P-90211', role: 'read', requester: 'J-91', ttl_ends: sys.generated_at }],
  };
  stubs['/api/v3/system'] = { ...sys, mode: 'live', vault, denials };
  await E(`location.hash = '#/agents'`);
  await go('system', `!!document.querySelector('#v3s-denials table') && !!document.querySelector('.v3s-causes')`);
  for (const w of [1100, 1148, 1149, 1223, 1224, 1229, 1230, 1299, 1300, 1399, 1400, 1450, 1512]) {
    await h.viewport(w, 900);
    await sleep(300);
    await E(`document.querySelectorAll('#section-system details').forEach((d) => (d.open = true))`);
    const t = await E(TABLES);
    h.check(
      `System at ${w}: no table reaches past its box, nothing short is cut`,
      t.length >= 6 && t.every((x) => x.over <= 0 && !x.cut.length),
      JSON.stringify(t.filter((x) => x.over > 0 || x.cut.length).concat([{ tables: t.length }])),
    );
    await shot('blocked-' + w, '#v3s-denials');
  }
  await h.viewport(1440, 900);
  stubs['/api/v3/system'] = null;
}

// Where the cards stand side by side: a task id of three digits stays whole, from
// 1224px up a requester of fourteen letters, several of them wide, does too, and
// from 1300px up a role that long as well. The type keeps its size.
async function wideNames({ h, E, stubs, sys, go, shot }) {
  // The same letters, so as wide, and told apart where one is broken.
  const role = 'acknowledgment';
  const requester = 'knowledgmentac';
  const vault = {
    pending: [{ request: 'V-20381', role, tier: 3, requester, task: 'T-301', since: sys.generated_at }],
    passes: [{ pass: 'P-90210', role, requester, expires_in_s: 900 }],
    revoke_failed: [{ pass: 'P-90211', role, requester, ttl_ends: sys.generated_at }],
  };
  stubs['/api/v3/system'] = { ...sys, mode: 'live', vault };
  await E(`location.hash = '#/agents'`);
  await go('system', `!!document.querySelector('#v3s-vault table')`);
  const sizes = new Set();
  for (const w of [1149, 1223, 1224, 1229, 1230, 1299, 1300, 1399, 1400, 1511, 1512, 1728]) {
    await h.viewport(w, 900);
    await sleep(300);
    const t = await E(COLUMNS);
    const set = await E(
      `[...document.querySelectorAll('#v3s-vault table, #v3s-vault td .v3o-mono')].map((n) => (n.matches('table') ? 'table ' : 'id ') + getComputedStyle(n).fontSize)`,
    );
    set.forEach((s) => sizes.add(s));
    // Below 1300px such a role may break. Below 1224px the requester may too:
    // the cells keep their side padding, and with it the six columns have no room
    // for that requester beside the usual roles. Nothing else breaks.
    const [may, whole] =
      w < 1224
        ? [[role, requester], 'a task id of three digits and every other short word (the padding leaves that requester no room)']
        : w < 1300
          ? [[role], 'a task id of three digits, a requester of fourteen wide letters and every other short word']
          : [[], 'a role and a requester of fourteen wide letters'];
    h.check(
      `vault at ${w}: ${whole} whole`,
      t.length === 3 &&
        new Set(t.map((x) => String(x.at))).size === 1 &&
        t.every((x) => x.over <= 0 && !x.spills.length && x.broken.every((word) => may.includes(word))),
      JSON.stringify(t),
    );
    await shot('wide-names-' + w, '#v3s-vault');
  }
  h.check('the vault has one type size at every width, its ids one too', sizes.size === 2, JSON.stringify([...sizes]));
  await h.viewport(1440, 900);
  stubs['/api/v3/system'] = null;
}

// Usage opened before the Agents page was ever shown: the titles come with its own answer.
async function atFirstLook({ h, E, stubs, live, reload }) {
  const some = { input: 9e6, cache_write: 9e6, cache_read: 9e6, output: 9e6, calls: 9 };
  stubs['/api/v3/usage'] = {
    ...live,
    tasks: ['T-7001', 'T-7002'].map((task) => ({ task, ...some })),
    titles: { 'T-7001': 'Count the lanterns' },
    jobs_week: { jobs: [{ job: 'J-7003', task: 'T-7001', coordinator: 'North', ...some }], rest: some },
  };
  await reload('usage', `!!document.querySelector('#v3u-jobs-card tr[data-job] a') && !!document.querySelector('#v3u-tasks-card tbody a')`);
  const told = () =>
    E(
      `[...document.querySelectorAll('#v3u-tasks-card tbody a, #v3u-jobs-card tr[data-job] a')].map((a) => [a.textContent, a.getAttribute('title')])`,
    );
  const want = [
    ['T-7001', 'Count the lanterns'],
    ['T-7002', null],
    ['J-7003', 'Count the lanterns'],
    ['T-7001', 'Count the lanterns'],
  ];
  const got = await told();
  h.check(
    'top tasks and jobs on the first look: the title as the answer says it, an unknown task its id alone',
    JSON.stringify(got) === JSON.stringify(want),
    JSON.stringify(got),
  );
  stubs['/api/v3/usage'] = null;
  h.check('...and the demo answer names its ranked tasks', Object.keys(live.titles || {}).length > 5, JSON.stringify(live.titles));
}

Harness.main(async (h) => {
  const E = (x) => h.evaluate(x);
  const bin = h.build();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const get = async (p) => (await fetch(srv.base + p)).json();
  const live = { ...(await get('api/v3/usage')), mode: 'live' };
  const sys = await get('api/v3/system');
  const failures = await get('api/v3/reports/failures');
  const weeks = await get('api/v3/reports/weeks');
  const key = weeks.weeks[0].week;
  const week = await get('api/v3/reports/weeks/' + key);
  const stubs = {};
  const onMessage = (msg) => {
    if (msg.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = msg.params;
    const stub = stubs[new URL(request.url).pathname];
    if (!stub) return void h.page('Fetch.continueRequest', { requestId }).catch(() => {});
    h.page('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'application/json' },
        { name: 'Cache-Control', value: 'no-store' },
      ],
      body: Buffer.from(JSON.stringify(stub)).toString('base64'),
    }).catch(() => {});
  };
  await h.browser({ ready: false, onMessage });
  await h.page('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
  await h.viewport(1440, 900);
  await h.page('Page.navigate', { url: srv.base + '#/agents' });
  await h.until(`!document.documentElement.hasAttribute('data-veil') && document.querySelectorAll('.ag-box').length > 3`, 25000);
  const theme = h.opts.theme || 'dark';
  const go = async (page, ready) => {
    await E(`location.hash = '#/${page}'`);
    await h.until(`document.querySelector('#section-${page.split('/')[0]} .v3o-page')?.dataset.state === 'ready' && (${ready})`, 20000);
  };
  const shot = async (name, sel) => {
    if (!h.opts.out) return;
    await E(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'start' })`);
    await h.move(5, 5, 1);
    await sleep(250);
    await h.shot(`${name}-${theme}`);
  };
  const reload = async (page, ready) => {
    await h.page('Page.navigate', { url: srv.base + '?t=' + Date.now() + '#/' + page });
    await h.until(`!document.documentElement.hasAttribute('data-veil') && (${ready})`, 20000);
  };
  const t = { h, E, stubs, live, sys, failures, week, key, go, reload, shot };
  await topTables(t);
  await theLog(t);
  await causes(t);
  await vault(t);
  await everyTable(t);
  await wideNames(t);
  await atFirstLook(t);
});
