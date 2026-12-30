#!/usr/bin/env node
// Headless browser checks of the v3 Usage and System pages on the program's
// INVENTED demo data, and on crafted answers of /api/v3/usage and /api/v3/system
// (the protocol's Fetch domain answers them: no budget, an agent system that
// does not answer, a cadence that goes overdue while the page is open), and on
// an invented work system whose workers run below its work folder: they are one
// series "Workers", this week and in a past week, and no total changes.
//
//   node test/browser/v3-usage-system.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It checks: both sections are in the rail; Usage draws the week against the
// budget (the number of /api/v3/usage, the four alert marks, "alert sent" for 50
// and 75), 14 days stacked by bot, no explaining note; HOVERING a bar shows its
// exact number (the number of the API, not a rounded one) and the table under the
// chart holds the same numbers as the bars (every day, every bot, the totals);
// the cache switch changes both; the four kinds, the top tasks and jobs and the
// tokens per finished task draw with exact numbers on hover and in a table; the
// keyboard shows the same tooltip; "no budget set" and a failing agent system
// show no invented number. System: the cadences (an overdue one is "Stale", one
// that goes overdue while the page is open turns stale), the deaths per cause
// class (bar = count, hover = exact, list = the API's), the vault (pending, passes
// with a countdown that runs, revocation failures), the notification log, the
// denials (no card when agent-sys has none), the feed's freshness and error,
// and on a quiet server an age that is that of the server's last reading.
// Both themes at 1280x800, 1512x982 and 2560x1440; no horizontal scrolling; the
// contrast audit; no console error; no request to any host but the app.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep } from './lib/harness.mjs';

const exact = (n) => Math.round(n).toLocaleString('en-GB');
const budgeted = (r) => r.input + r.cache_write + r.output;

// The run at hand, and what one part leaves for those after it.
let h,
  srv,
  api,
  sys,
  theme,
  bin,
  DAY_MS,
  LABELS,
  cellOf,
  chartVsTable,
  checked,
  column,
  crew,
  crewOpen,
  crewShots,
  dayCells,
  dayOf,
  days,
  drawnAgain,
  feedShown,
  first,
  fits,
  footTotal,
  isWorkerRow,
  iso,
  lastDay,
  lead,
  ledger,
  legend,
  moments,
  near,
  noFolder,
  oldKey,
  oldRows,
  oldStart,
  oldUsed,
  oldWorkers,
  others,
  pass,
  q,
  quiet,
  readAgain,
  renewal,
  running,
  same,
  sameDay,
  series,
  sumOf,
  tableTotal14,
  thisWeek,
  today,
  week;

const E = (x) => h.evaluate(x);
// Which of the stubs answers a request.
const kindOf = (url) =>
  ['usage', 'system', 'reports/failures', 'reports/checks'].find((part) => url.includes('/api/v3/' + part))?.replace('reports/', '') ||
  (url.endsWith('/api/v3/reports/weeks') ? 'weeks' : '');

const requests = [];
/** @type {Record<string, object | (() => object) | null>} */
const stubs = { usage: null, system: null, failures: null, checks: null, weeks: null };
const msgHook = (msg) => {
  if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
  if (msg.method === 'Fetch.requestPaused') {
    const { requestId, request } = msg.params;
    const kind = kindOf(request.url);
    // A stub that is a function answers anew at each request.
    const stub = kind && (typeof stubs[kind] === 'function' ? stubs[kind]() : stubs[kind]);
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
  }
};
const open = async (section, ms = 20000) => {
  await h.page('Page.navigate', { url: srv.base + '?t=' + Date.now() + '#/' + section });
  return h.until(
    `!document.documentElement.hasAttribute('data-veil') && document.body.dataset.section === '${section}' && document.querySelector('#section-${section} .v3o-page')?.dataset.state === 'ready'`,
    ms,
  );
};
const texts = (sel) => E(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((n) => n.textContent.trim())`);
const count = (sel) => E(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
/** The section is drawn and nowhere on it stand the words that label demo data: the top bar says them. */
const noDemoWords = async (section) => {
  const [text = ''] = await texts('#section-' + section);
  return text.length > 100 && !/demo data/i.test(text);
};
const hover = async (sel) => {
  await E(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'center' })`);
  await sleep(80);
  const [x, y] = await h.center(sel);
  await h.move(x - 30, y + 2, 2);
  await h.move(x, y, 2);
  await sleep(60);
};
const tip = () => E(`(() => { const t = document.querySelector('.v3o-tip'); return t && !t.hidden ? t.innerText : null; })()`);
// For each box that scrolls inside the page: how far its lower edge is from
// the end of the nearest row (0: it ends after a whole one).
const boxEnds = (page) =>
  E(
    `[...document.querySelectorAll('#section-${page} :is(.v3o-table-wrap.tall, .v3s-scroll, .v3s-tall, .v3s-log)')].filter((b) => b.checkVisibility() && b.scrollHeight > b.clientHeight + 1).map((b) => { const end = b.getBoundingClientRect().top + b.clientTop + b.clientHeight; return Math.round(Math.min(...[...b.querySelectorAll(':scope > li, tbody > tr')].map((r) => Math.abs(r.getBoundingClientRect().bottom - end))) * 10) / 10; })`,
  );
// For each table of Usage that scrolls: the part of a row above its lower edge
// (0 or 1: it ends between two), and how it says it scrolls.
const cutRows = () =>
  E(
    `[...document.querySelectorAll('#section-usage .v3o-table-wrap.tall')].filter((b) => b.checkVisibility() && b.scrollHeight > b.clientHeight + 1).map((b) => { const end = b.getBoundingClientRect().top + b.clientTop + b.clientHeight; const r = [...b.querySelectorAll('tbody > tr')].map((n) => n.getBoundingClientRect()).find((q) => q.bottom > end + 0.5); return [r ? Math.round((end - r.top) / r.height * 100) / 100 : 0, getComputedStyle(b).scrollbarWidth]; })`,
  );
// What a page with no agent system says: its title, and in it "connected" once.
const SAID = (page) =>
  `JSON.stringify([document.querySelector('.section-head[data-page="${page}"] h1')?.textContent, document.querySelector('#section-${page} .v3o-page').innerText])`;
const saidOnce = async (page, title) => {
  const [head, words] = JSON.parse(await E(SAID(page)));
  return head === title && (words.match(/connected/gi) || []).length === 1;
};
const noHScroll = () =>
  E(
    `(() => { const b = document.querySelector('.section.is-current .section-body'); return document.documentElement.scrollWidth <= window.innerWidth + 1 && b.scrollWidth <= b.clientWidth + 1; })()`,
  );
const shotTall = async (name, w = 1512) => {
  if (!h.opts.out) return;
  await h.viewport(w, w > 2000 ? 2500 : 3300);
  await E(`document.querySelector('.section.is-current .section-body').scrollTop = 0`);
  await h.move(5, 5, 1);
  await sleep(500);
  await h.shot(`${name}-${theme}-${w}-full`);
  await h.viewport(w, w > 2000 ? 1440 : 982);
  await sleep(300);
};

async function firstVisit() {
  // The first visit: two short frames, nothing drawn twice.
  h.check('the page opens System first', await open('system'));
  // The list of weeks comes a little after the numbers; every frame is looked at once it is painted.
  await E(`(() => {
    const real = window.fetch;
    window.fetch = async (u, o) => { if (String(u).endsWith('/reports/weeks')) await new Promise((r) => setTimeout(r, 40)); return real(u, o); };
    window.__frames = [];
    const look = () => requestAnimationFrame(() => setTimeout(() => {
      const page = document.querySelector('#section-usage .v3o-page'), cards = page ? [...page.querySelectorAll('.v3o-card')] : [];
      if (cards.length) window.__frames.push({ cards: cards.length, control: !!page.querySelector('#v3u-week .v3w'), head: Math.round(page.querySelector('#v3u-week .v3o-card-head').getBoundingClientRect().height), charts: cards.filter((c) => c.querySelector('.v3u-chart') && !c.querySelector('.v3u-chart svg')).length, short: cards[cards.length - 1].getBoundingClientRect().bottom < innerHeight });
      if (window.__frames.length < 20) look();
    }, 0));
    look();
    location.hash = '#/usage';
  })()`);
  await h.until('window.__frames.length >= 20', 10000);
  const frames = await E('window.__frames');
  const all = frames[frames.length - 1];
  h.check(
    'first visit: the cards that reach past the window come first, the rest in a later frame',
    frames[0].cards < all.cards && !frames[0].short && all.cards === 6,
    JSON.stringify(frames.slice(0, 4)),
  );
  h.check(
    "first visit: the week's card has its control and keeps its height from the first frame",
    frames.every((f) => f.control && f.head === all.head),
    JSON.stringify(frames.slice(0, 4)),
  );
  h.check(
    'first visit: every card has its chart in the frame it comes in',
    frames.every((f) => f.charts === 0),
    JSON.stringify(frames.slice(0, 4)),
  );
}

async function slowWeekList() {
  // A first load with a slow list of weeks: the numbers do not wait for it.
  h.check('the page opens System again', await open('system'));
  await E(`(() => {
    const real = window.fetch;
    const held = new Promise((done) => { window.__release = done; });
    window.fetch = async (u, o) => { if (String(u).endsWith('/reports/weeks')) await held; return real(u, o); };
    const from = performance.now();
    const watch = new MutationObserver(() => {
      if (!document.querySelector('#section-usage #v3u-week')) return;
      window.__came = Math.round(performance.now() - from);
      watch.disconnect();
    });
    watch.observe(document.body, { childList: true, subtree: true });
    location.hash = '#/usage';
  })()`);
  const cameAlone = await h.until(`window.__came !== undefined`, 4000);
  const slow = () => E(`({ after: window.__came, control: !!document.querySelector('#section-usage #v3u-week .v3w') })`);
  const before = await slow();
  h.check(
    'a slow list of weeks: the cards come without the week control, a short wait after the press',
    cameAlone && !before.control && before.after >= 100 && before.after < 2000,
    JSON.stringify(before),
  );
  await E(`window.__release()`);
  h.check('...and the control follows the list', await h.until(`!!document.querySelector('#section-usage #v3u-week .v3w')`, 5000));
}

async function theRail() {
  h.check('the page opens Usage', await open('usage'));
  const links = await E(`[...document.querySelectorAll('#rail-list .rail-link')].map((a) => a.getAttribute('href'))`);
  h.check(
    'the rail has Usage and System, Usage before System',
    links.indexOf('#/usage') >= 0 && links.indexOf('#/system') > links.indexOf('#/usage'),
    JSON.stringify(links),
  );
  h.check(
    'Usage is the current page in the rail',
    await E(`document.querySelector('.rail-link[aria-current="page"]').getAttribute('href') === '#/usage'`),
  );
  h.check(
    'the demo data is labelled once, in the top bar, not again on the page',
    (await noDemoWords('usage')) && (await texts('#work-chip'))[0] === 'Demo data',
  );
}

async function weekAgainstBudget() {
  q = api.quota;
  h.check(
    'the week shows the number of the API, exactly',
    (await texts('#v3u-week-used'))[0] === exact(q.week_used) && q.week_used > 292_500_000 && q.week_used < 351_000_000,
    String(q.week_used),
  );
  h.check('the budget is 390 million and the page says so', /390,000,000 tokens this week/.test((await texts('#v3u-week .v3u-big'))[0]));
  h.check('four alert marks on the gauge', (await count('#v3u-gauge .v3u-pin')) === 4);
  // The pins alone tell the marks: no table and no line says them again.
  const pinTips = () => E(`[...document.querySelectorAll('#v3u-gauge .v3u-pin')].map((p) => p.dataset.chartTip.split('\\n'))`);
  const pins = await pinTips();
  const budgetAt = (p) => (q.weekly_tokens * p) / 100;
  h.check(
    "each pin holds its mark's tokens and state; one ahead also what is still to go",
    JSON.stringify(pins) ===
      JSON.stringify(
        [50, 75, 90, 100].map((p) => [
          p + ' % of the budget',
          exact(budgetAt(p)) + ' tokens',
          ...(p <= 75 ? ['alert sent'] : ['not reached yet', exact(budgetAt(p) - q.week_used) + ' still to go']),
        ]),
      ),
    JSON.stringify(pins),
  );
  h.check('...and no table of the marks stands under the gauge', (await count('#v3u-week table')) === 0);
  h.check('the week card carries no explaining note', (await count('#v3u-week .metric')) === 0);
}

async function gaugeTooltips() {
  await hover('#v3u-gauge .v3u-pin[data-chart-tip^="75"]');
  h.check(
    'hovering the 75 % mark shows its exact tokens',
    /75 % of the budget\n292,500,000 tokens\nalert sent/.test((await tip()) || ''),
    String(await tip()),
  );

  // one mark, one tooltip: the page's own would come after its delay
  const appTip = () => E(`(() => { const t = document.getElementById('tooltip'); return !!t && !t.hidden; })()`);
  await sleep(500);
  h.check(
    "a chart mark under the pointer shows one tooltip, the chart's",
    !(await appTip()) && /75 % of the budget/.test((await tip()) || ''),
    String(await tip()),
  );
  await h.move(5, 400, 2);
  await E(`document.querySelector('#v3u-gauge .v3u-pin').focus({ focusVisible: true })`);
  await sleep(500);
  h.check(
    "...and so does a mark with the keyboard's focus",
    !(await appTip()) && /50 % of the budget/.test((await tip()) || ''),
    String(await tip()),
  );
  await E(`document.activeElement.blur()`);
}

async function daysStackedByBot() {
  h.check(
    'the demo\'s jobs are the series "Workers", in the fourth colour after its bots',
    JSON.stringify(
      await E(
        `[...document.querySelectorAll('#v3u-daily-card .v3u-legend li:not(.v3u-pace-label)')].map((n) => [n.textContent, n.querySelector('i').classList[1]])`,
      ),
    ) ===
      JSON.stringify([
        ['North', 's0'],
        ['Harbor', 's1'],
        ['Quill', 's2'],
        ['Orchestrator', 's3'],
        ['Workers', 's4'],
      ]),
    JSON.stringify(await texts('#v3u-daily-card .v3u-legend li')),
  );
  days = api.days;
  // The running week is the budget's: its days are those from its start on.
  week = days.filter((d) => d >= q.week_start.slice(0, 10) && d < q.week_end.slice(0, 10));
  h.check(
    "the answer says the budget's week, and the chart names its days as this week",
    week.length >= 1 && week.length <= 7 && (await count('#v3u-daily .v3u-day.now')) === week.length,
    JSON.stringify([q.week_start, q.week_end, week.length]),
  );
  h.check('the daily chart has a column for each of the 14 days', (await count('#v3u-daily .v3u-hit')) === 14 && days.length === 14);
}

async function barTooltips() {
  cellOf = (day, bot) =>
    api.rows
      .filter((r) => r.day === day && (bot === '__workers' ? r.bot.startsWith('worker:') : r.bot === bot))
      .reduce((n, r) => n + budgeted(r), 0);
  lastDay = days[13];
  const northLast = cellOf(lastDay, 'North');
  await hover(`#v3u-daily .v3u-seg[data-day="${lastDay}"][data-series="North"]`);
  const t1 = await tip();
  h.check(
    'hovering the bar of North on the last day shows its exact number',
    !!t1 && t1.includes(exact(northLast)) && /^North · /.test(t1) && northLast > 0,
    JSON.stringify([t1, northLast]),
  );
  const jobsFirst = cellOf(days[3], '__workers');
  if (jobsFirst > 0) {
    await hover(`#v3u-daily .v3u-seg[data-day="${days[3]}"][data-series="__workers"]`);
    h.check(
      '...and the workers series shows the exact sum of the jobs of that day',
      ((await tip()) || '').includes(exact(jobsFirst)),
      String(await tip()),
    );
  }
  const totalLast = api.rows.filter((r) => r.day === lastDay).reduce((n, r) => n + budgeted(r), 0);
  await hover(`#v3u-daily .v3u-hit[data-day="${lastDay}"]`);
  const hit = await E(
    `(() => { const r = document.querySelector('#v3u-daily .v3u-hit[data-day="${lastDay}"]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + 6]; })()`,
  );
  await h.move(hit[0] - 20, hit[1], 2);
  await h.move(hit[0], hit[1], 2);
  await sleep(60);
  h.check(
    "hovering the empty top of a day shows the day's total",
    ((await tip()) || '').includes('Total ' + exact(totalLast)),
    String(await tip()),
  );
}

