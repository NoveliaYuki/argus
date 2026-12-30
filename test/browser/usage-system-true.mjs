#!/usr/bin/env node
// What Usage and System say is true and quiet: crafted answers, shaped as the
// live ones are, over the program's INVENTED demo data (the protocol's Fetch
// domain answers them).
//
//   node test/browser/usage-system-true.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It checks: jobs are ranked from what is known of them (the rows, else today's
// tokens of each job), and without either no card says there were none.

import { Harness, sleep } from './lib/harness.mjs';

async function jobsUnreadable(ctx) {
  const { h, stubs, live, open, texts, count, shot } = ctx;
  // Jobs that cannot be told are not a day without jobs: the card says why.
  for (const { name, errors, said } of [
    { name: 'status', errors: { status: 'exited with code 3' }, said: 'did not answer for today’s jobs: exited with code 3' },
    { name: 'cache', errors: { usage: 'the usage cache is busy' }, said: 'could not read today’s usage: the usage cache is busy' },
  ]) {
    stubs['/api/v3/usage'] = { ...live, jobs_today: [], errors };
    await open('usage', `!!document.querySelector('#v3u-tasks-card')`);
    await h.until(`!!document.querySelector('#v3u-jobs-card')`, 3000);
    h.check(
      `top jobs: ${name} unreadable, the card says why and the rest stands`,
      String((await texts('#v3u-jobs-card'))[0]).includes(said) &&
        (await count('#v3u-daily-card')) === 1 &&
        (await count('#v3u-tasks-card tbody tr')) > 0,
      JSON.stringify(await texts('#v3u-jobs-card')),
    );
    await shot('jobs-' + name, '#v3u-jobs-card');
  }
  stubs['/api/v3/usage'] = null;
}

// The week's table of jobs as read off the page: each row's name and its numbers.
const jobTable = `[...document.querySelectorAll('#v3u-jobs-card tbody tr')].map((tr) => ({
  group: tr.dataset.coordinator ?? null, job: tr.dataset.job ?? null, rest: tr.dataset.rest != null, more: tr.dataset.more ?? null,
  name: tr.children[0].textContent, numbers: [...tr.children].slice(1).map((td) => Number(td.textContent.replace(/,/g, ''))),
}))`;

const added = (rows) => rows.reduce((sum, r) => r.numbers.map((n, i) => n + (sum[i] || 0)), []);

// Whether every coordinator's row holds what the rows under it add up to.
function groupsAddUp(rows) {
  const under = [];
  for (const r of rows) {
    if (r.rest) break;
    if (r.group != null) under.push({ row: r, jobs: [] });
    else under.at(-1)?.jobs.push(r);
  }
  return under.length > 0 && under.every((g) => String(added(g.jobs)) === String(g.row.numbers));
}

async function weekJobs(ctx) {
  const { h, E, stubs, usage, live, open, texts, count, shot } = ctx;
  // The week's jobs, under their coordinators.
  stubs['/api/v3/usage'] = null;
  await open('usage', `!!document.querySelector('#v3u-jobs-card tbody tr')`);
  const rows = await E(jobTable);
  const groups = rows.filter((r) => r.group != null);
  h.check(
    'jobs: each coordinator’s row is the sum of its jobs, both the most counted first',
    groupsAddUp(rows) && String(groups.map((g) => g.numbers[5])) === String(groups.map((g) => g.numbers[5]).sort((a, b) => b - a)),
    JSON.stringify(rows),
  );
  const whole = rows.filter((r) => r.group != null || r.rest);
  h.check(
    'jobs: the coordinators and what is not from a job add up to the week’s own number',
    added(whole)[5] === usage.quota.week_used &&
      String((await texts('#v3u-week-used'))[0]).replace(/,/g, '') === String(usage.quota.week_used),
    JSON.stringify([added(whole), usage.quota.week_used]),
  );
  h.check(
    'jobs: the last row says it is not from a job, under no coordinator, and no bar is drawn for it',
    rows.at(-1).rest && rows.at(-1).name === 'Not from a job' && !(await texts('#v3u-jobs-card .v3u-row')).join().includes('Not from'),
    JSON.stringify(rows.at(-1)),
  );
  await shot('jobs-week', '#v3u-jobs-card');

  const k = (n) => ({ input: n, cache_write: n, cache_read: n, output: n, calls: 1 });
  const many = Array.from({ length: 60 }, (_, i) => ({ job: 'J-' + (i + 1), task: '', coordinator: '<img src=x>', ...k(1000 - i) }));
  stubs['/api/v3/usage'] = { ...live, jobs_week: { jobs: many, rest: { input: 0, cache_write: 0, cache_read: 0, output: 0, calls: 0 } } };
  await open('usage', `!!document.querySelector('#v3u-jobs-card tbody tr')`);
  const long = await E(jobTable);
  h.check(
    'jobs: a long list ends in one row for the rest of them and still adds up; a name stays text',
    long.length === 42 &&
      long.at(-1).name === '20 more jobs' &&
      groupsAddUp(long) &&
      long[0].name === '<img src=x> · 60 jobs' &&
      (await count('#v3u-jobs-card img')) === 0,
    JSON.stringify([long.length, long[0], long.at(-1)]),
  );
  stubs['/api/v3/usage'] = { ...live, jobs_week: null, errors: { jobs_week: 'asys did not print its job rows' } };
  await open('usage', `!!document.querySelector('#v3u-jobs-card')`);
  h.check(
    'jobs: a report that cannot be read is said, and is not replaced by today’s jobs',
    String((await texts('#v3u-jobs-card'))[0]).includes('did not answer for this week’s jobs: asys did not print its job rows') &&
      (await count('#v3u-jobs-card tbody tr')) === 0,
    JSON.stringify(await texts('#v3u-jobs-card')),
  );
  stubs['/api/v3/usage'] = null;
}

