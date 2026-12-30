#!/usr/bin/env node
// Headless browser check of the development live reload (-web-dir): the
// program serves a temporary COPY of web/; a script edit and a stylesheet
// edit are made in the copy while a page is open, and the page follows within
// 2 s with no manual reload: a script edit reloads the page (the route and
// the scroll position are kept), a stylesheet edit swaps the stylesheet in
// place (the page is not reloaded at all). Also: the page polls while it is
// visible; a program run without -web-dir has no live-reload script, makes
// no request to the endpoint and has no such route; no console error and no
// request to any host but the app. Needs Node 22+ and Chrome.
//
//   node test/browser/livereload.mjs [--out DIR] [--chrome PATH] [--theme light]

import { cpSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep, repo } from './lib/harness.mjs';

const WITHIN_MS = 2000;

// How far the page is scrolled: the window or the panel that is scrolled most.
const SCROLL_TOP = `(() => {
    let top = document.scrollingElement.scrollTop;
    for (const n of document.querySelectorAll('body *')) { const cs = getComputedStyle(n); if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && n.scrollTop > top) top = n.scrollTop; }
    return top;
  })()`;

const SETTLED = `!document.documentElement.hasAttribute('data-veil')`;
const USAGE_READY = `${SETTLED} && document.body.dataset.section === 'usage' && !!document.querySelector('#section-usage .v3o-page')`;

// How often the page has asked for the version of web/.
const polls = (requests) => requests.filter((u) => u.includes('/api/dev/version')).length;

/** The page opens and carries the live-reload script. */
async function thePageCarriesTheScript({ h, E, srv }) {
  await h.page('Page.navigate', { url: srv.base + '#/usage' });
  h.check('the page opens on Usage', await h.until(USAGE_READY, 20000));
  h.check(
    "the page carries the live-reload script, with the folder's version",
    await E(
      `(() => { const s = document.querySelector('script[src="/dev/livereload.js"]'); return !!s && !!s.dataset.version && !!s.dataset.code; })()`,
    ),
  );
}

/** Scrolls what scrolls and marks the load; returns how far it is scrolled. */
async function scrollBeforeTheEdits({ h, E }) {
  const scrolled = await E(`(() => {
    const out = [];
    document.scrollingElement.scrollTop = 60;
    for (const n of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(n);
      if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && n.scrollHeight > n.clientHeight + 40) { n.scrollTop = 60; out.push(n.scrollTop); }
    }
    return { win: document.scrollingElement.scrollTop, panels: out };
  })()`);
  h.check(
    'something on the page is scrolled before the edit',
    scrolled.win > 30 || scrolled.panels.some((t) => t > 30),
    JSON.stringify(scrolled),
  );
  const before = await E(SCROLL_TOP);
  await E(`window.__lrMarker = 'first load'; window.__lrOrigin = performance.timeOrigin; 0`);
  return before;
}

/** A stylesheet edit is swapped in place, with no reload. */
async function aStylesheetEdit({ h, E, edit }) {
  const t0 = Date.now();
  edit('v3/usage/usage.css', (s) => s + '\nhtml { --lr-css: "swapped"; }\n');
  const swapped = await h.until(
    `getComputedStyle(document.documentElement).getPropertyValue('--lr-css').includes('swapped')`,
    WITHIN_MS + 1000,
    50,
  );
  const tCss = Date.now() - t0;
  h.check('a stylesheet edit shows within 2 s with no manual reload (' + tCss + ' ms)', swapped && tCss < WITHIN_MS, String(tCss));
  h.check(
    "...and without reloading the page (the page's own state is still there)",
    await E(`window.__lrMarker === 'first load' && window.__lrOrigin === performance.timeOrigin`),
  );
  h.check(
    '...the old stylesheet is gone, one is left',
    await h.until(`document.querySelectorAll('link[rel=stylesheet][href*="v3/usage/usage.css"]').length === 1`, 3000),
  );
}

/** A script edit reloads the page, which keeps its route and scroll. */
async function aScriptEdit({ h, E, edit }, before) {
  const t1 = Date.now();
  edit('v3/usage/usage.js', (s) => s.replace("title: 'Usage',", "title: 'Usage LIVE',"));
  const shown = await h.until(
    `document.body.innerText.includes('Usage LIVE') || !!document.querySelector('[href="#/usage"]') && document.querySelector('[href="#/usage"]').textContent.includes('Usage LIVE')`,
    WITHIN_MS + 2000,
    50,
  );
  const tJs = Date.now() - t1;
  h.check('a script edit shows within 2 s with no manual reload (' + tJs + ' ms)', shown && tJs < WITHIN_MS, String(tJs));
  h.check('...the page was reloaded (a new load)', await E(`window.__lrMarker === undefined`));
  h.check('...the route (hash) is kept', (await E(`location.hash`)) === '#/usage');
  h.check(
    '...the stylesheet edit made before is still there',
    await E(`getComputedStyle(document.documentElement).getPropertyValue('--lr-css').includes('swapped')`),
  );
  h.check(
    '...the scroll position is back (' + before + ' before)',
    await h.until(`Math.abs(${SCROLL_TOP} - ${before}) < 3 && ${before} > 30`, 5000),
    String(await E(SCROLL_TOP)),
  );
  await h.shot('livereload');
}

