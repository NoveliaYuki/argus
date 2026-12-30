#!/usr/bin/env node
// Headless browser check of a monitor that does not answer, or answers with an
// error, on invented data.
//
//   node test/browser/unanswered.mjs [--out DIR] [--chrome PATH] [--theme light]
//
// It checks: with the pages' own readings left unanswered, every page says the
// same ("The monitor did not answer", Try again, no status code) and the bar
// does not read "Updated" as if all were well; Try again reads anew; an answer
// that is an error is named, with its reason on one line; a page that showed
// data keeps it, the bar says it was not updated and, after a while, how old it
// is, also when the connection is gone; with no first picture from the stream,
// Containers says that the monitor did not answer.

import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep, socketRoot } from './lib/harness.mjs';
import { FakeRuntime } from './lib/fake-runtime.mjs';

const SAID = 'The monitor did not answer Try again';
const REASON = 'The agent system exited: REFUSED: the store has a remote';
const ANSWERED = {
  agents: 'The agents could not be read',
  memory: 'The notes could not be read',
  usage: 'Usage could not be read',
  system: 'The system state could not be read',
};
// Read by a stream of their own, which is opened anew when the page is shown.
const STREAMED = ['containers', 'pr-previews'];
const PAGES = ['agents', 'memory', 'usage', 'system', 'containers', 'pr-previews'];
const READINGS = ['*/api/v3/*', '*/api/work*', '*/api/prdrafts*', '*/api/containers*'];
// What a page that has read something shows of it. The two other pages' lists
// come by streams of their own.
const SHOWN = {
  agents: '.ag-box',
  memory: '.mem-recent-chip',
  usage: '.v3o-grid > *',
  system: '.v3o-grid > *',
  containers: '.ctr-row',
};

// Withholds the picture a page is served with.
const NO_BOOT = `Object.defineProperty(window, 'AgentMonitorBoot', { get: () => undefined, set() {} });`;

Harness.main(async (h) => {
  // An invented runtime, so that Containers has a list that can be lost.
  const sockDir = mkdtempSync(path.join(socketRoot(), 'amun-'));
  const fake = new FakeRuntime(path.join(sockDir, 'colima.sock'));
  try {
    await fake.start();
    await check(h, fake.sock);
  } finally {
    await fake.stop();
    rmSync(sockDir, { recursive: true, force: true });
  }
});

// How a paused reading is answered: as a gateway with nothing behind it would,
// or with the monitor's own words for an error.
const ANSWERS = {
  gateway: ['text/plain', 'Bad Gateway'],
  error: ['application/json', JSON.stringify({ error: 'the agent system exited with code 2: REFUSED: the store has a remote' })],
  words: ['application/json', JSON.stringify({ error: 'the agent system did not answer within 20 s' })],
  status: ['application/json', JSON.stringify({ error: 'the agent system gave up' }), 504],
};

// Starts the monitor and the browser. answerWith says how a paused reading is
// answered from then on: a key of ANSWERS, 'pass' (let through) or 'never'.
async function openMonitor(h, sock) {
  const bin = h.build();
  const cfg = h.writeConfig('unanswered', {
    version: 1,
    source: { kind: 'demo' },
    containers: { socket: sock },
    bots: [{ id: 'a', name: 'A', role: 'coordinator' }],
  });
  const srv = await h.serve(bin, ['-config', cfg], 0, { DOCKER_HOST: '' });
  let how = 'gateway';
  const refuse = (msg) => {
    if (msg.method !== 'Fetch.requestPaused' || how === 'never') return;
    if (how === 'pass') {
      h.page('Fetch.continueRequest', { requestId: msg.params.requestId }).catch(() => {});
      return;
    }
    const [type, body, code = 502] = ANSWERS[how];
    h.page('Fetch.fulfillRequest', {
      requestId: msg.params.requestId,
      responseCode: code,
      responseHeaders: [{ name: 'Content-Type', value: type }],
      body: Buffer.from(body).toString('base64'),
    }).catch(() => {});
  };
  await h.browser({ onMessage: refuse, ignoreLog: (t) => /50[24]|Failed to load resource/.test(t) });
  const answerWith = (kind) => (how = kind);
  return { srv, answerWith };
}

// What a section says of a reading that failed, and what the bar says beside it.
const STATE = (id) =>
  `(() => { const s = document.querySelector('#section-${id}'), n = s && [...s.querySelectorAll('.is-lost')].find((x) => x.getClientRects().length);
    return { said: n ? n.innerText.replace(/\\s+/g, ' ').trim() : '', code: !!s && /\\b50\\d\\b|Bad Gateway/.test(s.innerText),
      bar: document.getElementById('live-text').textContent, mode: document.querySelector('.live').dataset.mode, text: s ? s.innerText.replace(/\\s+/g, ' ').slice(0, 160) : '' }; })()`;

