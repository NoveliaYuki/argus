#!/usr/bin/env node
// Headless browser check of the tables of a written report, on invented texts
// (the protocol's Fetch domain answers the document): every cell wraps, no word
// is broken, a table that still does not fit scrolls in its own box, the card
// is wider than its text where the table needs it and the text is not.
//
//   node test/browser/docs-panel-tables.mjs [--out DIR] [--chrome PATH] [--theme light]

import { Harness, sleep } from './lib/harness.mjs';
import { BROKEN } from './lib/broken.mjs';

const LONG =
  'the lantern keeper walks along the shore and writes down every boat that comes in, with its colour, its load and the hour at which it was tied up';
const ID = 'lanternkeeperledger'.repeat(7);
// Longer than any card is wide.
const ENDLESS = ID.repeat(2);

const table = (head, rows) => [head, head.map(() => '---'), ...rows].map((r) => '| ' + r.join(' | ') + ' |').join('\n');

const REPORTS = {
  two: table(
    ['Component', 'What was seen', 'What to do'],
    [1, 2, 3].map(() => ['harbourside', LONG + ' ' + LONG, LONG]),
  ),
  six: table(
    ['Boat', 'Colour', 'Load', 'Hour', 'Quay', 'State'],
    [1, 2, 3].map((n) => ['B-' + n, 'amber', 'timber', '07:' + n + '0', 'north', 'tied up']),
  ),
  path: table(
    ['Name', 'Where', 'Note'],
    [
      ['ledger', 'harbour/north/quay/lantern/ledger/of/the/boats/that/came/in/entries.md', LONG],
      ['id', ID, 'one word with no break'],
      // A path that holds an id: a link cuts it into three nodes.
      ['run', 'quay/runs/J-91/verdict.json', 'one path with a link in it'],
    ],
  ),
  one: table(['Remark'], [[LONG + ' ' + LONG], [LONG]]),
  // Words of 14 letters, a comma after each, beside long texts.
  words: table(
    ['Recommendation', 'What was seen', 'What to do'],
    [
      ['infrastructure,', LONG + ' ' + LONG, LONG],
      ['acknowledgment,', LONG, LONG + ' ' + LONG],
    ],
  ),
  // Five columns and an id that no card holds.
  wide: table(['Boat', 'Colour', 'Load', 'Hour', 'Entry'], [['B-1', 'amber', 'timber', '07:10', ENDLESS]]),
};

const body = (name) => '# Quay report\n\n' + LONG + '. ' + LONG + '.\n\n' + REPORTS[name] + '\n\nThe end of the report.\n';

// What the page shows of a report: the card, its text and its tables.
const SHOWN = `(() => {
  const md = document.querySelector('.dc-md > .md');
  const box = md.querySelector('.md-table');
  const t = box.querySelector('table');
  const page = document.querySelector('.dc-scroll');
  box.scrollLeft = 40;
  const moved = box.scrollLeft;
  box.scrollLeft = 0;
  return {
    moved,
    card: Math.round(document.querySelector('.dc-md').getBoundingClientRect().width),
    text: Math.round(md.querySelector('p').getBoundingClientRect().width),
    columns: [...t.querySelectorAll('thead th')].map((c) => Math.round(c.getBoundingClientRect().width)),
    rows: [...t.querySelectorAll('tbody tr')].map((c) => Math.round(c.getBoundingClientRect().height)),
    inBox: box.scrollWidth - box.clientWidth,
    page: Math.max(page.scrollWidth - page.clientWidth, document.documentElement.scrollWidth - innerWidth),
    words: ${BROKEN}(t),
    held: [...t.querySelectorAll('td')].filter((c) => c.textContent.includes('/J-91/')).map((c) => c.querySelectorAll('.md-long').length),
  };
})()`;

const WINDOWS = [
  [1100, 720],
  [1440, 900],
  [2200, 1300],
];

// What holds of one report's table at one width.
function judge(h, name, w, s) {
  const at = `${name} columns at ${w}: `;
  h.check(at + 'no word is broken and the page does not scroll sideways', !s.words.length && s.page <= 0, JSON.stringify(s));
  h.check(at + 'the text keeps its length', s.text <= 662, JSON.stringify(s));
  if (name === 'wide') h.check(at + 'what cannot fit scrolls in its own box', s.inBox > 0 && s.moved > 0, JSON.stringify(s));
  else h.check(at + 'the table fits its box', s.inBox <= 0, JSON.stringify(s));
  if (name === 'path') judgePath(h, at, s);
  if (name === 'two') judgeLong(h, at, w, s);
  if (name === 'six') h.check(at + 'a small table leaves the card as it was', s.card === 720, JSON.stringify(s));
  if (name === 'one') h.check(at + 'one column is no wider than the text', s.columns[0] <= 662, JSON.stringify(s));
}

function judgePath(h, at, s) {
  h.check(at + 'a long id takes no room from its neighbour', s.columns[2] > 200 && Math.max(...s.rows) < 120, JSON.stringify(s));
  h.check(at + 'a path that holds an id is long in each of its pieces', String(s.held) === '3', JSON.stringify(s));
}