async function tableUnderTheBars() {
  chartVsTable = async (label) => {
    const r = await E(`(() => {
      const seg = {}; const hits = {};
      for (const s of document.querySelectorAll('#v3u-daily .v3u-seg')) { seg[s.dataset.day] = (seg[s.dataset.day] || 0) + Number(s.dataset.value); }
      const heads = [...document.querySelectorAll('#v3u-daily-card thead th')].map((t) => t.textContent);
      const bad = [];
      for (const tr of document.querySelectorAll('#v3u-daily-card tbody tr')) {
        const day = tr.dataset.day;
        const cells = [...tr.children].map((c) => c.textContent);
        const total = Number(cells[cells.length - 1].replace(/,/g, ''));
        const parts = cells.slice(1, -1).reduce((n, c) => n + Number(c.replace(/,/g, '')), 0);
        if (total !== (seg[day] || 0) || parts !== total) bad.push(day + ':' + total + '/' + (seg[day] || 0) + '/' + parts);
        // the cell of every bot equals the bar's number
        for (let i = 1; i < cells.length - 1; i++) {
          const s = document.querySelector('#v3u-daily .v3u-seg[data-day="' + day + '"][data-series="' + (heads[i] === 'Workers' ? '__workers' : heads[i] === 'Other bots' ? '__other' : heads[i]) + '"]');
          const want = s ? Number(s.dataset.value) : 0;
          if (Number(cells[i].replace(/,/g, '')) !== want) bad.push(day + '/' + heads[i] + ':' + cells[i] + '/' + want);
        }
      }
      return { rows: document.querySelectorAll('#v3u-daily-card tbody tr').length, bad };
    })()`);
    h.check(
      `${label}: the table under the daily chart matches the bars (14 rows; each bot and each total)`,
      r.rows === 14 && r.bad.length === 0,
      JSON.stringify(r.bad.slice(0, 4)),
    );
    return r;
  };
  await chartVsTable('metric');
  tableTotal14 = await E(`Number(document.querySelector('#v3u-daily-card tfoot td:last-child').textContent.replace(/,/g, ''))`);
  h.check("...and the 14-day total is the API's", tableTotal14 === api.rows.reduce((n, r) => n + budgeted(r), 0));
  h.check('the dashed even-pace line of the budget is drawn', (await count('#v3u-daily .v3u-pace')) === 1);
}

async function paceLabel() {
  // the pace's words stand in the legend, over no bar and no number, whatever the heights of the bars
  const paceClear = () =>
    E(`(() => {
    const l = document.querySelector('#v3u-daily-card li.v3u-pace-label');
    if (!l) return 'no label';
    const a = l.getBoundingClientRect(), svg = document.querySelector('#v3u-daily svg').getBoundingClientRect();
    if (a.bottom > svg.top + 1) return 'inside the plot';
    if (l.scrollWidth > l.clientWidth + 1 || a.right > l.closest('section').getBoundingClientRect().right) return 'cut';
    return /^even pace of the budget: [\\d.]+ M a day$/.test(l.textContent) ? '' : l.textContent;
  })()`);
  for (const [name, tall] of [
    ['first days tall', 0],
    ['first day of the week tallest', days.indexOf(week[0])],
    ['last day tall', 13],
  ]) {
    stubs.usage = {
      ...api,
      mode: 'live',
      rows: days.map((day, i) => ({
        day,
        bot: 'North',
        input: 0,
        cache_write: 0,
        cache_read: 0,
        calls: 1,
        output: i === tall ? 120e6 : 70e6,
      })),
    };
    await open('usage');
    for (const [w, hh] of [
      [1100, 720],
      [1440, 900],
    ]) {
      await h.viewport(w, hh);
      await sleep(400);
      const bad = await paceClear();
      h.check(`${name} at ${w}: the pace label is whole, in the card's legend, over no bar and no number`, bad === '', bad);
      // A band of a day or two can be narrower than the words, which are then left out.
      const struck = await E(`(() => {
        const said = document.querySelector('#v3u-daily .v3u-axis-label');
        if (!said) return [];
        const t = said.getBoundingClientRect();
        return [...document.querySelectorAll('#v3u-daily .v3u-grid, #v3u-daily .v3u-pace, #v3u-daily .v3u-seg, #v3u-daily .v3u-total')]
          .filter((n) => { const r = n.getBoundingClientRect(); return r.left < t.right && r.right > t.left && r.top - 0.5 < t.bottom && r.bottom + 0.5 > t.top; })
          .map((n) => n.getAttribute('class'));
      })()`);
      h.check(
        `${name} at ${w}: the words "This week" have their own place, no line, bar or number through them`,
        struck.length === 0,
        JSON.stringify(struck),
      );
    }
    await h.viewport(1512, 982);
  }
}

async function paceAndNumbers() {
  // a bar just under the pace: its number stands clear of the dashed line
  stubs.usage = {
    ...api,
    mode: 'live',
    rows: days.map((day, i) => ({
      day,
      bot: 'North',
      input: 0,
      cache_write: 0,
      cache_read: 0,
      calls: 1,
      output: Math.round((api.quota.weekly_tokens / 7) * (0.9 + i * 0.015)),
    })),
  };
  await open('usage');
  for (const [w, hh] of [
    [1100, 720],
    [1440, 900],
  ]) {
    await h.viewport(w, hh);
    await sleep(400);
    const crossed = await E(`(() => {
      const line = document.querySelector('#v3u-daily .v3u-pace').getBoundingClientRect();
      return [...document.querySelectorAll('#v3u-daily .v3u-total')].filter((n) => { const r = n.getBoundingClientRect(); return line.top > r.top + 1 && line.bottom < r.bottom - 1; }).map((n) => n.textContent);
    })()`);
    h.check(`at ${w}: the pace line crosses no bar's number`, crossed.length === 0, JSON.stringify(crossed));
  }
  await h.viewport(1512, 982);
}

async function paceLetsThePointerThrough() {
  // every day's bar twice the pace: the dashed line lies over the middle of each, whatever day it is
  stubs.usage = {
    ...api,
    mode: 'live',
    rows: days.map((day) => ({
      day,
      bot: 'North',
      input: 0,
      cache_write: 0,
      cache_read: 0,
      calls: 1,
      output: Math.round((api.quota.weekly_tokens / 7) * 2),
    })),
  };
  await open('usage');
  await E(`document.querySelector('#v3u-daily').scrollIntoView({ block: 'center' })`);
  await sleep(300);
  const under = await E(`(() => {
    const line = document.querySelector('#v3u-daily .v3u-pace').getBoundingClientRect(), y = line.top + line.height / 2;
    return [...document.querySelectorAll('#v3u-daily .v3u-seg')].map((s) => {
      const r = s.getBoundingClientRect(), x = r.left + r.width / 2;
      return { day: s.dataset.day, crossed: y > r.top + 2 && y < r.bottom - 2, got: document.elementFromPoint(x, y) === s, x, y };
    });
  })()`);
  const opening = under.find((b) => b.day === week[0]);
  await h.move(opening.x, opening.y, 3);
  await sleep(200);
  const over = String(await tip());
  h.check(
    'the even-pace line lets the pointer through to the bar under it, on every day of the chart',
    under.length === 14 && under.every((b) => b.crossed && b.got) && over.includes(exact(Math.round((api.quota.weekly_tokens / 7) * 2))),
    JSON.stringify({ tip: over, under: under.filter((b) => !b.crossed || !b.got) }),
  );
  await h.move(3, 3, 1);
  stubs.usage = null;
  await open('usage');
}

async function tablesAndFolders() {
  // a table left undrawn would stand at a guessed height and move the page as it comes near
  h.check(
    'every table takes its own height from the first',
    await E(
      `(() => { const t = [...document.querySelectorAll('#section-usage .v3o-table-wrap')]; return t.length > 0 && t.every((w) => getComputedStyle(w).contentVisibility === 'visible' && getComputedStyle(w).containIntrinsicBlockSize === 'none'); })()`,
    ),
  );

  // the folder of a bot is the title of its legend entry and of its column
  stubs.usage = { ...api, folders: { North: '~/pond/north', Harbor: '~/pond/harbor' } };
  await open('usage');
  const titles = await E(`(() => {
    const of = (sel) => Object.fromEntries([...document.querySelectorAll(sel)].map((n) => [n.textContent.trim(), n.getAttribute('title')]));
    return { legend: of('#v3u-daily-card .v3u-legend li'), head: of('#v3u-daily-card thead th') };
  })()`);
  h.check(
    'the legend entry of a bot with a folder has it as its title, one without has none',
    titles.legend.North === '~/pond/north' && titles.legend.Harbor === '~/pond/harbor' && titles.legend.Quill === null,
    JSON.stringify(titles.legend),
  );
  h.check(
    '...and so has the header of its column in the table',
    titles.head.North === '~/pond/north' &&
      titles.head.Harbor === '~/pond/harbor' &&
      titles.head.Quill === null &&
      titles.head.Day === null,
    JSON.stringify(titles.head),
  );
  stubs.usage = null;
  await open('usage');
}

async function keyboardAndCacheSwitch() {
  // the keyboard shows the same tooltip
  await E(`document.querySelector('#v3u-daily .v3u-seg[data-day="${lastDay}"][data-series="Harbor"]').focus()`);
  await sleep(100);
  h.check(
    'keyboard focus on a bar shows the same tooltip',
    ((await tip()) || '').includes(exact(cellOf(lastDay, 'Harbor'))),
    String(await tip()),
  );
  await E(`document.activeElement.blur()`);

  // the cache switch
  await E(`document.querySelector('#v3u-cache-toggle').click()`);
  await sleep(300);
  const withCache = await E(`Number(document.querySelector('#v3u-daily-card tfoot td:last-child').textContent.replace(/,/g, ''))`);
  h.check(
    'including cache reads raises the daily totals by the cache reads of the 14 days',
    withCache === tableTotal14 + api.rows.reduce((n, r) => n + r.cache_read, 0),
    JSON.stringify([withCache, tableTotal14]),
  );
  await chartVsTable('with cache reads');
  h.check('...and the even-pace line goes (it is a budget line)', (await count('#v3u-daily .v3u-pace')) === 0);
  await E(`document.querySelector('#v3u-cache-toggle').click()`);
  await sleep(200);
}

async function fourKinds() {
  const kindSum = (k) => api.rows.filter((r) => week.includes(r.day)).reduce((n, r) => n + r[k], 0);
  const kindRows = await E(
    `[...document.querySelectorAll('#v3u-kinds-card tbody tr')].map((r) => [r.dataset.kind, r.children[1].textContent, r.children[4].textContent])`,
  );
  h.check(
    "the four kinds: the week's exact numbers in the table",
    JSON.stringify(kindRows) ===
      JSON.stringify([
        ['Input', exact(kindSum('input')), 'counted'],
        ['Cache write', exact(kindSum('cache_write')), 'counted'],
        ['Output', exact(kindSum('output')), 'counted'],
        ['Cache read', exact(kindSum('cache_read')), 'not counted'],
      ]),
    JSON.stringify(kindRows),
  );
  await hover('#v3u-kinds .v3u-row[data-chart-tip^="Cache read"]');
  h.check(
    'hovering the cache read bar shows its exact number and that it is not counted',
    ((await tip()) || '').includes(exact(kindSum('cache_read'))) && /not counted against the budget/.test((await tip()) || ''),
    String(await tip()),
  );
  h.check(
    "the card gives one share for the cache reads, the table's",
    !/from the cache/i.test((await texts('#v3u-kinds-card'))[0]) && (await count('#v3u-kinds-card .v3o-note')) === 0,
  );
  h.check('the cache read bar is hatched', (await count('#v3u-kinds .v3u-bar.hatch')) === 1);
}

async function finishedTasks() {
  const fin = api.tasks.filter((t) => t.done_at);
  h.check('a dot for each finished task', (await count('#v3u-finished .v3u-dot')) === fin.length && fin.length >= 10, String(fin.length));
  const one = fin[Math.floor(fin.length / 2)];
  await hover(`#v3u-finished .v3u-dot[data-task="${one.task}"]`);
  h.check(
    'hovering a dot shows its task and exact tokens',
    ((await tip()) || '').includes(one.task) && ((await tip()) || '').includes(exact(budgeted(one))),
    String(await tip()),
  );
  h.check(
    'the table lists the same tasks with the same numbers',
    JSON.stringify(
      await E(
        `[...document.querySelectorAll('#v3u-finished-card tbody tr')].map((r) => r.dataset.task + ':' + r.children[2].textContent).sort()`,
      ),
    ) === JSON.stringify(fin.map((t) => t.task + ':' + exact(budgeted(t))).sort()),
  );

  h.check('...and no sentence explains the line', !/moving average/i.test((await texts('#v3u-finished-card'))[0]));
}

async function topTasksAndJobs() {
  const topTask = [...api.tasks].sort((a, b) => budgeted(b) - budgeted(a))[0];
  const firstTask = await E(
    `(() => { const r = document.querySelector('#v3u-tasks-card tbody tr'); return [r.children[0].textContent, r.children[6].textContent]; })()`,
  );
  h.check(
    'top tasks: the biggest task is first, with its exact tokens',
    firstTask[0] === topTask.task && firstTask[1] === exact(budgeted(topTask)),
    JSON.stringify(firstTask),
  );
  await hover(`#v3u-tasks .v3u-row[data-chart-tip^="${topTask.task}"]`);
  h.check(
    '...and its bar shows the split of the kinds on hover',
    /input [\d,]+, cache write [\d,]+, output [\d,]+/.test((await tip()) || ''),
    String(await tip()),
  );
  h.check(
    'top jobs: at most 8 bars, every job of the week listed under its coordinator',
    (await count('#v3u-jobs-card .v3u-row')) === 8 &&
      (await count('#v3u-jobs-card tbody tr[data-job]')) === api.jobs_week.jobs.length &&
      (await count('#v3u-jobs-card tbody tr[data-coordinator]')) === 3,
  );
  const sub = await texts('#v3u-daily-card .v3o-card-sub');
  h.check('the days’ card says its span only: the legend names the bots', JSON.stringify(sub) === '["last 14 days"]', JSON.stringify(sub));
  await h.audit('Usage');
  await h.shot(`usage-${theme}`);
}

async function anotherWeek() {
  // Another week of the budget: everything about "this week" follows it.
  const later = days.slice(-3);
  const next = new Date(Date.parse(later[0] + 'T00:00:00Z') + 7 * 86400000).toISOString().slice(0, 19) + 'Z';
  const laterSum = (k) => api.rows.filter((r) => later.includes(r.day)).reduce((n, r) => n + r[k], 0);
  stubs.usage = { ...api, mode: 'live', quota: { ...q, week_start: later[0] + 'T00:00:00Z', week_end: next } };
  await open('usage');
  const inputs = await E(`document.querySelector('#v3u-kinds-card tbody tr').children[1].textContent`);
  h.check(
    "a budget week of another start: the heading, the kinds and the chart's days follow it",
    (await texts('#section-usage .v3w-label'))[0].startsWith(String(Number(later[0].slice(8)))) &&
      inputs === exact(laterSum('input')) &&
      (await count('#v3u-daily .v3u-day.now')) === 3,
    JSON.stringify([await texts('#section-usage .v3w-label'), inputs, laterSum('input')]),
  );
  stubs.usage = null;
  await open('usage');
}

