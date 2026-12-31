// The page's one live connection and the data it brings.
//
// One EventSource on /api/stream feeds everything (see docs/ARCHITECTURE.md,
// "Browser API"). Sections read `store` and subscribe with `on(type, fn)`
// (an endpoint of its own is kept current with `follow`, further down):
//   'snapshot'   a full picture replaced everything
//   'state'      store.state changed (statuses, counts, links, notices)
//   'activity'   new events arrived: fn(events) oldest first
//   'relog'      lines changed or went in place (a day's summary, a bot's
//                last activity): fn(events), all that are kept
//   'heartbeat'  the server is alive and nothing changed
//   'suites'     the test queue changed: fn(view), the whole of it
//   'connection' the connection went up or down: fn(connected)
//   'unheard'    no first picture: the stream broke or stayed silent
// Other stream event names (added by later server features) can be heard
// with `onStream(name, fn)`; fn receives the parsed object, or null for a body
// that is no JSON object.

import { onReadChange } from './status.js';
import { asRecord, isRecord, mark, marked, now, parseRecord } from './util.js';

export { openThing, readFailures, readResult, refreshRound, roundUnderWay, streamed, unreadSince } from './status.js';

const MAX_EVENTS = 500;
const QUIET_LIMIT = 15000; // no message for this long: treat as disconnected
const ERROR_GRACE = 4000; // a reconnect within this time is not shown
const AWAY_MIN = 5000; // away this long: ask for a fresh picture at once on coming back
const HIDDEN_CLOSE = 5000; // close the stream after the page was hidden this long
const RETRY_MS = 1000; // a lost connection is tried again this often
const REFUSED_MS = 5000; // a refused stream is tried again at least this often while the page is shown
const HIDDEN_MS = 30000; // and only this often while it is hidden
/** The fallback poll of an endpoint the server pushes. */
export const SLOW_MS = 60000;

let lastHeard = /** @type {import('./util.js').Mark | null} */ (null); // when the server was last heard

/** What the server last said and how the stream to it stands. */
export const store = {
  snapshot: /** @type {Snapshot | null} */ (null), // the last full snapshot (app, teams, bots)
  state: /** @type {PageState | null} */ (null),
  events: /** @type {ActivityEvent[]} */ ([]), // newest first
  connected: false,
  everConnected: false,
  unheard: false, // the stream broke, or stayed silent, before any picture came
  build: '', // the program build this page started with (app.build)
  reloading: false, // a reload for a new build is under way
  opens: 0, // streams opened (for the browser checks)
  leader: false, // this tab holds the one shared stream (all tabs of the origin share it)
  /** When the server last pushed a state or a heartbeat, to this window or to the one that passed it on (0: never). */
  get heardAt() {
    return lastHeard ? marked(lastHeard) : 0;
  },
  updating: false, // back after a while away: the picture shown is the last known one, a fresh one is on its way
  fresh: /** @type {FreshTable | null} */ (null), // the freshness table as the server last sent it: {at, serverTime, sources}
};

onReadChange(() => emit('read'));

const handlers = new Map();
const streamHandlers = new Map();

/**
 * Calls fn for each event of a type, until the returned function is called.
 *
 * @param {string} type
 * @param {(data?: any) => void} fn what each type gives is its caller's to say
 */
export function on(type, fn) {
  if (!handlers.has(type)) handlers.set(type, new Set());
  handlers.get(type).add(fn);
  return () => handlers.get(type).delete(fn);
}

/**
 * @param {string} type
 * @param {unknown} [data]
 */
function emit(type, data) {
  const set = handlers.get(type);
  if (!set) return;
  for (const fn of [...set]) {
    try {
      fn(data);
    } catch (err) {
      console.error(err);
    }
  }
}

/**
 * Calls fn for each message of a name from the server's stream, until the
 * returned function is called.
 *
 * @param {string} name
 * @param {(data?: any) => void} fn what each name brings is its caller's to say
 */
export function onStream(name, fn) {
  if (!streamHandlers.has(name)) {
    streamHandlers.set(name, new Set());
    if (es) listen(es, name);
    // A follower tells the leader, which has to listen for the name too.
    if (shared && !leader) send({ t: 'names', names: [name] });
  }
  streamHandlers.get(name).add(fn);
  return () => streamHandlers.get(name).delete(fn);
}

/** @type {EventSource | null} */
let es = null;
let retryTimer = 0;
let retryDelay = 1000;
let quietTimer = 0;
let graceTimer = 0;
let hiddenTimer = 0;
let closedForHidden = false;
let firstTimer = 0; // how long the first picture is waited for

function setConnected(/** @type {boolean} */ v) {
  if (store.connected === v) return;
  store.connected = v;
  if (v) store.everConnected = true;
  emit('connection', v);
  for (const l of loops) l.replan();
  if (leader) send({ t: 'conn', v });
}

