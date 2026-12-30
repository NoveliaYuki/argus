#!/usr/bin/env node
// Headless browser checks of the past weeks, the failures by cause and the
// daily check on the v3 Usage and System pages, on the program's INVENTED demo
// data and on crafted answers of /api/v3/reports/ (the protocol's Fetch domain
// answers them).
//
//   node test/browser/v3-usage-system-reports.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// Usage: the week's heading steps back and forward and lists all weeks; the
// chosen week is in the address and Back leaves the page once; a past week has
// the same cards from the saved numbers and nothing about now. System: the
// failures by cause with their jobs, example and repair task, past weeks by the
// same control; the plain names of three cards; the daily check by kind, the
// reviews not judged, 14 days. Every state of the answers; both looks; phone
// sizes with 44 px targets.

import { Harness, sleep } from './lib/harness.mjs';

const exact = (n) => Math.round(n).toLocaleString('en-GB');
const budgeted = (r) => r.input + r.cache_write + r.output;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// The words for a week from its start to its (exclusive) end: the first month where it is another, and the
// year where the week ends in another than today's.
function spanOf({ week_start, week_end }) {
  const a = new Date(week_start),
    b = new Date(Date.parse(week_end) - 1);
  const from = a.getUTCDate() + (a.getUTCMonth() === b.getUTCMonth() ? '' : ' ' + MONTHS[a.getUTCMonth()]);
  const year = b.getUTCFullYear() === new Date().getUTCFullYear() ? '' : ' ' + b.getUTCFullYear();
  return from + ' – ' + b.getUTCDate() + ' ' + MONTHS[b.getUTCMonth()] + year;
}

// The run at hand, its server, and what that answers about the past weeks.
let h, srv, theme, weeks, failures, checks, keys, one;
// A stub is an answer for one route: weeks, week, failures, checks, usage or system.
let stubs = {};
const E = (x) => h.evaluate(x);
const msgHook = (msg) => {
  if (msg.method !== 'Fetch.requestPaused') return;
  const { requestId, request } = msg.params;
  const path = new URL(request.url).pathname;
  const kind = path.startsWith('/api/v3/reports/weeks/')
    ? 'week'
    : path === '/api/v3/reports/weeks'
      ? 'weeks'
      : path === '/api/v3/reports/failures'
        ? 'failures'
        : path === '/api/v3/reports/checks'
          ? 'checks'
          : path === '/api/v3/usage'
            ? 'usage'
            : path === '/api/v3/system'
              ? 'system'
              : '';
  const stub = kind && stubs[kind];
  if (stub) {
    h.page('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'application/json' },
        { name: 'Cache-Control', value: 'no-store' },
      ],
      body: Buffer.from(JSON.stringify(stub)).toString('base64'),
    }).catch(() => {});
  } else {
    h.page('Fetch.continueRequest', { requestId }).catch(() => {});
  }
};
const get = async (p) => (await fetch(srv.base + 'api/v3/' + p)).json();
const ready = (section) =>
  `!document.documentElement.hasAttribute('data-veil') && document.body.dataset.section === '${section}' && document.querySelector('#section-${section} .v3o-page')?.dataset.state === 'ready'`;
const shown = (section, key) =>
  `${ready(section)} && (() => { const p = document.querySelector('#section-${section} .v3o-page'); return p.dataset.week === '${key}' && !p.dataset.busy; })()`;