async function weekNotNamed() {
  // A budget answer that does not name the week.
  // The week starts where the newest saved one ended, if that was less than seven
  // days ago, else on the last UTC Monday.
  const DAY = 86400000;
  // A whole second, so that a saved week can end exactly seven days before it.
  const at = Math.floor(Date.parse(api.generated_at) / 1000) * 1000;
  const midnight = (t) => Math.floor(t / DAY) * DAY;
  iso = (t) => new Date(t).toISOString().slice(0, 19) + 'Z';
  const monday = midnight(at) - ((new Date(at).getUTCDay() + 6) % 7) * DAY;
  // Two days back, or three where that is a Monday: a saved week that ended then.
  const ended = midnight(at) - (new Date(at - 2 * DAY).getUTCDay() === 1 ? 3 : 2) * DAY;
  const listOf = (...ends) => ({
    schema: 1,
    mode: 'live',
    state: 'ok',
    error: '',
    generated_at: api.generated_at,
    weeks_not_shown: 0,
    weeks: ends.map((end) => ({
      week: iso(end - 7 * DAY).slice(0, 10),
      week_start: iso(end - 7 * DAY),
      week_end: iso(end),
      origin: 'saved',
      usage: null,
      failures: null,
      checks: null,
    })),
  });
  // Bounds that would start the week on another day than any expected below.
  const lone = iso(at - DAY),
    loneEnd = iso(at + 6 * DAY);
  for (const [what, ends, start, bounds = [null, null]] of /** @type {[string, number[], number, (string | null)[]?][]} */ ([
    ['a saved week that did not end on a Monday', [ended], ended],
    ['no saved week', [], monday],
    ['a newest saved week that ended over a week ago', [ended - 7 * DAY], monday],
    ['a newest saved week that ended exactly seven days ago', [at - 7 * DAY], monday],
    ['a newest saved week that ended a second less than seven days ago', [at - 7 * DAY + 1000], at - 7 * DAY + 1000],
    ['only the start named', [ended], ended, [lone, null]],
    ['only the end named', [ended], ended, [null, loneEnd]],
    ['the bounds reversed', [ended], ended, [loneEnd, lone]],
  ])) {
    stubs.usage = { ...api, mode: 'live', generated_at: iso(at), quota: { ...q, week_start: bounds[0], week_end: bounds[1] } };
    stubs.weeks = listOf(...ends);
    await open('usage');
    await h.until(`!!document.querySelector('#section-usage .v3w-label')`);
    const want = await E(`import('/v3/usage/ui.js').then((m) => m.weekSpan('${iso(start)}', '${iso(start + 7 * DAY)}'))`);
    const its = days.filter((d) => d >= iso(start).slice(0, 10));
    const input = api.rows.filter((r) => its.includes(r.day)).reduce((n, r) => n + r.input, 0);
    const got = await E(
      `[document.querySelector('#section-usage .v3w-label').textContent, document.querySelectorAll('#v3u-daily .v3u-day.now').length, document.querySelector('#v3u-kinds-card tbody tr').children[1].textContent]`,
    );
    h.check(
      `week not named, ${what}: the heading, the chart's days and the kinds start there`,
      JSON.stringify(got) === JSON.stringify([want, its.length, exact(input)]),
      JSON.stringify({ got, want: [want, its.length, exact(input)] }),
    );
  }
  stubs.usage = null;
  stubs.weeks = null;
  await open('usage');
}

// The words of this week's band stand inside it, or not at all: on a Monday the
// band is one day, which is narrower than the words in a small window.
async function mondayWords() {
  const DAY = 86400000;
  const read = `(() => { const band = document.querySelector('#v3u-daily .v3u-weekband'), words = document.querySelector('#v3u-daily .v3u-axis-label');
    const b = band.getBoundingClientRect(), w = words && words.getBoundingClientRect();
    return { band: [b.left, b.right].map(Math.round), words: w ? [w.left, w.right].map(Math.round) : null, inside: !w || (w.left >= b.left - 0.5 && w.right <= b.right + 0.5) }; })()`;
  for (const n of [1, 3]) {
    const first = days[days.length - n];
    const next = new Date(Date.parse(first + 'T00:00:00Z') + 7 * DAY).toISOString().slice(0, 19) + 'Z';
    stubs.usage = { ...api, mode: 'live', quota: { ...q, week_start: first + 'T00:00:00Z', week_end: next } };
    for (const [w, hh] of [
      [1100, 720],
      [1440, 900],
      [390, 844],
    ]) {
      await h.viewport(w, hh);
      await open('usage');
      await sleep(500);
      const r = await E(read);
      h.check(`a week of ${n} day(s) at ${w}x${hh}: “This week” is inside its band or left out`, r.inside, JSON.stringify(r));
      // Where there is room the words stay.
      if (r.band[1] - r.band[0] >= 80) h.check(`...and said, the band being wide enough (${n}, ${w}x${hh})`, !!r.words, JSON.stringify(r));
      await h.shot(`week-${n}-${w}-${theme}`);
    }
  }
  stubs.usage = null;
  await h.viewport(1440, 900);
  await open('usage');
}

async function dayLabels() {
  // The days of the 14-day chart never touch.
  for (const [w, hh] of [
    [1440, 900],
    [1101, 720],
    [1100, 720],
    [800, 900],
    [412, 839],
  ]) {
    await h.viewport(w, hh);
    await sleep(500);
    const r = await E(`(() => {
      const b = [...document.querySelectorAll('#v3u-daily .v3u-day')].map((n) => ({ t: n.textContent, r: n.getBoundingClientRect() }));
      return { n: b.length, last: b[b.length - 1].t, gap: Math.min(...b.slice(1).map((x, i) => x.r.left - b[i].r.right)) };
    })()`);
    h.check(
      `the day labels at ${w}: every day named, apart, the last one too`,
      r.gap >= 3 && r.n === days.length && r.last.includes(String(Number(days[13].slice(8)))),
      JSON.stringify(r),
    );
    await E(`document.querySelector("#v3u-daily").scrollIntoView({ block: "start" })`);
    await h.shot(`usage-days-${theme}-${w}`);
  }
  await h.viewport(1512, 982);
  await sleep(400);
}

async function gaugeAtEveryWidth() {
  // What is wrong with the labels of the gauge as drawn: one over another, out
  // of the chart, or more than two rows of them.
  LABELS = `(svg, count = 5) => {
    const s = svg.getBoundingClientRect();
    const all = [...svg.querySelectorAll('.v3u-mark-label')].map((t) => [t.textContent, t.getBoundingClientRect()]);
    const why = all.filter(([, r]) => r.left < s.left - 0.5 || r.right > s.right + 0.5 || r.bottom > s.bottom + 0.5).map(([t]) => 'out: ' + t);
    all.forEach(([a, x], i) => all.slice(i + 1).forEach(([b, y]) => { if (x.left < y.right + 2 && y.left < x.right + 2 && x.top < y.bottom - 1 && y.top < x.bottom - 1) why.push(a + ' on ' + b); }));
    if (new Set(all.map(([, r]) => Math.round(r.top))).size > 2) why.push('more than two rows');
    if (all.length !== count) why.push(all.length + ' labels');
    return why.join(', ');
  }`;
  // What is wrong with the pins: one over another, out of the chart, moved from
  // a mark that had room, or moved and not joined to it.
  const PINS = `(svg, percent, count = 4) => {
    const num = (n, a) => Number(n.getAttribute(a));
    const pins = [...svg.querySelectorAll('.v3u-pin')];
    const lines = [...svg.querySelectorAll('line.v3u-mark')];
    const marks = lines.filter((l) => num(l, 'y2') - num(l, 'y1') > 20).map((l) => num(l, 'x1'));
    const why = [];
    if (pins.length !== count || marks.length !== count) return pins.length + ' pins, ' + marks.length + ' marks';
    pins.forEach((p, i) => {
      const x = num(p, 'cx'), y = num(p, 'cy'), r = num(p, 'r') + 1;
      if (x - r < -0.5 || x + r > num(svg, 'width') + 0.5 || y - r < 0) why.push('pin ' + i + ' out');
      if (i && x - num(pins[i - 1], 'cx') < 2 * r) why.push('pin ' + i + ' on the one before');
      if (Math.abs(x - marks[i]) > 0.5 && !lines.some((l) => Math.abs(num(l, 'x1') - x) < 0.5 && Math.abs(num(l, 'x2') - marks[i]) < 0.5 && num(l, 'y1') === y + num(p, 'r'))) why.push('pin ' + i + ' not joined');
      if (percent <= 100 && Math.abs(x - marks[i]) > 0.5) why.push('pin ' + i + ' moved within the budget');
    });
    return why.join(', ');
  }`;
  const swept = await E(`import('/v3/usage/charts.js').then((c) => {
    const why = ${LABELS}, pinsWhy = ${PINS}, host = document.querySelector('#v3u-gauge'), keep = [...host.childNodes], bad = [];
    let drawn = 0;
    // The chart is 274 px wide in a window of 360 px and under 1540 px in one of 1600 px.
    // The usual levels, then a week's own, one of them past the 108 % the scale holds anyway.
    for (const [alertMarks, sent, budgets] of [[undefined, 50, [390000000, 1333000000, 9999999]], [[60, 80, 130], 60, [390000000]]]) {
      const n = alertMarks ? alertMarks.length : 4;
      for (let width = 274; width <= 1540; width += 7) {
        for (const percent of [0, 4, 30, 50, 82, 90, 95, 100, 108, 115.5, 150, 250, 300, 800, 4000]) {
          for (const budget of budgets) {
            const svg = c.gauge({ width, used: (budget * percent) / 100, budget, alertsSent: [sent], alertMarks });
            host.replaceChildren(svg);
            drawn++;
            const w = [why(svg, n + 1), pinsWhy(svg, percent, n)].filter(Boolean).join(', ');
            if (w) bad.push(width + ' px, ' + percent + ' % of ' + n + ' levels: ' + w);
          }
        }
      }
    }
    host.replaceChildren(...keep);
    return { drawn, wrong: bad.length, first: bad.slice(0, 4) };
  })`);
  h.check(
    'the gauge at every width and share of the budget: no mark label or pin on another or out of the chart, two label rows at most',
    swept.drawn > 10000 && swept.wrong === 0,
    JSON.stringify(swept),
  );
}

async function farOverBudget() {
  // Far over the budget, on the page: each pin is the one under the pointer at its own centre.
  for (const times of [2.5, 8]) {
    stubs.usage = { ...api, mode: 'live', quota: { ...q, week_used: q.weekly_tokens * times, alerts_sent: [50, 75, 90, 100] } };
    for (const [w, hh] of [
      [360, 800],
      [1440, 900],
    ]) {
      await h.viewport(w, hh);
      await open('usage');
      await sleep(450);
      await E(`document.querySelector('#v3u-gauge').scrollIntoView({ block: 'center' })`);
      await sleep(80);
      const hit = await E(
        `[...document.querySelectorAll('#v3u-gauge .v3u-pin')].map((p) => { const r = p.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); const n = at && at.closest('[data-chart-tip]'); return n === p || (at && at.classList.contains('v3u-check')) ? parseInt(p.dataset.chartTip, 10) : null; })`,
      );
      h.check(
        `${times * 100} % of the budget at ${w}: each of the four pins can be pointed at`,
        JSON.stringify(hit) === '[50,75,90,100]',
        JSON.stringify(hit),
      );
      await h.shot(`usage-over-${theme}-${times * 100}-${w}`);
    }
  }
}

async function levelsOfTheWeek() {
  // The pins are the week's own alert levels, else the four usual ones; a level
  // an alert was sent at has one either way.
  for (const [what, marks, sent, want, used] of /** @type {[string, number[] | null, number[], string, number][]} */ ([
    ['levels of its own', [60, 80, 130], [80], '[[60,false],[80,true],[130,false]]', 0.7],
    ['no levels said, one sent at another', null, [80], '[[50,false],[75,false],[80,true],[90,false],[100,false]]', 0.85],
  ])) {
    stubs.usage = { ...api, mode: 'live', quota: { ...q, week_used: q.weekly_tokens * used, alert_marks: marks, alerts_sent: sent } };
    await open('usage');
    // A pin is held inside the chart whatever the scale; its mark's line is not.
    const got = await E(
      `(() => { const svg = document.querySelector('#v3u-gauge svg'); const w = Number(svg.getAttribute('width')); return { pins: [...svg.querySelectorAll('.v3u-pin')].map((p) => [parseInt(p.dataset.chartTip, 10), p.classList.contains('sent')]), lines: [...svg.querySelectorAll('line.v3u-mark')].filter((l) => l.getAttribute('y2') - l.getAttribute('y1') > 20).map((l) => Number(l.getAttribute('x1'))), w }; })()`,
    );
    h.check(
      `the gauge's marks, ${what}: each line in the chart, the sent pin marked`,
      got.lines.length === got.pins.length && got.lines.every((x) => x > 0 && x < got.w) && JSON.stringify(got.pins) === want,
      JSON.stringify(got),
    );
  }
  stubs.usage = null;
  await h.viewport(1512, 982);
}

async function markLabels() {
  await open('usage');
  const last = (await (await fetch(srv.base + 'api/v3/reports/weeks')).json()).weeks[0].week;
  for (const [hash, what] of [
    ['usage', 'the running week'],
    ['usage/' + last, 'a past week'],
  ]) {
    await h.viewport(1512, 982);
    await open('usage');
    if (hash !== 'usage') await E(`location.hash = '#/${hash}'`);
    await h.until(
      `document.querySelector('#section-usage .v3o-page').dataset.week === '${hash.slice(6)}' && !!document.querySelector('#v3u-gauge svg')`,
    );
    for (const w of [360, 412, 1100, 1600]) {
      await h.viewport(w, 900);
      await sleep(450);
      const r = await E(
        `(() => { const svg = document.querySelector('#v3u-gauge svg'); return { why: (${LABELS})(svg), words: [...svg.querySelectorAll('.v3u-mark-label')].map((t) => t.textContent) }; })()`,
      );
      h.check(
        `${what} at ${w}: the mark labels stand apart${w >= 1100 ? ', with their tokens' : ''}`,
        r.why === '' && (w < 1100 || r.words.filter((t) => t.includes(' · ')).length === 4),
        JSON.stringify(r),
      );
    }
  }
  await h.viewport(1512, 982);
  await open('usage');
}

async function windowSizes() {
  for (const [w, hh] of [
    [1280, 800],
    [1512, 982],
    [2560, 1440],
  ]) {
    await h.viewport(w, hh);
    await sleep(500);
    h.check(`Usage at ${w}x${hh}: no horizontal scrolling`, await noHScroll());
    const cuts = await cutRows();
    h.check(
      `Usage at ${w}x${hh}: a box that scrolls ends through a row and takes no room for a scroll bar`,
      cuts.length > 0 && cuts.every(([part, bar]) => part > 0.3 && part < 0.7 && bar === 'none'),
      JSON.stringify(cuts),
    );
    const wide = await E(
      `(() => { const s = document.querySelector('#v3u-daily svg'); const c = document.querySelector('#v3u-daily'); return Math.abs(s.getBoundingClientRect().width - c.clientWidth) <= 2; })()`,
    );
    h.check(`Usage at ${w}x${hh}: the chart takes the width of its box (drawn again after the resize)`, wide);
    if (w !== 1280) await h.shot(`usage-${theme}-${w}`);
  }
  await h.viewport(1512, 982);
  await shotTall('usage', 1512);
  await h.viewport(2560, 1440);
  await shotTall('usage', 2560);
  await h.viewport(1512, 982);
}