function alive() {
  clearTimeout(graceTimer);
  graceTimer = 0;
  retryDelay = 1000;
  clearTimeout(quietTimer);
  quietTimer = 0;
  // A follower trusts the leader's relayed state; only the leader times the stream.
  if (shared && !leader) return;
  quietTimer = setTimeout(() => {
    setConnected(false);
    reconnect(0);
  }, QUIET_LIMIT);
  setConnected(true);
}

// The stream broke, or stayed silent too long, before it gave a first picture.
function notHeard() {
  if (store.snapshot || store.unheard) return;
  store.unheard = true;
  emit('unheard');
  if (leader) send({ t: 'conn', v: false, unheard: true });
}

/** Asks for the stream again at once: Try again of a page that has no picture yet. */
export function askAgain() {
  store.unheard = false;
  retryDelay = 1000;
  if (shared && !leader) {
    // The tab that holds the stream opens it anew; its answer comes after.
    send({ t: 'retry' });
    hello();
  } else open();
}

/**
 * Puts newer versions of lines in their place (by time, newest first) and
 * takes out lines that went. It reports whether anything changed.
 *
 * @param {ActivityEvent[]} replaced
 * @param {string[]} removed
 */
function relog(replaced, removed) {
  if (!replaced.length && !removed.length) return false;
  const out = new Set(removed.concat(replaced.map((e) => e && e.id)));
  const keep = store.events.filter((e) => !out.has(e.id));
  for (const ev of replaced) {
    if (!ev || !ev.id) continue;
    const t = Date.parse(ev.time);
    let i = keep.findIndex((e) => Date.parse(e.time) < t);
    if (i < 0) i = keep.length;
    keep.splice(i, 0, ev);
  }
  store.events = keep.slice(0, MAX_EVENTS);
  return true;
}

function addEvents(/** @type {ActivityEvent[]} */ list) {
  const seen = new Set(store.events.map((e) => e.id));
  /** @type {ActivityEvent[]} */
  const fresh = [];
  for (const ev of list) {
    if (!ev || !ev.id || seen.has(ev.id)) continue;
    seen.add(ev.id);
    fresh.push(ev);
  }
  if (!fresh.length) return fresh;
  store.events = fresh.slice().reverse().concat(store.events).slice(0, MAX_EVENTS);
  return fresh;
}

// Always current: when the program was replaced by a different build (its
// build id in the stream's snapshot differs from the one this page started
// with), the page reloads itself once, quietly. A guard in sessionStorage
// allows one reload per new build and none within 20 seconds of the last,
// so a mix-up can never become a reload loop.

const RELOAD_KEY = 'agent-monitor.reloaded';
const RELOAD_GAP = 20000;

function readGuard() {
  try {
    return JSON.parse(sessionStorage.getItem(RELOAD_KEY) || 'null') || {};
  } catch {
    return {};
  }
}

// Whether a snapshot of build `next` reloads the page now.
function shouldReload(/** @type {string} */ next) {
  if (!next || !store.build || next === store.build) return false;
  const g = readGuard();
  if (g.build === next) return false;
  if (typeof g.at === 'number' && Math.abs(Date.now() - g.at) < RELOAD_GAP) return false;
  return true;
}

function checkBuild(/** @type {ProgramInfo | undefined} */ app) {
  const next = app && app.build;
  if (!next) return false;
  if (!store.build) {
    store.build = next;
    return false;
  }
  if (!shouldReload(next)) return false;
  try {
    sessionStorage.setItem(RELOAD_KEY, JSON.stringify({ build: next, at: Date.now() }));
  } catch {
    return false; // without the guard a reload could repeat: stay
  }
  store.reloading = true;
  location.reload();
  return true;
}

// The freshness table, `at` being when it arrived, on this page's clock.
function freshTable(
  /** @type {string} */ serverTime,
  /** @type {FreshSource[]} */ sources,
  /** @type {import('./util.js').Mark} */ arrived,
) {
  return {
    get at() {
      return marked(arrived);
    },
    serverTime,
    sources,
  };
}

/**
 * The server's freshness table comes with every state and every
 * heartbeat, which also say that the server is heard.
 *
 * @param {string | undefined} serverTime
 * @param {FreshSource[] | undefined} sources
 */
function noteFresh(serverTime, sources) {
  lastHeard = mark();
  if (Array.isArray(sources) && serverTime) store.fresh = freshTable(serverTime, sources, lastHeard);
}

/** @typedef {{ heardAt: number, fresh: FreshTable | null }} Heard when the leading window heard, and what */

// A picture the leading window passes on is as old there as here.
function noteHeard(/** @type {Heard} */ { heardAt, fresh }) {
  lastHeard = mark(now() - heardAt);
  if (fresh) store.fresh = freshTable(fresh.serverTime, fresh.sources, mark(now() - fresh.at));
}

