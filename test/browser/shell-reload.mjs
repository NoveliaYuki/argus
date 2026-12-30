#!/usr/bin/env node
// Headless browser check of the reload speed with many tabs open. A browser
// lets one host hold 6 connections (HTTP/1.1); with a stream in every tab a
// reload waited behind them. Now one tab (the leader) holds the one
// /api/stream and passes it on to the others, and a page closes every stream
// when it is left. Proved here with 5 extra visible tabs of the same origin:
// a normal and a hard reload of the page under test (and of the leader) is
// ready within 1000 ms, only one /api/stream is open across all tabs, and
// when the leader goes another tab takes the stream over and says connected.
//
//   node test/browser/shell-reload.mjs [--out DIR] [--chrome PATH] [--theme light|dark]
//
// It builds the program and starts it with the built-in "studio" example on
// a free 127.0.0.1 port. Needs Node 22+ and Chrome.

import { Harness, sleep } from './lib/harness.mjs';

const EXTRA = 5;
const LIMIT_MS = 1000;
const READY = `!!window.__amReady && !document.documentElement.hasAttribute('data-veil')`;
// The same, for a tab without the harness's ready mark.
const READY_TAB = `(async () => { if (document.documentElement.hasAttribute('data-veil') || !document.body || !document.body.dataset.section) return false; const m = await import('/app/store.js'); return !!m.store.snapshot; })()`;

async function startTheCounters(ctx) {
  const { h } = ctx;
  const bin = h.build();
  const { base } = await h.serve(bin, ['-example', 'studio', '-no-containers']);
  console.log('program: ' + base + ' (example studio)');

  // Every EventSource on /api/stream a page makes is counted by the page
  // itself (installed before its scripts): open ones are those not closed.
  const counter = `(() => {
    const all = (window.__streams = []);
    const Real = window.EventSource;
    window.EventSource = class extends Real { constructor(url, o) { super(url, o); if (/\\/api\\/stream(\\?|$)/.test(String(url))) all.push(this); } };
    const RealBC = window.BroadcastChannel;
    if (RealBC) {
      const chs = (window.__channels = []);
      window.BroadcastChannel = class extends RealBC { constructor(n) { super(n); this.__closed = false; chs.push(this); } close() { this.__closed = true; super.close(); } };
    }
  })();`;
  // Run after the counter in a tab that has to do without a browser feature.
  const noLocks = `Object.defineProperty(Navigator.prototype, 'locks', { configurable: true, get: () => undefined });`;
  const noChannel = `window.BroadcastChannel = undefined;`;
  await h.browser();
  await h.page('Page.addScriptToEvaluateOnNewDocument', { source: counter });
  await h.viewport(1200, 800);
  const COUNT = `(window.__streams || []).filter((s) => s.readyState !== 2).length`;
  Object.assign(ctx, { base, counter, noLocks, noChannel, COUNT });
}

// The extra tabs first: the first of them becomes the leader.
async function openTheExtraTabs(ctx) {
  const { h, base, counter } = ctx;
  const tabs = [];
  for (let i = 0; i < EXTRA; i++) {
    // Each in a window of its own, so that every one of them is visible.
    const { targetId } = await h.cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true });
    const { sessionId } = await h.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await h.cdp.send('Page.enable', {}, sessionId);
    await h.cdp.send('Runtime.enable', {}, sessionId);
    await h.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: counter }, sessionId);
    await h.cdp.send('Page.navigate', { url: base }, sessionId);
    tabs.push({ targetId, sessionId, alive: true });
    await sleep(300);
  }
  const ev = async (t, expr, ms = 4000) => {
    // A page whose reload is stalled does not answer: give up on the call (the caller sees an error).
    /** @type {NodeJS.Timeout | number} */
    let timer = 0;
    const r = await Promise.race([
      h.cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, t.sessionId),
      new Promise((_, no) => {
        timer = setTimeout(() => no(new Error('tab: no answer')), ms);
      }),
    ]).finally(() => clearTimeout(timer));
    if (r.exceptionDetails)
      throw new Error('tab: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  };
  const waitReady = async (t, ms = 10000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await ev(t, READY_TAB).catch(() => false)) return true;
      await sleep(50);
    }
    return false;
  };
  let allReady = true;
  for (const t of tabs) allReady = (await waitReady(t)) && allReady;
  h.check('the 5 extra tabs load', allReady);
  if (!allReady) return false;
  Object.assign(ctx, { tabs, ev, waitReady });
  return true;
}