// What every step works on: the page, the server and the ways to lose and mend it.
async function bench(h, sock) {
  const { srv, answerWith } = await openMonitor(h, sock);
  const E = (x) => h.evaluate(x);
  const holdStream = (on) => E(`import('/app/store.js').then((s) => (s.holdForTest(${on}), true))`);
  return {
    h,
    srv,
    answerWith,
    E,
    lose: (patterns = READINGS) => h.page('Fetch.enable', { patterns: patterns.map((urlPattern) => ({ urlPattern })) }),
    mend: () => h.page('Fetch.disable'),
    go: (id) => E(`(location.hash = '#/${id}', true)`),
    state: (id) => E(STATE(id)),
    lost: (id) => h.until(`!!document.querySelector('#section-${id} .is-lost')?.getClientRects().length`, 12000),
    found: (id) => h.until(`!document.querySelector('#section-${id} .is-lost')?.getClientRects().length`, 12000),
    press: (id) => E(`(document.querySelector('#section-${id} .is-lost button')?.click(), true)`),
    refresh: () => E(`(document.getElementById('tb-refresh').click(), true)`),
    bar: (text, ms = 12000) => h.until(`document.getElementById('live-text').textContent === '${text}'`, ms),
    updated: () => h.until(`document.getElementById('live-text').textContent.startsWith('Updated')`, 15000),
    reload: async (hash) => {
      await E(`(location.hash = '#/${hash}', setTimeout(() => location.reload(), 50), true)`);
      await sleep(800);
      await h.until(`window.__amReady === true`, 20000);
    },
    holdStream,
    // The page's clock moved on and back again. The stream is held meanwhile, so
    // that nothing is heard on the moved clock.
    later: async () => {
      await holdStream(true);
      await E(`window.__amShift = 125000`);
    },
    backToNow: async () => {
      await E(`window.__amShift = 0`);
      await holdStream(false);
    },
  };
}

// Each page of `ids` is read again by its Try again.
async function again(c, ids, after) {
  const { h, mend, go, press, found, state } = c;
  await mend();
  for (const id of ids) {
    await go(id);
    await sleep(300);
    await press(id);
    h.check(`${id}: read again${after}, the page shows what was read`, await found(id), JSON.stringify(await state(id)));
  }
}

// Another reading that fails leaves the keyboard on Try again.
async function keepsFocus(c, id) {
  const { h, E, go, refresh, state } = c;
  await go(id);
  await sleep(300);
  await E(`(window.__amAgain = document.querySelector('#section-${id} .is-lost button'), window.__amAgain.focus(), true)`);
  await refresh();
  await sleep(1500);
  const stays = await E(`window.__amAgain.isConnected && document.activeElement === window.__amAgain`);
  h.check(`${id}: a further reading that failed leaves the focus on Try again`, stays === true, JSON.stringify(await state(id)));
}

// No page's first reading is answered: each says so, and Try again reads it.
async function unanswered(c) {
  const { h, srv, lose, go, lost, state } = c;
  await lose();
  await h.page('Page.navigate', { url: srv.base + '#/agents' });
  await h.until(`window.__amReady === true`, 20000);
  for (const id of PAGES) {
    await go(id);
    await lost(id);
    await sleep(300);
    const s = await state(id);
    h.check(`${id}: a first reading that failed says the monitor did not answer`, s.said === SAID && !s.code, JSON.stringify(s));
    h.check(`${id}: the bar does not read "Updated" in green meanwhile`, !(s.mode === 'live' && /^Updated/.test(s.bar)), JSON.stringify(s));
    await h.shot('unanswered-' + id);
  }
  for (const id of ['usage', 'system']) await keepsFocus(c, id);
  await again(c, PAGES, '');
}

// An answer that is an error is named, with its reason.
async function answered(c) {
  const { h, E, answerWith, lose, reload, go, lost, state } = c;
  answerWith('error');
  await lose();
  await reload('agents');
  for (const [id, title] of Object.entries(ANSWERED)) {
    await go(id);
    await lost(id);
    await sleep(300);
    const s = await state(id);
    // The lines the reason takes, and whether it ends inside the window.
    const line = await E(
      `(() => { const t = document.querySelector('#section-${id} .is-lost .empty-text'); if (!t) return null; const r = t.getBoundingClientRect(); return [Math.round(r.height / parseFloat(getComputedStyle(t).lineHeight)), r.right <= innerWidth]; })()`,
    );
    h.check(
      `${id}: an answer that is an error is named, with its reason on one line and no status code`,
      s.said === `${title} ${REASON} Try again` && !s.code && line?.[0] === 1 && line[1],
      JSON.stringify([s, line]),
    );
    await h.shot('unanswered-answered-' + id);
  }
  await again(c, Object.keys(ANSWERED), ' after an error');
}

