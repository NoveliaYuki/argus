// What the rail says waits for the owner: on every page from its first draw,
// the same number the Agents diagram's cards add up to, following the work
// feed there, and with no reading of the diagram on a page that is not Agents.
// It answers a question, so it wants a server of its own.

import { sleep } from './harness.mjs';

const OTHERS = ['usage', 'system', 'memory', 'pr-previews', 'containers'];
const RAIL = `Number(document.querySelector('.rail-link[href="#/agents"] .rail-dot')?.textContent || 0)`;
// "Needs you" is one; "2 need you" is two.
const CARDS = `[...document.querySelectorAll('.ag-need')].reduce((n, a) => n + (parseInt(a.textContent, 10) || 1), 0)`;
const ANSWER = `(async () => {
  const { token } = await (await fetch('/api/session')).json();
  const r = await fetch('/api/work/answer', {
    method: 'POST',
    headers: { 'X-Agent-Monitor-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ task: 'T-41', option: 'Provider A' }),
  });
  return r.status;
})()`;

const BADGE = `(() => { const d = document.querySelector('.rail-link[href="#/agents"] .rail-dot'); return d ? d.textContent + (d.classList.contains('is-stale') ? ' last known' : '') : ''; })()`;
// From now on the page's readings of `path` are answered with `body`.
const answer = (path, body, status = 200) => `(() => {
  const real = window.realFetch || (window.realFetch = window.fetch);
  (window.instead || (window.instead = new Map())).set(${JSON.stringify(path)}, [${JSON.stringify(JSON.stringify(body))}, ${status}]);
  window.fetch = (url, options) => {
    const said = window.instead.get(new URL(url, location.href).pathname);
    return said ? Promise.resolve(new Response(said[0], { status: said[1], headers: { 'Content-Type': 'application/json' } })) : real(url, options);
  };
})()`;
// As a server just started says it, with no good reading of the agent system yet.
const NO_READING = { source: 'command', interval_s: 5, error: '' };

// A number that no good reading says now is marked as the last known one.
async function checkOld(h, open) {
  const E = (x) => h.evaluate(x);
  for (const [what, body, status] of /** @type {[string, object, number][]} */ ([
    ['the server answers with no good reading yet', NO_READING, 200],
    ['a reading fails', { error: 'the server is not well' }, 500],
  ])) {
    await open('usage');
    await h.until(RAIL, 5000);
    const before = await E(BADGE);
    await E(answer('/api/work', body, status));
    await E(`window.dispatchEvent(new Event('pageshow'))`);
    const marked = await h.until(`${BADGE} === ${JSON.stringify(before + ' last known')}`, 8000);
    h.check(`the number is marked as the last known when ${what}`, marked, JSON.stringify([before, await E(BADGE)]));
  }
  // With no reading of the work feed the diagram's own questions are counted.
  await open('agents');
  await h.until(`document.querySelectorAll('.ag-need').length > 0`, 8000);
  await E(answer('/api/work', NO_READING));
  await E(`window.dispatchEvent(new Event('pageshow'))`);
  await sleep(1500);
  const fresh = await E(BADGE);
  await E(answer('/api/v3/pipeline', { error: 'the server is not well' }, 500));
  await E(answer('/api/refresh', {})); // or the server reads the feed anew and pushes it
  await E(`window.dispatchEvent(new Event('argus:refresh'))`);
  const marked = await h.until(`${BADGE} === ${JSON.stringify(fresh + ' last known')}`, 8000);
  h.check(
    "the diagram's number is marked when its reading fails",
    !fresh.includes('known') && marked,
    JSON.stringify([fresh, await E(BADGE)]),
  );
}

/**
 * Checks the rail's number of what waits for the owner, then answers T-41.
 *
 * @param {import('./harness.mjs').Harness} h with its browser open
 * @param {string} base a server of this check's own, on the demo's data
 * @param {string[]} asked the requests of the page, growing as it asks: "GET /path"
 */
export async function checkNeeds(h, base, asked) {
  const E = (x) => h.evaluate(x);
  const open = async (page) => {
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.load(base + '#/' + page);
  };
  const seen = {};
  for (const page of OTHERS) {
    const from = asked.length;
    await open(page);
    await h.until(RAIL, 5000);
    await sleep(1500);
    seen[page] = await E(RAIL);
    const read = asked.slice(from).filter((a) => a.includes('/api/v3/pipeline'));
    h.check(`the rail says what waits on a fresh ${page} page`, seen[page] > 0, JSON.stringify(seen[page]));
    h.check(`... with no reading of the Agents diagram (${page})`, !read.length, read.join(' '));
  }
  await open('agents');
  await h.until(`document.querySelectorAll('.ag-need').length > 0`, 8000);
  await sleep(600);
  const [rail, cards] = [await E(RAIL), await E(CARDS)];
  h.check(
    'the rail, the Agents cards and every other page give one number',
    cards > 0 && rail === cards && OTHERS.every((p) => seen[p] === cards),
    JSON.stringify({ rail, cards, seen }),
  );
  await checkOld(h, open);
  await open('usage');
  await h.until(RAIL, 5000);
  const before = await E(RAIL);
  const status = await E(ANSWER);
  await h.until(`${RAIL} === ${before - 1}`, 10000);
  const after = await E(RAIL);
  h.check(
    'the rail follows the live data on another page',
    status === 200 && after === before - 1,
    JSON.stringify({ status, before, after }),
  );
  await E(`location.hash = '#/agents'`);
  await h.until(`!!document.querySelector('.ag-box') && ${CARDS} === ${after}`, 8000);
  const then = [await E(RAIL), await E(CARDS)];
  h.check('... and the Agents cards say the same then', then[0] === after && then[1] === after, JSON.stringify(then));
}