/**
 * How long ago one source of the freshness table was last checked and last
 * changed, on this page's clock (see freshness.js for the top bar's own use),
 * and whether its checks stalled: not checked for 3 of its own intervals
 * while something was checking it. null before the source reported.
 */
export function freshOf(/** @type {string} */ id) {
  const f = store.fresh;
  const x = f && f.sources && f.sources.find((s) => s.id === id);
  if (!x) return null;
  const server = Date.parse(f.serverTime);
  const wait = Date.now() - f.at;
  // A time the source does not have stays NaN through the ages.
  const checked = x.checkedAt ? Date.parse(x.checkedAt) : NaN;
  const changed = x.changedAt ? Date.parse(x.changedAt) : NaN;
  const every = Math.max(1, x.everySeconds || 1) * 1000;
  return {
    checkedAt: checked,
    checkedAge: server - checked + wait,
    changedAge: server - changed + wait,
    idle: !!x.idle,
    stalled: !x.idle && server - checked > 3 * every,
  };
}

const forgets = (/** @type {any} */ st, /** @type {any} */ old) => st && st.state === 'unknown' && old && old.state !== 'unknown';

// While the program has not read since it started (state.updatedAt null),
// its picture holds every bot as unknown; a page that already knows better
// keeps what it knows until the first reading comes (never the defaults).
function keepKnown(/** @type {PageState | null | undefined} */ next) {
  const prev = store.state;
  if (!next || !next.status || !prev || !prev.status || next.updatedAt) return;
  for (const [id, st] of Object.entries(next.status)) {
    const old = prev.status[id];
    if (forgets(st, old)) /** @type {NonNullable<PageState['status']>} */ (next.status)[id] = old;
  }
}

// Teams are a list of records or are not there: what reads them looks at each.
function keepRecords(/** @type {{ teams?: any }} */ data) {
  if (Array.isArray(data.teams)) data.teams = data.teams.filter(isRecord);
  else delete data.teams;
}

// The update after coming back: over when the program says a reading is in
// (state.resuming is false) (or after a few seconds, so the hint never stays).
const UPDATING_MAX = 8000;
let updatingTimer = 0;
function setUpdating(/** @type {boolean} */ on) {
  if (store.updating === on) return;
  store.updating = on;
  clearTimeout(updatingTimer);
  updatingTimer = on ? setTimeout(() => setUpdating(false), UPDATING_MAX) : 0;
  emit('updating', on);
}
function noteReading(/** @type {PageState | null | undefined} */ state) {
  if (store.updating && state && !state.resuming) setUpdating(false);
}

/** @type {Record<string, (data?: any, passed?: Heard) => void>} each takes the parsed message of its name */
const builtIn = {
  pushes(data) {
    setFollowed(data && data.names);
  },
  snapshot(data, passed) {
    if (!data || !Array.isArray(data.bots)) return;
    if (checkBuild(data.app)) return;
    keepKnown(data.state);
    keepRecords(data);
    store.snapshot = data;
    store.unheard = false;
    store.state = data.state || null;
    store.events = (data.events || []).slice(0, MAX_EVENTS);
    if (passed) noteHeard(passed);
    else noteFresh(data.state && data.state.serverTime, data.state && data.state.live && data.state.live.fresh);
    emit('snapshot', data);
    noteReading(data.state);
  },
  state(data) {
    if (!data || !data.status) return;
    keepKnown(data);
    store.state = data;
    noteFresh(data.serverTime, data.live && data.live.fresh);
    emit('state', data);
    noteReading(data);
  },
  suites(data) {
    if (!data) return;
    // The kept snapshot says it too, for whoever reads it later (a tab that joins).
    if (store.snapshot) store.snapshot.suites = data;
    emit('suites', data);
  },
  activity(data) {
    // Lines that changed or went (a day's summary that counted
    // on, a bot's last activity) are put in place without animation.
    const changed = relog((data && data.replaced) || [], (data && data.removed) || []);
    const fresh = addEvents((data && data.events) || []);
    if (changed) emit('relog', store.events);
    if (fresh.length) emit('activity', fresh);
  },
  heartbeat(data) {
    if (data) noteFresh(data.serverTime, data.sources);
    if (data && store.state) {
      store.state.serverTime = data.serverTime;
      store.state.updatedAt = data.updatedAt;
      if (store.state.delayed !== !!data.delayed) {
        store.state.delayed = !!data.delayed;
        emit('state', store.state);
      }
    }
    emit('heartbeat', data);
  },
};