/** A later edit, made while nothing else happens, is followed too. */
async function aSecondScriptEdit({ h, edit }) {
  const t2 = Date.now();
  edit('v3/usage/usage.js', (s) => s.replace("title: 'Usage LIVE',", "title: 'Usage LIVE 2',"));
  const again = await h.until(
    `!!document.querySelector('[href="#/usage"]') && document.querySelector('[href="#/usage"]').textContent.includes('Usage LIVE 2')`,
    WITHIN_MS + 2000,
    50,
  );
  h.check('a second script edit is followed too (' + (Date.now() - t2) + ' ms)', again && Date.now() - t2 < WITHIN_MS);
}

/** A visible page asks for the version about every 500 ms. */
async function itPollsWhileVisible({ h, requests }) {
  await h.page('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  const n0 = polls(requests);
  await sleep(1600);
  const n1 = polls(requests);
  h.check(
    'a visible page asks for the version about every 500 ms (' + (n1 - n0) + ' in 1.6 s)',
    n1 - n0 >= 2 && n1 - n0 <= 5,
    String(n1 - n0),
  );
}

/** Without -web-dir there is nothing of it; returns the program's address. */
async function nothingOfItWithoutWebDir({ h, E, requests }, bin) {
  const prod = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  const n2 = polls(requests);
  await h.page('Page.navigate', { url: prod.base + '#/usage' });
  h.check('without -web-dir the page opens', await h.until(USAGE_READY, 20000));
  await sleep(1500);
  h.check(
    'without -web-dir the page has no live-reload script and asks nothing',
    (await E(`!document.querySelector('script[src*="livereload"]')`)) && polls(requests) === n2,
  );
  h.check(
    'without -web-dir the endpoint and the script are 404',
    (await fetch(prod.base + 'api/dev/version')).status === 404 && (await fetch(prod.base + 'dev/livereload.js')).status === 404,
  );
  await h.stopChild(prod.child);
  return prod.base;
}

/** No error and no request to any other host, from the first page to the last. */
function theWholeRunIsClean({ h, requests, srv }, prodBase) {
  h.check('no console error, exception or CSP violation in the whole run', h.problems.length === 0, JSON.stringify(h.problems.slice(0, 5)));
  const foreign = requests.filter(
    (u) =>
      !u.startsWith(srv.base) && !u.startsWith(prodBase) && !u.startsWith('data:') && !u.startsWith('blob:') && !u.startsWith('about:'),
  );
  h.check('no request to any host but the app', requests.length > 20 && foreign.length === 0, JSON.stringify(foreign.slice(0, 5)));
}

// The program serves a copy of web/ that the check may edit; returns the copy
// and the way to edit one of its files.
function webCopy(h) {
  const web = path.join(h.work, 'web');
  mkdirSync(web, { recursive: true });
  cpSync(path.join(repo, 'web'), web, { recursive: true });
  const edit = (rel, fn) => {
    const f = path.join(web, rel);
    const before = readFileSync(f, 'utf8');
    const after = fn(before);
    if (after === before) throw new Error('the edit of ' + rel + ' changed nothing');
    writeFileSync(f, after);
  };
  return { web, edit };
}

Harness.main(async (h) => {
  const bin = h.build();
  const { web, edit } = webCopy(h);
  const requests = [];
  const msgHook = (msg) => {
    if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
  };
  const srv = await h.serve(bin, ['-example', 'studio', '-no-containers', '-web-dir', web]);
  // edited: the takes of this script's coverage may be of the edited copy.
  await h.browser({ ready: false, onMessage: msgHook, edited: ['v3/usage/usage.js'] });
  await h.page('Network.enable');
  await h.viewport(1200, 420); // short: the Usage tab scrolls
  const ctx = { h, E: (x) => h.evaluate(x), srv, edit, requests };

  await thePageCarriesTheScript(ctx);
  const before = await scrollBeforeTheEdits(ctx);
  await aStylesheetEdit(ctx);
  await aScriptEdit(ctx, before);
  await aSecondScriptEdit(ctx);
  await itPollsWhileVisible(ctx);
  const prodBase = await nothingOfItWithoutWebDir(ctx, bin);
  theWholeRunIsClean(ctx, prodBase);
});