// The cards that share a row of the grid end level, every row spans the grid, and the stacked cards
// (kinds, bots, finished) have no blank block under their content: each ends where its last part does.
const CARD_ROWS = `(() => {
  const grid = document.querySelector('#section-usage .v3o-grid');
  const gridBox = grid.getBoundingClientRect();
  const cards = [...grid.querySelectorAll(':scope > .v3o-card')].map((c) => ({ id: c.id, box: c.getBoundingClientRect(), c }));
  const uneven = [];
  for (const a of cards) for (const b of cards) if (a.id < b.id && Math.abs(a.box.top - b.box.top) < 1 && Math.abs(a.box.bottom - b.box.bottom) > 1) uneven.push([a.id, b.id, Math.round(a.box.bottom - b.box.bottom)]);
  const full = new Set(['v3u-kinds-card', 'v3u-bots-card', 'v3u-finished-card']);
  const blank = cards
    .filter((k) => full.has(k.id))
    .map((k) => [k.id, Math.round(k.box.bottom - k.c.lastElementChild.getBoundingClientRect().bottom)])
    .filter(([, gap]) => gap > 20);
  const shortRow = [];
  for (const a of cards) {
    const row = cards.filter((b) => Math.abs(b.box.top - a.box.top) < 1);
    const right = Math.max(...row.map((b) => b.box.right));
    if (gridBox.right - right > 2) shortRow.push([a.id, Math.round(gridBox.right - right)]);
  }
  return { cards: cards.length, uneven, blank, shortRow };
})()`;

async function cardPairs() {
  for (const [w, hh] of [
    [1100, 720],
    [1440, 900],
    [1920, 1080],
  ]) {
    await h.viewport(w, hh);
    await open('usage');
    for (const week of ['the running week', 'the week before']) {
      if (week === 'the week before') await step('older');
      await sleep(300);
      const got = await E(CARD_ROWS);
      h.check(
        `Usage at ${w}x${hh}, ${week}: cards side by side end level, rows span the grid, and no blank block stands under any card`,
        got.cards >= 5 && !got.uneven.length && !got.blank.length && !got.shortRow.length,
        JSON.stringify(got),
      );
    }
  }
  await h.viewport(1512, 982);
  await open('usage');
}

// The numbers of Usage stand in line, to half a pixel: those of a column end together, and the last
// number of a row ends the same way from its card's edge in every table, the long ones too, so that
// tables one above another line up. "Tokens by kind" ends its rows with words: its columns only.
const NUMBER_ENDS = `(() => {
  const right = (cell) => { const r = document.createRange(); r.selectNodeContents(cell); return Math.max(...[...r.getClientRects()].map((q) => q.right)); };
  const spread = (xs) => Math.max(...xs) - Math.min(...xs);
  const out = { week: document.querySelector('#section-usage .v3o-page').dataset.week, tables: 0, long: 0, bent: [], ends: {} };
  for (const t of document.querySelectorAll('#section-usage table.v3o-table')) {
    if (!t.checkVisibility()) continue;
    const name = t.caption.textContent, wrap = t.parentElement, edge = t.closest('.v3o-card').getBoundingClientRect().right;
    out.tables++;
    if (wrap.classList.contains('tall') && wrap.scrollHeight > wrap.clientHeight + 1) out.long++;
    [...t.tHead.rows[0].cells].forEach((head, i) => {
      if (!head.classList.contains('num')) return;
      const ends = [...t.rows].map((tr) => tr.cells[i]).filter((c) => c && c.textContent).map(right);
      if (spread(ends) > 0.5) out.bent.push(name + ', ' + head.textContent + ': ' + spread(ends));
      if (i === t.tHead.rows[0].cells.length - 1) out.ends[name] = Math.round((edge - Math.max(...ends)) * 100) / 100;
    });
  }
  return out;
})()`;

async function numberEdges() {
  const last = (await (await fetch(srv.base + 'api/v3/reports/weeks')).json()).weeks[0].week;
  for (const [week, what, long, tail] of /** @type {[string, string, number, string][]} */ ([
    ['', 'the running week', 1, ', the long ones too'],
    [last, 'a past week', 0, ''],
  ])) {
    await h.viewport(1512, 982);
    await open('usage');
    if (week) await E(`location.hash = '#/usage/${week}'`);
    const shown = await h.until(
      `document.querySelector('#section-usage .v3o-page').dataset.week === '${week}' && !!document.querySelector('#v3u-daily-card table')`,
    );
    for (const w of [1100, 1440, 1920]) {
      await h.viewport(w, 900);
      await sleep(450);
      const r = await E(NUMBER_ENDS);
      const ends = Object.values(r.ends);
      h.check(
        `${what} at ${w}: the numbers of all tables end in line${tail}`,
        shown &&
          r.week === week &&
          r.tables >= 3 &&
          r.long >= long &&
          ends.length >= 2 &&
          r.bent.length === 0 &&
          Math.max(...ends) - Math.min(...ends) <= 0.5,
        JSON.stringify(r),
      );
    }
  }
  await h.viewport(1512, 982);
  await open('usage');
}

async function noBudget() {
  stubs.usage = { ...api, mode: 'live', quota: { ...api.quota, weekly_tokens: null, percent: null, alerts_sent: [], brake: false } };
  h.check('no budget: the page opens', await open('usage'));
  h.check(
    'no budget: "No budget set", no gauge and no alert marks',
    /No budget set/.test((await texts('#v3u-week .v3o-chip'))[0] || '') && (await count('#v3u-gauge')) === 0,
  );
  h.check('no budget: live data carries no demo label', await noDemoWords('usage'));
}

async function noTaskRows() {
  // A ledger with no task rows (every session of no task): the monitor sends an empty list, and an
  // older answer with "tasks": null (or no list at all) is read as empty too. The page still draws.
  for (const [what, tasks] of [
    ['an empty task list', []],
    ['"tasks": null', null],
    ['no task list at all', undefined],
  ]) {
    const stub = { ...api, mode: 'live', tasks };
    if (tasks === undefined) delete stub.tasks;
    stubs.usage = stub;
    h.check(`no task rows (${what}): the page opens`, await open('usage'));
    h.check(
      `no task rows (${what}): the status says no failed reading, the daily chart and the week are drawn`,
      (await E(`document.getElementById('live-text').textContent`)) !== 'Not updated' &&
        (await count('#v3u-daily svg')) >= 1 &&
        (await count('#v3u-week')) === 1,
    );
    h.check(
      `no task rows (${what}): the finished-tasks card and the top tasks say there is nothing to show`,
      (await count('#v3u-finished-card .v3o-empty-title')) === 1 &&
        (await count('#v3u-finished-card .v3o-empty-text')) === 0 &&
        (await count('#v3u-tasks-card .v3o-empty-text')) === 1 &&
        (await count('#v3u-finished-card tbody tr')) === 0 &&
        (await count('#v3u-tasks-card tbody tr')) === 0,
      JSON.stringify([await texts('#v3u-finished-card .v3o-empty-title'), await texts('#v3u-tasks-card .v3o-empty-text')]),
    );
  }
  const taskSad = await h.sadSlimes('#v3u-finished-card');
  h.check(
    'the finished-tasks card with nothing to chart draws the sad slime, at rest, under the pointer and after a click',
    taskSad.ok,
    taskSad.detail,
  );
  h.check('no task rows: no console error', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 3)));
}

// The answer as the server gives it when one command fails: its part empty, why
// under errors, and for the rows under error too.
const WHY = 'asys exited with code 1: ledger is locked';
const live = () => ({ ...api, mode: 'live' });
const noQuota = () => ({ ...live(), quota: null, errors: { quota: WHY } });
const noTasks = () => ({ ...live(), tasks: [], errors: { tasks: WHY } });
const noRows = () => ({ ...live(), rows: [], folders: {}, errors: { rows: WHY }, error: 'The usage ledger did not answer: ' + WHY });
// The next answer of the page that is open, as a poll or Refresh brings it.
const readNext = async (stub, drawn) => {
  stubs.usage = stub;
  await E(`document.querySelector('#tb-refresh').click()`);
  return h.until(drawn, 5000);
};

async function quotaUnavailable() {
  const added = exact(api.rows.filter((r) => week.includes(r.day)).reduce((n, r) => n + budgeted(r), 0));
  const said = async (when) => {
    const got = [await texts('#v3u-week .v3o-chip'), await texts('#v3u-week .v3o-note.warn'), await texts('#v3u-week-used')];
    h.check(
      `quota unavailable, ${when}: the budget is not known, not "No budget set", and the week is added up from the ledger`,
      got[0].join() === '–Budget not known' &&
        /^No budget state: asys exited/.test(got[1][0] || '') &&
        got[2][0] === added &&
        (await count('#v3u-gauge')) === 0,
      JSON.stringify(got),
    );
  };
  stubs.usage = noQuota();
  await open('usage');
  await said('from the start');
  stubs.usage = live();
  await open('usage');
  const good = (await count('#v3u-gauge svg')) === 1;
  h.check('a good reading, then the quota fails', good && (await readNext(noQuota(), `!document.querySelector('#v3u-gauge')`)));
  await said('after a good reading');
  await h.shot(`usage-no-quota-${theme}`);
}

async function tasksFail() {
  const unread = `document.querySelector('#v3u-finished-card .v3o-empty-title')?.textContent === 'The finished tasks could not be read'`;
  const said = async (when) => {
    const got = [await texts('#v3u-finished-card .v3o-empty-title'), await texts('#v3u-tasks-card .v3o-empty-text')];
    h.check(
      `tasks unavailable, ${when}: the finished tasks could not be read, not "No finished tasks yet"; the days are drawn`,
      got[0].join() === 'The finished tasks could not be read' &&
        got[1].join().includes(WHY) &&
        (await count('#v3u-finished-card tbody tr')) === 0 &&
        (await count('#v3u-daily svg')) >= 1,
      JSON.stringify(got),
    );
  };
  stubs.usage = noTasks();
  await open('usage');
  await said('from the start');
  stubs.usage = live();
  await open('usage');
  const good = (await count('#v3u-finished-card tbody tr')) > 0;
  h.check('a good reading, then the tasks fail', good && (await readNext(noTasks(), unread)));
  await said('after a good reading');
  await E(`document.querySelector('#v3u-finished-card').scrollIntoView({ block: 'center' })`);
  await h.shot(`usage-no-tasks-${theme}`);
}

// The running week of a page whose ledger did not answer.
const lostParts = () =>
  E(`(() => {
    const t = (sel) => [...document.querySelectorAll('#section-usage ' + sel)].map((n) => n.textContent.trim());
    const n = (sel) => document.querySelectorAll('#section-usage ' + sel).length;
    return {
      used: t('#v3u-week-used')[0], gauge: n('#v3u-gauge svg'), control: n('#v3u-week .v3w'),
      days: t('#v3u-daily-card :is(.v3o-empty-title, .v3o-empty-text)'), drawn: n('#v3u-daily svg'),
      kinds: t('#v3u-kinds-card .v3o-state'), finished: n('#v3u-finished-card tbody tr') > 0,
      tasks: n('#v3u-tasks-card tbody tr') > 0, above: n('.v3o-page > .v3o-note'),
    };
  })()`);
const lostWant = (more) => ({
  used: exact(api.quota.week_used),
  gauge: 1,
  control: 1,
  days: ['No numbers', 'The usage ledger did not answer: ' + WHY],
  drawn: 0,
  kinds: ['Not known'],
  finished: true,
  tasks: true,
  above: 0,
  ...more,
});
// What the two cards of a saved week read.
const savedCards = () => E(`[...document.querySelectorAll('#v3u-week, #v3u-daily-card')].map((n) => n.textContent)`);
const step = async (way) => {
  const before = await E(`document.querySelector('#section-usage .v3o-page').dataset.week`);
  await E(`document.querySelector('#section-usage [data-week-act="${way}"]').click()`);
  return h.until(
    `(() => { const p = document.querySelector('#section-usage .v3o-page'); return p.dataset.week !== '${before}' && p.dataset.state === 'ready' && !!p.querySelector('#v3u-daily-card'); })()`,
    5000,
  );
};
// The running week's row in the list of weeks.
const runningRow = async () => {
  await E(`document.querySelector('#section-usage [data-week-act="list"]').click()`);
  const cells = await texts('.v3w-opt[data-week=""] .v3w-cell');
  await E(`document.querySelector('#section-usage [data-week-act="list"]').click()`);
  return cells;
};
const daysLost = `!!document.querySelector('#v3u-daily-card .v3o-empty-title')`;
const told = `document.getElementById('live-text').textContent === 'Not updated'`;
// The colours a saved week is drawn in: its days' parts, its legend and its top bots.
const drawnColours = () =>
  E(`(() => {
    const of = (sel, name, prop) => [...new Set([...document.querySelectorAll('#section-usage ' + sel)].map((n) => name(n) + ' ' + getComputedStyle(n)[prop]))].sort();
    return {
      parts: of('#v3u-daily .v3u-seg', (n) => n.dataset.series, 'fill'),
      legend: of('.v3u-legend .v3u-sw', (n) => n.parentElement.textContent, 'backgroundColor'),
      bots: of('#v3u-bots .v3u-bar', (n) => n.closest('.v3u-row').dataset.chartTip.split('\\n')[0], 'fill'),
    };
  })()`);
// A reading in which each of the parts, the legend and the bots has more than one colour.
const severalOfEach = (drawn) => !!drawn && Object.values(drawn).every((list) => list.length > 1);
// The running week's answer with its bots' order turned round, so that the
// colours it gives a saved week are not those of that week's own ranks.
const turned = () => {
  const total = (bot) => api.rows.reduce((n, r) => n + (r.bot === bot ? budgeted(r) : 0), 0);
  const order = [...new Set(api.rows.map((r) => r.bot))].sort((a, b) => total(b) - total(a));
  return { ...live(), rows: api.rows.map((r) => ({ ...r, input: r.input + order.indexOf(r.bot) * 1e9 })) };
};

async function savedColoursStay() {
  // A page opened on this answer.
  const openOn = async (stub) => {
    stubs.usage = stub;
    await open('usage');
    await h.until(`!!document.querySelector('#section-usage #v3u-week .v3w')`);
  };
  const fails = async () => {
    const came = await readNext(noRows(), told);
    await sleep(300);
    return came;
  };
  await openOn(noRows());
  const unheard = (await step('older')) && (await drawnColours());
  await openOn(turned());
  const shown = (await step('older')) && (await drawnColours());
  const stale = await fails();
  const after = await drawnColours();
  h.check(
    'the ledger fails while a saved week is shown: its bots keep their colours',
    stale &&
      !!unheard &&
      severalOfEach(shown) &&
      JSON.stringify(shown) !== JSON.stringify(unheard) &&
      JSON.stringify(after) === JSON.stringify(shown),
    JSON.stringify({ stale, unheard, shown, after }),
  );
  await h.shot(`usage-no-rows-saved-week-${theme}`);
  await openOn(turned());
  const failed = await fails();
  const later = (await step('older')) && (await drawnColours());
  h.check(
    '...also in a saved week picked after the ledger failed',
    failed && !!shown && JSON.stringify(later) === JSON.stringify(shown),
    JSON.stringify({ failed, shown, later }),
  );
}

