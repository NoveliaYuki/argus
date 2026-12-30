#!/usr/bin/env node
// Headless browser check of a job or task page that waits for its answer and of
// a page that is left, on invented data (the protocol's Fetch domain holds the
// answers back): the waiting page shows what the page knows at once, with its
// one line of waiting, and is whole when the answer comes; the reads of a page
// that is left are ended; the next page's first read is sent within 200 ms and
// is marked as clicked, also the first read of the list of reports and of a
// worker panel; a report poll that falls on a press of Refresh leaves the list
// to the round.
//
//   node test/browser/docs-leave.mjs [--out DIR] [--chrome PATH] [--theme light]

import { performance } from 'node:perf_hooks';
import { Harness, sleep } from './lib/harness.mjs';

const OPENED = `!document.documentElement.hasAttribute('data-veil') && document.querySelectorAll('.ag-box').length > 3`;
const BAR_MS = 200;
const WHOLE = `!document.querySelector('.dc .dc-loading') && !!document.querySelector('.dc .dc-md, .dc .dc-jobpane')`;

// What the page of a document shows: its head, its line of waiting and its timeline.
const SHOWN = `(() => ({
  head: !!document.querySelector('.dc .dc-head'),
  waiting: (document.querySelector('.dc .dc-loading') || {}).textContent || '',
  timeline: !!document.querySelector('.dc .dc-rail .dc-sec'),
  whole: !!document.querySelector('.dc .dc-md, .dc .dc-jobpane'),
  title: (document.querySelector('.dc .dc-head h1') || {}).textContent || '',
}))()`;

/**
 * What the page asked for, and the answers held back: `asked` lists each read
 * (when, which, whether it was ended), `holding` the paths whose answers wait,
 * `held` the reads that do.
 */