function judgeLong(h, at, w, s) {
  h.check(
    at + 'each long column has room and no row towers',
    s.columns[1] > 200 && s.columns[2] > 120 && Math.max(...s.rows) < 340,
    JSON.stringify(s),
  );
  if (w > 1100) h.check(at + 'the card is wider than its text', s.card > 900 && s.card <= w, JSON.stringify(s));
}

async function aReport(h, name, theme) {
  await h.viewport(1440, 900);
  await h.evaluate(`location.hash = '#/agents/report/T-40/reports%2F${name}.md'`);
  await h.until(`!!document.querySelector('.dc-md .md-table') && !document.querySelector('.dc-loading')`, 12000);
  for (const [w, height] of WINDOWS) {
    await h.viewport(w, height);
    await sleep(300);
    const s = await h.evaluate(SHOWN);
    console.log(`${name} at ${w}: ${JSON.stringify(s)}`);
    judge(h, name, w, s);
    if (h.opts.out) await h.shot(`tables-${name}-${w}-${theme}`);
  }
}

// The column that holds a worker's job, beside its text.
const BESIDE = `(() => {
  const page = document.querySelector('.dc-scroll');
  return {
    page: Math.max(page.scrollWidth - page.clientWidth, document.documentElement.scrollWidth - innerWidth),
    panel: Math.round(document.querySelector('.dc-jobpane').getBoundingClientRect().width),
    tables: [...document.querySelectorAll('.dc-jobpane .md-table')].map((b) => ({
      inBox: b.scrollWidth - b.clientWidth,
      moved: ((b.scrollLeft = 40), [b.scrollLeft, (b.scrollLeft = 0)][0]),
      rows: Math.max(...[...b.querySelectorAll('tbody tr')].map((r) => Math.round(r.getBoundingClientRect().height))),
      words: ${BROKEN}(b),
    })),
  };
})()`;

async function theColumnBeside(h, theme) {
  await h.evaluate(`location.hash = '#/agents/job/J-91'`);
  await h.until(`!!document.querySelector('.dc-jobpane .md-table')`, 12000);
  for (const [w, height] of WINDOWS) {
    await h.viewport(w, height);
    await sleep(300);
    const s = await h.evaluate(BESIDE);
    console.log(`job panel at ${w}: ${JSON.stringify(s)}`);
    const fit = s.tables.slice(0, 4);
    const wide = s.tables[4];
    h.check(
      `the column beside the text at ${w}: the page does not scroll sideways, the tables of up to six columns fit`,
      s.page <= 0 && s.tables.length === 5 && fit.every((t) => t.inBox <= 0 && t.rows < 700),
      JSON.stringify(s),
    );
    h.check(
      `the column beside the text at ${w}: what cannot fit scrolls in its own box`,
      !!wide && wide.inBox > 0 && wide.moved > 0,
      JSON.stringify(s),
    );
    h.check(
      `the column beside the text at ${w}: no short word is broken`,
      s.tables.every((t) => !t.words.length),
      JSON.stringify(s),
    );
    await h.evaluate(`document.querySelector('.dc-jobpane .md-table').scrollIntoView()`);
    if (h.opts.out) await h.shot(`tables-panel-${w}-${theme}`);
  }
}

Harness.main(async (h) => {
  const bin = h.build();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  // A job whose spec holds tables: it stands in the column beside the text.
  const job = await (await fetch(srv.base + 'api/v3/job/J-91')).json();
  job.spec_md = [REPORTS.two, REPORTS.six, REPORTS.path, REPORTS.words, REPORTS.wide].join('\n\n');
  const answerTo = (url) => {
    if (url.pathname === '/api/v3/job/J-91') return job;
    const name = url.searchParams.get('name') || '';
    const report = /^reports\/(\w+)\.md$/.exec(name)?.[1];
    return report && REPORTS[report] ? { task: 'T-40', name, title: 'Quay report', md: body(report) } : null;
  };
  const onMessage = (msg) => {
    if (msg.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = msg.params;
    const answer = answerTo(new URL(request.url));
    if (!answer) return void h.page('Fetch.continueRequest', { requestId }).catch(() => {});
    h.page('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify(answer)).toString('base64'),
    }).catch(() => {});
  };
  await h.browser({ ready: false, onMessage });
  await h.page('Fetch.enable', { patterns: [{ urlPattern: '*/api/v3/*', requestStage: 'Request' }] });
  await h.viewport(1440, 900);
  await h.page('Page.navigate', { url: srv.base + '#/agents' });
  await h.until(`!document.documentElement.hasAttribute('data-veil') && document.querySelectorAll('.ag-box').length > 3`, 25000);
  const theme = h.opts.theme || 'dark';

  for (const name of Object.keys(REPORTS)) await aReport(h, name, theme);
  await theColumnBeside(h, theme);
});