// With no report of the week's jobs and none of today, the jobs are in the rows
// that did not come.
async function jobsLost() {
  stubs.usage = { ...noRows(), jobs_week: null, jobs_today: [], jobs_pending: false };
  await open('usage');
  const said = await texts('#v3u-jobs-card .v3o-state');
  h.check(
    'the ledger fails with no report of jobs and none today: the top jobs are not known',
    said.join() === 'Not known' && (await count('#v3u-jobs-card tbody tr')) === 0,
    JSON.stringify(said),
  );
  await E(`document.querySelector('#v3u-jobs-card')?.scrollIntoView({ block: 'center' })`);
  await h.shot(`usage-no-rows-no-jobs-${theme}`);
}

async function ledgerFails() {
  const same = async (name, more) => {
    const got = await lostParts();
    h.check(name, JSON.stringify(got) === JSON.stringify(lostWant(more)), JSON.stringify(got));
  };
  stubs.usage = noRows();
  await open('usage');
  await h.until(`!!document.querySelector('#section-usage #v3u-week .v3w')`);
  await same('a ledger that fails from the start: the week, its control and the tasks stay; the days and the kinds say so');

  stubs.usage = live();
  await open('usage');
  await h.until(`!!document.querySelector('#section-usage #v3u-week .v3w')`);
  const older = await step('older');
  const saved = await savedCards();
  const stale = await readNext(noRows(), told);
  await sleep(300);
  const after = await savedCards();
  h.check(
    'the ledger fails while a saved week is shown: that week reads as before',
    older && stale && saved.length === 2 && JSON.stringify(after) === JSON.stringify(saved),
    JSON.stringify({ older, stale, saved, after }),
  );
  h.check('...the control leads back to the running week', (await step('newer')) && (await h.until(daysLost, 5000)));
  await same('a ledger that fails after a good reading: the week, its control and the tasks stay; the days and the kinds say so');
  await h.shot(`usage-no-rows-${theme}`);
  await shotTall('usage-no-rows');
  h.check('...a saved week is still picked', (await step('older')) && JSON.stringify(await savedCards()) === JSON.stringify(saved));
  await step('newer');

  const both = { ...noRows(), quota: null, errors: { rows: WHY, quota: WHY } };
  h.check('the budget fails too', await readNext(both, `!document.querySelector('#v3u-gauge')`));
  await same("with neither, the week's tokens and budget are not known, not 0", { used: '–', gauge: 0 });
  const chips = await texts('#v3u-week .v3o-chip');
  const row = await runningRow();
  h.check(
    '...in the card and in the list of weeks',
    chips.join() === '–Budget not known' && row.join() === '–,–,',
    JSON.stringify({ chips, row }),
  );
  await h.shot(`usage-no-rows-no-quota-${theme}`);

  h.check('the ledger answers again', await readNext(live(), `!!document.querySelector('#v3u-daily svg')`));
  h.check(
    '...and every part is drawn',
    (await count('#v3u-kinds-card tbody tr')) === 4 &&
      (await count('#v3u-gauge svg')) === 1 &&
      (await count('#section-usage .v3o-state')) === 0,
  );
  stubs.usage = noRows();
}

async function noAgentSystem() {
  stubs.usage = {
    ...stubs.usage,
    mode: 'off',
    error: 'The agent system is not connected: set work.asys.bin (and env) in the configuration.',
    errors: {},
  };
  await open('usage');
  h.check(
    'no agent system: says it is not connected',
    /not connected/i.test((await texts('#section-usage .v3o-empty-title'))[0] || '') &&
      (await count('#section-usage svg:not(.empty-slime svg)')) === 0,
  );
  h.check('no agent system: Usage says so once, under its own title', await saidOnce('usage', 'Usage'), await E(SAID('usage')));
  const offSad = await h.sadSlimes('#section-usage .v3o-empty');
  h.check(
    'the usage page without an agent system draws the sad slime, at rest, under the pointer and after a click',
    offSad.ok,
    offSad.detail,
  );
  await h.shot(`usage-off-${theme}`);
  stubs.usage = null;
}

async function daysInLocalTime() {
  // Days counted in UTC, said in local time.
  // In a zone east and one west: a day and a week say what they span there, and
  // a finished task is listed under the day it was counted in.
  const counted = days[10];
  stubs.usage = {
    ...api,
    tasks: ['23:30', '00:30'].map((at, i) => ({
      task: 'T-90' + i,
      input: 1,
      cache_write: 1,
      cache_read: 1,
      output: 1,
      calls: 1,
      done_at: `${counted}T${at}:00Z`,
    })),
  };
  for (const [zone, clock] of [
    ['Etc/GMT-13', '13:00'],
    ['Etc/GMT+10', '14:00'],
  ]) {
    await h.page('Emulation.setTimezoneOverride', { timezoneId: zone });
    await open('usage');
    await h.until(`!!document.querySelector('#section-usage .v3w-dates')`);
    const got = await E(`Promise.all([import('/app/util.js'), import('/v3/usage/ui.js')]).then(([u, ui]) => ({
      day: ui.dayLabel('${counted}'), span: u.daySpan('${counted}'), week: u.localSpan('${api.quota.week_start}', '${api.quota.week_end}'),
      hit: document.querySelector('#v3u-daily .v3u-hit[data-day="${counted}"]').dataset.chartTip.split('\\n')[1],
      title: document.querySelector('#section-usage .v3w-dates').title,
      listed: [...document.querySelectorAll('#v3u-finished-card tbody td:nth-child(2)')].map((c) => c.textContent),
      tips: [...document.querySelectorAll('#v3u-finished .v3u-dot')].map((d) => d.dataset.chartTip.split('\\n')[0])
    }))`);
    h.check(
      `in ${zone}: a day and the week say their span in local time`,
      got.hit === got.span && got.span.includes(' ' + clock + ' – ') && got.title === got.week && got.week.includes(' ' + clock + ' – '),
      JSON.stringify(got),
    );
    h.check(
      `in ${zone}: a finished task is listed under the day it was counted in`,
      got.listed.length === 2 &&
        got.listed.every((d) => d === got.day) &&
        got.tips.length === 2 &&
        got.tips.every((l) => l.endsWith(' · ' + got.day)),
      JSON.stringify(got),
    );
  }
  await h.page('Emulation.setTimezoneOverride', { timezoneId: '' });
  stubs.usage = null;
}

async function cadences() {
  h.check('System opens', await open('system'));
  h.check(
    'System is the current page in the rail',
    await E(`document.querySelector('.rail-link[aria-current="page"]').getAttribute('href') === '#/system'`),
  );
  h.check(
    'the demo data is labelled once, in the top bar, not again on the page',
    (await noDemoWords('system')) && (await texts('#work-chip'))[0] === 'Demo data',
  );
  const cad = await E(
    `[...document.querySelectorAll('.v3s-cad')].map((r) => r.dataset.cadence + ':' + r.dataset.stale + ':' + r.querySelector('.v3s-badge').textContent.replace(/^\\S\\s?/, '').trim())`,
  );
  h.check(
    'cadences: minute, hourly, daily and weekly, the overdue hourly one is Stale and the others On time',
    JSON.stringify(cad) === JSON.stringify(['minute:false:On time', 'hourly:true:Stale', 'daily:false:On time', 'weekly:false:On time']),
    JSON.stringify(cad),
  );
  const said = await texts('.v3s-cad-sum');
  h.check(
    'cadences: what each did is said in plain words, never key=value',
    said.every((t) => !t.includes('=')) && said.some((t) => /1 vault pass expired/.test(t)),
    JSON.stringify(said),
  );
  const stamps = await E(
    `document.querySelector('#section-system .v3o-page').textContent.match(/\\bUTC\\b|\\d\\d[/]\\d\\d[/]\\d{4}|\\dT\\d\\d:/g)`,
  );
  h.check('dates and times are written the one way, none in UTC or as raw stamps', stamps === null, JSON.stringify(stamps));
  h.check(
    'cadences: each says when it ran and what it did',
    (await texts('.v3s-cad-sum')).every((t) => t.length > 20) &&
      /^ran 3 h \d+ min ago/.test((await texts('.v3s-cad[data-cadence="hourly"] .v3s-cad-when'))[0]),
  );
}

async function deathsByClass() {
  // deaths
  // Counts and classes are the failure report's own; a class without a word of its own is shown by its text.
  const by = (await (await fetch(srv.base + 'api/v3/reports/failures')).json()).failures.by_class;
  const bars = await E(
    `[...document.querySelectorAll('#v3s-deaths-chart .v3u-row')].map((r) => r.querySelector('.v3u-rowlabel').textContent + ':' + r.querySelector('.v3u-rowvalue').textContent)`,
  );
  h.check(
    "deaths: a bar per cause class with the API's count",
    JSON.stringify(bars) ===
      JSON.stringify([`Environment:${by.env}`, `Model:${by.model}`, `Tool:${by.tool}`, `Grader:${by.grader}`, `Unknown:${by.unknown}`]) &&
      by.env > 0 &&
      by.grader > 0,
    JSON.stringify(bars),
  );
  await hover('#v3s-deaths-chart .v3u-row[data-chart-tip^="Environment"]');
  h.check(
    'hovering a bar shows the exact count and what the class means',
    new RegExp(`^Environment \\(env\\)\\n${by.env} failed in 7 days`).test((await tip()) || ''),
    String(await tip()),
  );
  h.check(
    "deaths: the list holds the API's deaths (none older than 7 days)",
    (await count('#v3s-deaths .v3s-deaths-table tbody tr')) === sys.deaths.items.length &&
      sys.deaths.items.length === Object.values(by).reduce((a, b) => a + b, 0),
  );
  h.check(
    '...with the cause class as a word',
    (await texts('#v3s-deaths .v3s-deaths-table tbody tr td:nth-child(5)')).every((t) =>
      /(Environment|Model|Tool|Grader|Other|Unknown)$/.test(t),
    ),
  );
}

async function vault() {
  // vault
  h.check(
    'vault: the pending requests, the passes and the failed revocation',
    (await count('#v3s-vault tr[data-request]')) === sys.vault.pending.length &&
      (await count('#v3s-vault tr[data-pass]:not([data-failed])')) === sys.vault.passes.length &&
      (await count('#v3s-vault tr[data-failed]')) === sys.vault.revoke_failed.length &&
      /Revocation not confirmed/.test((await texts('#v3s-vault .v3s-sub.bad'))[0] || ''),
  );
  h.check(
    '...which its heading and table say, with no sentence under them',
    sys.vault.revoke_failed.length > 0 &&
      (await count('#v3s-vault .v3o-note')) === 0 &&
      !/may still be valid/i.test((await texts('#v3s-vault'))[0]),
  );
  const left1 = await E(`document.querySelector('#v3s-vault .v3s-expiry').textContent`);
  h.check('vault: the expiry is a countdown', /^\d+:\d\d(:\d\d)?$/.test(left1), left1);
  await sleep(2300);
  const left2 = await E(`document.querySelector('#v3s-vault .v3s-expiry').textContent`);
  h.check('...and it runs', left2 !== left1, left1 + ' -> ' + left2);
}

async function logDenialsAndFeed() {
  // notifications
  const worded = sys.notifications.map((n) => n.text.replace('died (env)', 'died (environment)'));
  h.check(
    'notification log: one line per notification, newest first',
    (await count('#v3s-log li')) === sys.notifications.length &&
      JSON.stringify(await texts('#v3s-log .v3s-log-text')) === JSON.stringify(worded) &&
      (await E(
        `(() => { const t = [...document.querySelectorAll('#v3s-log time')].map((n) => Date.parse(n.title)); return t.every((v, i) => i === 0 || t[i - 1] >= v); })()`,
      )),
  );
  h.check('...each with its kind and its text', (await texts('#v3s-log li:first-child .v3s-log-text'))[0] === worded[0]);
  // denials, feed
  h.check('denials: the list', (await count('#v3s-denials tbody tr')) === sys.denials.length);
  feedShown = () => E(`(() => { const c = document.querySelector('#v3s-feed'); return !!c && c.getClientRects().length > 0; })()`);
  h.check(
    'feed: while it is fresh there is no card to say so',
    (await texts('#v3s-feed-status'))[0].endsWith('Fresh') && !(await feedShown()),
  );
}

async function systemSizes() {
  await h.audit('System');
  await h.shot(`system-${theme}`);
  for (const [w, hh] of [
    [1280, 800],
    [1512, 982],
    [2560, 1440],
  ]) {
    await h.viewport(w, hh);
    await sleep(500);
    h.check(`System at ${w}x${hh}: no horizontal scrolling`, await noHScroll());
    // With the list of each failure opened too: it is measured as it opens.
    await E(`document.querySelector('#v3s-deaths .v3s-each').open = true`);
    await sleep(300);
    const ends = await boxEnds('system');
    await E(`document.querySelector('#v3s-deaths .v3s-each').open = false`);
    h.check(
      `System at ${w}x${hh}: a box that scrolls ends after a whole row`,
      ends.length > 0 && ends.every((d) => d < 1.5),
      JSON.stringify(ends),
    );
    const stampsAt = await E(
      `[...document.querySelectorAll('#v3s-deaths .v3s-causes td.v3s-when time')].map((n) => [n.textContent, new Set([...n.querySelectorAll('.v3s-whole')].map((s) => s.offsetTop)).size])`,
    );
    h.check(
      `System at ${w}x${hh}: a cause's first and last time each stand on one line`,
      stampsAt.some(([s]) => s.includes(' ')) && stampsAt.every(([, lines]) => lines === 1),
      JSON.stringify(stampsAt),
    );
    if (w !== 1280) await h.shot(`system-${theme}-${w}`);
  }
  await h.viewport(1512, 982);
  await shotTall('system', 1512);
  await h.viewport(2560, 1440);
  await shotTall('system', 2560);
  await h.viewport(1512, 982);
}

async function unreadableStamp() {
  // a stamp nobody can read is a dash, not an empty cell
  stubs.system = {
    ...sys,
    mode: 'live',
    denials: [{ ...sys.denials[0], ts: 'soon' }],
    notifications: [{ ...sys.notifications[0], ts: 'soon' }],
  };
  await open('system');
  const dashes = [(await texts('#v3s-denials tbody td:first-child'))[0], (await texts('#v3s-log time'))[0]];
  h.check('a stamp that cannot be read is shown as a dash', JSON.stringify(dashes) === '["–","–"]', JSON.stringify(dashes));
  stubs.system = null;
  await open('system');
}

// Two columns, no card stretched, and the log across the page under both.
const logStandsUnder = (at) => at.columns === 2 && at.under >= 0 && at.under <= 20 && at.narrower <= 1 && at.blank <= 16 && at.tall < 2400;