// Pushed events. The server names an endpoint on the stream when it changed
// (a stamp, or the whole work feed). follow() reads it then, and otherwise
// only on a slow timer. After the stream opens the server says which names it
// follows ("pushes"); those are on the slow timer from then on. Without that
// event a name counts as pushed only once it came in this server run; until
// then it is polled at its own rate.

const PUSHED = new Set(['work', 'pipeline', 'memory', 'usage', 'system', 'expenses', 'job']);
const heard = new Set(); // pushed names that came in this server run
let followed = /** @type {Set<string> | null} */ (null); // the names the server says it follows (null: it has not said)
/** @typedef {{ epoch?: string, rev: number }} Stamp */
/** @typedef {{ name: string, changed(): void, tell(data?: Stamp): void, now(): Promise<unknown>, reread(): Promise<unknown>, readSince(at: number): boolean, pushing(): boolean | null, dirty: boolean, start(): Promise<unknown>, watch(): void, stop(): void, opened(): void, replan(): void }} Loop */
/** @type {Set<Loop>} */
const loops = new Set();
const revs = new Map(); // the newest rev applied, by event name
let epoch = '';
let openedAt = 0;
let reopened = false;

/**
 * False for a message older than one of its kind already applied. Another
 * epoch is another server run: its revs, names and token start over.
 *
 * @param {string} name
 * @param {Stamp | null | undefined} data
 */
function inOrder(name, data) {
  if (!data || !data.epoch) return true;
  if (data.epoch !== epoch) {
    const restarted = !!epoch;
    const tellNow = restarted && !reopened;
    epoch = data.epoch;
    reopened = false;
    revs.clear();
    heard.clear();
    tokenPromise = null;
    if (restarted) covered = null;
    for (const l of loops) {
      l.replan();
      if (tellNow && l.name !== name) l.tell();
    }
  } else if (data.rev < /** @type {number} */ (revs.get(name))) return false;
  revs.set(name, data.rev);
  return true;
}

// A new stream may have missed stamps: what was read before it opened is read again.
function opened() {
  openedAt = performance.now();
  reopened = true;
  followed = null; // the server says again what it follows
  for (const l of loops) l.opened();
}

// "pushes": a name that joins later may have changed while nothing followed it.
function setFollowed(/** @type {unknown} */ names) {
  if (!Array.isArray(names)) return;
  const before = followed;
  followed = new Set(names);
  for (const l of loops) {
    if (before && !before.has(l.name) && /** @type {Set<string>} */ (followed).has(l.name)) l.tell();
    else l.replan();
  }
}

// One press of Refresh. While the server reads its sources again it tells the
// stream of each, changed or not, and the page reads them all once it has
// answered. So from pressReads() until answered(answer) what the stream tells
// waits. The answer's rev is that of the last thing told before it: the words of
// it that come later are covered by a reading begun since, a later rev never is.
let waiting = /** @type {Set<Loop> | null} */ (null); // the loops told of a change since the press
let covered = /** @type {{ epoch: string, rev: number, at: number } | null} */ (null); // the last answer: { epoch, rev, at }

/** Whether a press of Refresh is waiting for the server's answer. */
export const awaitingRefresh = () => waiting !== null;

/** A press of Refresh: what the stream tells waits until answered(answer) is called. */
export function pressReads() {
  const mine = (waiting = new Set());
  return function answered(/** @type {{ epoch?: string, rev: number } | null} */ answer = null) {
    if (waiting !== mine) return;
    waiting = null;
    const at = performance.now();
    covered = answer && answer.epoch ? { epoch: answer.epoch, rev: answer.rev, at } : null;
    // The round begins its readings in this turn: the rest is read after it.
    setTimeout(() => {
      for (const l of mine) if (!l.readSince(at)) l.changed();
    });
  };
}

/** @typedef {{ name: string, load: () => unknown, every: number | (() => number), on: boolean, dirty: boolean, again: boolean, skipped: boolean, timer: number, busy: Promise<unknown> | null, startedAt: number }} Follow one followed endpoint's state */

const isPushing = (/** @type {Follow} */ f) => store.connected && (followed || heard).has(f.name);

// Saving power (app/power.js), what the server does not tell of is asked for less often.
const SAVER_SLOWER = 3;
const slower = () => (document.documentElement?.getAttribute?.('data-power') === 'saver' ? SAVER_SLOWER : 1);

const rateOf = (/** @type {Follow} */ f) => (isPushing(f) ? SLOW_MS : (typeof f.every === 'function' ? f.every() : f.every) * slower());

// Sets the timer of the next reading, where the endpoint is wanted.
function planRead(/** @type {Follow} */ f) {
  clearTimeout(f.timer);
  f.timer = 0;
  if (!f.on) return;
  // A window that is seen but not in front reads as often as one in front.
  f.timer = setTimeout(() => {
    if (!document.hidden) return read(f);
    f.skipped = true;
    return planRead(f);
  }, rateOf(f));
}