// The page under test is the harness's own tab (a follower: it came last).
async function openThePageUnderTest(ctx) {
  const { h, base, tabs } = ctx;
  if (!h.check('the page loads', await h.load(base), h.problems.join(' / '))) return false;
  const me = { sessionId: h.session, main: true };
  const all = () => [me, ...tabs.filter((t) => t.alive)];
  Object.assign(ctx, { me, all });
  return true;
}

async function everyTabVisible(ctx) {
  const { h, ev, all } = ctx;
  const vis = await Promise.all(all().map((t) => ev(t, `document.visibilityState`)));
  h.check(
    'every tab is visible',
    vis.every((v) => v === 'visible'),
    JSON.stringify(vis),
  );
}

async function oneLeaderOneStream(ctx) {
  const { h, COUNT, ev, all } = ctx;
  const LEAD = `import('/app/store.js').then((m) => m.store.leader)`;
  // How many tabs lead. Code without the leader field (the old page, one
  // stream per tab) is counted by its streams alone: n is -1 then.
  const leaders = async (set = all()) => {
    const flags = await Promise.all(set.map((t) => ev(t, LEAD).catch(() => undefined)));
    return flags.some((f) => f !== undefined) ? flags.filter((f) => f === true).length : -1;
  };
  // Waits for exactly one leader and one open stream.
  const settled = async (ms = 6000) => {
    const end = Date.now() + ms;
    let n = 0;
    let s = 0;
    while (Date.now() < end) {
      n = await leaders();
      s = (await Promise.all(all().map((t) => ev(t, COUNT).catch(() => 0)))).reduce((a, b) => a + b, 0);
      if ((n === 1 || n === -1) && s === 1) return { ok: true, leaders: n, streams: s };
      await sleep(100);
    }
    return { ok: false, leaders: n, streams: s };
  };
  const one = await settled();
  h.check('6 tabs: one leader and only one /api/stream open across all tabs', one.ok, JSON.stringify(one));
  const connected = await Promise.all(all().map((t) => ev(t, `import('/app/store.js').then((m) => m.store.connected)`)));
  h.check('every tab shows connected', connected.every(Boolean), JSON.stringify(connected));
  Object.assign(ctx, { LEAD, settled });
}

// Reload a tab and time it from the call to the first drawn page.
async function reloadTimes(ctx) {
  const { h, ev, me, settled } = ctx;
  const reload = async (t, ignoreCache) => {
    const t0 = Date.now();
    await h.cdp.send('Page.reload', { ignoreCache }, t.sessionId);
    const end = t0 + 15000;
    const expr = t.main ? READY : READY_TAB;
    while (Date.now() < end) {
      if (await ev(t, expr).catch(() => false)) return Date.now() - t0;
      await sleep(20);
    }
    return -1;
  };
  for (const [label, hard] of [
    ['normal', false],
    ['hard', true],
    ['normal', false],
    ['hard', true],
  ]) {
    const ms = await reload(me, hard);
    h.check(`the page under test: ${label} reload ready within ${LIMIT_MS} ms with 5 other tabs`, ms >= 0 && ms <= LIMIT_MS, ms + ' ms');
    const s = await settled();
    h.check(`after the ${label} reload: one leader and one stream`, s.ok, JSON.stringify(s));
    await sleep(300);
  }
  Object.assign(ctx, { reload });
}

// The leader itself: reloaded, the lock passes to another tab at once.
async function reloadingTheLeader(ctx) {
  const { h, ev, all, settled, reload } = ctx;
  const flags = await Promise.all(all().map((t) => ev(t, `import('/app/store.js').then((m) => m.store.leader)`).catch(() => false)));
  const lead = all()[flags.findIndex(Boolean)];
  if (h.check('a leader tab is found', !!lead)) {
    const ms = await reload(lead, true);
    h.check(`the leader: hard reload ready within ${LIMIT_MS} ms`, ms >= 0 && ms <= LIMIT_MS, ms + ' ms');
    const s = await settled();
    h.check("after the leader's reload: one leader and one stream", s.ok, JSON.stringify(s));
  }
}