async function columnsAndLog() {
  // the columns hold the short cards, each as tall as what it holds, and the log
  // stands across the page under both
  const layout = () =>
    E(`(() => {
    const grid = document.querySelector('.v3s .v3o-grid'), g = grid.getBoundingClientRect();
    const log = document.querySelector('#v3s-notifications').getBoundingClientRect();
    const cols = [...grid.querySelectorAll(':scope > .v3o-col')];
    const blank = Math.max(...[...grid.querySelectorAll('.v3o-card')].map((c) => { const s = getComputedStyle(c); return c.getBoundingClientRect().bottom - parseFloat(s.paddingBottom) - parseFloat(s.borderBottomWidth) - c.lastElementChild.getBoundingClientRect().bottom; }));
    const last = (c) => [...c.children].filter((x) => x.getClientRects().length).at(-1);
    return { columns: cols.length, under: Math.round(log.top - Math.max(...cols.map((c) => last(c).getBoundingClientRect().bottom))), narrower: Math.round(g.width - log.width), blank: Math.round(blank), tall: Math.round(g.height) };
  })()`);
  const many = (list, n) =>
    Array.from({ length: n }, (_, i) => ({ ...list[i % list.length], ...(list[i % list.length].job ? { job: 'J-' + (900 + i) } : {}) }));
  for (const [name, deaths, notes] of [
    ['both lists long', 90, 50],
    ['many deaths and a short log', 90, 2],
    ['a long log and no death', 0, 50],
  ]) {
    stubs.system = {
      ...sys,
      mode: 'live',
      deaths: { ...sys.deaths, items: many(sys.deaths.items, deaths) },
      notifications: many(sys.notifications, notes),
    };
    stubs.failures = { schema: 1, state: 'unavailable' };
    await open('system');
    for (const [w, hh] of [
      [1440, 900],
      [2560, 1440],
    ]) {
      await h.viewport(w, hh);
      await sleep(500);
      const at = await layout();
      h.check(
        `System at ${w}, ${name}: no card is stretched and the log stands across the page under both columns`,
        logStandsUnder(at),
        JSON.stringify(at),
      );
      if (w === 1440) await shotTall(`system-layout-${deaths}-${notes}`, w);
    }
    for (const [w, hh] of [
      [1100, 720],
      [412, 839],
    ]) {
      await h.viewport(w, hh);
      await sleep(500);
      await shotTall(`system-layout-${deaths}-${notes}`, w);
    }
    await h.viewport(1512, 982);
  }
  stubs.failures = null;
}

async function longCauses() {
  // long causes, long names and large numbers: no table is wider than its card
  const longCause =
    'exit 1: Ran 2673 tests in 812 seconds and three of them failed; the first was /srv/build/pond/workspaces/meadow-lantern-renderer/tests/test_a_very_long_name_of_a_check_that_goes_on_and_on.py with a timeout while waiting for the second service to answer' +
    ' and then the next check waited for the same answer'.repeat(12);
  fits = () =>
    E(
      `[...document.querySelectorAll('.section.is-current table.v3o-table')].filter((t) => t.scrollWidth > t.parentElement.clientWidth + 1 || t.parentElement.getBoundingClientRect().right > t.closest('section').getBoundingClientRect().right + 0.5).map((t) => t.caption.textContent + ' ' + t.scrollWidth + '>' + t.parentElement.clientWidth)`,
    );
  stubs.system = {
    ...sys,
    mode: 'live',
    deaths: { ...sys.deaths, items: sys.deaths.items.map((x, i) => (i === 0 ? { ...x, cause: longCause } : x)) },
    denials: [
      {
        ts: sys.generated_at,
        actor: 'meadow-lantern-renderer',
        rule: 'write-outside-the-worktree',
        detail: 'write to /srv/build/pond/workspaces/meadow-lantern-renderer/a_very_long_file_name_that_has_no_space_in_it.json',
      },
    ],
  };
  await open('system');
  await h.until(`!!document.querySelector('#v3s-deaths .v3s-each')`);
  await E(`document.querySelector('#v3s-deaths .v3s-each').open = true`);
  // 655 x 409 is what a 1440 x 900 window is at 220 % zoom
  for (const [w, hh] of [
    [655, 409],
    [1100, 720],
    [1101, 720],
    [1440, 900],
  ]) {
    await h.viewport(w, hh);
    await sleep(400);
    const wide = await fits();
    h.check(`System at ${w}: no table is wider than its card`, wide.length === 0, JSON.stringify(wide));
    const cause = await E(
      `(() => { const s = document.querySelector('#v3s-deaths .v3s-clamp'); const lh = parseFloat(getComputedStyle(s).lineHeight); return { lines: s.clientHeight / lh, more: s.scrollHeight > s.clientHeight + 1, tip: s.dataset.chartTip, width: s.clientWidth, overflow: getComputedStyle(s).webkitLineClamp }; })()`,
    );
    h.check(
      `System at ${w}: a long cause is at most two lines, ends with an ellipsis and is whole in the tooltip`,
      cause.lines <= 2.1 && cause.more && cause.overflow === '2' && cause.width >= 90 && cause.tip.endsWith(longCause),
      JSON.stringify({ ...cause, tip: cause.tip.length }),
    );
    await E(`document.querySelector('#v3s-deaths').scrollIntoView()`);
    const opened = await E(
      `(() => { const s = document.querySelector('#v3s-deaths .v3s-clamp'); s.click(); const r = [s.getAttribute('aria-expanded'), s.scrollHeight <= s.clientHeight + 1, s.textContent.length]; s.click(); return r; })()`,
    );
    h.check(
      `System at ${w}: the cause opened is whole`,
      opened[0] === 'true' && opened[1] && opened[2] === longCause.length,
      JSON.stringify(opened),
    );
    await h.shot(`system-long-${theme}-${w}`);
  }
}

// With no request waiting, the passes stand as far under the line that says so
// as a part stands under a table.
async function vaultWithNoneWaiting() {
  const was = stubs.system;
  stubs.system = { ...sys, mode: 'live', vault: { ...sys.vault, pending: [] } };
  await open('system');
  const gap = await E(`(() => {
    const note = document.querySelector('#v3s-vault .v3o-note');
    return note.nextElementSibling.getBoundingClientRect().top - note.getBoundingClientRect().bottom;
  })()`);
  h.check('vault: with no request waiting, the passes stand 18 px under that line', Math.abs(gap - 18) < 1, String(gap));
  await E(`document.querySelector('#v3s-vault').scrollIntoView()`);
  await h.shot(`system-vault-none-waiting-${theme}`);
  stubs.system = was;
  await open('system');
}

async function vaultOnAPhone() {
  // A phone: every waiting request is a block of labelled values, and how long it
  // has waited is in sight without scrolling sideways.
  const longNames = {
    ...sys.vault,
    pending: sys.vault.pending.map((p) => ({
      ...p,
      requester: 'meadow-lantern-renderer-of-the-pond',
      role: 'registry-read-of-the-pond-packages',
    })),
  };
  for (const [w, names] of [
    [412, 'usual'],
    [412, 'long'],
    [360, 'long'],
  ]) {
    stubs.system = { ...sys, mode: 'live', vault: names === 'long' ? longNames : sys.vault };
    await h.viewport(w, 839);
    await open('system');
    await sleep(400);
    const r = await E(`(() => {
      // One table for each who is waited for.
      const ts = [...document.querySelectorAll('#v3s-vault table')].filter((x) => x.caption.textContent === 'Pending vault requests');
      const waits = ts.flatMap((t) => [...t.querySelectorAll('tbody td[data-label="Waiting"]')]);
      const seen = (c) => { const b = c.getBoundingClientRect(); return b.width > 0 && b.right <= c.closest('table').parentElement.getBoundingClientRect().right + 0.5 && b.right <= innerWidth; };
      return { rows: waits.length, sideways: Math.max(...ts.map((t) => t.parentElement.scrollWidth - t.parentElement.clientWidth)), seen: waits.filter(seen).length, stacked: [...new Set(ts.map((t) => getComputedStyle(t.querySelector('tbody tr')).display))].join(), broken: ts.flatMap((t) => [...t.querySelectorAll('td .v3o-mono')]).filter((n) => n.getClientRects().length > 1).length };
    })()`);
    h.check(
      `the vault at ${w}, ${names} names: rows stacked, Waiting in sight with no sideways scrolling, no id broken over two lines`,
      !r.broken && r.rows === sys.vault.pending.length && r.rows > 0 && r.seen === r.rows && r.sideways <= 0 && r.stacked === 'grid',
      JSON.stringify(r),
    );
  }
  await E(`document.querySelector('#v3s-vault').scrollIntoView()`);
  await h.shot(`system-vault-${theme}-360`);
  await h.viewport(1512, 982);
  stubs.system = null;
}

async function longUsageTables() {
  const big = (n) => ({ input: n * 123456, cache_write: n * 234567, cache_read: n * 3456789, output: n * 45678, calls: n * 123 });
  stubs.usage = {
    ...api,
    mode: 'live',
    tasks: api.tasks.map((t) => ({ ...t, ...big(900) })),
    rows: api.rows.map((r) => ({ ...r, ...big(40), bot: r.bot === 'North' ? 'meadow-lantern-renderer-of-the-pond' : r.bot })),
  };
  await open('usage');
  for (const [w, hh] of [
    [655, 409],
    [1100, 720],
    [1101, 720],
    [1440, 900],
  ]) {
    await h.viewport(w, hh);
    await sleep(400);
    const wide = await fits();
    h.check(`Usage at ${w}: no table is wider than its card`, wide.length === 0, JSON.stringify(wide));
    await h.shot(`usage-long-${theme}-${w}`);
    await E(`document.querySelector('#v3u-tasks-card').scrollIntoView()`);
    await h.shot(`usage-long-tables-${theme}-${w}`);
  }
  await h.viewport(1512, 982);
  stubs.usage = null;
}