/** @returns {Promise<unknown>} */
function read(/** @type {Follow} */ f) {
  if (f.busy) return f.busy;
  clearTimeout(f.timer);
  f.timer = 0;
  f.dirty = false;
  f.skipped = false;
  f.startedAt = performance.now();
  f.busy = new Promise((r) => r(f.load()))
    .catch((err) => console.error(err))
    .then(() => {
      f.busy = null;
      if (f.again) {
        f.again = false;
        return read(f);
      }
      planRead(f);
      return undefined;
    });
  return f.busy;
}

// A reading that begins now or later: the one under way is followed by another.
function reread(/** @type {Follow} */ f) {
  if (!f.busy) return read(f);
  f.again = true;
  return f.busy;
}

// Something changed: read once; while a reading runs, once more after it.
function changed(/** @type {Follow} */ f) {
  if (!f.on || document.hidden) f.dirty = true;
  else reread(f);
}

const readSince = (/** @type {Follow} */ f, /** @type {number} */ at) => f.startedAt >= at;

/**
 * The stream says that something changed (data: its message, if it is one).
 *
 * @param {Follow} f
 * @param {Loop} loop
 * @param {Stamp} [data]
 */
function told(f, loop, data) {
  if (data && covered && data.epoch === covered.epoch && data.rev <= covered.rev && readSince(f, covered.at)) return;
  if (waiting && f.on && !document.hidden) waiting.add(loop);
  else changed(f);
}

// What a caller, and the stream's own handling, hold of a followed endpoint.
function loopOf(/** @type {Follow} */ f) {
  /** @type {Loop} */
  const loop = {
    name: f.name,
    changed: () => changed(f),
    tell: (data = undefined) => told(f, loop, data),
    now: () => read(f),
    reread: () => reread(f),
    readSince: (at) => readSince(f, at),
    pushing: () => isPushing(f),
    get dirty() {
      return f.dirty;
    },
    start() {
      f.on = true;
      return read(f);
    },
    watch() {
      f.on = true;
      if (f.dirty) reread(f);
      else if (!f.busy) planRead(f);
    },
    stop() {
      f.on = false;
      clearTimeout(f.timer);
      f.timer = 0;
    },
    opened() {
      if (!readSince(f, openedAt)) loop.tell();
    },
    replan() {
      if (f.timer) planRead(f);
    },
  };
  return loop;
}

/**
 * Coming back to the page reads what went stale meanwhile.
 *
 * @param {Follow} f
 * @param {boolean} eager
 */
function readOnReturn(f, eager) {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && f.on && (eager || f.dirty)) changed(f);
  });
  window.addEventListener('focus', () => {
    // What waited longer than its own rate is read as the window comes back.
    if (f.on && (f.skipped || performance.now() - f.startedAt >= rateOf(f))) changed(f);
  });
}

/** Plans every next reading anew: the rate they are read at has changed. */
export function replanAll() {
  for (const loop of loops) loop.replan();
}

/**
 * Keeps one endpoint current. load() reads it; `every` (ms, or a function) is
 * the rate while the server pushes nothing for `name` or the stream is down.
 * `take(data)` may use what was pushed instead of a read; `eager` reads again
 * each time the page comes back to the front. Nothing runs before start() or
 * watch(). now() joins a reading under way, reread() (for Refresh) wants one
 * that begins now or later.
 * @param {string} name
 * @param {() => unknown} load
 * @param {number | (() => number)} every
 * @param {{ take?: ((data: any) => boolean) | null, eager?: boolean }} [o]
 */
export function follow(name, load, every, { take = null, eager = false } = {}) {
  /** @type {Follow} */
  const f = { name, load, every, on: false, dirty: false, again: false, skipped: false, timer: 0, busy: null, startedAt: -1 };
  const loop = loopOf(f);
  loops.add(loop);
  onStream(name, (data) => {
    if (take && take(data)) planRead(f);
    else loop.tell(data);
  });
  readOnReturn(f, eager);
  return loop;
}

/**
 * @param {string} name
 * @param {any} data a parsed message, of the shape its name says; null for a
 * body that is no JSON object
 */
function deliver(name, data) {
  if (!inOrder(name, data)) return;
  if (PUSHED.has(name)) heard.add(name);
  // (Own handlers only: a name such as "__proto__" is none of them.)
  if (Object.hasOwn(builtIn, name)) builtIn[name](data);
  const set = streamHandlers.get(name);
  if (set)
    for (const fn of [...set]) {
      try {
        fn(data);
      } catch (err) {
        console.error(err);
      }
    }
}

/**
 * @param {EventSource} source
 * @param {string} name
 */