const open = async (hash, extra = 'true') => {
  const section = hash.split('/')[0];
  await h.page('Page.navigate', { url: srv.base + '?t=' + Date.now() + '#/' + hash });
  return h.until(ready(section) + ' && ' + extra, 20000);
};
const texts = (sel) => E(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((n) => n.textContent.replace(/\\s+/g, ' ').trim())`);
const text = async (sel) => (await texts(sel))[0] || '';
const parts = (sel) => E(`[...document.querySelector(${JSON.stringify(sel)}).children].map((n) => n.textContent.trim()).join(' | ')`);
const count = (sel) => E(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const click = (sel) => E(`document.querySelector(${JSON.stringify(sel)}).click()`);
const noHScroll = () =>
  E(
    `(() => { const b = document.querySelector('.section.is-current .section-body'); return document.documentElement.scrollWidth <= window.innerWidth + 1 && b.scrollWidth <= b.clientWidth + 1; })()`,
  );
// Captures of the whole page at the three widths.
const captures = async (name) => {
  if (!h.opts.out) return;
  for (const [w, hh] of [
    [1440, 900],
    [1100, 720],
    [412, 839],
  ]) {
    await h.viewport(w, hh);
    await sleep(350);
    const tall = await E(`Math.min(6000, document.querySelector('.section.is-current .v3o-page').scrollHeight + 70)`);
    await h.viewport(w, Math.max(hh, tall));
    await E(`document.querySelector('.section.is-current .section-body').scrollTop = 0`);
    await sleep(450);
    await h.shot(`${name}-${theme}-${w}`);
  }
  await h.viewport(1440, 900);
  await sleep(300);
};
const UI = `#section-usage`;
const SY = `#section-system`;

const head = (state, error = '') => ({ schema: 1, mode: 'live', state, error, generated_at: weeks.generated_at });

async function runningWeek() {
  h.check('the demo has saved weeks', weeks.state === 'ok' && keys.length === 5);
  h.check(
    'Usage opens on the running week, with the week control as the heading',
    (await open('usage', `!!document.querySelector('#v3u-week h2 .v3w')`)) && (await E(`location.hash`)) === '#/usage',
  );
  h.check(
    '...its dates, a step back and no step forward',
    (await text(`${UI} .v3w-label`)) === spanOf((await get('usage')).quota) &&
      (await E(
        `!document.querySelector('${UI} [data-week-act="older"]').disabled && document.querySelector('${UI} [data-week-act="newer"]').disabled`,
      )),
    await text(`${UI} .v3w-label`),
  );
  h.check(
    '...live: the pace line and what is left are there',
    (await count(`${UI} .v3u-pace`)) === 1 && /left|over/.test(await text('#v3u-week .v3u-left')),
  );
  await captures('usage-running');
}

// The words of this week's band (none where it is too narrow for them) beside the band and every other
// word of the chart, and the days the band covers, of how many, with the last one of them.
const WEEK_WORDS = `(() => {
  const svg = document.querySelector('#v3u-daily svg'), said = svg.querySelector('.v3u-axis-label');
  const band = svg.querySelector('.v3u-weekband').getBoundingClientRect(), o = svg.getBoundingClientRect();
  const t = said ? said.getBoundingClientRect() : new DOMRect();
  const over = [...svg.querySelectorAll('text')].filter((n) => n !== said).filter((n) => {
    const r = n.getBoundingClientRect();
    return r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top;
  }).map((n) => n.textContent);
  const days = [...svg.querySelectorAll('.v3u-hit')];
  const covered = days.filter((n) => {
    const r = n.getBoundingClientRect(), mid = (r.left + r.right) / 2;
    return mid > band.left && mid < band.right;
  }).length;
  return { days: days.length, covered, last: days.at(-1)?.dataset.day,
    left: said && Math.round(t.left - o.left), right: said && Math.round(t.right - o.left), from: Math.round(band.left - o.left),
    to: Math.round(band.right - o.left), inside: said ? t.right <= band.right + 0.5 && t.left >= band.left - 0.5 : band.width < 70, over };
})()`;

async function weekWords() {
  const api = await get('usage');
  // Invented days: the answer's numbers, on the 14 days that end on a Monday, a Wednesday and a Sunday.
  for (const [day, last, ofWeek] of /** @type {[string, string, number][]} */ ([
    ['Monday', '2026-03-09', 1],
    ['Wednesday', '2026-03-11', 3],
    ['Sunday', '2026-03-15', 7],
  ])) {
    const at = (/** @type {number} */ n) => new Date(Date.parse(last) + n * 86400000).toISOString();
    const days = Array.from({ length: 14 }, (_, i) => at(i - 13).slice(0, 10));
    stubs.usage = {
      ...api,
      mode: 'live',
      generated_at: last + 'T12:00:00Z',
      days,
      rows: api.rows.map((r) => ({ ...r, day: days[api.days.indexOf(r.day)] })),
      quota: { ...api.quota, week_start: '2026-03-09T00:00:00Z', week_end: '2026-03-16T00:00:00Z' },
    };
    await open('usage', `!!document.querySelector('#v3u-daily .v3u-weekband')`);
    for (const [w, hh] of [
      [1100, 720],
      [1440, 900],
      [2200, 1200],
    ]) {
      await h.viewport(w, hh);
      await sleep(400);
      const r = await E(WEEK_WORDS);
      h.check(
        `${day} at ${w}: "This week" stays inside its band (${ofWeek} of 14 days), or is left out of one too narrow`,
        r.days === 14 && r.covered === ofWeek && r.last === last && r.inside && !r.over.length,
        JSON.stringify(r),
      );
      if (h.opts.out) await h.shot(`week-words-${day}-${theme}-${w}`);
    }
    await h.viewport(1440, 900);
  }
  stubs = {};
}

async function aStepBack() {
  await open('system', 'true');
  await E(`location.hash = '#/usage'`);
  await h.until(ready('usage') + ` && !!document.querySelector('${UI} .v3w')`);
  await E(`document.querySelector('${UI} [data-week-act="older"]').focus()`);
  await h.key('Enter');
  h.check(
    'a step back shows the last saved week, named in the address',
    await h.until(shown('usage', keys[0]) + ` && location.hash === '#/usage/${keys[0]}'`),
    await E('location.hash'),
  );
  h.check('...the focus stays on the step', (await E(`document.activeElement.dataset.weekAct`)) === 'older');
  const w0 = one[0].week.usage;
  h.check(
    '...used and percent of the saved week',
    (await text('#v3u-week-used')) === exact(w0.week_used) &&
      (await text('#v3u-week .v3o-chip')).includes(w0.percent.toFixed(1) + ' % of the budget'),
    await text('#v3u-week .v3u-bignums'),
  );
  h.check(
    '...when 100 % was reached and which alerts were sent',
    /^100 % reached (?:\w{3} |\d+ \w{3} (?:\d{4} )?)?\d\d:\d\d$/.test(await text('#v3u-reached')) &&
      JSON.stringify(await E(`[...document.querySelectorAll('#v3u-gauge .v3u-pin.sent')].map((p) => parseInt(p.dataset.chartTip, 10))`)) ===
        JSON.stringify(w0.alerts_sent) &&
      (await count('#v3u-alerts')) === 0 &&
      (await count('#v3u-week table')) === 0,
    await text('#v3u-reached'),
  );
  h.check(
    '...and nothing of a past week is still to come',
    await E(`[...document.querySelectorAll('#v3u-gauge [data-chart-tip]')].every((n) => !/yet|to go|This week/.test(n.dataset.chartTip))`),
  );
}

async function pastWeekCards() {
  const w0 = one[0].week.usage;
  h.check(
    '...nothing about now: no pace, nothing "left", no "This week" band',
    (await count(`${UI} .v3u-pace`)) === 0 &&
      (await count(`${UI} .v3u-weekband`)) === 0 &&
      !/ left/.test(await text('#v3u-week .v3u-bignums')),
  );
  h.check(
    '...and it is "that week", not "this week"',
    /tokens in that week/.test(await text('#v3u-week .v3u-bignums')) &&
      !/this week/i.test(await E(`document.querySelector('${UI} .v3o-grid').textContent`)),
    await text('#v3u-week .v3u-bignums'),
  );
  h.check(
    '...seven days of bars, and the table has their total',
    (await count('#v3u-daily .v3u-hit')) === 7 &&
      (await text('#v3u-daily-card tfoot td:last-child')) === exact(w0.rows.reduce((n, r) => n + budgeted(r), 0)),
  );
  h.check('...with no subtitle over its bars', (await count('#v3u-daily-card .v3o-card-sub')) === 0);
  h.check(
    '...the top bots, tasks and jobs',
    (await count('#v3u-bots .v3u-row')) === w0.top_bots.length + 1 &&
      (await count('#v3u-tasks-card tbody tr')) === Math.min(8, w0.tasks.length) &&
      (await count('#v3u-jobs-card tbody tr')) === w0.top_jobs.length,
  );
  h.check(
    '..."Other folders" is grey and North has the colour it has now',
    await E(
      `document.querySelector('#v3u-daily .v3u-seg[data-series="Other folders"]').classList.contains('s5') && document.querySelector('#v3u-daily .v3u-seg[data-series="North"]').classList.contains('s0')`,
    ),
  );
  h.check('the past week: no horizontal scrolling', await noHScroll());
  await captures('usage-past');
}

async function noBudgetAndBack() {
  await click(`${UI} [data-week-act="older"]`);
  await h.until(shown('usage', keys[1]));
  await click(`${UI} [data-week-act="older"]`);
  h.check(
    'a week without a budget says so, with no gauge and no percent',
    (await h.until(shown('usage', keys[2]))) &&
      /No budget set/.test(await text('#v3u-week .v3o-chip')) &&
      (await count('#v3u-gauge')) === 0 &&
      !/%/.test(await text('#v3u-week .v3u-bignums')),
    await text('#v3u-week .v3u-bignums'),
  );
  await E(`history.back()`);
  h.check('Back leaves the page at once, not week by week', await h.until(ready('system')), await E('location.hash'));
}

async function theOldestWeek() {
  await open(`usage/${keys[4]}`, `document.querySelector('${UI} .v3o-page').dataset.week === '${keys[4]}'`);
  h.check(
    'a week in the address is shown, one only partly on disk is marked "partial"',
    (await texts('#v3u-week .v3o-chip')).some((t) => t.endsWith('partial')) && /Budget not known/.test(await text('#v3u-week .v3o-chip')),
    JSON.stringify(await texts('#v3u-week .v3o-chip')),
  );
  h.check(
    '...at the oldest week there is no step further back',
    await E(`document.querySelector('${UI} [data-week-act="older"]').disabled`),
  );
  await captures('usage-oldest');
}

async function partialWeek() {
  const part = one[4].week.usage;
  const firstDay = part.rows.map((r) => r.day).sort()[0];
  const lines = await E(
    `[...document.querySelectorAll('#v3u-daily-card tbody tr')].map((r) => [r.dataset.day, [...r.children].slice(1).map((c) => c.textContent)])`,
  );
  const before_ = lines.filter((l) => l[0] < firstDay),
    after_ = lines.filter((l) => l[0] >= firstDay);
  h.check(
    'partial week: a day before the first record is a dash, not 0; a day from it on is a number',
    part.complete === false &&
      before_.length === 4 &&
      after_.length === 3 &&
      before_.every((l) => l[1].every((c) => c === '–')) &&
      after_.every((l) => l[1].every((c) => /^[\d,]+$/.test(c))),
    JSON.stringify(lines),
  );
  h.check(
    '...no bar on such a day, and its hover says it is not known',
    await E(
      `[...document.querySelectorAll('#v3u-daily .v3u-seg')].every((s) => s.dataset.day >= '${firstDay}') && [...document.querySelectorAll('#v3u-daily .v3u-hit')].every((r) => (r.dataset.day < '${firstDay}') === r.dataset.chartTip.endsWith('\\nNot known'))`,
    ),
  );
  h.check(
    "...the week's total is that of the records",
    (await text('#v3u-daily-card tfoot td:last-child')) === exact(part.rows.reduce((n, r) => n + budgeted(r), 0)),
  );
}

async function listOfWeeks() {
  await click(`${UI} [data-week-act="list"]`);
  const rows = await texts('.v3w-opt');
  h.check(
    'the dates open the list of all weeks, newest first, with tokens and percent',
    rows.length === 6 &&
      /M/.test(rows[1]) &&
      /114\.7|11\d %|\d+ %/.test(rows[1]) &&
      rows[5].includes('partial') &&
      !rows[1].includes('partial'),
    JSON.stringify(rows),
  );
  h.check(
    '...the shown week is the chosen one of the list',
    await E(
      `document.activeElement.classList.contains('v3w-opt') && document.activeElement.getAttribute('aria-selected') === 'true' && document.activeElement.dataset.week === '${keys[4]}'`,
    ),
  );
  await h.shot(`usage-list-${theme}`);
  await h.key('Escape');
  h.check(
    'Escape closes the list and keeps the page and the week',
    (await count('.v3w-pop')) === 0 &&
      (await E(`location.hash`)) === `#/usage/${keys[4]}` &&
      (await E(`document.activeElement.dataset.weekAct`)) === 'list',
  );
  await click(`${UI} [data-week-act="list"]`);
  await click(`.v3w-opt[data-week=""]`);
  h.check(
    'the first entry leads back to the running week, live',
    await h.until(shown('usage', '') + ` && location.hash === '#/usage' && !!document.querySelector('${UI} .v3u-pace')`),
  );
}

async function overAHeldEntry() {
  await open('usage', `!!document.querySelector('${UI} .v3w')`);
  await E(`history.replaceState({ from: '', under: true }, ''); history.pushState({ from: '', layer: true }, '')`);
  await click(`${UI} [data-week-act="older"]`);
  await E(`history.back()`);
  await sleep(600);
  h.check(
    'a week chosen over such an entry stays after the step off it, and is in the address',
    await h.until(shown('usage', keys[0]) + ` && location.hash === '#/usage/${keys[0]}'`, 5000),
    await E('location.hash'),
  );
}

async function whileAWeekIsRead() {
  await open('usage', `!!document.querySelector('${UI} .v3w')`);
  const before = await E(`[...document.querySelectorAll('${UI} .v3o-card')].map((c) => Math.round(c.getBoundingClientRect().height))`);
  await E(
    `window.__fetch = window.fetch; window.fetch = (u, o) => String(u).includes('reports/weeks/') ? new Promise((r) => setTimeout(r, 1500)).then(() => window.__fetch(u, o)) : window.__fetch(u, o)`,
  );
  await click(`${UI} [data-week-act="older"]`);
  await sleep(150);
  const during = await E(
    `({ h: [...document.querySelectorAll('${UI} .v3o-card')].map((c) => Math.round(c.getBoundingClientRect().height)), hidden: getComputedStyle(document.querySelector('#v3u-week-used')).visibility, label: document.querySelector('${UI} .v3w-label').textContent })`,
  );
  h.check(
    "while a week is read: the cards keep their heights and show no other week's numbers",
    JSON.stringify(during.h) === JSON.stringify(before) && during.hidden === 'hidden',
    JSON.stringify([before, during]),
  );
  h.check('...then the week is drawn', await h.until(shown('usage', keys[0]), 8000));
  await E(`window.fetch = window.__fetch`);
}

// A slow report holds back no later reading.
async function slowReports() {
  for (const [section, mark, at, want] of /** @type {[string, string, string, (n: number) => string][]} */ ([
    ['usage', 'd.quota.week_used = 1000000 + window.__n', '#v3u-week-used', (n) => exact(1000000 + n)],
    ['system', `d.cadences[0].summary = 'reading ' + window.__n`, `${SY} .v3s-cad-sum`, (n) => 'reading ' + n],
  ])) {
    await open(section, `!!document.querySelector('#section-${section} .v3w')`);
    await E(`window.__fetch = window.fetch; window.__held = []; window.__n = 0; window.fetch = (u, o) => {
      const s = String(u);
      if (s.includes('/api/v3/reports/')) return new Promise((r) => window.__held.push(r)).then(() => window.__fetch(u, o));
      if (s.includes('/api/v3/${section}')) return window.__fetch(u, o).then(async (res) => { const d = await res.json(); ${mark}; return new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json' } }); });
      return window.__fetch(u, o);
    }`);
    for (const n of [1, 2]) {
      // Leaving the page and coming back reads it again.
      await E(`location.hash = '#/${section === 'usage' ? 'system' : 'usage'}'`);
      await h.until(`document.body.dataset.section !== '${section}'`);
      await E(`window.__n = ${n}; location.hash = '#/${section}'`);
      h.check(
        `${section}: later reading ${n} with the reports held back: the live numbers are drawn`,
        await h.until(`document.querySelector(${JSON.stringify(at)})?.textContent === ${JSON.stringify(want(n))}`, 4000),
        await text(at),
      );
    }
    h.check(
      `${section}: ...the week control stays while the reports are out`,
      (await E(`window.__held.length`)) > 0 && (await count(`#section-${section} .v3w`)) === 1,
    );
    await E(`window.__held.forEach((r) => r()); window.fetch = window.__fetch`);
  }
}

// What comes while the reports are read is not lost.
async function nothingIsLost() {
  const signal = (section) => E(`window.__streams.at(-1).dispatchEvent(new MessageEvent('${section}', { data: '{}' }))`);
  for (const [section, scope, kind, held, line] of [
    ['usage', UI, 'weeks', 1, 'Past weeks: access refused'],
    ['system', SY, 'checks', 3, 'Daily check: access refused'],
  ]) {
    for (const [how, tell] of /** @type {[string, () => Promise<unknown>][]} */ ([
      ['a change signal', () => signal(section)],
      ['a Refresh', () => click('#tb-refresh')],
    ])) {
      stubs = {};
      await open(section, `!!document.querySelector('${scope} .v3w') && window.__streams.length > 0`);
      await sleep(600);
      await E(`window.__fetch = window.fetch; window.__held = []; window.__hold = true; window.__live = 0; window.fetch = (u, o) => {
        const s = String(u);
        if (s.includes('/api/v3/${section}')) return window.__fetch(u, o).then((res) => { window.__live++; return res; });
        if (window.__hold && s.includes('/api/v3/reports/')) return window.__fetch(u, o).then((res) => new Promise((r) => window.__held.push(() => r(res))));
        return window.__fetch(u, o);
      }`);
      await signal(section);
      const out = await h.until(`window.__held.length === ${held} && window.__live >= 1`, 5000);
      stubs = { [kind]: { schema: 1, mode: 'live', state: 'refused', error: 'x', generated_at: weeks.generated_at, [kind]: null } };
      const live = await E(`window.__live`);
      await tell();
      const read = await h.until(`window.__live > ${live}`, 5000);
      await sleep(300);
      const before_ = await count(`${scope} .v3o-state`);
      const polls = await E(`window.__live`);
      await E(`window.__hold = false; window.__held.forEach((r) => r())`);
      h.check(
        `${section}: ${how} while the reports are read: they are read once more, with no other poll`,
        out &&
          read &&
          before_ === 0 &&
          (await h.until(`document.querySelector('${scope} .v3o-state')?.textContent === '${line}'`, 3000)) &&
          (await E(`window.__live`)) === polls,
        JSON.stringify({ out, read, before_, shown: await texts(`${scope} .v3o-state`), polls: [polls, await E(`window.__live`)] }),
      );
      await E(`window.fetch = window.__fetch`);
    }
  }
  stubs = {};
}

async function statusCallFails() {
  for (const [section, scope] of [
    ['usage', UI],
    ['system', SY],
  ]) {
    await open(section, `!!document.querySelector('${scope} .v3w')`);
    await E(`window.__fetch = window.fetch; window.fetch = (u, o) => {
      const s = String(u);
      if (s.includes('/api/v3/${section}')) return Promise.reject(new TypeError('no answer'));
      if (s.includes('reports/weeks/')) return new Promise((r) => setTimeout(r, 400)).then(() => window.__fetch(u, o));
      return window.__fetch(u, o);
    }`);
    await click(`${scope} [data-week-act="older"]`);
    h.check(
      `${section}: the status call fails while a week is picked: the week is drawn when it has come`,
      (await h.until(shown(section, keys[0]), 6000)) &&
        (await E(`getComputedStyle(document.querySelector('${scope} .v3o-card:has(.v3w) > :not(.v3o-card-head)')).visibility`)) ===
          'visible',
    );
    h.check(
      `${section}: ...and the failed call is told in the bar`,
      await h.until(`document.getElementById('live-text').textContent === 'Not updated'`, 3000),
      await text('#live-text'),
    );
    await E(`window.fetch = window.__fetch`);
  }
}

async function ownAlertLevels() {
  const w0 = one[0].week.usage;
  stubs = { week: { ...one[0], week: { ...one[0].week, usage: { ...w0, alert_marks: [60, 110], alerts_sent: [80] } } } };
  await open(`usage/${keys[0]}`, shown('usage', keys[0]));
  const pins = await E(
    `[...document.querySelectorAll('#v3u-gauge .v3u-pin')].map((p) => [parseInt(p.dataset.chartTip, 10), p.classList.contains('sent')])`,
  );
  h.check(
    "a past week's pins are its own levels and the one sent",
    JSON.stringify(pins) === '[[60,false],[80,true],[110,false]]',
    JSON.stringify(pins),
  );
  stubs = {};
}

async function noListOfWeeks() {
  stubs = { weeks: { ...head('unavailable'), weeks: null } };
  await open('usage');
  h.check(
    "unavailable: no week control and no line, today's heading",
    (await count(`${UI} .v3w`)) === 0 &&
      (await count(`${UI} .v3o-state`)) === 0 &&
      (await text('#v3u-week .v3o-card-title')) === 'This week against the budget',
  );
  await open(`usage/${keys[0]}`);
  h.check(
    '...a week in the address falls back to the running week',
    (await E(`location.hash`)) === '#/usage' && (await count(`${UI} .v3u-pace`)) === 1,
  );
}

async function brokenWeekAnswers() {
  for (const [state, word] of [
    ['refused', 'access refused'],
    ['unreadable', 'unreadable answer'],
    ['unknown', 'not known'],
  ]) {
    stubs = { weeks: { ...head(state, 'x'), weeks: null } };
    await open('usage', `!!document.querySelector('${UI} .v3o-state')`);
    h.check(
      `list ${state}: one quiet line in the week's card, the rest of the page works`,
      (await text(`${UI} .v3o-state`)) === 'Past weeks: ' + word &&
        (await count(`${UI} .v3o-state`)) === 1 &&
        (await count('#v3u-daily svg')) === 1 &&
        (await count(`${UI} .v3w`)) === 0,
      await text(`${UI} .v3o-state`),
    );
    stubs = { week: { ...head(state, 'x'), week: null } };
    await open(`usage/${keys[0]}`, `!!document.querySelector('${UI} .v3o-state')`);
    h.check(
      `week ${state}: one quiet line, the control still leads away`,
      (await text(`${UI} .v3o-state`)) === 'That week: ' + word &&
        (await count(`${UI} .v3w`)) === 1 &&
        (await count(`${UI} .v3o-card`)) === 1,
    );
  }
}

async function weeksWithGaps() {
  const w0 = one[0].week.usage;
  stubs = { week: { ...head('unknown', 'No record of this week.'), week: null } };
  await open('usage/2020-01-06', `!!document.querySelector('${UI} .v3o-state')`);
  h.check(
    'a week without a record says so; a step forward goes to the oldest saved one',
    (await text(`${UI} .v3o-state`)) === 'That week: no record' &&
      (await E(
        `document.querySelector('${UI} [data-week-act="older"]').disabled && !document.querySelector('${UI} [data-week-act="newer"]').disabled`,
      )),
  );
  await captures('usage-norecord');
  const bare = {
    ...one[0].week,
    usage: { ...w0, week_used: null, percent: null, rows: null, tasks: null, top_tasks: null, top_jobs: null, top_bots: null },
  };
  stubs = { week: { ...one[0], week: bare } };
  await open(`usage/${keys[0]}`, shown('usage', keys[0]));
  h.check(
    'a week with parts not known says so and shows no 0',
    (await text('#v3u-week-used')) === '–' && (await count(`${UI} .v3o-state`)) >= 4 && (await count(`${UI} svg.v3u-svg`)) === 0,
    JSON.stringify(await texts(`${UI} .v3o-card`)),
  );
  await captures('usage-unknownparts');
  stubs = {};
}

async function failuresByCause() {
  const f = failures.failures;
  h.check(
    'System opens with the failures and the check',
    await open(
      'system',
      `!!document.querySelector('#v3s-checks') && !!document.querySelector('${SY} .v3s-causes') && !!document.querySelector('${SY} .v3w')`,
    ),
  );
  h.check(
    "failures: the report's total and counts",
    (await text('#v3s-deaths .v3o-card-sub')) === `last 7 days · ${f.total} in all` &&
      (await count('#v3s-deaths-chart .v3u-row')) === Object.keys(f.by_class).length,
  );
  h.check(
    '...a row per cause with class, cause, times, first and last',
    (await count('.v3s-cause-row')) === f.causes.length &&
      (await texts('.v3s-cause-row:first-child td:nth-child(3)'))[0] === String(f.causes[0].count) &&
      /^(?:\w{3} |\d+ \w{3} (?:\d{4} )?)?\d\d:\d\d$/.test(await text('.v3s-cause-row:first-child td:nth-child(4)')),
  );
  const withRepair = f.causes.find((c) => c.repair_task);
  h.check('...the repair task is a link', (await texts('.v3s-causes a[href^="#/agents/task/"]')).includes(withRepair.repair_task));
  await click('.v3s-cause-row:first-child td:nth-child(3)');
  await sleep(150);
  h.check(
    'a click on a cause opens its jobs and example',
    (await E(`document.querySelector('.v3s-cause-row details').open`)) &&
      (await count('.v3s-cause-row:first-child .v3s-jobs a')) === f.causes[0].jobs.length &&
      (await text('.v3s-cause-row:first-child .v3s-example')) === f.causes[0].example,
  );
  await click(`${SY} [data-week-act="list"]`);
  h.check(
    'the same control on System: the last 7 days, then the weeks',
    (await texts('.v3w-opt')).length === 6 && (await texts('.v3w-opt'))[0].startsWith('Last 7 days'),
  );
  await h.key('Escape');
  await h.page('Page.bringToFront');
  await captures('system');
  h.check('System: no horizontal scrolling', await noHScroll());
}

async function eachFailure() {
  const f = failures.failures;
  await open('system', `!!document.querySelector('#v3s-checks') && !!document.querySelector('${SY} .v3s-each')`);
  h.check(
    'each failure is closed at first, behind one line with their number',
    !(await E(`document.querySelector('.v3s-each').open`)) && (await text('.v3s-each summary')) === f.total + ' failures',
    await text('.v3s-each summary'),
  );
  h.check(
    '...the head, the bars and the causes add up',
    (await E(`[...document.querySelectorAll('#v3s-deaths-chart .v3u-rowvalue')].reduce((n, x) => n + Number(x.textContent), 0)`)) ===
      f.total &&
      (await E(`[...document.querySelectorAll('.v3s-cause-row td:nth-child(3)')].reduce((n, x) => n + Number(x.textContent), 0)`)) ===
        f.total,
  );
  await click('.v3s-each summary');
  await sleep(150);
  await click(`${SY} [data-week-act="older"]`);
  await h.until(shown('system', keys[0]));
  await click(`${SY} [data-week-act="newer"]`);
  await h.until(shown('system', ''));
  h.check(
    '...opened, it stays open while the page is',
    (await E(`document.querySelector('.v3s-each').open`)) && (await count('.v3s-deaths-table tbody tr')) === f.total,
  );
}

// The plain names of three cards, the words of an empty one, and what a bar of the failures says.
async function plainWords() {
  stubs = { system: { ...(await get('system')), denials: [] } };
  await open('system', `!!document.querySelector('#v3s-denials') && !!document.querySelector('#v3s-deaths-chart .v3u-row')`);
  const names = [];
  for (const id of ['cadences', 'deaths', 'denials']) names.push(await text(`#v3s-${id} .v3o-card-title`));
  h.check(
    'System heads its cards "Regular runs", "Failed workers" and "Blocked actions"',
    names.join() === 'Regular runs,Failed workers,Blocked actions',
    JSON.stringify(names),
  );
  h.check(
    '...with nothing blocked the card says "Nothing blocked recently"',
    (await text('#v3s-denials .v3o-empty-title')) === 'Nothing blocked recently',
    await text('#v3s-denials'),
  );
  const tips = await E(`[...document.querySelectorAll('#v3s-deaths-chart .v3u-row')].map((r) => r.dataset.chartTip)`);
  h.check(
    '...and a bar of the failures says in its tip how many failed',
    tips.length > 0 && tips.every((t) => /\n\d+ failed in \d+ days\n/.test(t)),
    JSON.stringify(tips),
  );
  stubs = {};
}

async function theColumns() {
  for (const [w, hh] of [
    [1440, 900],
    [1149, 720],
  ]) {
    await h.viewport(w, hh);
    await open('system', `!!document.querySelector('#v3s-checks') && !!document.querySelector('${SY} .v3s-each')`);
    await sleep(600);
    const under = await E(
      `(() => { const log = document.querySelector('${SY} #v3s-notifications').getBoundingClientRect(), grid = document.querySelector('${SY} .v3o-grid').getBoundingClientRect(); return { log: Math.round(log.top), wide: Math.round(grid.width - log.width), ends: [...document.querySelectorAll('${SY} .v3o-col')].map((c) => Math.round([...c.children].filter((x) => x.getClientRects().length).pop().getBoundingClientRect().bottom)) }; })()`,
    );
    h.check(
      `System at ${w}: two columns, and the log across the page under both`,
      under.ends.length === 2 && under.wide <= 1 && under.ends.every((end) => end <= under.log),
      JSON.stringify(under),
    );
  }
  for (const [w, hh] of [
    [1148, 720],
    [412, 839],
  ]) {
    await h.viewport(w, hh);
    await sleep(400);
    const order = await E(
      `[...document.querySelectorAll('${SY} .v3o-card')].filter((c) => c.getClientRects().length).map((c) => [c.getBoundingClientRect().top, c.id.slice(4)]).sort((a, b) => a[0] - b[0]).map((c) => c[1]).join(' ')`,
    );
    h.check(
      `System at ${w}: one column, the log after the failures`,
      order === 'cadences vault checks deaths notifications denials',
      order,
    );
  }
  await h.viewport(1440, 900);
}

async function dailyCheck() {
  // The demo's check finds no task file it cannot read: one is added to its answer.
  const unread = {
    kind: 'task_file_unreadable',
    task: 'T-33',
    title: null,
    coordinator: null,
    project: null,
    since: null,
    detail: 'the header does not parse',
  };
  const own = checks.checks;
  const c = { ...own, total: own.total + 1, by_kind: { ...own.by_kind, [unread.kind]: 1 }, findings: [...own.findings, unread] };
  stubs = { checks: { ...checks, checks: c } };
  await open('system', `!!document.querySelector('#v3s-checks li[data-task="T-33"]')`);
  h.check(
    'the check: the findings by kind in plain words',
    (await count('#v3s-checks h3')) === Object.keys(c.by_kind).length &&
      (await texts('#v3s-checks h3')).includes('Stalled (1)') &&
      (await texts('#v3s-checks h3')).includes('Task file unreadable (1)'),
    JSON.stringify(await texts('#v3s-checks h3')),
  );
  h.check(
    '...each with its task as a link, coordinator and since when',
    (await count('#v3s-checks > .v3s-finds li')) === c.total &&
      /^T-49 \| Move the image cache to the new store \| North \| 45 m.* ago$/.test(
        await parts('#v3s-checks > .v3s-finds li[data-task="T-49"]'),
      ) &&
      (await E(`document.querySelector('#v3s-checks li[data-task="T-49"] a').getAttribute('href')`)) === '#/agents/task/T-49',
    await parts('#v3s-checks > .v3s-finds li[data-task="T-49"]'),
  );
  h.check(
    '...what is not known of a finding is a dash',
    (await parts('#v3s-checks > .v3s-finds li[data-task="T-33"]')) === 'T-33 |  | – | –',
    await parts('#v3s-checks > .v3s-finds li[data-task="T-33"]'),
  );
  h.check(
    'reviews not judged: one quiet count that opens a list',
    (await text('#v3s-checks .v3s-unknown summary')) === '3 reviews not judged' &&
      !(await E(`document.querySelector('.v3s-unknown').open`)),
  );
  await click('#v3s-checks .v3s-unknown summary');
  h.check('...the list', (await count('.v3s-unknown li')) === 3 && (await E(`document.querySelector('.v3s-unknown').open`)));
  const days = await texts('.v3s-days li');
  h.check(
    '14 days, a day without a row is "not run"',
    days.length === 14 && days.filter((d) => d.endsWith('not run')).length === 1 && days[13].endsWith(String(own.total)),
    JSON.stringify(days),
  );
  stubs = {};
}

async function pastFailures() {
  await click(`${SY} [data-week-act="older"]`);
  h.check(
    "a past week's failures, named in the address",
    (await h.until(shown('system', keys[0]) + ` && location.hash === '#/system/${keys[0]}'`)) &&
      (await text('#v3s-deaths .v3o-card-sub')) === one[0].week.failures.total + ' in all' &&
      (await count('.v3s-cause-row')) === one[0].week.failures.causes.length &&
      (await count('.v3s-deaths-table')) === 0,
    await text('#v3s-deaths .v3o-card-sub'),
  );
  h.check('...the check of now stays', (await count('#v3s-checks li[data-task="T-49"]')) === 1);
  await captures('system-past');
}

async function pastWeekWords() {
  const f = failures.failures;
  const past = (failures) => ({ week: { ...one[0], week: { ...one[0].week, failures } } });
  for (const [what, answer, want] of [
    ['refused', { week: { ...head('refused', 'x'), week: null } }, 'That week: access refused'],
    ['without failures', past(null), 'Failures of that week are not known'],
    [
      'with no death',
      past({ ...one[0].week.failures, total: 0, by_class: { env: 0 }, causes: [] }),
      'No worker died or failed in that week.',
    ],
  ]) {
    stubs = answer;
    await open(`system/${keys[0]}`, shown('system', keys[0]));
    h.check(`System, a past week ${what}: it is "that week"`, (await text('#v3s-deaths')).includes(want), await text('#v3s-deaths'));
  }
  // What differs between the failures of one cause is not shown as the report's marks.
  stubs = past({ ...one[0].week.failures, causes: [{ ...f.causes[0], cause: 'exit <n>: ran <n> tests' }] });
  await open(`system/${keys[0]}`, shown('system', keys[0]));
  h.check(
    '...and a cause its failures share reads without marks',
    (await texts('.v3s-cause-row summary'))[0] === 'exit …: ran … tests',
    JSON.stringify(await texts('.v3s-cause-row summary')),
  );
  stubs = {};
  await open(`system/${keys[0]}`, shown('system', keys[0]));
  const tips = await E(`[...document.querySelectorAll('#v3s-deaths-chart .v3u-row')].map((r) => r.dataset.chartTip)`);
  h.check(
    '...and so say the bars of its deaths',
    tips.length > 0 && tips.every((t) => /in that week\n/.test(t)),
    JSON.stringify(tips.slice(0, 2)),
  );
}

async function untimedWeeks() {
  stubs = { weeks: { ...weeks, weeks: weeks.weeks.map((w) => ({ ...w, week_start: null, week_end: null })) } };
  await open(`system/${keys[0]}`, shown('system', keys[0]));
  await h.until(`!!document.querySelector('${SY} .v3w')`);
  await click(`${SY} [data-week-act="list"]`);
  const named = await texts('.v3w-opt .lb-opt-text');
  h.check(
    'a week without said times is named from its key',
    named.length === 6 && named.slice(1).every((t) => /^\d+( \w+)? – \d+ \w+( \d+)?$/.test(t)),
    JSON.stringify(named),
  );
  await h.key('Escape');
  stubs = { week: { ...one[4], week: { ...one[4].week, week_start: null, week_end: null } } };
  await open(`usage/${keys[4]}`, shown('usage', keys[4]));
  const untimed = await E(`[...document.querySelectorAll('#v3u-daily-card tbody tr')].map((r) => r.lastElementChild.textContent)`);
  h.check(
    '...and still has its seven days, those before the first record a dash',
    untimed.length === 7 && untimed.filter((t) => t === '–').length === 4,
    JSON.stringify(untimed),
  );
  stubs = {};
}

async function systemUnavailable() {
  const nothing = {
    weeks: { ...head('unavailable'), weeks: null },
    failures: { ...head('unavailable'), failures: null },
    checks: { ...head('unavailable'), checks: null },
  };
  stubs = nothing;
  await open('system');
  await sleep(500);
  h.check(
    'unavailable: the check card holds the memory test alone, no control, no line; the deaths card as before',
    (await count('#v3s-checks .v3s-memory')) === 1 &&
      (await count('#v3s-checks :is(.v3s-days, .v3s-finds, .v3s-clear)')) === 0 &&
      (await count(`${SY} .v3w`)) === 0 &&
      (await count(`${SY} .v3o-state`)) === 0 &&
      (await count('.v3s-causes')) === 0 &&
      (await count('.v3s-deaths-table tbody tr')) > 0,
  );
  await captures('system-unavailable');
  stubs = {};
}

async function brokenReports() {
  for (const [state, word] of [
    ['refused', 'access refused'],
    ['unreadable', 'unreadable answer'],
    ['unknown', 'not known'],
  ]) {
    stubs = { failures: { ...head(state, 'x'), failures: null }, checks: { ...head(state, 'x'), checks: null } };
    await open('system', `!!document.querySelector('#v3s-checks') && !!document.querySelector('#v3s-deaths .v3o-state')`);
    h.check(
      `${state}: one quiet line in each card, the rest works`,
      (await text('#v3s-checks .v3o-state')) === 'Daily check: ' + word &&
        (await text('#v3s-deaths .v3o-state')) === 'Failure report: ' + word &&
        (await count('.v3s-deaths-table tbody tr')) > 0 &&
        (await count('.v3s-cad')) === 4,
    );
    if (state === 'refused') await captures('system-refused');
  }
}

async function nothingAndUnknown() {
  const f = failures.failures;
  const c = checks.checks;
  stubs = { checks: { ...checks, checks: { ...c, total: 0, by_kind: {}, findings: [], unknown_total: 0, unknown: [] } } };
  await open('system', `!!document.querySelector('.v3s-clear')`);
  h.check(
    'nothing flagged: one green line',
    (await text('.v3s-clear')).endsWith('Nothing flagged') &&
      (await count('.v3s-clear .v3o-chip.ok')) === 1 &&
      (await count('#v3s-checks h3')) === 0,
  );
  await captures('system-clear');
  stubs = {
    checks: { ...checks, checks: { ...c, total: null, findings: null, unknown_total: null, days: null, by_kind: null } },
    failures: { ...failures, failures: { ...f, total: null, by_class: null, causes: null } },
  };
  await open('system', `!!document.querySelector('#v3s-checks .v3o-state')`);
  h.check(
    'not said is not zero: no green line, no 0',
    (await count('.v3s-clear')) === 0 &&
      (await text('#v3s-checks .v3o-state')) === 'Findings not known' &&
      !/\b0 in all/.test(await text('#v3s-deaths')),
  );
  stubs = {
    checks: { ...checks, checks: { ...c, findings: [{ ...c.findings[0], kind: 'some_new_kind' }] } },
    failures: { ...failures, failures: { ...f, by_class: { ...f.by_class, network: 2 } } },
  };
  await open('system', `!!document.querySelector('#v3s-checks h3')`);
  h.check(
    'a kind and a class that are not known are shown as readable words',
    (await text('#v3s-checks h3')) === 'some new kind (1)' && (await texts('#v3s-deaths-chart .v3u-rowlabel')).includes('network'),
  );
  stubs = {};
}

async function bothLooks() {
  for (const look of ['slimes', 'professional']) {
    await E(`localStorage.setItem('agent-monitor.look', '"${look}"')`);
    await open('system', `!!document.querySelector('#v3s-checks') && !!document.querySelector('.v3s-causes')`);
    await h.audit('System ' + look);
    await h.shot(`system-${look}-${theme}`);
    await open(`usage/${keys[0]}`, shown('usage', keys[0]));
    await h.audit('Usage past week ' + look);
    await h.shot(`usage-${look}-${theme}`);
    if (look === 'professional')
      h.check('Professional: no slime on either page', (await count('.section.is-current .empty-slime:not(.is-icon)')) === 0);
  }
  await E(`localStorage.removeItem('agent-monitor.look')`);
}

async function onPhones() {
  await h.page('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const small = (scope) =>
    E(
      `[...document.querySelectorAll('${scope}')].filter((n) => n.getClientRects().length).map((n) => [n.textContent.trim().slice(0, 20), Math.round(n.getBoundingClientRect().width), Math.round(n.getBoundingClientRect().height)]).filter((r) => r[1] < 44 || r[2] < 44)`,
    );
  for (const [w, hh] of [
    [412, 839],
    [863, 360],
  ]) {
    await h.viewport(w, hh);
    await open(`usage/${keys[0]}`, shown('usage', keys[0]));
    await sleep(400);
    let bad = await small(`${UI} .v3w button`);
    h.check(`Usage at ${w}x${hh}: the control's targets are 44 px`, bad.length === 0, JSON.stringify(bad));
    h.check(`Usage at ${w}x${hh}: no horizontal scrolling`, await noHScroll());
    await h.shot(`usage-phone-${theme}-${w}`);
    await click(`${UI} [data-week-act="list"]`);
    bad = await small('.v3w-opt');
    const inside = await E(
      `(() => { const r = document.querySelector('.v3w-pop').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && [...document.querySelectorAll('.v3w-opt')].every((o) => o.scrollWidth <= o.clientWidth + 1); })()`,
    );
    h.check(`Usage at ${w}x${hh}: the list's rows are 44 px, whole and on the screen`, bad.length === 0 && inside, JSON.stringify(bad));
    await h.shot(`usage-phone-list-${theme}-${w}`);
    await h.key('Escape');
    await open('system', `!!document.querySelector('#v3s-checks') && !!document.querySelector('.v3s-causes')`);
    await sleep(400);
    bad = await small(`${SY} .v3w button, ${SY} .v3s-link, ${SY} .v3s-why summary, ${SY} .v3s-unknown summary, ${SY} .v3s-each summary`);
    h.check(`System at ${w}x${hh}: controls, links and openers are 44 px`, bad.length === 0, JSON.stringify(bad.slice(0, 5)));
    const cut = await E(
      `[...document.querySelectorAll('#v3s-checks li, #v3s-checks .v3s-days li, .v3s-causes td, #v3s-deaths .v3o-card-head')].filter((n) => n.scrollWidth > n.clientWidth + 1 || n.getBoundingClientRect().right > n.closest('section').getBoundingClientRect().right + 0.5).map((n) => n.textContent.slice(0, 30))`,
    );
    h.check(
      `System at ${w}x${hh}: nothing is cut in the check and the causes`,
      cut.length === 0 && (await noHScroll()),
      JSON.stringify(cut.slice(0, 5)),
    );
    await E(`document.querySelector('#v3s-checks').scrollIntoView()`);
    await h.shot(`system-phone-checks-${theme}-${w}`);
    await E(`document.querySelector('#v3s-deaths').scrollIntoView()`);
    await h.shot(`system-phone-failures-${theme}-${w}`);
  }
}

Harness.main(async (harness) => {
  h = harness;
  const bin = h.build();
  srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  weeks = await get('reports/weeks');
  failures = await get('reports/failures');
  checks = await get('reports/checks');
  keys = weeks.weeks.map((w) => w.week);
  one = await Promise.all(keys.map((k) => get('reports/weeks/' + k)));
  await h.browser({ ready: false, onMessage: msgHook });
  await h.page('Fetch.enable', {
    patterns: ['*/api/v3/reports/*', '*/api/v3/usage', '*/api/v3/system'].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })),
  });
  // The page's streams are kept, so that a check can send a change as the server would.
  await h.page('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__streams = []; window.EventSource = class extends window.EventSource { constructor(...a) { super(...a); window.__streams.push(this); } };`,
  });
  await h.viewport(1440, 900);
  theme = h.opts.theme || 'dark';
  await runningWeek();
  await weekWords();
  await aStepBack();
  await pastWeekCards();
  await noBudgetAndBack();
  await theOldestWeek();
  await partialWeek();
  await listOfWeeks();
  await overAHeldEntry();
  await whileAWeekIsRead();
  await slowReports();
  await nothingIsLost();
  await statusCallFails();
  await ownAlertLevels();
  await noListOfWeeks();
  await brokenWeekAnswers();
  await weeksWithGaps();
  await failuresByCause();
  await eachFailure();
  await plainWords();
  await theColumns();
  await dailyCheck();
  await pastFailures();
  await pastWeekWords();
  await untimedWeeks();
  await systemUnavailable();
  await brokenReports();
  await nothingAndUnknown();
  await bothLooks();
  await onPhones();
  h.check('no console error, exception or CSP violation in the whole run', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
});