async function cadenceTurnsStale() {
  // a cadence that goes overdue while the page is open
  const ago = (s) => new Date(Date.now() - s * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
  stubs.system = {
    ...sys,
    mode: 'live',
    cadences: [
      { name: 'minute', last_run: ago(168), summary: 'reaped 0, woke 0', age_s: 168, due_after_s: 180, stale: false },
      ...sys.cadences.slice(1),
    ],
  };
  await open('system');
  h.check(
    'a cadence just inside its limit is On time',
    (await E(`document.querySelector('.v3s-cad[data-cadence="minute"]').dataset.stale`)) === 'false',
  );
  h.check(
    '...and turns Stale by itself when its limit passes while the page is open',
    await h.until(
      `document.querySelector('.v3s-cad[data-cadence="minute"]').dataset.stale === 'true' && /Stale/.test(document.querySelector('.v3s-cad[data-cadence="minute"] .v3s-badge').textContent)`,
      30000,
    ),
  );
}

// Answers aged as agent-sys ages them: every age and countdown moves with the clock, and a renewed
// pass counts from its new time. The failure report can grow, so that the page draws again.
async function answersThatAge() {
  const failed = await (await fetch(srv.base + 'api/v3/reports/failures')).json();
  const report = (more) => ({ ...failed, failures: { ...failed.failures, total: failed.failures.total + more } });
  const secondsSince = (t) => Math.round((Date.now() - t) / 1000);
  [pass, ...others] = sys.vault.passes.map((p) => p.pass);
  const began = Date.now();
  let reads = 0;
  renewal = /** @type {{ at: number, seconds: number } | null} */ (null);
  stubs.system = () => {
    reads++;
    const s = secondsSince(began);
    return {
      ...sys,
      mode: 'live',
      generated_at: iso(Date.now()),
      now: iso(Date.now()),
      cadences: sys.cadences.map((c) => ({ ...c, age_s: c.age_s + s })),
      vault: {
        ...sys.vault,
        passes: sys.vault.passes.map((p) => ({
          ...p,
          expires_in_s: p.pass === pass && renewal ? renewal.seconds - secondsSince(renewal.at) : p.expires_in_s - s,
        })),
      },
    };
  };
  stubs.failures = report(0);
  // The daily check's report stays as it was made, and its findings keep their dates: from one
  // answer to the next only the server's clock moves.
  checked = await (await fetch(srv.base + 'api/v3/reports/checks')).json();
  stubs.checks = () => ({ ...checked, now: iso(Date.now()) });
  return { total: failed.failures.total, report, reads: () => reads };
}

// A reading that says the same makes nothing younger.
async function agesCountOn() {
  const { total, report, reads } = await answersThatAge();
  await open('system');
  await h.until(`!!document.querySelector('#v3s-deaths .v3s-causes')`);
  // The moments the ages, the countdowns and the cadences count from.
  moments = () =>
    E(`({
    ages: [...document.querySelectorAll('#section-system [data-since]:not(.v3s-feedage)')].map((n) => Number(n.dataset.since)),
    ran: [...document.querySelectorAll('#section-system .v3s-cad')].map((r) => Number(r.dataset.ran)),
    ends: Object.fromEntries([...document.querySelectorAll('#section-system [data-until]')].map((n) => [n.dataset.end, Number(n.dataset.until)]))
  })`);
  // In milliseconds; an answer says its own time to the second only.
  near = (a, b) => Math.abs(a - b) <= 1500;
  same = (a, b, passes) =>
    a.ages.length === b.ages.length &&
    a.ages.every((v, i) => near(v, b.ages[i])) &&
    JSON.stringify(a.ran) === JSON.stringify(b.ran) &&
    passes.every((p) => near(a.ends[p], b.ends[p]));
  readAgain = async () => {
    await sleep(1500);
    const n = reads();
    await E(`document.querySelector('#tb-refresh').click()`);
    for (let i = 0; i < 100 && reads() === n; i++) await sleep(50);
    await sleep(400);
    return reads() > n;
  };
  drawnAgain = async (more) => {
    stubs.failures = report(more);
    await readAgain();
    return h.until(`document.querySelector('#v3s-deaths .v3o-card-sub').textContent.endsWith('· ${total + more} in all')`, 5000);
  };
  await sleep(500);
  first = await moments();
  await sleep(2500);
  const read = await readAgain();
  const unchanged = await moments();
  h.check(
    'a reading that says the same: ages, cadences and countdowns count on from the reading shown',
    read && first.ages.length > 0 && first.ran.length === 4 && others.length >= 1 && same(first, unchanged, [pass, ...others]),
    JSON.stringify({ read, first, unchanged }),
  );
  const redrawn = await drawnAgain(1);
  const after = await moments();
  h.check(
    '...and a later drawing (the report brings one) makes nothing younger',
    redrawn && same(first, after, [pass, ...others]),
    JSON.stringify({ redrawn, first, after }),
  );
}

async function renewedPass() {
  renewal = { at: Date.now(), seconds: 7200 };
  await readAgain();
  const renewed = await moments();
  const shownLeft = await E(`document.querySelector('#section-system [data-end="${pass}"]').textContent`);
  h.check(
    'a renewed pass counts from its new time, the rest as before',
    near(renewed.ends[pass], /** @type {{ at: number }} */ (renewal).at + 7200000) &&
      /^(2:00:00|1:59:\d\d)$/.test(shownLeft) &&
      same(first, renewed, others),
    JSON.stringify({ shownLeft, ends: renewed.ends, want: renewal.at + 7200000 }),
  );
  const redrawnRenewed = await drawnAgain(2);
  const kept = await moments();
  h.check(
    '...and keeps that time through a later drawing',
    redrawnRenewed && near(kept.ends[pass], /** @type {{ at: number }} */ (renewal).at + 7200000) && same(first, kept, others),
    JSON.stringify({ redrawnRenewed, ends: kept.ends, want: renewal.at + 7200000 }),
  );
}

async function keptCheckAnswer() {
  // The server keeps a report's answer for a while: it comes again as it was, under the server's
  // clock of that moment. Here the report is 3 hours old and its one finding over 5 hours.
  const flagged = Date.now() - (5 * 3600 + 7 * 60 + 20) * 1000;
  const finding = { kind: 'stalled', task: 'T-5', title: 'Export of receipts', coordinator: 'North', since: iso(flagged) };
  const kept = { ...checked, generated_at: iso(Date.now() - 3 * 3600000), checks: { ...checked.checks, findings: [finding] } };
  let ahead = 0;
  stubs.checks = () => ({ ...kept, now: iso(Date.now() + ahead) });
  const found = () =>
    E(`[...document.querySelectorAll('#v3s-checks [data-since]')].map((n) => ({ since: Number(n.dataset.since), shown: n.textContent }))`);
  const asFlagged = (ages) => ages.length === 1 && near(ages[0].since, flagged) && ages[0].shown === '5 h 7 min';
  await drawnAgain(3);
  const atFirst = await found();
  h.check(
    "the daily check's ages count to the server's clock, not to the time of its report",
    asFlagged(atFirst),
    JSON.stringify({ atFirst, flagged }),
  );
  await sleep(2500);
  const redrawnKept = await drawnAgain(4);
  const later_ = await found();
  h.check(
    "the daily check's ages count on when its kept answer comes again",
    redrawnKept && asFlagged(later_),
    JSON.stringify({ redrawnKept, later_, flagged }),
  );
  // A drawing puts a new grid beside the shown one, so it is seen even where it changes nothing.
  await E(`(() => {
    window.drawings = 0;
    new MutationObserver((all) => (window.drawings += all.flatMap((m) => [...m.addedNodes]).filter((n) => n.className === 'v3o-grid').length))
      .observe(document.querySelector('#section-system .v3s'), { childList: true });
  })()`);
  const readOnly = await readAgain();
  const drawings = await E('window.drawings');
  h.check(
    'a kept answer under a later clock of the same day draws nothing',
    readOnly && drawings === 0,
    JSON.stringify({ readOnly, drawings }),
  );
  ahead = 86400000;
  const newDay = iso(Date.now() + ahead).slice(0, 10);
  await readAgain();
  const lastDay_ = await E(`[...document.querySelectorAll('#v3s-checks .v3s-days li')].at(-1)?.dataset.day`);
  h.check(
    "...and once the server's clock is on a new day the row of days ends with it",
    lastDay_ === newDay && (await E('window.drawings')) > 0,
    JSON.stringify({ lastDay: lastDay_, newDay }),
  );
  stubs.failures = null;
  stubs.checks = null;
}

async function automationMissing() {
  stubs.system = {
    ...sys,
    mode: 'live',
    cadences: [],
    notifications: [],
    denials: null,
    deaths: { ...sys.deaths, partial: true },
    errors: { automation: 'asys exited with code 3: no such command: auto-status' },
    feed: { source: 'command', fresh_s: 3, interval_s: 5, error: 'the command exited with code 1: database is locked' },
  };
  await open('system');
  h.check(
    'automation state missing: cadences and log say "not available" with the reason, no card of denials, nothing invented',
    (await count('.v3s-cad')) === 0 &&
      (await count('#v3s-log li')) === 0 &&
      /Not available from agent-sys/.test((await texts('#v3s-cadences .v3o-empty-title'))[0] || '') &&
      /no such command/.test((await texts('#v3s-cadences .v3o-empty-text'))[0] || '') &&
      (await count('#v3s-denials')) === 0,
  );
  const sysSad = await h.sadSlimes('#v3s-cadences');
  h.check(
    'the System page card with nothing to show draws the sad slime, at rest, under the pointer and after a click',
    sysSad.ok,
    sysSad.detail,
  );
  h.check(
    '...the deaths from status are marked as the last 24 hours only',
    /last 24 hours/i.test((await texts('#v3s-deaths .v3o-note.warn'))[0] || ''),
  );
  h.check(
    'feed: a failing feed shows its card, Failing and its last error',
    (await feedShown()) &&
      (await texts('#v3s-feed-status'))[0].endsWith('Failing') &&
      /database is locked/.test((await texts('#v3s-feed-error'))[0]),
  );
  await h.shot(`system-unavailable-${theme}`);
}

async function cappedCounts() {
  // Capped counts and a death without a time, without the report.
  stubs.failures = { schema: 1, mode: 'live', state: 'unavailable', error: '', generated_at: sys.generated_at, failures: null };
  stubs.system = {
    ...sys,
    mode: 'live',
    deaths: {
      ...sys.deaths,
      total: null,
      capped: true,
      by_class: { env: 150, model: 50, tool: 0, grader: 0 },
      items: sys.deaths.items.map((x, i) => (i === 0 ? { ...x, ended_at: '' } : x)),
    },
  };
  await open('system');
  h.check(
    'capped counts say so: "200+" in the head and a "+" on each bar; no list to open without the report',
    /\b200\+ in all$/.test((await texts('#v3s-deaths .v3o-card-sub'))[0]) &&
      JSON.stringify(await texts('#v3s-deaths-chart .v3u-rowvalue')) === JSON.stringify(['150+', '50+', '0+', '0+']) &&
      (await count('#v3s-deaths .v3s-each')) === 0 &&
      (await count('#v3s-deaths .v3s-deaths-table tbody tr')) === sys.deaths.items.length,
    JSON.stringify([await texts('#v3s-deaths .v3o-card-sub'), await texts('#v3s-deaths-chart .v3u-rowvalue')]),
  );
  h.check(
    'a death without a time is a dash',
    (await texts('#v3s-deaths .v3s-deaths-table tbody tr:first-child td:first-child'))[0] === '–',
  );
  stubs.failures = null;
}

async function lateFeed() {
  // The stream is held on the loaded page, so that no newer news of the feed comes
  // after the old reading; the page reads again as it is shown again.
  stubs.system = null;
  await open('system');
  await E(`import('/app/store.js').then((m) => { m.holdForTest(true); return true; })`);
  stubs.system = { ...sys, mode: 'live', feed: { source: 'command', fresh_s: 400, interval_s: 5, error: '' } };
  await E(`location.hash = '#/usage'`);
  await h.until(`document.body.dataset.section === 'usage'`);
  await E(`location.hash = '#/system'`);
  h.check(
    'feed: a reading that is too old shows the card, Stale',
    (await h.until(`document.querySelector('#v3s-feed-status').textContent.endsWith('Stale')`, 15000)) && (await feedShown()),
    String(await texts('#v3s-feed-status')),
  );
  // A reading a few seconds short of the limit turns late on the page's own clock.
  stubs.system = { ...sys, mode: 'live', feed: { source: 'command', fresh_s: 24, interval_s: 5, error: '' } };
  await E(`location.hash = '#/usage'`);
  await h.until(`document.body.dataset.section === 'usage'`);
  await E(`location.hash = '#/system'`);
  const early =
    (await h.until(`(document.querySelector('#v3s-feed-status')?.textContent || '').endsWith('Fresh')`, 8000)) && !(await feedShown());
  const came = await h.until(`document.querySelector('#v3s-feed').getClientRects().length > 0`, 15000);
  h.check(
    '...and the card comes by itself when the feed turns late on an open page',
    early && came && (await texts('#v3s-feed-status'))[0].endsWith('Stale'),
    JSON.stringify({ early, came, status: await texts('#v3s-feed-status') }),
  );
  await E(`import('/app/store.js').then((m) => { m.holdForTest(false); return true; })`);
}

async function agentSystemFails() {
  stubs.system = {
    schema: 1,
    mode: 'live',
    generated_at: sys.generated_at,
    cadences: [],
    notifications: [],
    deaths: { window_days: 7, partial: false, items: [], by_class: { env: 0, model: 0, tool: 0, grader: 0 } },
    vault: { pending: [], passes: [], revoke_failed: [] },
    denials: [],
    feed: {},
    errors: { status: 'asys exited with code 1: no database' },
    error: 'agent-sys did not answer: asys exited with code 1: no database',
  };
  await open('system');
  h.check(
    'agent-sys that fails: the error is shown and nothing is made up',
    /no database/.test((await texts('#section-system .v3o-note.bad'))[0] || '') &&
      (await count('#v3s-vault tr[data-pass]')) === 0 &&
      (await count('.v3s-cad')) === 0,
  );
  stubs.system = {
    ...stubs.system,
    mode: 'off',
    feed: { source: 'off' },
    errors: {},
    error: 'The agent system is not connected: set work.asys.bin (and env) in the configuration.',
  };
  await open('system');
  h.check(
    'no agent system: System says so once, under its own title',
    (await E(`!!document.querySelector('#section-system .v3o-empty')`)) && (await saidOnce('system', 'System')),
    await E(SAID('system')),
  );
  await h.shot(`system-off-${theme}`);
  stubs.system = null;
}

async function quietServer() {
  // A second server where nothing changes but the reading of its feed, every 3 s
  // (less than a heartbeat's 5 s, so a late word of a reading shows).
  const every = 3;
  const cmd = path.join(h.work, 'quiet-feed');
  writeFileSync(cmd, '#!/bin/sh\necho \'{"schema":1}\'\n');
  chmodSync(cmd, 0o755);
  quiet = await h.serve(bin, [
    '-config',
    h.writeConfig('quiet', {
      version: 1,
      source: { orcaCommand: path.join(h.work, 'no-such-orca'), botsDir: path.join(h.work, 'bots') },
      bots: [{ id: 'a', name: 'A' }],
      work: { command: [cmd], interval: every },
    }),
    '-no-containers',
  ]);
  await h.page('Page.navigate', { url: quiet.base + '#/system' });
  h.check("quiet server: the feed's card has an age", await h.until(`!!document.querySelector('#section-system .v3s-feedage')`, 20000));
  await sleep(2000);
  // From here the page's requests get no answer: the stream alone tells it.
  await E(`window.fetch = () => new Promise(() => {})`);
  await E(`window.__age = document.querySelector('#section-system .v3s-feedage')`);
  const ages = [];
  for (let i = 0; i < 80; i++) {
    ages.push(await E(`(Date.now() - Number(document.querySelector('#section-system .v3s-feedage').dataset.since)) / 1000`));
    await sleep(250);
  }
  const oldest = Math.max(...ages);
  h.check(
    `quiet server: for 20 s the age of the last reading stays within ${every} + 2 s (at most ${oldest.toFixed(1)} s)`,
    oldest <= every + 2,
  );
  h.check('...without drawing the card again', await E(`window.__age === document.querySelector('#section-system .v3s-feedage')`));
  await h.stopChild(quiet.child);
}

const stamp = (t) => new Date(t).toISOString().slice(0, 19) + 'Z';

// The 14 days of the invented work system: its workers run in folders below its work folder, named in
// the ledger in full. Most tokens are theirs; one coordinator's folder stands there too.
// Returns the start of this week.
function inventedLedger(user, workSystem) {
  DAY_MS = 86400000;
  dayOf = (t) => new Date(t).toISOString().slice(0, 10);
  today = Date.parse(dayOf(Date.now()) + 'T00:00:00Z');
  const weekStart = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY_MS;
  const tokens = (n) => ({
    input: Math.round(n * 0.05),
    cache_write: n - Math.round(n * 0.05) - Math.round(n * 0.3),
    cache_read: n * 6,
    output: Math.round(n * 0.3),
    calls: 3,
  });
  const ledgerName = (folder) => folder.replace(/[^A-Za-z0-9]/g, '-');
  const workPrefix = ledgerName(path.join(workSystem, 'work')) + '-';
  lead = workPrefix + 'atlas-lead';
  const folderOf = (project, i) => workPrefix + project + '-t' + i;
  // The fourth is a project's folder outside the work system, with a worktree of
  // it. The work system names every folder and says its kind; a bot's helper
  // folder and its worktree are the bot's, the last folder is of no bot.
  const repo = ledgerName(path.join(user, 'Documents', 'work', 'pond-app'));
  const bot = (b, name, n) => [b, name, 'bot', n];
  const named = [
    [lead, 'atlas', 'project', 1_300_000],
    bot('North', 'North', 950_000),
    bot('North--claude-worktrees-t1', 'North', 30_000),
    bot('Harbor', 'Harbor', 700_000),
    bot('Harbor-Watch', 'Harbor', 150_000),
    [repo, 'pond-app', 'project', 270_000],
    [repo + '--claude-worktrees-t1', 'pond-app', 'project', 180_000],
    bot('Orchestrator', 'Orchestrator', 200_000),
    bot('Cartographer', 'Cartographer', 100_000),
    ['stray', 'other folders', 'other', 20_000],
  ];
  const workersOn = (i) =>
    [0, 1, 2].map((n) => [
      folderOf(['atlas', 'ledger', 'lantern'][n], i * 3 + n),
      n === 2 ? 'other folders' : ['atlas', 'ledger'][n],
      n === 2 ? 'other' : 'project',
      5_500_000 + ((i + n) % 4) * 2_300_000,
    ]);
  ledger = [];
  for (let i = 0; i < 14; i++) {
    const day = dayOf(today - (13 - i) * DAY_MS);
    const rows = [
      ...named.map(([b, name, kind, n]) => [b, name, kind, n + (i % 3) * 40_000]),
      ...workersOn(i),
      ['worker:J-3', 'other folders', 'other', 60_000],
    ];
    ledger.push(...rows.map(([b, name, kind, n]) => ({ day, bot: b, name, kind, ...tokens(n) })));
  }
  isWorkerRow = (r) => r.bot.startsWith('worker:') || (r.bot.startsWith(workPrefix) && r.bot !== lead);
  sumOf = (rows) => rows.reduce((n, r) => n + budgeted(r), 0);
  thisWeek = ledger.filter((r) => r.day >= dayOf(weekStart));
  return weekStart;
}

// The saved week before, which the 14 days hold: the same rows.
function inventedPastWeek(weekStart) {
  oldStart = weekStart - 7 * DAY_MS;
  oldKey = dayOf(oldStart);
  oldRows = ledger.filter((r) => r.day >= oldKey && r.day < dayOf(weekStart));
  const perBot = new Map();
  for (const r of oldRows)
    perBot.set(r.bot, { bot: r.bot, name: r.name, kind: r.kind, tokens: (perBot.get(r.bot)?.tokens || 0) + budgeted(r) });
  const topBots = [...perBot.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 5);
  oldUsed = sumOf(oldRows);
  const oldUsage = {
    metric: 'input+cache_write+output',
    week_used: oldUsed,
    weekly_tokens: 390_000_000,
    budget_state: 'set',
    percent: Math.round(oldUsed / 390_000) / 10,
    reached_100_at: null,
    alerts_sent: [50],
    alert_marks: [50, 75, 90, 100],
    complete: true,
    top_bots: topBots,
    other_bots_tokens: oldUsed - topBots.reduce((n, b) => n + b.tokens, 0),
    top_tasks: [],
    top_jobs: [],
  };
  const oldWeek = (usage) => ({
    schema: 1,
    weeks_not_shown: 0,
    weeks: [
      {
        week: oldKey,
        week_start: stamp(oldStart),
        week_end: stamp(weekStart),
        saved_at: stamp(weekStart),
        origin: 'saved',
        usage,
        failures: null,
        checks: null,
      },
    ],
  });
  return { oldUsage, oldWeek };
}

// What the invented asys answers: the rows, the quota of the week and the saved week.
function inventedAnswers(weekStart) {
  const { oldUsage, oldWeek } = inventedPastWeek(weekStart);
  return {
    rows: { rows: ledger },
    quota: {
      weekly_tokens: 390_000_000,
      metric: 'input+cache_write+output',
      week_used: sumOf(thisWeek),
      alerts_sent: [],
      brake: false,
      week_start: stamp(weekStart),
      week_end: stamp(weekStart + 7 * DAY_MS),
    },
    weeks: oldWeek(oldUsage),
    week: oldWeek({ ...oldUsage, rows: oldRows, tasks: [] }),
  };
}

// An invented asys that gives the answers; returns its path.
function inventedAsys(answers) {
  for (const [name, body] of Object.entries(answers)) writeFileSync(path.join(h.work, 'crew-' + name + '.json'), JSON.stringify(body));
  const crewAsys = path.join(h.work, 'crew-asys');
  writeFileSync(
    crewAsys,
    `#!/bin/sh
D='${h.work}'
case "$*" in
  "usage report --json --by day,bot"*) cat "$D/crew-rows.json";;
  "usage report --json --by task"*) echo '{"rows":[]}';;
  "auto quota"*) cat "$D/crew-quota.json";;
  "auto status"*) echo '{"schema":1,"reports":1}';;
  "report weeks --json --week"*) for k; do :; done; [ -f "$D/crew-week-$k.json" ] && cat "$D/crew-week-$k.json" || cat "$D/crew-week.json";;
  "report weeks --json") cat "$D/crew-weeks.json";;
  *) echo '{"schema":1}';;
esac
`,
  );
  chmodSync(crewAsys, 0o755);
  return crewAsys;
}

// A server over the invented work system, one of its bots under a name of the configuration.
async function inventedWorkSystem() {
  const user = path.join(h.work, 'home');
  const workSystem = path.join(user, 'pond', 'worksys');
  mkdirSync(workSystem, { recursive: true });
  const crewAsys = inventedAsys(inventedAnswers(inventedLedger(user, workSystem)));
  crew = await h.serve(bin, [
    '-config',
    h.writeConfig('crew', {
      version: 1,
      source: { orcaCommand: path.join(h.work, 'no-such-orca'), botsDir: path.join(h.work, 'bots') },
      // A configured name of its own, which both views show for the work system's.
      bots: [
        { id: 'lead', name: 'Lead', folder: path.join(workSystem, 'work', 'atlas', 'lead') },
        { id: 'harbor', name: 'Harbor Desk', parent: 'lead' },
      ],
      work: { asys: { bin: crewAsys, env: { ASYS_HOME: workSystem } } },
    }),
    '-no-containers',
  ]);
}

// The readings of the invented work system's Usage page, for this week and the past one.
function defineWorkersPageReaders() {
  crewOpen = async (sub) => {
    await h.page('Page.navigate', { url: crew.base + '?t=' + Date.now() + '#/usage' + sub });
    return h.until(
      `!document.documentElement.hasAttribute('data-veil') && document.querySelector('#section-usage .v3o-page')?.dataset.state === 'ready' && document.querySelector('#section-usage .v3o-page').dataset.week === '${sub.slice(1)}' && !!document.querySelector('#v3u-daily .v3u-seg')`,
      20000,
    );
  };
  legend = () =>
    E(
      `[...document.querySelectorAll('#v3u-daily-card .v3u-legend li:not(.v3u-pace-label)')].map((n) => n.textContent + ' ' + n.querySelector('i').classList[1])`,
    );
  column = (label) =>
    E(
      `(() => { const i = [...document.querySelectorAll('#v3u-daily-card thead th')].findIndex((t) => t.textContent === ${JSON.stringify(label)}); return i < 0 ? null : document.querySelector('#v3u-daily-card tfoot tr').children[i].textContent; })()`,
    );
  footTotal = () => E(`document.querySelector('#v3u-daily-card tfoot td:last-child').textContent`);
  noFolder = () => E(`!document.querySelector('#section-usage').innerHTML.includes('worksys-work')`);
  // What the table of the days says of one day, by series.
  dayCells = (day) =>
    E(
      `(() => { const heads = [...document.querySelectorAll('#v3u-daily-card thead th')].map((t) => t.textContent); const tr = document.querySelector('#v3u-daily-card tbody tr[data-day="${day}"]'); return tr ? heads.slice(1).map((h, i) => [h, tr.children[i + 1].textContent]) : null; })()`,
    );
  crewShots = async (name) => {
    for (const w of [1440, 1100]) {
      await h.viewport(w, 2000);
      await E(`document.querySelector('.section.is-current .section-body').scrollTop = 0`);
      await h.move(5, 5, 1);
      await sleep(500);
      h.check(`${name} at ${w}: no horizontal scrolling`, await noHScroll());
      await h.shot(`${name}-${theme}-${w}`);
    }
    await h.viewport(1512, 982);
    await sleep(300);
  };
}

async function theWorkersBarsUnderThePointer() {
  const crewDay = dayOf(today);
  await hover(`#v3u-daily .v3u-seg[data-day="${crewDay}"][data-series="__workers"]`);
  h.check(
    "...hovering the workers' bar gives their exact number of that day",
    ((await tip()) || '').startsWith('Workers · ') &&
      ((await tip()) || '').includes(exact(sumOf(ledger.filter((r) => r.day === crewDay && isWorkerRow(r))))),
    String(await tip()),
  );
  await hover(`#v3u-daily .v3u-seg[data-day="${crewDay}"][data-series="Other folders"]`);
  h.check(
    '...hovering the bar of "Other folders" gives its exact number of that day',
    ((await tip()) || '').startsWith('Other folders · ') &&
      ((await tip()) || '').includes(exact(sumOf(ledger.filter((r) => r.day === crewDay && r.bot === 'stray')))),
    String(await tip()),
  );
}

async function workersThisWeek() {
  defineWorkersPageReaders();
  h.check('invented workers: Usage opens', await crewOpen(''));
  series = ['Lead s0', 'North s1', 'Harbor Desk s2', 'pond-app s3', 'Workers s4', 'Other bots s6', 'Other folders s5'];
  h.check(
    '...the biggest bots, the workers in the demo\'s colour, the rest as one and "Other folders"',
    JSON.stringify(await legend()) === JSON.stringify(series),
    JSON.stringify(await legend()),
  );
  const of = (...bots) => exact(sumOf(ledger.filter((r) => bots.includes(r.bot))));
  h.check(
    "...a bot's column holds its helper folder and worktree too",
    (await column('Harbor Desk')) === of('Harbor', 'Harbor-Watch') && (await column('North')) === of('North', 'North--claude-worktrees-t1'),
    JSON.stringify([await column('Harbor Desk'), await column('North')]),
  );
  h.check(
    '..."Other folders" holds the folders of no bot',
    (await column('Other folders')) === of('stray'),
    String(await column('Other folders')),
  );
  h.check("...no worker's folder is named anywhere on the page", await noFolder());
  const workerTotal = sumOf(ledger.filter(isWorkerRow));
  h.check(
    '...the column "Workers" holds all workers of the 14 days',
    (await column('Workers')) === exact(workerTotal) && workerTotal > 0.8 * sumOf(ledger),
    JSON.stringify([await column('Workers'), exact(workerTotal)]),
  );
  h.check(
    '...the coordinator below the work folder keeps its own',
    (await column('Lead')) === exact(sumOf(ledger.filter((r) => r.bot === lead))),
    String(await column('Lead')),
  );
  h.check(
    '..."Other bots" holds only the other bots',
    (await column('Other bots')) === of('Orchestrator', 'Cartographer'),
    String(await column('Other bots')),
  );
  h.check(
    '...the 14 days and the week total what the ledger does',
    (await footTotal()) === exact(sumOf(ledger)) && (await texts('#v3u-week-used'))[0] === exact(sumOf(thisWeek)),
    JSON.stringify([await footTotal(), await texts('#v3u-week-used')]),
  );
  await chartVsTable('invented workers');
  await theWorkersBarsUnderThePointer();
  sameDay = dayOf(oldStart + 2 * DAY_MS);
  running = await dayCells(sameDay);
  await crewShots('usage-workers');
}

async function workersInAPastWeek() {
  h.check('invented workers: the past week opens', await crewOpen('/' + oldKey));
  h.check('...with the same series and colours', JSON.stringify(await legend()) === JSON.stringify(series), JSON.stringify(await legend()));
  const saved = await dayCells(sameDay);
  h.check(
    '...and one day reads the same in both views, series by series and in total',
    !!running &&
      running.length === series.length + 1 &&
      running.every(([, n]) => n !== '0') &&
      JSON.stringify(running) === JSON.stringify(saved),
    JSON.stringify([sameDay, running, saved]),
  );
  oldWorkers = sumOf(oldRows.filter(isWorkerRow));
  h.check(
    '...the column "Workers" holds all workers of that week, and the week its total',
    (await column('Workers')) === exact(oldWorkers) &&
      (await footTotal()) === exact(oldUsed) &&
      (await texts('#v3u-week-used'))[0] === exact(oldUsed),
    JSON.stringify([await column('Workers'), exact(oldWorkers), await footTotal(), exact(oldUsed)]),
  );
}

async function pastTopBots() {
  const bots = await E(
    `[...document.querySelectorAll('#v3u-bots-card tbody tr')].map((r) => [r.dataset.name, Number(r.children[1].textContent.replace(/,/g, ''))])`,
  );
  h.check(
    '...the top bots name the workers once, with all of them, the bots keep their places, and it still totals the week',
    JSON.stringify(bots.map((b) => b[0])) === JSON.stringify(['Workers', 'Lead', 'North', 'Harbor Desk', 'pond-app', 'Other bots']) &&
      bots[0][1] === oldWorkers &&
      bots.reduce((n, b) => n + b[1], 0) === oldUsed,
    JSON.stringify(bots),
  );
  const offTable = [];
  for (const [name, n] of bots.slice(0, -1)) if ((await column(name)) !== exact(n)) offTable.push([name, n, await column(name)]);
  h.check(
    '...each name once, with the sum its column in the table of the days has',
    new Set(bots.map((b) => b[0])).size === bots.length && offTable.length === 0,
    JSON.stringify(offTable),
  );
  h.check(
    '...their bar has the same colour',
    await E(
      `(() => { const bar = document.querySelector('#v3u-bots .v3u-row[data-chart-tip^="Workers"]'); return !!bar && !!bar.querySelector('.s4'); })()`,
    ),
  );
  h.check("...and no worker's folder is named", await noFolder());
  await crewShots('usage-workers-past');
}

function writeSavedWeek(saved, key, usage) {
  const doc = JSON.parse(saved);
  doc.weeks[0].week = key;
  doc.weeks[0].week_start = key + 'T00:00:00Z';
  doc.weeks[0].week_end = new Date(Date.parse(key + 'T00:00:00Z') + 7 * DAY_MS).toISOString().replace('.000Z', 'Z');
  Object.assign(doc.weeks[0].usage, usage);
  writeFileSync(path.join(h.work, `crew-week-${key}.json`), JSON.stringify(doc));
}

function manyBotsUsage() {
  const bots = Array.from({ length: 10 }, (_, i) => ({
    bot: 'bot-' + i,
    name: 'Bot ' + (i + 1),
    kind: 'bot',
    tokens: 9_000_000 - i * 400_000,
  }));
  const rows = Array.from({ length: 12 }, (_, i) => ({
    day: '2026-12-01',
    bot: 'bot-' + i,
    name: 'Bot ' + (i + 1),
    kind: 'bot',
    input: 9_000_000 - i * 400_000,
    cache_write: 0,
    output: 0,
    cache_read: 0,
  }));
  return { rows, top_bots: bots, other_bots_tokens: 3_000_000 };
}

// A saved week as the live ones are: up to ten bots and the others, far higher than the four kinds
// that stood beside them, and weeks whose bots are empty or not known. No card of the week, nor of the
// running one, has a blank block under its content, at any width.
async function pastWeeksWithManyBots() {
  const saved = readFileSync(path.join(h.work, 'crew-week.json'), 'utf8');
  const openSaved = async (key) => {
    await h.page('Page.navigate', { url: crew.base + '?t=' + Date.now() + '#/usage/' + key });
    return h.until(
      `!document.documentElement.hasAttribute('data-veil') && document.querySelector('#section-usage .v3o-page')?.dataset.state === 'ready' && document.querySelector('#section-usage .v3o-page').dataset.week === '${key}' && !!document.querySelector('#v3u-bots-card')`,
      20000,
    );
  };
  const cases = /** @type {[string, string, object, number][]} */ ([
    ['2026-11-30', 'a saved week of ten bots and the others', manyBotsUsage(), 11],
    ['2026-11-23', 'a saved week with no bots to rank', { rows: [], top_bots: [], other_bots_tokens: 0 }, 0],
    ['2026-11-16', 'a saved week whose bots are not known', { top_bots: null, other_bots_tokens: null }, 0],
  ]);
  for (const [key, what, usage, listed] of cases) {
    writeSavedWeek(saved, key, usage);
    for (const [w, hh] of [
      [1100, 720],
      [1440, 900],
      [1920, 1080],
    ]) {
      await h.viewport(w, hh);
      const opened = await openSaved(key);
      await sleep(300);
      const got = await E(CARD_ROWS);
      const rows = await count('#v3u-bots-card tbody tr');
      h.check(
        `Usage at ${w}x${hh}, ${what}: no blank block stands under any card, rows span the grid, and cards of a row end level`,
        opened && rows === listed && got.cards >= 5 && !got.uneven.length && !got.blank.length && !got.shortRow.length,
        JSON.stringify({ opened, ...got, rows }),
      );
      if (listed > 5 && w === 1440) await h.shot(`usage-ten-bots-${theme}`);
    }
  }
  await h.viewport(1512, 982);
  await h.stopChild(crew.child);
}

async function wholeRun() {
  h.check('no console error, exception or CSP violation in the whole run', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
  const foreign = requests.filter(
    (u) =>
      !u.startsWith(srv.base) &&
      !u.startsWith(quiet.base) &&
      !u.startsWith(crew.base) &&
      !u.startsWith('data:') &&
      !u.startsWith('blob:') &&
      !u.startsWith('about:'),
  );
  h.check('no request to any host but the app', requests.length > 20 && foreign.length === 0, JSON.stringify(foreign.slice(0, 5)));
}

async function theWeekOnUsage() {
  await firstVisit();
  await slowWeekList();
  await theRail();
  await weekAgainstBudget();
  await gaugeTooltips();
  await daysStackedByBot();
  await barTooltips();
  await tableUnderTheBars();
  await paceLabel();
  await paceAndNumbers();
  await paceLetsThePointerThrough();
  await tablesAndFolders();
  await keyboardAndCacheSwitch();
  await fourKinds();
  await finishedTasks();
  await topTasksAndJobs();
  await anotherWeek();
  await weekNotNamed();
  await mondayWords();
  await dayLabels();
  await gaugeAtEveryWidth();
  await farOverBudget();
  await levelsOfTheWeek();
  await markLabels();
  await windowSizes();
  await cardPairs();
  await numberEdges();
}

async function usageWithSomethingMissing() {
  await noBudget();
  await noTaskRows();
  await quotaUnavailable();
  await tasksFail();
  await savedColoursStay();
  await jobsLost();
  await ledgerFails();
  await noAgentSystem();
  await daysInLocalTime();
}

async function theSystemPage() {
  await cadences();
  await deathsByClass();
  await vault();
  await vaultWithNoneWaiting();
  await logDenialsAndFeed();
  await systemSizes();
  await unreadableStamp();
  await columnsAndLog();
  await longCauses();
  await vaultOnAPhone();
}

async function longListsAndPassingTime() {
  await longUsageTables();
  await cadenceTurnsStale();
  await agesCountOn();
  await renewedPass();
  await keptCheckAnswer();
}

async function systemWithLateOrMissingData() {
  await automationMissing();
  await cappedCounts();
  await lateFeed();
  await agentSystemFails();
  await quietServer();
}

async function theInventedWorkers() {
  await inventedWorkSystem();
  await workersThisWeek();
  await workersInAPastWeek();
  await pastTopBots();
  await pastWeeksWithManyBots();
}

Harness.main(async (harness) => {
  h = harness;
  bin = h.build();
  srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  api = await (await fetch(srv.base + 'api/v3/usage')).json();
  sys = await (await fetch(srv.base + 'api/v3/system')).json();
  await h.browser({ ready: false, onMessage: msgHook });
  await h.page('Network.enable');
  await h.page('Fetch.enable', { patterns: [{ urlPattern: '*/api/v3/*', requestStage: 'Request' }] });
  await h.viewport(1512, 982);

  theme = h.opts.theme || 'dark';
  await theWeekOnUsage();
  await usageWithSomethingMissing();
  await theSystemPage();
  await longListsAndPassingTime();
  await systemWithLateOrMissingData();
  await theInventedWorkers();
  await wholeRun();
});