function listen(source, name) {
  if (source === es) {
    if (listening.has(name)) return;
    listening.add(name);
  }
  source.addEventListener(name, (e) => {
    if (source !== es) return;
    alive();
    // The leader passes every message on to the other tabs as it came.
    if (leader) send({ t: 'ev', name, raw: e.data });
    deliver(name, parseRecord(e.data));
  });
}

// One stream for all tabs. A browser lets a host hold 6 connections (HTTP/1.1):
// with a stream in every tab, a reload waits behind them. So one tab, the
// leader (it holds a Web Lock), keeps /api/stream and passes each message
// on over a BroadcastChannel; the other tabs listen and hold no stream.
// When the leader goes (closed, reloaded, hidden for a while) the lock
// passes to another tab, which opens the stream. Without Web Locks or
// BroadcastChannel every tab keeps its own stream.

const LOCK_NAME = 'agent-monitor.stream-leader';
const CHANNEL_NAME = 'agent-monitor.stream';
const shared = typeof navigator !== 'undefined' && !!navigator.locks && typeof BroadcastChannel === 'function';
let leader = false;
let channel = /** @type {BroadcastChannel | null} */ (null);
let lockAbort = /** @type {AbortController | null} */ (null); // the pending request for the lock
let releaseLock = /** @type {((value?: unknown) => void) | null} */ (null); // lets go of the lock held
let pendingUpdating = false;
let leaving = false; // the page is on its way out (pagehide) and not yet back
const tabId = Math.random().toString(36).slice(2) + Date.now().toString(36);
const peerNames = new Set(); // event names other tabs listen to (the leader relays them too)
let listening = new Set(); // names the open stream has a listener for

function send(/** @type {Record<string, unknown>} */ msg) {
  if (!channel) return;
  try {
    channel.postMessage(msg);
  } catch {
    /* the channel was closed */
  }
}

// A tab that just started (or came back) asks for the picture: the answer
// is addressed to it, the other tabs have the newer picture already.
function answerHello(/** @type {any} */ m) {
  if (!leader || !m.id) return;
  if (store.snapshot) {
    const snap = Object.assign({}, store.snapshot, { state: store.state, events: store.events });
    const passed = { heardAt: store.heardAt, fresh: store.fresh };
    send({ t: 'sync', to: m.id, snapshot: snap, heard: passed, connected: store.connected, pushes: followed && [...followed] });
  } else {
    send({ t: 'conn', to: m.id, v: store.connected, unheard: store.unheard });
  }
}

// Names other tabs listen to: the leader listens for them too.
function hearNames(/** @type {any} */ m) {
  for (const name of Array.isArray(m.names) ? m.names : []) {
    if (typeof name !== 'string') continue;
    peerNames.add(name);
    if (leader && es) listen(es, name);
  }
}

// A stream message as the leader passed it on.
function relayed(/** @type {any} */ m) {
  alive();
  // (A body that is no object reaches the handlers as null, as on the stream.)
  deliver(m.name, parseRecord(m.raw));
}

// What the leader says to the tabs that hold no stream.
function fromLeader(/** @type {any} */ m) {
  if (m.t === 'open') opened();
  else if (m.t === 'ev') relayed(m);
  else if (m.t === 'sync') {
    builtIn.snapshot(m.snapshot, m.heard);
    setConnected(!!m.connected);
    setFollowed(m.pushes);
  } else if (m.t === 'conn') {
    setConnected(!!m.v);
    if (m.unheard) notHeard();
  }
}

function onMessage(/** @type {MessageEvent} */ e) {
  const m = e.data;
  if (!m || typeof m !== 'object') return;
  if (m.t === 'hello') answerHello(m);
  else if (m.t === 'names') hearNames(m);
  else if (m.t === 'names?' || m.t === 'retry') askedByPeer(m.t);
  else if (!leader && !(m.to && m.to !== tabId)) {
    // (Two leaders for a moment: ours is the stream. An answer may be another tab's.)
    fromLeader(m);
  }
}

/**
 * The holder of the stream asks which names the others listen to ("names?"); a
 * tab without it asks for the stream anew, by its Try again ("retry").
 */
function askedByPeer(/** @type {string} */ what) {
  if (what !== 'retry') {
    if (!leader) announceNames();
  } else if (leader && !store.snapshot) askAgain();
}

function announceNames() {
  if (streamHandlers.size) send({ t: 'names', names: [...streamHandlers.keys()] });
}

// The one message a tab sends when it starts or comes back.
function hello() {
  send({ t: 'hello', id: tabId });
  announceNames();
}

function openChannel() {
  if (!shared || channel) return;
  channel = new BroadcastChannel(CHANNEL_NAME);
  channel.onmessage = onMessage;
}

function closeChannel() {
  if (channel) channel.close();
  channel = null;
}

