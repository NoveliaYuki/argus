// With no agent system a page that lives from it says "Work: not connected" and
// nothing else, in every order: also on a server that has run for a while, whose
// bots' own sources then count as stalled, and while the work feed's answer comes
// after the page's own reading.

import { sleep } from './harness.mjs';

const PAGES = ['memory', 'agents', 'usage', 'system'];
const WIDTHS = [
  [1440, 900],
  [412, 860],
];

// The server's picture with its failing sources failing for ten minutes; says how many those are.
const LONG_FAILING = `(async () => {
  const S = await import('/app/store.js');
  S.holdForTest(true);
  const st = JSON.parse(JSON.stringify(S.store.state));
  const failing = st.sources.filter((x) => !x.ok);
  for (const x of failing) x.failingSince = new Date(Date.now() - 600000).toISOString();
  S.inject('state', st);
  return failing.length;
})()`;

// The page's own reading has failed, and the stream has given its picture.
const failedRead = (page) =>
  `import('/app/store.js').then((S) => !!S.store.state && S.store.connected && S.readFailures('${page}').length > 0)`;

// At least one configured source has finished its first reading and reported a failure.
const hasFailingSource = `import('/app/store.js').then((S) => !!S.store.state && S.store.connected && (S.store.state.sources || []).some((x) => !x.ok))`;

// The work feed comes from the stream too: this page hears none of that.
const DEAF = `(() => {
  const add = EventSource.prototype.addEventListener;
  EventSource.prototype.addEventListener = function (name, fn, o) {
    return add.call(this, name, name === 'work' ? () => {} : fn, o);
  };
})()`;

const SAYS = (text) => `document.getElementById('live-text').textContent === '${text}'`;

async function open(h, base, page) {
  await h.page('Page.navigate', { url: 'about:blank' });
  await h.page('Page.navigate', { url: base + '#/' + page });
}

// The status and both marks of a warning (the phone's menu button, Refresh).
const quiet = (s, text, phone) =>
  s.says === text && s.mode === 'wait' && !s.warn && s.refresh === 'false' && s.drawn.join('|') === (phone ? '' : text);

async function sourcesThatFailedLong(h, base, STATUS, w, hh) {
  await h.viewport(w, hh);
  for (const page of PAGES) {
    await open(h, base, page);
    const settled =
      (await h.until(`${failedRead(page)}.then((ok) => ok && ${SAYS('Work: not connected')})`, 20000)) &&
      (await h.until(hasFailingSource, 20000));
    const failing = await h.evaluate(LONG_FAILING);
    await sleep(500);
    const s = await h.evaluate(STATUS);
    h.check(
      `nothing connected, ${page} at ${w}, the bots' sources failing for long: still "Work: not connected", no warning`,
      settled && failing > 0 && quiet(s, 'Work: not connected', w <= 600),
      JSON.stringify({ settled, failing, ...s }),
    );
  }
  // A page that reads something else does say it.
  await open(h, base, 'pr-previews');
  await h.until(hasFailingSource, 20000);
  await h.evaluate(LONG_FAILING);
  await sleep(500);
  const s = await h.evaluate(STATUS);
  h.check(
    `nothing connected, pr-previews at ${w}, the bots' sources failing for long: they are counted`,
    /^Delayed · \d+$/.test(s.says) && s.mode === 'stale',
    JSON.stringify(s),
  );
}

// A server not heard from is told on such a page too: "Work: not connected" may
// be what is held from before.
async function aLostHeartbeat(h, base, STATUS, w, hh) {
  await h.viewport(w, hh);
  for (const page of PAGES) {
    await open(h, base, page);
    const settled = await h.until(`${failedRead(page)}.then((ok) => ok && ${SAYS('Work: not connected')})`, 20000);
    // The stream still counts as connected, and nothing more comes from it.
    await h.evaluate(`import('/app/store.js').then((S) => { S.holdForTest(true); window.__amShift = 41000; })`);
    const told = await h.until(`document.querySelector('.live').dataset.mode === 'stale'`, 5000);
    const s = await h.evaluate(STATUS);
    h.check(
      `nothing connected, ${page} at ${w}, no heartbeat for 41 s: a warning, not "Work: not connected"`,
      settled && told && s.warn === 'stale' && s.says !== 'Work: not connected',
      JSON.stringify({ settled, ...s }),
    );
    await h.evaluate(`window.__amShift = 0`);
  }
}

async function aWorkFeedThatAnswersLast(h, base, STATUS, paused, w, hh) {
  await h.viewport(w, hh);
  for (const page of PAGES) {
    paused.length = 0;
    await h.page('Fetch.enable', { patterns: [{ urlPattern: '*/api/work' }] });
    await open(h, base, page);
    const failed = await h.until(failedRead(page), 20000);
    await sleep(500);
    const early = await h.evaluate(STATUS);
    await h.until(hasFailingSource, 20000);
    await h.evaluate(LONG_FAILING);
    await sleep(500);
    const late = await h.evaluate(STATUS);
    const phone = w <= 600;
    h.check(
      `nothing connected, ${page} at ${w}, the work feed not answered yet: "Connecting", no warning`,
      failed && paused.length > 0 && quiet(early, 'Connecting', phone) && quiet(late, 'Connecting', phone),
      JSON.stringify({ failed, held: paused.length, early, late }),
    );
    for (const requestId of paused.splice(0)) await h.page('Fetch.continueRequest', { requestId }).catch(() => {});
    await h.page('Fetch.disable');
    await h.until(SAYS('Work: not connected'), 20000);
    const s = await h.evaluate(STATUS);
    h.check(
      `nothing connected, ${page} at ${w}, the work feed answered last: "Work: not connected"`,
      quiet(s, 'Work: not connected', phone),
      JSON.stringify(s),
    );
  }
}

/**
 * Checks the one status in both orders, at both widths.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} base a server with no agent system, no bot and no orca command
 * @param {string} STATUS reads what the bar's one status shows
 * @param {string[]} paused the ids of the requests Fetch holds, as the page's messages bring them
 */
export async function checkOrders(h, base, STATUS, paused) {
  for (const [w, hh] of WIDTHS) await sourcesThatFailedLong(h, base, STATUS, w, hh);
  for (const [w, hh] of WIDTHS) await aLostHeartbeat(h, base, STATUS, w, hh);
  const { identifier } = await h.page('Page.addScriptToEvaluateOnNewDocument', { source: DEAF });
  for (const [w, hh] of WIDTHS) await aWorkFeedThatAnswersLast(h, base, STATUS, paused, w, hh);
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier });
}