async function closingTheLeader(ctx) {
  const { h, ev, all, settled } = ctx;
  const flags2 = await Promise.all(all().map((t) => ev(t, `import('/app/store.js').then((m) => m.store.leader)`).catch(() => false)));
  const gone = all()[flags2.findIndex(Boolean)];
  if (h.check('a leader tab is found to close', !!gone)) {
    if (gone.main) {
      await h.page('Page.navigate', { url: 'about:blank' });
    } else {
      await h.cdp.send('Target.closeTarget', { targetId: gone.targetId });
      gone.alive = false;
    }
    const s = await settled();
    h.check('the leader closed: another tab took the stream over (one leader, one stream)', s.ok, JSON.stringify(s));
    const rest = all().filter((t) => t !== gone);
    const conn = await Promise.all(rest.map((t) => ev(t, `import('/app/store.js').then((m) => m.store.connected)`).catch(() => false)));
    const modes = await Promise.all(
      rest.map((t) => ev(t, `(document.querySelector('.live') || {dataset: {}}).dataset.mode || ''`).catch(() => '')),
    );
    h.check('after the takeover the status shows connected in every tab', conn.every(Boolean), JSON.stringify({ conn, modes }));
    // New messages still reach a follower through the new leader.
    const follower = rest.find((t) => !t.main) || rest[0];
    const heard = await ev(
      follower,
      `import('/app/store.js').then((m) => new Promise((r) => { const at = m.store.heardAt; const t = setInterval(() => { if (m.store.heardAt > at) { clearInterval(t); r(true); } }, 100); setTimeout(() => { clearInterval(t); r(false); }, 20000); }))`,
      25000,
    );
    h.check('a follower still hears the server through the new leader', heard);
  }
}

// Without Web Locks, or without BroadcastChannel, a tab keeps its own stream
// (as before) and the page works: connected, one status, no shared leader.
async function withoutTheFeatures(ctx) {
  const { h, base, counter, noLocks, noChannel, ev, waitReady, settled } = ctx;
  const newTab = async (extra) => {
    const { targetId } = await h.cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true });
    const { sessionId } = await h.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await h.cdp.send('Page.enable', {}, sessionId);
    await h.cdp.send('Runtime.enable', {}, sessionId);
    await h.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: counter }, sessionId);
    if (extra) await h.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: extra }, sessionId);
    await h.cdp.send('Page.navigate', { url: base }, sessionId);
    return { targetId, sessionId, alive: true };
  };
  const fallbacks = [];
  for (const [label, src] of [
    ['no navigator.locks', noLocks],
    ['no BroadcastChannel', noChannel],
  ]) {
    const t = await newTab(src);
    fallbacks.push(t);
    const ready = await waitReady(t);
    const info =
      ready &&
      (await ev(
        t,
        `import('/app/store.js').then(async (m) => { for (let i = 0; i < 100 && !m.store.connected; i++) await new Promise((r) => setTimeout(r, 100)); return { locks: !!navigator.locks, bc: typeof BroadcastChannel, leader: m.store.leader, connected: m.store.connected, streams: (window.__streams || []).filter((s) => s.readyState !== 2).length, status: document.querySelectorAll('.live').length, mode: (document.querySelector('.live') || { dataset: {} }).dataset.mode || '' }; })`,
        15000,
      ));
    h.check(`${label}: the page loads and shows connected`, !!ready && !!info && info.connected, JSON.stringify(info));
    h.check(
      `${label}: the tab keeps its own stream (leader, one stream) and shows one status`,
      !!info && info.leader === true && info.streams === 1 && info.status === 1 && info.mode !== '',
      JSON.stringify(info),
    );
  }
  const shared = await settled();
  h.check('the tabs with the features still share one stream while the two without keep theirs', shared.ok, JSON.stringify(shared));
  for (const t of fallbacks) await h.cdp.send('Target.closeTarget', { targetId: t.targetId }).catch(() => {});
}