const DAY_MS = 86400000;
const ago = (days) => new Date(Date.now() - days * DAY_MS).toISOString().replace(/\.\d+Z$/, 'Z');

// An instant's day as the page says it on a Mac in the zone: the year only
// where it is not this one.
function said(at, timeZone) {
  const parts = (t) =>
    Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone, day: 'numeric', month: 'short', year: 'numeric' })
        .formatToParts(new Date(t))
        .map((p) => [p.type, p.value]),
    );
  const d = parts(at);
  return d.day + ' ' + d.month + (d.year === parts(Date.now()).year ? '' : ' ' + d.year);
}

async function failingChecks(ctx) {
  const { h, E, stubs, sys, checked, system, open, count, shot } = ctx;
  const probe = 'memory probe failing since 2026-03-05 (checks 5); `asys memory probe` shows the counts';
  const failingSys = {
    ...sys,
    mode: 'live',
    unavailable: [{ name: 'memory_probe', text: probe }],
    memory_probe: { ok: false, at: ago(0.1), failed: [5] },
  };
  const failed = 'Memory test: failed, ' + said(failingSys.memory_probe.at);
  const feed = () =>
    E(`(() => { const c = document.querySelector('#v3s-feed'); return c && c.getClientRects().length ? c.innerText : ''; })()`);
  const page = () => E(`document.querySelector('#section-system').innerText.replace(/\\s+/g, ' ')`);
  const { line } = memoryLine(ctx);
  await system(failingSys);
  h.check('the daily check’s card says the last memory test failed, with its date', (await line()).endsWith(failed), await line());
  h.check(
    'the memory test is said once on the page, without check numbers',
    (await feed()) === '' && (String(await page()).match(/memory (test|probe)/gi) || []).length === 1 && !/`|checks 5/.test(await page()),
    await page(),
  );
  await shot('failing', '#v3s-checks');
  await system({
    ...failingSys,
    unavailable: [...failingSys.unavailable, { name: 'usage', text: 'the usage cache is busy; `asys usage` shows it' }],
  });
  h.check(
    'what else is unavailable stands in Work feed without backticks or commands, also with the feed fresh',
    /usage\s+the usage cache is busy/.test(await feed()) && !/`|asys usage|memory/i.test(await feed()),
    await feed(),
  );
  await shot('failing-feed', '#v3s-feed');
  stubs['/api/v3/reports/checks'] = { ...checked, state: 'unavailable', checks: null };
  stubs['/api/v3/system'] = failingSys;
  await open('system', `!!document.querySelector('#v3s-checks .v3s-memory')`);
  h.check(
    'without the daily check’s report the card holds the memory test alone',
    (await line()).endsWith(failed) && (await count('#v3s-checks .v3s-days')) === 0 && (await feed()) === '',
    await page(),
  );
  stubs['/api/v3/system'] = { ...failingSys, memory_probe: null };
  await open('system', `!!document.querySelector('#v3s-feed') && !document.querySelector('#v3s-checks')`);
  h.check(
    'with no run on record there is no card, and the Work feed says what cannot be told',
    /memory test\s+memory probe failing since 2026-03-05/.test(await feed()) && !/`|checks 5/.test(await feed()),
    await feed(),
  );
  delete stubs['/api/v3/reports/checks'];
  const passed = { ok: true, at: ago(1), failed: [] };
  await system({ ...sys, mode: 'live', memory_probe: passed });
  h.check(
    'a passed test is said with its date, and the fresh feed has no card',
    (await line()).endsWith('Memory test: passed, ' + said(passed.at)) && (await feed()) === '',
    await line(),
  );
  await shot('passed', '#v3s-checks');
  await system({ ...sys, mode: 'live', memory_probe: null });
  h.check('with no run on record no line is said', (await count('#v3s-checks .v3s-memory')) === 0);
}

// The memory test's line and chip on System, and how often the page says it.
function memoryLine({ E, texts }) {
  const line = async () => String((await texts('#v3s-checks .v3s-memory'))[0]).replace(/\s+/g, ' ');
  const tone = () => E(`document.querySelector('#v3s-checks .v3s-memory .v3o-chip')?.className ?? ''`);
  const mentions = () => E(`(document.querySelector('#section-system').innerText.match(/memory (test|probe)/gi) || []).length`);
  return { line, tone, mentions };
}

// While the reports are read.
async function memoryStates(ctx) {
  const { h, stubs, held, sys, open, count, shot } = ctx;
  const { line, mentions } = memoryLine(ctx);
  const failing = {
    ...sys,
    mode: 'live',
    unavailable: [{ name: 'memory_probe', text: 'memory probe failing since 2026-03-05 (checks 5)' }],
    memory_probe: { ok: false, at: ago(0.1), failed: [5] },
  };

  stubs['/api/v3/system'] = failing;
  stubs['/api/v3/reports/checks'] = HELD;
  await open('system', `!!document.querySelector('#v3s-feed')`);
  await sleep(300);
  h.check(
    'a failing memory test is said, once, while the reports are still being read',
    held.length > 0 && (await mentions()) === 1 && (await line()).endsWith('Memory test: failed, ' + said(failing.memory_probe.at)),
    JSON.stringify([held.length, await mentions(), await line()]),
  );
  await shot('reports-pending', '#v3s-cadences');
  delete stubs['/api/v3/reports/checks'];
  for (const requestId of held.splice(0)) await h.page('Fetch.continueRequest', { requestId }).catch(() => {});
  await h.until(`!!document.querySelector('#v3s-checks .v3s-days')`, 20000);
  h.check('and once after they came', (await mentions()) === 1 && (await count('#v3s-checks .v3s-memory')) === 1, String(await mentions()));
}

// A test that is overdue or old.
async function oldMemoryTests(ctx) {
  const { h, sys, system, shot } = ctx;
  const { line, tone } = memoryLine(ctx);
  for (const { name, ok, days, words, chip } of [
    { name: 'passed-overdue', ok: true, days: 3, words: 'Memory test: not run since ', chip: 'warn' },
    { name: 'failed-overdue', ok: false, days: 3, words: 'Memory test: failed, not run since ', chip: 'bad' },
    { name: 'passed-last-year', ok: true, days: 400, words: 'Memory test: not run since ', chip: 'warn' },
  ]) {
    const at = ago(days);
    await system({ ...sys, mode: 'live', memory_probe: { ok, at, failed: [] } });
    h.check(
      `memory test ${name}: it does not look green, with its date and the year when it is another`,
      (await line()).endsWith(words + said(at)) &&
        String(await tone())
          .split(' ')
          .includes(chip),
      JSON.stringify([await line(), await tone(), words + said(at)]),
    );
    await shot(name, '#v3s-checks');
  }
}

async function theTwoDayLimit(ctx) {
  const { h, E, stubs, held, sys, system } = ctx;
  const { line, tone } = memoryLine(ctx);
  // Two days are the limit, and it passes while the page stands open. No
  // answer comes meanwhile: the page's own tick says it.
  const due = ago(2 - 2 / 1440); // two minutes short
  await system({ ...sys, mode: 'live', memory_probe: { ok: true, at: due, failed: [] } });
  h.check(
    'memory test two minutes short of two days: it is not overdue',
    (await line()).endsWith('Memory test: passed, ' + said(due)) &&
      String(await tone())
        .split(' ')
        .includes('ok'),
    JSON.stringify([await line(), await tone()]),
  );
  stubs['/api/v3/system'] = HELD;
  await E(`(() => { const real = Date.now; window.__realNow = real; Date.now = () => real() + 4 * 60000; })()`);
  await h.until(`document.querySelector('#v3s-checks .v3s-memory').textContent.includes('not run since')`, 5000);
  h.check(
    'memory test: it grows overdue on the open page as the two days pass',
    (await line()).endsWith('Memory test: not run since ' + said(due)) &&
      String(await tone())
        .split(' ')
        .includes('warn'),
    JSON.stringify([await line(), await tone()]),
  );
  await E(`Date.now = window.__realNow`);
  held.splice(0);
}

async function theDayOfTheMemoryTest(ctx) {
  const { h, stubs, sys, system, shot } = ctx;
  const { line } = memoryLine(ctx);
  // Late in the UTC day it is the next day already east of it.
  const at = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS - 30 * 60000).toISOString().replace('.000Z', 'Z');
  const zone = 'Pacific/Auckland';
  await h.page('Emulation.setTimezoneOverride', { timezoneId: zone });
  await system({ ...sys, mode: 'live', memory_probe: { ok: true, at, failed: [] } });
  h.check(
    'the day of the memory test is the day on this Mac',
    (await line()).endsWith('Memory test: passed, ' + said(at, zone)),
    JSON.stringify([await line(), at, said(at, zone)]),
  );
  await shot('local-day', '#v3s-checks');
  await h.page('Emulation.setTimezoneOverride', { timezoneId: '' });
  stubs['/api/v3/system'] = null;
}

// The week's jobs that are still being read, and those kept from before a
// report that failed.
async function lateJobs(ctx) {
  const { h, E, stubs, live, usage, open, texts, count, shot } = ctx;
  stubs['/api/v3/usage'] = { ...live, jobs_week: null, jobs_pending: true };
  await open('usage', `!!document.querySelector('#v3u-tasks-card')`);
  h.check(
    'jobs still being read: the rest stands, no card of today’s jobs comes in between',
    (await count('#v3u-jobs-card')) === 0 &&
      (await count('#v3u-daily-card')) === 1 &&
      (await E(`document.querySelector('#v3u-tasks-card').dataset.cols`)) === '12',
    JSON.stringify(await texts('#v3u-jobs-card')),
  );
  await shot('jobs-pending', '#v3u-tasks-card');

  const asOf = ago(0.01);
  const clock = new Date(asOf).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  stubs['/api/v3/usage'] = {
    ...live,
    jobs_week: { ...usage.jobs_week, as_of: asOf },
    errors: { jobs_week: 'asys did not answer within 15s' },
  };
  await open('usage', `!!document.querySelector('#v3u-jobs-card tbody tr')`);
  const sub = String((await texts('#v3u-jobs-card .v3o-card-sub'))[0]);
  h.check(
    'jobs kept from before a failed report: the list stands and says of when it is',
    sub.includes('as of ') && sub.includes(clock) && (await count('#v3u-jobs-card tbody tr[data-job]')) === usage.jobs_week.jobs.length,
    JSON.stringify([sub, clock]),
  );
  await shot('jobs-kept', '#v3u-jobs-card');
  stubs['/api/v3/usage'] = null;
}

async function memoryFilters(ctx) {
  const { h, E, stubs, srv, get, texts, shot } = ctx;
  // The project's old name in Memory's filters.
  const graph = await get('api/v3/memory/graph');
  const topic = graph.nodes.find((n) => n.namespace.startsWith('topics/')).namespace;
  const agent = graph.nodes.find((n) => n.namespace.startsWith('agents/')).namespace;
  const old = 'topics/agent-monitor';
  const own = 'agents/Argus';
  const renamed = { [topic]: old, [agent]: own };
  const nodes = graph.nodes.map((n) => ({ ...n, namespace: renamed[n.namespace] ?? n.namespace }));
  stubs['/api/v3/memory/graph'] = { ...graph, nodes };
  await h.page('Page.navigate', { url: srv.base + '?t=' + Date.now() + '#/memory' });
  await h.until(`!!document.querySelector('input[data-facet="namespace"][data-value="${own}"]')`, 20000);
  const rows = () =>
    E(
      `[...document.querySelectorAll('input[data-facet="namespace"]')].map((i) => [i.dataset.value, i.closest('label').querySelector('.mem-f-label').textContent, i.closest('label').querySelector('.mem-f-count').textContent, i.checked, i.indeterminate]).filter((r) => r[1] === 'Argus')`,
    );
  const both = nodes.filter((n) => (n.namespace === own || n.namespace === old) && !['superseded', 'expired'].includes(n.status)).length;
  h.check(
    'Memory’s filters have one row for the project, counting both its namespaces',
    JSON.stringify(await rows()) === JSON.stringify([[own, 'Argus', String(both), false, false]]),
    JSON.stringify([await rows(), both]),
  );
  const chips = () => texts('.mem-fchip');
  await E(`document.querySelector('input[data-value="${own}"]').click()`);
  await h.until(`document.querySelectorAll('.mem-fchip').length === 2`, 3000);
  h.check(
    'its choice covers both, and the namespaces stay what they are',
    JSON.stringify((await chips()).map((c) => c.replace(' ×', '')).sort()) === JSON.stringify([own, old]) && (await rows())[0][3],
    JSON.stringify([await chips(), await rows()]),
  );
  await shot('memory-filters', '.mem-facets');
  await E(`[...document.querySelectorAll('.mem-fchip')].find((c) => c.textContent.startsWith('${old}')).click()`);
  await h.until(`document.querySelectorAll('.mem-fchip').length === 1`, 3000);
  h.check('with one of the two left, the row is half ticked', (await rows())[0][4] && !(await rows())[0][3], JSON.stringify(await rows()));
  await E(`document.querySelector('input[data-value="${own}"]').click()`);
  await h.until(`document.querySelectorAll('.mem-fchip').length === 2`, 3000);
  await E(`document.querySelector('input[data-value="${own}"]').click()`);
  h.check(
    'and unticking the row lets both go',
    await h.until(`!document.querySelector('.mem-fchip')`, 3000),
    JSON.stringify(await chips()),
  );
}

// An answer that is not given until the test lets it go.
const HELD = {};

// The program on invented data, and the browser whose requests are answered from `stubs`; a HELD one waits.
async function openTheAnswered(ctx) {
  const { h } = ctx;
  const bin = h.build();
  /** @type {Record<string, object | null>} by the end of an address's path */
  const stubs = {};
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const get = async (p) => (await fetch(srv.base + p)).json();
  const usage = await get('api/v3/usage');
  const held = /** @type {string[]} */ ([]);
  const theme = h.opts.theme || 'dark';

  const onMessage = (msg) => {
    if (msg.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = msg.params;
    const path = new URL(request.url).pathname;
    const stub = stubs[path];
    if (!stub) return void h.page('Fetch.continueRequest', { requestId }).catch(() => {});
    if (stub === HELD) return void held.push(requestId);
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
  await h.page('Network.enable');
  await h.page('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
  await h.viewport(1512, 982);
  Object.assign(ctx, { stubs, srv, get, usage, held, theme });
}

// Opens a page, reads its texts and pictures a part of it.
function addPageTools(ctx) {
  const { h, E, srv, theme } = ctx;
  const open = (page, extra = 'true') =>
    h
      .page('Page.navigate', { url: srv.base + '?t=' + Date.now() + '#/' + page })
      .then(() =>
        h.until(
          `!document.documentElement.hasAttribute('data-veil') && document.querySelector('#section-${page.split('/')[0]} .v3o-page')?.dataset.state === 'ready' && (${extra})`,
          20000,
        ),
      );
  const texts = (sel) => E(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((n) => n.textContent.trim())`);
  const count = (sel) => E(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
  const shot = async (name, sel) => {
    if (!h.opts.out) return;
    await E(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'center' })`);
    await h.move(5, 5, 1);
    await sleep(250);
    await h.shot(`${name}-${theme}`);
  };
  Object.assign(ctx, { open, texts, count, shot });
}

async function topJobsOfToday(ctx) {
  const { h, E, stubs, usage, open, texts, count, shot } = ctx;
  // The live ledger names no job: a job's session is counted with the workers.
  const live = {
    ...usage,
    mode: 'live',
    jobs_week: null, // an agent-sys without the report by job
    rows: usage.rows.filter((r) => !r.bot.startsWith('worker:')).concat({ ...usage.rows[0], bot: 'Workers', kind: 'workers' }),
    jobs_today: [
      { job: 'J-21', input: 4000, cache_write: 200000, cache_read: 900000, output: 30000, calls: 12 },
      { job: 'J-22', input: 1000, cache_write: 90000, cache_read: 100000, output: 9000, calls: 5 },
    ],
  };
  stubs['/api/v3/usage'] = live;
  h.check('Usage opens with rows that name no job', await open('usage', `!!document.querySelector('#v3u-tasks-card')`));
  await h.until(`!!document.querySelector('#v3u-jobs-card tbody tr')`, 3000);
  h.check(
    'top jobs: without job rows, today’s jobs are ranked and the card says today',
    JSON.stringify(await texts('#v3u-jobs-card tbody td:first-child')) === '["J-21","J-22"]' &&
      (await texts('#v3u-jobs-card .v3o-card-sub'))[0] === 'today',
    JSON.stringify(await texts('#v3u-jobs-card')),
  );
  await shot('jobs-today', '#v3u-jobs-card');
  stubs['/api/v3/usage'] = { ...live, jobs_today: [] };
  await open('usage', `!!document.querySelector('#v3u-tasks-card')`);
  h.check(
    'top jobs: with nothing known by job there is no card, none says there were no jobs, the tasks take the width',
    (await count('#v3u-jobs-card')) === 0 &&
      !/No agent-sys jobs/.test((await texts('#section-usage'))[0]) &&
      (await E(`document.querySelector('#v3u-tasks-card').dataset.cols`)) === '12',
  );
  Object.assign(ctx, { live });
}

async function aPastWeekWithoutJobs(ctx) {
  const { h, E, stubs, live, get, open, count } = ctx;
  stubs['/api/v3/usage'] = { ...live, jobs_today: [] };

  // A past week whose report ranks no job.
  const weeks = await get('api/v3/reports/weeks');
  const key = weeks.weeks[0].week;
  const week = await get('api/v3/reports/weeks/' + key);
  week.week.usage.top_jobs = [];
  stubs['/api/v3/reports/weeks/' + key] = week;
  h.check('a past week opens', await open('usage/' + key, `!!document.querySelector('#v3u-tasks-card')`));
  h.check(
    'a past week that ranks no job has no card of jobs, and its tasks take the width',
    (await count('#v3u-jobs-card')) === 0 && (await E(`document.querySelector('#v3u-tasks-card').dataset.cols`)) === '12',
  );
  delete stubs['/api/v3/reports/weeks/' + key];
}

// The daily check: its heading and its strip.
async function theDailyCheck(ctx) {
  const { h, stubs, get, open, texts, shot } = ctx;
  const sys = await get('api/v3/system');
  const checked = await get('api/v3/reports/checks');
  const system = async (answer) => {
    stubs['/api/v3/system'] = answer;
    return open('system', `!!document.querySelector('#v3s-checks .v3s-days') && !!document.querySelector('#v3s-vault')`);
  };

  h.check('System opens', await system({ ...sys, mode: 'live' }));
  h.check(
    'daily check: the heading says its number is of now, and no line stands over the strip of days',
    (await texts('#v3s-checks .v3o-card-sub'))[0] === checked.checks.total + ' found now' &&
      (await texts('#v3s-checks .v3s-days-of')).length === 0 &&
      (await texts('#v3s-checks .v3s-days'))[0].length > 0,
    JSON.stringify([await texts('#v3s-checks .v3o-card-sub'), await texts('#v3s-checks .v3s-days-of')]),
  );
  const said = [await texts('#v3s-vault .v3o-card-sub'), await texts('#v3s-notifications .v3o-card-sub')];
  h.check(
    'the vault and the log have no subtitle: their rows say what they hold',
    JSON.stringify(said) === '[[],[]]',
    JSON.stringify(said),
  );
  await shot('daily-check', '#v3s-checks');
  Object.assign(ctx, { sys, checked, system });
}

// The vault: what is needed comes from each request’s tier.
async function theVault(ctx) {
  const { h, E, sys, system, texts, shot } = ctx;
  const ask = (request, tier, task) => ({ request, role: 'deploy', tier, requester: 'North', task, since: sys.generated_at });
  const vault = (pending) => ({ ...sys, mode: 'live', vault: { ...sys.vault, pending } });
  // Each heading of the card with the requests of the table under it.
  const waiting = () =>
    E(
      `[...document.querySelectorAll('#v3s-vault h3')].filter((n) => /^(Waiting|Tier)/.test(n.textContent)).map((n) => [n.textContent, ...[...(n.nextElementSibling?.querySelectorAll('tr[data-request]') ?? [])].map((r) => r.dataset.request)])`,
    );
  await system(vault([ask('V-1', 2, 'T-5'), ask('V-2', 3, 'T-6'), ask('V-3', 1, 'javascript:alert(1)'), ask('V-4', 0, '')]));
  h.check(
    'vault: tier 3 needs your approval, then top lane; tiers 1 and 2 top lane; a tier not known says nothing',
    JSON.stringify(await waiting()) ===
      '[["Tier 3: your approval, then Orchestrator (1)","V-2"],["Tiers 1 and 2: Orchestrator (2)","V-1","V-3"],["Waiting (1)","V-4"]]',
    JSON.stringify(await waiting()),
  );
  h.check(
    'vault: a task is a link to it, as in the daily check; a text that is no task id is not',
    (await E(`[...document.querySelectorAll('#v3s-vault tr[data-request] a')].map((a) => a.getAttribute('href')).join()`)) ===
      '#/agents/task/T-6,#/agents/task/T-5',
  );
  await shot('vault', '#v3s-vault');
  await system(vault([]));
  const said = (await texts('#v3s-vault'))[0];
  h.check(
    'vault: with no request that is said once, and nothing is said to be needed',
    JSON.stringify(await waiting()) === '[]' && said.includes('No request is waiting.') && said.match(/waiting/gi).length === 1,
    said,
  );
}

// Ages: counted from the time of the answer, whatever the reading's.
async function trueAges(ctx) {
  const { h, E, stubs, sys, system, shot } = ctx;
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
  const base = Date.now();
  const before = (minutes) => iso(base - minutes * 60000);
  // A reading made `reading` minutes ago, in an answer given now.
  const answer = (reading, ended, since, errors = {}) => ({
    ...sys,
    mode: 'live',
    errors,
    generated_at: before(reading),
    now: iso(Date.now()),
    deaths: {
      ...sys.deaths,
      report: 'unavailable',
      items: [{ job: 'J-7', task: 'T-5', agent: 'w', cause: 'exit 1', cause_class: 'env', ended_at: before(ended) }],
    },
    vault: { ...sys.vault, pending: [{ request: 'V-1', role: 'deploy', tier: 2, requester: 'North', task: 'T-5', since: before(since) }] },
  });
  // The minutes the death and the request are shown to be old.
  const ages = () =>
    E(
      `['#v3s-deaths tr[data-job] .v3s-ago', '#v3s-vault tr[data-request] .v3s-live'].map((s) => Math.floor((Date.now() - Number(document.querySelector(s)?.dataset.since)) / 60000))`,
    );
  const said = async (name, want) => {
    const got = await ages();
    h.check('ages: ' + name, JSON.stringify(got) === JSON.stringify(want), JSON.stringify({ got, want }));
  };
  stubs['/api/v3/reports/failures'] = { schema: 1, mode: 'live', state: 'unavailable', error: '', generated_at: iso(base), failures: null };
  await system(answer(60, 5, 10, { status: 'the ledger is locked' }));
  await said('status fails for an hour, the deaths are those of auto status', [5, 10]);
  await shot('ages-status', '#v3s-deaths');
  await system(answer(60, 5, 10, { automation: 'the ledger is locked' }));
  await said('auto status fails for an hour, the requests are those of status', [5, 10]);
  await system(answer(60, 120, 180));
  await said('a known answer after a gap', [120, 180]);
  stubs['/api/v3/system'] = answer(0, 120, 180);
  await sleep(11000);
  await said('a newer reading with the same content changes no age', [120, 180]);
  delete stubs['/api/v3/reports/failures'];
  stubs['/api/v3/system'] = null;
}

async function aQuietSystemPage(ctx) {
  const { h, E, stubs, sys, system, texts, count, shot } = ctx;
  const at = sys.generated_at;
  const note = (kind, text) => ({ ts: at, kind, text });
  await system({
    ...sys,
    mode: 'live',
    denials: null,
    notifications: [
      note('high', 'J-7 died: exit 1:'),
      note('daily', 'Daily sweep'),
      note('death', 'J-8 died'),
      note('death', 'J-9 died (env): time budget exceeded.'),
      note('death', 'J-10 failed (model): set up (env) first.'),
    ],
  });
  h.check('no card of denials where agent-sys has none to give', (await count('#v3s-denials')) === 0);
  h.check(
    'a pill only for a kind that has an icon and a word, and the texts stay in line',
    JSON.stringify(await E(`[...document.querySelectorAll('#v3s-log li')].map((n) => n.querySelector('.v3o-chip')?.textContent ?? '')`)) ===
      '["","","!failed","!failed","!failed"]' &&
      (await E(
        `new Set([...document.querySelectorAll('#v3s-log .v3s-log-text')].map((n) => Math.round(n.getBoundingClientRect().left))).size`,
      )) === 1,
    JSON.stringify(await texts('#v3s-log li')),
  );
  h.check(
    'a line of the log keeps all it says, its colon too',
    (await texts('#v3s-log li:first-child .v3s-log-text'))[0] === 'J-7 died: exit 1:',
    JSON.stringify(await texts('#v3s-log .v3s-log-text')),
  );
  const lines = (await texts('#v3s-log .v3s-log-text')).slice(3);
  h.check(
    'the log names a cause’s class in the words of the table by cause',
    JSON.stringify(lines) === '["J-9 died (environment): time budget exceeded.","J-10 failed (model): set up (env) first."]',
    JSON.stringify(lines),
  );
  await shot('notifications', '#v3s-notifications');
  stubs['/api/v3/system'] = null;
}

async function theLinesOfUsage(ctx) {
  const { h, E, stubs, usage, live, open, shot } = ctx;
  const extra = (bot, kind) => ({ ...usage.rows[0], day: usage.days[13], bot, kind });
  stubs['/api/v3/usage'] = {
    ...live,
    rows: [...live.rows, extra('Sixth', 'bot'), extra('Seventh', 'bot'), extra('Other folders', 'other')],
  };
  await open('usage', `!!document.querySelector('#v3u-finished-card tbody tr')`);
  const tones = await E(
    `(() => { const lum = (c) => { const [r, g, b] = c.match(/[\\d.]+/g).slice(0, 3).map(Number).map((v) => (c.startsWith('color') ? v : v / 255)).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }; const card = document.querySelector('#v3u-daily-card'); const of = (s) => lum(getComputedStyle(card.querySelector('.v3u-sw.' + s)).backgroundColor); const ratio = (x, y) => (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); return { bots: ratio(of('s6'), lum(getComputedStyle(card).backgroundColor)), greys: ratio(of('s5'), of('s6')) }; })()`,
  );
  h.check(
    '“Other bots” stands out of its card (3:1) and is told from “Other folders”',
    tones.bots >= 3 && tones.greys >= 1.9,
    JSON.stringify(tones),
  );
  h.check(
    'the numbers over the bars stand on a ground, above the even-pace line',
    await E(
      `(() => { const n = document.querySelector('#v3u-daily .v3u-total'); const s = getComputedStyle(n); return s.paintOrder.startsWith('stroke') && s.stroke !== 'none' && parseFloat(s.strokeWidth) >= 3 && !!(document.querySelector('#v3u-daily .v3u-pace').compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING); })()`,
    ),
  );
  h.check(
    'finished tasks are links to them',
    await E(
      `[...document.querySelectorAll('#v3u-finished-card tbody tr')].every((r) => r.querySelector('td a')?.getAttribute('href') === '#/agents/task/' + r.dataset.task)`,
    ),
  );
  await shot('usage-days', '#v3u-daily-card');
  stubs['/api/v3/usage'] = null;
}

Harness.main(async (h) => {
  const ctx = { h, E: (x) => h.evaluate(x) };
  await openTheAnswered(ctx);
  addPageTools(ctx);
  await topJobsOfToday(ctx);
  await jobsUnreadable(ctx);
  await weekJobs(ctx);
  await lateJobs(ctx);
  await aPastWeekWithoutJobs(ctx);
  await theDailyCheck(ctx);
  await theVault(ctx);
  await trueAges(ctx);
  await failingChecks(ctx);
  await memoryStates(ctx);
  await oldMemoryTests(ctx);
  await theTwoDayLimit(ctx);
  await theDayOfTheMemoryTest(ctx);
  await aQuietSystemPage(ctx);
  await theLinesOfUsage(ctx);
  await memoryFilters(ctx);
  h.check('no console error', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
});