// Asks for the lock (while visible, and not already leading or asking).
function wantLead() {
  if (!shared || leader || lockAbort || document.hidden || leaving) return;
  openChannel();
  const ac = new AbortController();
  lockAbort = ac;
  navigator.locks
    .request(LOCK_NAME, { signal: ac.signal }, () => {
      lockAbort = null;
      if (document.hidden || leaving) return undefined; // not now: let go at once
      leader = true;
      store.leader = true;
      if (pendingUpdating) setUpdating(true);
      pendingUpdating = false;
      open();
      send({ t: 'names?' }); // the other tabs say which event names they listen to
      return new Promise((resolve) => {
        releaseLock = resolve;
      });
    })
    .catch(() => {
      /* asking was cancelled */
    })
    .then(() => {
      if (lockAbort === ac) lockAbort = null;
    });
}

// Lets go of leading (and of the asking): the stream is closed.
function stepDown() {
  if (lockAbort) lockAbort.abort();
  lockAbort = null;
  if (!leader) return;
  leader = false;
  store.leader = false;
  if (releaseLock) releaseLock();
  releaseLock = null;
  dropStream();
}

function open() {
  clearTimeout(retryTimer);
  retryTimer = 0;
  if (held || (shared && !leader)) return;
  if (es) es.close();
  if (!store.snapshot && !firstTimer)
    firstTimer = setTimeout(() => {
      firstTimer = 0;
      notHeard();
    }, QUIET_LIMIT);
  const source = new EventSource('/api/stream');
  es = source;
  store.opens++;
  listening = new Set();
  // Every name this tab or another tab listens to: the leader relays them all.
  for (const name of new Set([...Object.keys(builtIn), ...streamHandlers.keys(), ...peerNames])) listen(source, name);
  source.onopen = () => {
    if (source !== es) return;
    opened();
    if (leader) send({ t: 'open' });
  };
  source.onerror = () => {
    if (source !== es) return;
    notHeard();
    if (source.readyState === EventSource.CLOSED) {
      // The server refused the stream: retry ourselves, a little more slowly
      // each time, but soon enough that a server that is back is seen.
      setConnected(false);
      reconnect(document.hidden ? HIDDEN_MS : retryDelay);
      retryDelay = Math.min(retryDelay * 2, REFUSED_MS);
      return;
    }
    // The connection was lost. The browser's own retry waits 3 s: ours is sooner.
    source.close();
    if (!store.connected) setConnected(false);
    else if (!graceTimer) {
      graceTimer = setTimeout(() => {
        graceTimer = 0;
        setConnected(false);
      }, ERROR_GRACE);
    }
    reconnect(RETRY_MS);
  };
}

function reconnect(delay) {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(open, delay);
}

// Re-checks the connection at once (instead of waiting for the back-off):
// when the page becomes visible, gets the focus, the computer is back
// online, or the page is restored from the back/forward cache. A healthy
// stream is left alone.
function recheck(/** @type {string} */ why) {
  if (store.reloading || document.hidden) return;
  const dead = !es || es.readyState === EventSource.CLOSED || (!store.connected && store.everConnected);
  if (!dead && why !== 'restore') return;
  retryDelay = 1000;
  clearTimeout(retryTimer);
  retryTimer = 0;
  open();
}

let held = false;

/**
 * Test hook for the browser checks: hold the stream (closed, and not
 * reopened by anything) while keeping the page's idea of the connection,
 * so made-up states stay on screen; holdForTest(false) opens it again.
 */
export function holdForTest(/** @type {boolean} */ on) {
  held = !!on;
  if (held) dropStream();
  else open();
}

/** Test hook for the browser checks: drop the stream as a lost network would. */
export function dropForTest() {
  dropStream();
  setConnected(false);
}

// The picture the page's first response carried: taken at once,
// so that the first render needs no round trip. The stream's first message
// then replaces it with the newest, as after any reconnection.
(function () {
  const boot = window.AgentMonitorBoot;
  if (boot && boot.snapshot) builtIn.snapshot(boot.snapshot);
})();

// Closes the stream and stops what waits on it.
function dropStream() {
  if (es) es.close();
  es = null;
  clearTimeout(quietTimer);
  clearTimeout(firstTimer); // a stream we close ourselves has not stayed silent
  firstTimer = 0;
  clearTimeout(graceTimer);
  clearTimeout(retryTimer);
}

function joinTabs() {
  openChannel();
  hello();
  wantLead();
}

// Leaving the page (it may go into the back/forward cache): close the
// stream and let go of the lock (a held lock keeps a page out of the
// cache, and the next leader should not wait for the unloading); restored
// from the cache: ask again and open a fresh stream.
function bindLeaving() {
  window.addEventListener('pagehide', () => {
    // Every leaving, not only a cached one: a reload's first request must not
    // wait behind this page's own stream (6 connections per host).
    leaving = true;
    stepDown();
    closeChannel();
    if (es) dropStream();
  });
  window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    leaving = false;
    if (shared) joinTabs();
    recheck('restore');
  });
}