// An agent system that took too long is named as that, by its words or by the
// status of the answer.
async function tookTooLong(c) {
  const { h, answerWith, lose, reload, lost, state } = c;
  for (const [kind, by] of [
    ['words', 'its words'],
    ['status', 'the status 504'],
  ]) {
    answerWith(kind);
    await lose();
    await reload('agents');
    await lost('agents');
    await sleep(300);
    const s = await state('agents');
    h.check(
      `agents: a time-out, told by ${by}, is named as the agent system's`,
      s.said.startsWith('The agent system did not answer ') && !s.code,
      JSON.stringify(s),
    );
    await again(c, ['agents'], ' after a time-out');
  }
}

// What was read stays and ages in the bar's words.
async function kept(c, id) {
  const { h, E, lose, mend, go, state, refresh, bar, updated, later, backToNow } = c;
  const stream = STREAMED.includes(id);
  // A list of rows or parts is compared by its count, another by its words without their ages.
  const HELD = !SHOWN[id]
    ? `document.querySelector('#section-${id} .section-body').innerText.replace(/\\b\\d+[smhd]\\b/g, '').replace(/\\s+/g, ' ')`
    : `String(document.querySelectorAll('#section-${id} ${SHOWN[id]}').length)`;
  await go(id);
  await updated();
  await h.until(`!['', '0'].includes(${HELD})`, 15000);
  await sleep(500);
  const held = await E(HELD);
  // A stream's page is left and shown again, another is read by Refresh.
  if (stream) await go('usage');
  await lose();
  if (stream) await go(id);
  else await refresh();
  const told = await bar('Not updated');
  const s = await state(id);
  const still = await E(HELD);
  h.check(
    `${id}: what was read stays, and the bar says it was not updated`,
    told && !s.said && still === held && !['', '0'].includes(held),
    JSON.stringify([s, held.slice(0, 80), still.slice(0, 80)]),
  );
  await later();
  h.check(`${id}: after a while the bar says how old it is`, await bar('Data 2m old', 5000), JSON.stringify(await state(id)));
  await h.shot('unanswered-stale-' + id);
  await mend();
  await backToNow();
  await go('usage');
  await go(id);
  await refresh();
  await updated();
}

// A failure that comes long after the last good reading: the age is that
// reading's, not the failure's.
async function keptLong(c, id) {
  const { h, lose, mend, go, state, refresh, bar, updated, later, backToNow } = c;
  const stream = STREAMED.includes(id);
  await go(id);
  await updated();
  await sleep(500);
  if (stream) await go('usage');
  await lose();
  await later();
  if (stream) await go(id);
  else await refresh();
  h.check(
    `${id}: a failure long after the last good reading says how old that is`,
    await bar('Data 2m old'),
    JSON.stringify(await state(id)),
  );
  await mend();
  await backToNow();
  await go('usage');
  await go(id);
  await refresh();
  await updated();
}

// The connection itself gone: the bar's words change after a minute too.
async function disconnected(c) {
  const { h, E, bar } = c;
  await E(`(async () => { const s = await import('/app/store.js'); s.holdForTest(true); s.dropForTest(); return true; })()`);
  const gone = await bar('Disconnected', 5000);
  await E(`window.__amShift = 125000`);
  const aged = await bar('Data 2m old', 5000);
  const mode = await E(`document.querySelector('.live').dataset.mode`);
  h.check(
    'with the connection gone the bar says so and, after a minute, how old the data is',
    gone && aged && mode === 'down',
    JSON.stringify([gone, aged, mode]),
  );
  await E(`(window.__amShift = 0, import('/app/store.js').then((s) => s.holdForTest(false)), true)`);
}