// A leader that stays hidden lets go of the stream after 5 s; another
// visible tab takes it over; shown again it is a follower.
async function aLeaderThatStaysHidden(ctx) {
  const { h, COUNT, ev, all, LEAD, settled } = ctx;
  const setVisible = (t, vis) =>
    ev(
      t,
      `(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => '${vis ? 'visible' : 'hidden'}' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${!vis} }); document.dispatchEvent(new Event('visibilitychange')); })()`,
    );
  const isLeader = (t) => ev(t, LEAD).catch(() => false);
  const nowLead = async () => {
    const flags = await Promise.all(all().map(isLeader));
    return all()[flags.findIndex(Boolean)];
  };
  const hiddenOne = await nowLead();
  if (h.check('a leader tab is found to hide', !!hiddenOne)) {
    await setVisible(hiddenOne, false);
    const t0 = Date.now();
    await sleep(2000);
    h.check('hidden for 2 s the leader still holds the stream', (await isLeader(hiddenOne)) === true && (await ev(hiddenOne, COUNT)) === 1);
    let freed = false;
    while (Date.now() - t0 < 12000 && !freed) {
      freed = !(await isLeader(hiddenOne)) && (await ev(hiddenOne, COUNT)) === 0;
      if (!freed) await sleep(200);
    }
    h.check('hidden past 5 s the leader closes its stream and lets go of the lock', freed, Date.now() - t0 + ' ms');
    const s = await settled();
    h.check(
      'another visible tab took the stream over (one leader, one stream, not the hidden one)',
      s.ok && !(await isLeader(hiddenOne)),
      JSON.stringify(s),
    );
    await setVisible(hiddenOne, true);
    const back = await settled();
    const conn = await Promise.all(all().map((t) => ev(t, `import('/app/store.js').then((m) => m.store.connected)`).catch(() => false)));
    h.check(
      'shown again the tab is a follower and every tab shows connected',
      back.ok && !(await isLeader(hiddenOne)) && conn.every(Boolean),
      JSON.stringify({ back, conn }),
    );
  }
}

// No leak after many reloads and loads: one lock held, one request waiting
// per follower, one open channel per tab, one stream in all.
async function noLeakAfterManyReloads(ctx) {
  const { h, base, ev, me, all, settled, reload } = ctx;
  for (let i = 0; i < 6; i++) await reload(me, i % 2 === 1);
  for (let i = 0; i < 3; i++) await h.load(base);
  const leak = await settled();
  const q = await ev(
    me,
    `navigator.locks.query().then((q) => ({ held: q.held.filter((l) => l.name === 'agent-monitor.stream-leader').length, pending: q.pending.filter((l) => l.name === 'agent-monitor.stream-leader').length }))`,
  );
  const chans = await Promise.all(all().map((t) => ev(t, `(window.__channels || []).filter((c) => !c.__closed).length`).catch(() => -1)));
  h.check('after 6 reloads and 3 loads: one leader and one stream', leak.ok, JSON.stringify(leak));
  h.check(
    'no lock leak: one held, one waiting per other tab',
    q.held === 1 && q.pending === all().length - 1,
    JSON.stringify({ q, tabs: all().length }),
  );
  h.check(
    'no channel leak: every tab has exactly one open channel',
    chans.every((n) => n === 1),
    JSON.stringify(chans),
  );
}

async function noProblemInThePage(ctx) {
  const { h } = ctx;
  await h.stayedVisible();
  h.check('no problems in the page under test', h.problems.length === 0, h.problems.join(' / '));
}

Harness.main(async (h) => {
  const ctx = { h };
  await startTheCounters(ctx);
  if (!(await openTheExtraTabs(ctx))) return;
  if (!(await openThePageUnderTest(ctx))) return;
  await everyTabVisible(ctx);
  await oneLeaderOneStream(ctx);
  await reloadTimes(ctx);
  await reloadingTheLeader(ctx);
  await closingTheLeader(ctx);
  await withoutTheFeatures(ctx);
  await aLeaderThatStaysHidden(ctx);
  await noLeakAfterManyReloads(ctx);
  await noProblemInThePage(ctx);
});