let hiddenAt = 0;

function onHidden() {
  hiddenAt = Date.now();
  clearTimeout(hiddenTimer);
  // A hidden tab does not ask for the lock (one that waits stops waiting).
  if (lockAbort) {
    lockAbort.abort();
    lockAbort = null;
  }
  hiddenTimer = setTimeout(() => {
    if (!document.hidden || !es) return;
    closedForHidden = true;
    // The leader lets go of the lock too: another tab takes the stream over.
    stepDown();
    dropStream();
  }, HIDDEN_CLOSE);
}

// Back: a leader goes on; otherwise ask for the picture and for the lock.
function returnShared(/** @type {number} */ away) {
  if (leader) {
    closedForHidden = false;
    recheck('visible');
    return;
  }
  pendingUpdating = away >= AWAY_MIN || closedForHidden;
  closedForHidden = false;
  hello();
  wantLead();
}

// Back after a while away: the page keeps showing the last known picture
// (and says it is updating), and asks for a fresh one at once: a new
// stream, whose first message is the picture and whose opening makes the
// program read (a stream that lay quiet in the background is not trusted).
function onShown() {
  clearTimeout(hiddenTimer);
  const away = hiddenAt ? Date.now() - hiddenAt : 0;
  hiddenAt = 0;
  if (store.reloading) return;
  if (shared) returnShared(away);
  else if (away >= AWAY_MIN || closedForHidden) {
    closedForHidden = false;
    setUpdating(true);
    reconnect(0);
  } else recheck('visible');
}

/**
 * Starts the connection. A page hidden for a minute closes its stream (the
 * server then reads nothing for it) and opens it again when shown.
 */
export function start() {
  if (shared) joinTabs();
  else {
    store.leader = true;
    open();
  }
  window.addEventListener('focus', () => recheck('focus'));
  window.addEventListener('online', () => recheck('online'));
  window.addEventListener('argus:server-changed', () => {
    retryDelay = 1000;
    setUpdating(true);
    open();
  });
  bindLeaving();
  document.addEventListener('visibilitychange', () => (document.hidden ? onHidden() : onShown()));
}

// One request, read to its end. An error is marked `lost` where no answer came, or only a part of one: the browser says
// so with a TypeError.
async function answerTo(url, init) {
  try {
    const res = await fetch(url, Object.assign({ credentials: 'same-origin', cache: 'no-store' }, init));
    const type = res.headers.get('Content-Type') || '';
    return { res, body: type.includes('json') ? await res.json() : await res.text() };
  } catch (err) {
    throw err instanceof TypeError ? Object.assign(err, { lost: true }) : err;
  }
}

/**
 * Fetches JSON from the app's own server; `lost` is set on the error when nothing answered.
 *
 * @param {string} url
 * @param {RequestInit} [init]
 * @returns {Promise<any>} the JSON or the text of the endpoint asked
 */
export async function fetchJSON(url, init) {
  const { res, body } = await answerTo(url, init);
  if (!res.ok) {
    const msg = body && body.error ? body.error : res.status + ' ' + res.statusText;
    throw Object.assign(new Error(msg), { status: res.status, body });
  }
  return body;
}

let tokenPromise = /** @type {Promise<string> | null} */ (null);

/** The per-run secret for state-changing requests (GET /api/session). */
export function token() {
  if (!tokenPromise) {
    tokenPromise = fetchJSON('/api/session')
      .then((d) => asRecord(d).token)
      .catch((err) => {
        tokenPromise = null;
        throw err;
      });
  }
  return tokenPromise;
}

/**
 * Sends a state-changing request with the session token. `body` is sent
 * as JSON when it is not a string.
 *
 * @param {string} url
 * @param {{ method?: string, body?: unknown }} [request]
 */
export async function action(url, { method = 'POST', body } = {}) {
  let payload;
  /** @type {Record<string, string>} */
  const headers = {};
  if (body !== undefined) {
    payload = typeof body === 'string' ? body : JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  for (let again = false; ; again = true) {
    headers['X-Agent-Monitor-Token'] = await token();
    try {
      return await fetchJSON(url, { method, headers, body: payload });
    } catch (err) {
      // A restarted server has a new token: get it and try once more.
      if (err.status !== 403 || again) throw err;
      tokenPromise = null;
    }
  }
}

/**
 * Test hook for the browser checks: feed a stream message as if it came
 * from the server (for example a delayed state).
 *
 * @param {string} name
 * @param {unknown} data
 */
export function inject(name, data) {
  if (builtIn[name]) builtIn[name](data);
  else deliver(name, data);
}