// No first picture: the one a page is served with is withheld, and so is the stream.
async function noPicture(c) {
  const { h, E, answerWith, lose, mend, press, found, state } = c;
  const { identifier } = await h.page('Page.addScriptToEvaluateOnNewDocument', { source: NO_BOOT });
  for (const [kind, name] of [
    ['gateway', 'a stream that is refused'],
    ['never', 'a stream that never answers'],
  ]) {
    answerWith(kind);
    await lose(['*/api/stream*']);
    await E(`(location.hash = '#/containers', setTimeout(() => location.reload(), 50), true)`);
    await sleep(800);
    // With no first view the veil over the page lifts by its own timer.
    await h.until(`!document.documentElement.hasAttribute('data-veil')`, 10000);
    const said = await h.until(`!!document.querySelector('#section-containers .is-lost')?.getClientRects().length`, 25000);
    const s = await state('containers');
    h.check(`containers, ${name}: says that the monitor did not answer`, said && s.said === SAID && !s.code, JSON.stringify(s));
    await h.shot('unanswered-no-picture-' + kind);
    await mend();
    await press('containers');
    h.check(`containers, ${name}: Try again brings the page`, await found('containers'), JSON.stringify(await state('containers')));
  }
  await gaveUp(c);
  await secondTab(c);
  await h.page('Page.removeScriptToEvaluateOnNewDocument', { identifier });
}

// A tab that gives up the stream before any picture has not found it silent.
async function gaveUp(c) {
  const { h, E, answerWith, lose, mend } = c;
  answerWith('never');
  await lose(['*/api/stream*']);
  await E(`(setTimeout(() => location.reload(), 50), true)`);
  await sleep(2000);
  await E(`(window.dispatchEvent(new PageTransitionEvent('pagehide')), true)`);
  // Longer than the 15 s the first picture is waited for.
  await sleep(17000);
  const unheard = await E(`import('/app/store.js').then((s) => s.store.unheard)`);
  h.check('containers: a tab that gave up the stream does not take it for silent', unheard === false, String(unheard));
  await mend();
}

// A second window on the page, driven by a session of its own.
async function openTab(h) {
  const { targetId } = await h.cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true });
  const { sessionId } = await h.cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const tab = (method, params) => h.cdp.send(method, params, sessionId);
  const T = async (expression) => (await tab('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
  const holds = async (expression, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await T(expression).catch(() => false)) return true;
    return false;
  };
  return { targetId, tab, T, holds };
}

// A second tab holds no stream: its Try again has the first open it anew.
async function secondTab(c) {
  const { h, E, srv, answerWith, lose, mend } = c;
  answerWith('never');
  await lose(['*/api/stream*']);
  await E(`(location.hash = '#/containers', setTimeout(() => location.reload(), 50), true)`);
  await sleep(800);
  const { targetId, tab, T, holds } = await openTab(h);
  await tab('Page.enable');
  await tab('Page.addScriptToEvaluateOnNewDocument', { source: NO_BOOT });
  await tab('Page.navigate', { url: srv.base + '#/containers' });
  const shownLost = `!!document.querySelector('#section-containers .is-lost')?.getClientRects().length`;
  const said = await holds(shownLost, 30000);
  // The first tab's request stays unanswered; the next one is let through.
  answerWith('pass');
  await T(`(document.querySelector('#section-containers .is-lost button')?.click(), true)`);
  const read = said && (await holds(`import('/app/store.js').then((s) => !!s.store.snapshot)`, 12000));
  h.check('containers, a second tab: Try again has the stream opened anew', read, JSON.stringify([said, read]));
  await h.cdp.send('Target.closeTarget', { targetId });
  await mend();
}

// Only a request that got no answer is said as a monitor that did not answer.
async function ownFault(c) {
  const { h, E } = c;
  const words = await E(`(async () => {
    const { answerOf } = await import('/app/shell.js'), { fetchJSON } = await import('/app/store.js');
    const real = window.fetch;
    window.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
    const lost = await fetchJSON('/x').catch((err) => err);
    window.fetch = real;
    return [answerOf(new TypeError('x is not a function'), 'It could not be read'), lost.lost, answerOf(lost, 'It could not be read')]; })()`);
  h.check(
    "a fault of the page's own code is not said as a monitor that did not answer; a lost request is",
    JSON.stringify(words) === JSON.stringify([{ title: 'It could not be read', reason: '' }, true, null]),
    JSON.stringify(words),
  );
}

async function check(h, sock) {
  const c = await bench(h, sock);
  await h.viewport(1440, 900);
  await unanswered(c);
  await answered(c);
  await tookTooLong(c);
  c.answerWith('gateway');
  await c.reload('agents');
  for (const id of PAGES) await kept(c, id);
  for (const id of ['system', 'pr-previews']) await keptLong(c, id);
  await disconnected(c);
  await noPicture(c);
  await ownFault(c);
  h.check('no console errors, exceptions or CSP violations', !h.problems.length, h.problems.join('\n'));
}