function watching(h) {
  const asked = [];
  const holding = new Set();
  const held = new Map();
  const onMessage = (msg) => {
    const p = msg.params;
    if (msg.method === 'Fetch.requestPaused') {
      const url = new URL(p.request.url);
      const read = { at: performance.now(), path: url.pathname, query: url.search, network: p.networkId, ended: 0 };
      asked.push(read);
      if ([...holding].some((x) => url.pathname.startsWith(x))) held.set(p.requestId, read);
      else h.page('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
    } else if (msg.method === 'Network.loadingFailed') {
      const read = asked.find((x) => x.network === p.requestId);
      if (read) read.ended = performance.now();
    }
  };
  const release = async () => {
    holding.clear();
    for (const [requestId, read] of [...held]) {
      held.delete(requestId);
      if (!read.ended) await h.page('Fetch.continueRequest', { requestId }).catch(() => {});
    }
  };
  // Moves to a page and says when.
  const go = async (hash) => {
    const at = performance.now();
    await h.evaluate(`location.hash = ${JSON.stringify(hash)}`);
    return at;
  };
  const first = (path, since) => asked.find((r) => r.path === path && r.at >= since);
  // Waits for a read of `path` to appear after `since`, for at most `ms`.
  const seen = async (path, since, ms) => {
    for (const end = performance.now() + ms; performance.now() < end && !first(path, since);) await sleep(5);
    return first(path, since);
  };
  return { h, asked, holding, held, onMessage, release, go, first, seen };
}

// A job or task page that waits for its answer: what the page knows, at once, and the whole page when the answer is in.
async function waitingPage(c, kind, id, theme) {
  const { h, holding, release, go, first, asked } = c;
  holding.add('/api/v3/' + kind + '/');
  const at = await go('#/agents/' + kind + '/' + id);
  await h.until(`!!document.querySelector('.dc .dc-head')`, 3000, 20);
  const waiting = await h.evaluate(SHOWN);
  const said = JSON.stringify(waiting);
  h.check(
    `a ${kind} page that waits for its answer shows its head and says it opens`,
    waiting.head && waiting.waiting.includes('Opening ' + id) && !waiting.whole,
    said,
  );
  h.check(
    `a ${kind} page that waits shows what the page knows of it: its title and its timeline`,
    !!waiting.title && waiting.timeline,
    said,
  );
  const read = first('/api/v3/' + kind + '/' + id, at);
  h.check(`the ${kind} page asks at once, marked as clicked`, !!read && read.query.includes('click'), JSON.stringify(asked.slice(-4)));
  if (h.opts.out) await h.shot(`leave-waiting-${kind}-${theme}`);
  await release();
  h.check(
    `the ${kind} page is whole when the answer is in, and says nothing of waiting`,
    await h.until(WHOLE, 10000),
    JSON.stringify(await h.evaluate(SHOWN)),
  );
}

// A task page whose list of reports is on its way: asked for, marked as clicked.
async function listOnItsWay(c) {
  const { h, holding, held, go, seen, asked } = c;
  holding.add('/api/v3/documents/');
  const opened = await go('#/agents/task/T-55');
  const drawn = await h.until(`!!document.querySelector('.dc .dc-md')`, 10000);
  const list = await seen('/api/v3/documents/T-55', opened, 5000);
  const clicked = !!list && list.query.includes('click');
  h.check(
    'a task page opened: its list of reports is asked for, marked as clicked, and is on its way',
    drawn && clicked && held.size > 0,
    JSON.stringify(asked.slice(-4)),
  );
  return list;
}

// How long after `left` the read `list` was ended, 0 when it was not within half a second.
async function endedAfter(list, left) {
  if (!list) return 0;
  for (let i = 0; i < 100 && !list.ended; i++) await sleep(5);
  return list.ended ? list.ended - left : 0;
}

// The page is left for another: the read of its list that is still on its way is
// ended, and the next page asks within 200 ms, marked as clicked.
async function leftPage(c, list) {
  const { h, release, go, seen } = c;
  const left = await go('#/agents/task/T-40');
  const next = await seen('/api/v3/task/T-40', left, 500);
  h.check(
    `the next page's first read is sent within ${BAR_MS} ms`,
    !!next && next.at - left <= BAR_MS,
    next ? Math.round(next.at - left) + ' ms' : 'never asked',
  );
  h.check('the next page asks marked as clicked', !!next && next.query.includes('click'), next && next.query);
  const gone = await endedAfter(list, left);
  h.check(
    'the read of the page that was left is ended',
    !!gone && gone <= BAR_MS,
    gone ? Math.round(gone) + ' ms after the page was left' : 'still on its way',
  );
  await release();
  h.check('the next page is drawn', await h.until(`!!document.querySelector('.dc .dc-md')`, 10000));
}

// A worker panel opened by a click: its first read is marked as clicked.
async function workerPanel(c) {
  const { h, go, first } = c;
  await go('#/agents');
  h.check('the Agents page is back', await h.until(OPENED, 10000));
  await sleep(500);
  const mark = performance.now();
  await h.evaluate(`document.querySelector('.ag-box[data-id="w:J-91"] .ag-open').click()`);
  await h.until(`!document.querySelector('.ag-drawer').hidden && !!document.querySelector('.ag-drawer .ag-dr-sec')`, 8000);
  const panel = first('/api/v3/job/J-91', mark);
  h.check('the first read of a worker panel is marked as clicked', !!panel && panel.query.includes('click'), JSON.stringify(panel));
}

// The report poll that falls on a press of Refresh leaves the list to the round, which reads it after its answer.
async function pressOnPoll(c) {
  const { h, holding, release, go, asked } = c;
  holding.add('/api/refresh');
  await go('#/agents/task/T-41');
  await h.until(`!!document.querySelector('.dc .dc-md')`, 10000);
  await sleep(700);
  const pressed = performance.now();
  await h.evaluate(`document.getElementById('tb-refresh').click()`);
  await sleep(5600); // longer than the five seconds between two polls
  const lists = () => asked.filter((r) => r.path === '/api/v3/documents/T-41' && r.at >= pressed);
  h.check(
    'no read of the list of reports while a press of Refresh waits for its answer, whatever the poll',
    lists().length === 0,
    JSON.stringify(lists()),
  );
  await release();
  await sleep(1500);
  h.check('the round reads the list after its answer', lists().length > 0, JSON.stringify(lists()));
}

Harness.main(async (h) => {
  const bin = h.build();
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const c = watching(h);
  await h.browser({ ready: false, onMessage: c.onMessage });
  await h.page('Network.enable');
  await h.page('Fetch.enable', {
    patterns: [
      { urlPattern: '*/api/v3/*', requestStage: 'Request' },
      { urlPattern: '*/api/refresh', requestStage: 'Request' },
    ],
  });
  await h.viewport(1440, 900);
  await h.page('Page.navigate', { url: srv.base + '#/agents' });
  h.check('the Agents page opens', await h.until(OPENED, 25000), h.problems.join(' / '));
  const theme = h.opts.theme || 'dark';
  await waitingPage(c, 'job', 'J-91', theme);
  await waitingPage(c, 'task', 'T-41', theme);
  await leftPage(c, await listOnItsWay(c));
  await workerPanel(c);
  await pressOnPoll(c);
});
