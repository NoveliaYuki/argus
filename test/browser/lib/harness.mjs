// A small harness for headless browser checks: builds and starts the
// program on a free 127.0.0.1 port with invented data, starts Chrome
// headless with a throw-away profile, talks to it over the DevTools
// protocol (Node 22+ has WebSocket built in; no packages) and drives it
// with real mouse and keyboard input. Everything it starts is stopped by
// process group and its temporary folder is removed at the end. Whatever
// the way a check ends (normal end, failure, an uncaught error, SIGINT,
// SIGTERM or SIGHUP, the runner dying, even SIGKILL of the check), every
// server and Chrome it started is stopped (SIGTERM, SIGKILL after 5 s) and
// the folder is removed: see the "Cleanup" section below. What even that
// cannot catch (the check and its watchdog both killed) is found again by the
// next check that starts: see lib/sweep.mjs.

import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, platform } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectCoverage, lostTake } from './jscover.mjs';
import { acquireSlot } from './heavyslot.mjs';
import { sweepStale, writeRecord, removeRecord, killWork, processStart, recordFile } from './sweep.mjs';

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
/**
 * Waits without holding the event loop's thread.
 * @param {number} ms
 * @returns {Promise<unknown>}
 */
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Ports that belong to the owner and the reviewer: never used.
export const RESERVED_PORTS = new Set([7842, 7850, 7851, 7861, 7862, 7871, 7872, 7873]);
const FORBIDDEN_PORTS = RESERVED_PORTS;

// Variables that say where this machine keeps its own folders and services: none reaches a server of a
// check, which would follow them (ASYS_HOME names the work system's home for a configuration that does not).
const MACHINE_ENV = /^(ASYS|ORCA|SUITES|DOCKER|COMPOSE|COLIMA|XDG|AGENT_MONITOR)_/;

/** The environment of a server under test whose home folder is `home`. */
export function serverEnv(home) {
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !MACHINE_ENV.test(name)));
  return Object.assign(own, {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, 'xdg'),
    AppData: path.join(home, 'appdata'),
    // An empty computer for the containers section: no runtime of this one is looked for (a configured socket wins).
    AGENT_MONITOR_CONTAINERS_ROOT: path.join(home, 'containers'),
  });
}

/**
 * Chrome's command line for every check: headless, a throw-away profile, a
 * debug port of Chrome's own choice, nothing that talks to the internet. A
 * headless page must never be taken for a hidden one: Chrome would otherwise
 * treat a page whose window it thinks covered as hidden (stop drawing its
 * frames, slow its timers and its process), and every check of motion, frames
 * or time would fail for a reason that has nothing to do with the program. The
 * first page of every check also proves that it is visible and drawn
 * (VISIBLE_EXPR), so such a run fails with that one reason.
 * @param {string} profileDir
 * @param {string[]} [extra] further switches
 * @param {boolean} [scrollbars] scroll bars that take room, instead of none:
 *   also on a Mac that lays them over the page while no mouse is connected
 *   (Chrome reads one --disable-features only, so this joins its list)
 * @returns {string[]}
 */
export function chromeArgs(profileDir, extra = [], scrollbars = false) {
  return [
    '--headless=new',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--user-data-dir=' + profileDir,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication' + (scrollbars ? ',OverlayScrollbar' : ''),
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--metrics-recording-only',
    '--mute-audio',
    ...(scrollbars ? [] : ['--hide-scrollbars']),
    '--no-pings',
    ...extra,
    'about:blank',
  ];
}

// The page's movable clock, installed before the page's own scripts: Date
// (Date.now() and new Date() without arguments) runs window.__amShift ms
// ahead of the real clock, or stands still at window.__amFrozen while that
// is set. Both start at the real time, so the page and the program agree
// until a check moves the page's clock on purpose; the time zone is the
// one Chrome runs in (the TZ variable, see docs/BUILDING.md).
const CLOCK_SCRIPT = `(() => {
  const RealDate = Date;
  const realNow = RealDate.now.bind(RealDate);
  window.__amShift = 0;
  window.__amFrozen = null;
  const now = () => (window.__amFrozen != null ? window.__amFrozen : realNow() + window.__amShift);
  function MovedDate(...args) {
    if (!new.target) return new RealDate(now()).toString();
    return Reflect.construct(RealDate, args.length ? args : [now()], new.target);
  }
  MovedDate.prototype = RealDate.prototype;
  Object.defineProperty(RealDate.prototype, 'constructor', { value: MovedDate, writable: true, configurable: true });
  MovedDate.now = now;
  MovedDate.parse = RealDate.parse;
  MovedDate.UTC = RealDate.UTC;
  window.Date = MovedDate;
})();`;

// True when the page is visible and draws frames (three animation frames
// within two seconds): the checks of motion, frames and the clock rules
// need it, and a page that is not drawn fails them all for that one reason.
export const VISIBLE_EXPR = `(async () => document.visibilityState === 'visible' && await new Promise((r) => {
  let n = 0;
  const f = () => (++n >= 3 ? r(true) : requestAnimationFrame(f));
  requestAnimationFrame(f);
  setTimeout(() => r(false), 2000);
}))()`;
export const VISIBLE_CHECK = 'the page under test is visible and draws its frames (checks of motion and time need it)';
const STAYED_VISIBLE_CHECK = 'the page under test stayed visible and drawn to the end (checks of motion and time need it)';
export const PAGE_STATE_EXPR = `({ visibility: document.visibilityState, focus: document.hasFocus(), page: location.href.slice(0, 40) })`;

// Installed before the page's own scripts: a page that really becomes
// hidden while it is shown (not while it is being left for the next one)
// says so on the console; a check's own "visibilitychange" event leaves
// the page visible and says nothing. hiddenNote() picks such a message
// out of the DevTools protocol's messages, with the time it came.
const HIDDEN_MARK = 'agent-monitor check: the page under test became ';
const VISIBILITY_WATCH = `(() => {
  let leaving = false;
  addEventListener('pagehide', () => { leaving = true; });
  addEventListener('pageshow', () => { leaving = false; });
  document.addEventListener('visibilitychange', () => {
    if (!leaving && document.visibilityState !== 'visible') console.warn(${JSON.stringify(HIDDEN_MARK)} + document.visibilityState);
  });
})();`;
/**
 * Reads VISIBILITY_WATCH's warning out of a DevTools message.
 * @param {any} msg
 * @returns {string} when the page was hidden and its state, or '' for any other message
 */
function hiddenNote(msg) {
  if (msg.method !== 'Runtime.consoleAPICalled' || msg.params.type !== 'warning') return '';
  const text = String((msg.params.args[0] || {}).value || '');
  return text.startsWith(HIDDEN_MARK) ? new Date().toISOString().slice(11, 23) + ' ' + text.slice(HIDDEN_MARK.length) : '';
}

/**
 * Invented setups for the checks that need a bigger tree than the built-in
 * examples (solo: one bot; studio: a top bot over three project boxes): a
 * classic tree of managers without project boxes, written into the check's
 * own temporary folder (Harness.writeConfig) and served with -config. Every
 * name is invented, and the shapes are unlike any real setup on purpose.
 *   classicTree(15): a top bot with three managers of two, three and four
 *     bots and two bots of its own, in the built-in default pack (its role
 *     words give star, hard hat and glasses; one bot wears the sprig, one
 *     no item at all);
 *   classicTree(21): the same with a fourth manager of five bots, in the
 *     built-in example pack, with every kind of item of that pack on some
 *     bot (worn, held, on the ground, companions, independent).
 * Teams: the top bot and its own bots form one, each manager's family
 * another, so mail between the top bot and a manager crosses two teams.
 * @param {number} [size] 15 or 21
 */
export function classicTree(size = 15) {
  const big = size >= 21;
  const teams = [
    ['harbor', 'Harbor', '#c4a7e7'],
    ['quarry', 'Quarry', '#4fd1c5'],
    ['meadow', 'Meadow', '#f6a560'],
    ['lattice', 'Lattice', '#db61a2'],
  ];
  if (big) teams.push(['tidewater', 'Tidewater', '#ff7b72']);
  const families = {
    quarry: [
      ['flint', 'Flint', 'builder'],
      ['basalt', 'Basalt', 'reviewer'],
    ],
    meadow: [
      ['clover', 'Clover', 'builder'],
      ['thistle', 'Thistle', 'writer'],
      ['yarrow', 'Yarrow', 'reviewer'],
    ],
    lattice: [
      ['rivet', 'Rivet', 'builder'],
      ['truss', 'Truss', 'builder'],
      ['girder', 'Girder', 'tester', big ? 'mushroom' : ''],
      ['plumb', 'Plumb', 'reviewer'],
    ],
    tidewater: [
      ['kelp', 'Kelp', 'builder'],
      ['coral', 'Coral', 'writer'],
      ['marlin', 'Marlin', 'builder'],
      ['pelican', 'Pelican', 'tester', 'lantern'],
      ['heron', 'Heron', 'reviewer'],
    ],
  };
  const bot = (id, name, parent, role, team, item = '') =>
    Object.assign({ id, name, role, team, description: 'An invented bot of the checks.' }, parent ? { parent } : {}, item ? { item } : {});
  const bots = [bot('harbor', 'Harbor', '', 'lead', 'harbor')];
  for (const [key, label] of teams.slice(1)) {
    bots.push(bot(key, label, 'harbor', 'manager', key));
    for (const [id, name, role, item] of families[key]) bots.push(bot(id, name, key, role, key, item));
  }
  bots.push(bot('almanac', 'Almanac', 'harbor', 'scheduler', 'harbor', big ? 'moons' : ''));
  bots.push(bot('ledger', 'Ledger', 'harbor', 'archivist', 'harbor', big ? 'cloud' : 'sprig'));
  return Object.assign({ version: 1, source: { kind: 'demo', seed: big ? 11 : 7 } }, big ? { theme: { builtin: 'example' } } : {}, {
    teams: teams.map(([key, label, color]) => ({ key, label, color })),
    bots,
  });
}

/**
 * Puts an appearance in the browser's storage before the page's own
 * scripts run, as a choice in Preferences would, when the
 * browser has none yet: the first page of a check opens in it, and a
 * choice the check makes later (and a reload after it) is kept.
 * @param {string} theme
 * @returns {string} the script
 */
function themeScript(theme) {
  return `try { if (localStorage.getItem('agent-monitor.theme') == null) localStorage.setItem('agent-monitor.theme', ${JSON.stringify(JSON.stringify(theme))}); } catch {}`;
}

/**
 * An expression that sets the page's appearance as Preferences does
 * (light, dark or system) and resolves once the page shows it: the root's
 * data-theme is the theme, the cross-fade (a view transition, during which
 * the page takes no pointer input) is over and two frames have been drawn.
 * @param {any} choice light, dark or system
 * @returns {string} the expression
 */
export function setAppearance(choice) {
  return `import('/app/appearance.js').then((m) => { m.setChoice(${JSON.stringify(choice)});
    const want = ${JSON.stringify(choice)} === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : ${JSON.stringify(choice)};
    const fading = () => document.getAnimations().some((a) => a.effect && a.effect.pseudoElement && a.effect.pseudoElement.startsWith('::view-transition'));
    return new Promise((r) => { const w = () => (document.documentElement.dataset.theme === want && !fading() ? requestAnimationFrame(() => requestAnimationFrame(() => r(true))) : setTimeout(w, 20)); w(); }); })`;
}

/**
 * Reads the check script's command line and the environment.
 * @returns {Record<string, any>} chrome, example, out, theme and what else the script takes
 */
export function options() {
  const args = process.argv.slice(2);
  const opt = (name, def) => {
    const i = args.indexOf('--' + name);
    return i >= 0 && args[i + 1] ? args[i + 1] : def;
  };
  return {
    out: opt('out', ''),
    example: opt('example', 'studio'),
    chrome: opt('chrome', process.env.CHROME || defaultChrome()),
    only: opt('only', ''),
    // --theme light (or AGENT_MONITOR_CHECK_THEME=light): every page of the
    // check runs in that appearance, as if chosen in Preferences (the
    // structural checks also run in light).
    theme: opt('theme', process.env.AGENT_MONITOR_CHECK_THEME || ''),
  };
}

/**
 * Says where Chrome is expected on this system.
 * @returns {string}
 */
export function defaultChrome() {
  if (platform() === 'darwin') return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (platform() === 'win32') return 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (existsSync(p)) return p;
  return 'google-chrome';
}

/** @returns {Promise<RegExpExecArray>} */
function waitForLine(stream, re, ms) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('timed out waiting for ' + re)), ms);
    const on = (d) => {
      buf += d.toString();
      const m = re.exec(buf);
      if (m) {
        clearTimeout(t);
        stream.off('data', on);
        resolve(m);
      }
    };
    stream.on('data', on);
  });
}

/**
 * What the checks read of a message of the DevTools protocol; each method has its own of params.
 * @typedef {object} ProtocolMessage
 * @property {string} method
 * @property {string} [sessionId]
 * @property {{ type: string, args: { value?: unknown, description?: string }[],
 *   request: { url: string, method: string }, exceptionDetails: { exception?: { description?: string } },
 *   entry: { level: string, text: string, url?: string } }} params
 */

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    /** @type {((msg: ProtocolMessage) => void)[]} */
    this.listeners = [];
    /** @type {Error | null} set once the connection closed: no command is answered after that */
    this.gone = null;
    // Unanswered commands fail: waiting for them, the check would end without a word.
    ws.addEventListener('close', () => {
      const gone = (this.gone = new Error('Chrome is gone: the connection to it closed'));
      for (const { reject } of this.pending.values()) reject(gone);
      this.pending.clear();
    });
    ws.addEventListener('message', (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners) fn(msg);
      }
    });
  }
  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => resolve(new CDP(ws)));
      ws.addEventListener('error', () => reject(new Error('cannot connect to ' + url)));
    });
  }
  send(method, params = {}, sessionId) {
    if (this.gone) return Promise.reject(this.gone);
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  /** @param {(msg: ProtocolMessage) => void} fn */
  on(fn) {
    this.listeners.push(fn);
  }
}

// The audit's arithmetic in the page: the colour behind an element and its opacity.
const AUDIT_COLOURS = `    const parse = (c) => { const m = /rgba?\\(([^)]+)\\)/.exec(c || ''); if (!m) return null; const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
    const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const over = (top, under) => { const a = top[3]; return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1); };
    const page = parse(getComputedStyle(document.body).backgroundColor) || [0, 0, 0, 1];
    const modal = document.querySelector('dialog[open]');
    function background(el) {
      const layers = [];
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
        if (n === modal) break;
      }
      let bg = layers.length && layers[layers.length - 1][3] >= 1 ? layers.pop() : page;
      for (const l of layers.reverse()) bg = over(l, bg);
      return bg;
    }
    function opacity(el) {
      let o = 1;
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
      return o;
    }`;

/**
 * The contrast audit: an expression that looks at every piece
 * of text on screen and the icons of controls, works out the colour each is
 * drawn in and the colour behind it (the backgrounds of its ancestors laid
 * over each other, translucent ones blended) and returns what falls short
 * of WCAG AA: 4.5:1 for text, 3:1 for large text (24 px, or 18.66 px
 * bold) and for the icons of controls. Left out on purpose, and named
 * here so the list stays short and explicit:
 * - disabled controls (WCAG exempts inactive components);
 * - text hidden from view (visually hidden labels, zero size, transparent,
 *   outside the window, outside an open dialog), and text in
 *   frames (the diagrams' sandboxed frames have their own check).
 * Elements an argument names may be left out too (each check says why).
 * @param {string[]} [extraExempt] CSS selectors
 * @returns {string} an expression that gives { checked, failures }
 */
function contrastAuditExpr(extraExempt = []) {
  return `(() => {
    // Colours and fades on their way (a hover's transition) are measured
    // where they end.
    for (const a of document.getAnimations()) if (typeof CSSTransition !== 'undefined' && a instanceof CSSTransition) a.finish();
    const EXEMPT = ${JSON.stringify([':disabled', '[aria-disabled="true"]', ...extraExempt])};
${AUDIT_COLOURS}
    const out = { checked: 0, failures: [] };
    const seen = new Set();
    const consider = (el, need, what) => {
      if (seen.has(el)) return;
      seen.add(el);
      if (EXEMPT.some((s) => el.closest(s))) return;
      if (modal && !modal.contains(el)) return;
      const cs = getComputedStyle(el);
      if (cs.visibility !== 'visible') return;
      const r = el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return;
      if (cs.clip && cs.clip !== 'auto' && /rect\\(0/.test(cs.clip)) return;
      const o = opacity(el);
      if (o < 0.05) return;
      let fg = parse(cs.color);
      if (!fg || fg[3] === 0) return;
      const bg = background(el);
      fg = over([fg[0], fg[1], fg[2], fg[3] * o], bg);
      const big = parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.66 && Number(cs.fontWeight) >= 700);
      const want = what === 'icon' || big ? 3 : need;
      const got = ratio(fg, bg);
      out.checked++;
      if (got < want - 0.005) {
        const name = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).join('.') : '');
        out.failures.push({ el: name, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40), ratio: Math.round(got * 100) / 100, need: want, fg: fg.slice(0, 3).map(Math.round).join(','), bg: bg.slice(0, 3).map(Math.round).join(',') });
      }
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.nodeValue.trim() || !t.parentElement) continue;
      const el = t.parentElement;
      if (el.closest('script, style, noscript, iframe, [hidden]')) continue;
      consider(el, 4.5, 'text');
    }
    // The icons of controls (drawn in currentColor), with or without a
    // word beside them; the slimes' own drawings are pictures, not icons.
    for (const svg of document.querySelectorAll('button svg.icon, a[href] svg.icon, [role="button"] svg.icon, button > svg, a[href] > svg')) {
      if (svg.closest('.mascot')) continue;
      consider(svg, 3, 'icon');
    }
    return out;
  })()`;
}

// Every server and Chrome is started in a process group of its own (POSIX)
// and stopped by group. The folder of a Harness (its temporary folder, also
// Chrome's profile and the program's data) is its marker: its path appears
// in the command line of the server and of Chrome, and is used as a last
// sweep. A detached watchdog also sweeps and removes the folder when the
// check process itself is gone without cleaning up (SIGKILL, also from the
// kernel's OOM killer).

const POSIX = platform() !== 'win32';
const GRACE_MS = 5000;
const live = new Set();
let handlersInstalled = false;

function groupAlive(pid) {
  try {
    process.kill(POSIX ? -pid : pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function signalGroup(pid, sig) {
  // Only ever the group (or the one process, on Windows) a child of ours
  // leads: a pid that is gone is never signalled on its own.
  // Never pid 0, 1 or our own: those would reach far more than a child.
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return;
  try {
    process.kill(POSIX ? -pid : pid, sig);
  } catch {
    /* gone */
  }
}

/**
 * Stops the group led by pid: SIGTERM, then SIGKILL after graceMs.
 * @param {number | undefined} pid
 * @param {number} [graceMs]
 */
export async function terminateGroup(pid, graceMs = GRACE_MS) {
  if (!groupAlive(pid)) return;
  signalGroup(pid, 'SIGTERM');
  const end = Date.now() + graceMs;
  while (groupAlive(pid) && Date.now() < end) await sleep(40);
  if (groupAlive(pid)) {
    signalGroup(pid, 'SIGKILL');
    const end2 = Date.now() + 2000;
    while (groupAlive(pid) && Date.now() < end2) await sleep(40);
  }
}

/**
 * Starts a command in its own process group; when guard is given the command is
 * also stopped with it (see Guard). Once the command and everything in its group
 * are gone the guard forgets it: its pid may belong to somebody else by then.
 * @param {string} cmd
 * @param {string[]} args
 * @param {any} opts as spawn takes them
 * @param {Guard | null} [guard]
 */
export function startGroup(cmd, args, opts, guard = null) {
  const child = spawn(cmd, args, Object.assign({ detached: POSIX }, opts));
  if (guard) {
    guard.children.push(child);
    guard.note(child, cmd, args);
    child.on('exit', () => {
      if (!groupAlive(child.pid)) guard.forget(child);
    });
  }
  return child;
}

function removeFolder(work) {
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* best effort */
  }
}

// Last resort, synchronous (the "exit" event): no waiting is possible.
function killAllNow() {
  for (const h of live) {
    for (const c of h.children) signalGroup(c.pid, 'SIGKILL');
    killWork(h.work);
    if (h.watchdog) signalGroup(h.watchdog.pid, 'SIGKILL');
    removeFolder(h.work);
    for (const d of h.extraDirs) removeFolder(d);
    h.dropRecord();
  }
  live.clear();
}

async function closeAll() {
  await Promise.all([...live].map((h) => h.close()));
}

function installHandlers() {
  if (handlersInstalled) return;
  handlersInstalled = true;
  process.on('exit', killAllNow);
  for (const [sig, num] of /** @type {[NodeJS.Signals, number][]} */ ([
    ['SIGINT', 2],
    ['SIGTERM', 15],
    ['SIGHUP', 1],
  ])) {
    process.on(sig, () => {
      console.error('stopped by ' + sig + ', cleaning up');
      closeAll().finally(() => process.exit(128 + num));
    });
  }
  for (const ev of ['uncaughtException', 'unhandledRejection']) {
    process.on(ev, (err) => {
      console.error('error (' + ev + '): ' + ((err && err.stack) || err));
      closeAll().finally(() => process.exit(2));
    });
  }
  // The parent (the runner, a shell) is gone: nobody will read the result.
  const parent = process.ppid;
  const t = setInterval(() => {
    if (process.ppid !== parent || !groupAliveOrPid(parent)) {
      console.error('the parent process ' + parent + ' is gone, cleaning up');
      clearInterval(t);
      closeAll().finally(() => process.exit(2));
    }
  }, 1000);
  t.unref();
}

function groupAliveOrPid(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/**
 * What stops everything a script started: its children (started with
 * startGroup(cmd, args, opts, guard)) and its temporary folder `work`. The
 * Harness is one; the development tools of test/mascots make their own.
 */
export class Guard {
  /**
   * Records this run, sweeps up after earlier ones and starts the watchdog.
   * @param {string} work the run's temporary folder
   */
  constructor(work) {
    this.work = work;
    /** @type {import('node:child_process').ChildProcess[]} */
    this.children = [];
    /** @type {string[]} */
    this.extraDirs = [];
    this.closed = false;
    this.closing = false;
    live.add(this);
    installHandlers();
    // First what earlier runs that were killed left behind, then this run's
    // own record (who runs, which folder, what it started), then the watchdog.
    sweepStale();
    /** @type {import('./sweep.mjs').CheckRecord} */
    this.record = {
      version: 1,
      runner: { pid: process.pid, start: processStart(process.pid) },
      work,
      extraDirs: [],
      watchdog: 0,
      children: [],
    };
    this.saveRecord();
    this.startWatchdog();
  }

  /** Writes the record for a later run's sweep, unless the run is closed. */
  saveRecord() {
    if (!POSIX || this.closed) return;
    try {
      writeRecord(this.record);
    } catch {
      /* the watchdog and the exit hooks still work without it */
    }
  }

  /** Removes the record: nothing is left for a sweep to do. */
  dropRecord() {
    if (POSIX) removeRecord(this.record);
  }

  /**
   * Writes down a process this script has just started: pid, group, start
   * time, and what its command line must hold for it to be ours.
   * @param {import('node:child_process').ChildProcess} child
   * @param {string} cmd
   * @param {string[]} args
   */
  note(child, cmd, args) {
    if (!POSIX || !child.pid) return;
    const start = processStart(child.pid);
    if (!start) return;
    const line = [cmd, ...args].join(' ');
    this.record.children.push({
      pid: child.pid,
      pgid: child.pid,
      start,
      needle: line.includes(this.work + '/') ? this.work + '/' : String(cmd),
    });
    this.saveRecord();
  }

  /**
   * A temporary folder outside this one (a short path, for a socket) that is
   * removed with it: h.tempDir('amrl-') makes it and returns its path.
   * @param {string} prefix
   * @returns {string}
   */
  tempDir(prefix) {
    const d = mkdtempSync(path.join(tmpdir(), prefix));
    this.extraDirs.push(d);
    this.record.extraDirs.push(d);
    this.saveRecord();
    return d;
  }

  /**
   * Stops tracking a child whose process group is gone.
   * @param {import('node:child_process').ChildProcess} child
   */
  forget(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    const j = this.record.children.findIndex((c) => c.pid === child.pid);
    if (j >= 0) {
      this.record.children.splice(j, 1);
      this.saveRecord();
    }
  }

  /**
   * A detached process that outlives this one (watchdog.mjs): when the
   * script dies without cleaning up (SIGKILL), it stops what the record
   * names (SIGTERM, SIGKILL after a few seconds) and removes the folders.
   */
  startWatchdog() {
    if (!POSIX) return;
    this.watchdog = spawn(process.execPath, [fileURLToPath(new URL('./watchdog.mjs', import.meta.url)), recordFile(this.record)], {
      detached: true,
      stdio: 'ignore',
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR || '', AM_CHECK_REGISTRY: process.env.AM_CHECK_REGISTRY || '' },
    });
    this.watchdog.unref();
    this.record.watchdog = /** @type {number} */ (this.watchdog.pid);
    this.saveRecord();
  }

  /**
   * Stops every child (SIGTERM to its group, SIGKILL after 5 s), stops
   * whatever still has the folder in its command line, removes the folder
   * and the record. first() runs before that, once closing is already set.
   * @param {() => Promise<unknown>} [first]
   */
  async close(first = async () => {}) {
    if (this.closing) return;
    this.closing = true;
    await first();
    await Promise.all(
      this.children
        .slice()
        .reverse()
        .map((c) => terminateGroup(c.pid)),
    );
    this.children.length = 0;
    killWork(this.work);
    if (this.watchdog) signalGroup(this.watchdog.pid, 'SIGKILL');
    removeFolder(this.work);
    for (const d of this.extraDirs) removeFolder(d);
    this.dropRecord();
    this.closed = true;
    live.delete(this);
  }
}

/**
 * Where the folder of a socket is made: a unix socket's path is limited to about
 * 104 bytes, and a temporary folder of its own for every job can be long.
 * @returns {string}
 */
export const socketRoot = () => (tmpdir().length > 55 ? '/tmp' : tmpdir());

// What a protocol message says is wrong on the page, or ''.
function problemOf(msg, ignoreLog) {
  if (msg.method === 'Runtime.exceptionThrown') return 'exception: ' + (msg.params.exceptionDetails.exception || {}).description;
  if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(msg.params.type)) {
    return 'console: ' + msg.params.args.map((a) => a.value || a.description).join(' ');
  }
  if (msg.method !== 'Log.entryAdded' || msg.params.entry.level !== 'error') return '';
  const text = msg.params.entry.text + ' ' + (msg.params.entry.url || '');
  return ignoreLog && ignoreLog(text) ? '' : 'log: ' + text;
}

const CSP_WATCH = `document.addEventListener('securitypolicyviolation', (e) => console.error('CSP violation: ' + e.violatedDirective + ' ' + e.blockedURI));`;

// The script of a page to wait for: it counts loads and marks the page ready.
const readyScript = (csp) => `(() => {
        try { sessionStorage.setItem('check.loads', String(Number(sessionStorage.getItem('check.loads') || 0) + 1)); } catch {}
        ${csp}
        // Ready: the first view is drawn (the veil is lifted) and the snapshot has come.
        const t = setInterval(() => {
          if (document.body && document.body.dataset.section && !document.documentElement.hasAttribute('data-veil')) {
            import('/app/store.js').then((m) => { if (!m.store.snapshot) return; window.__amBots = m.store.snapshot.bots; window.__amReady = true; clearInterval(t); });
          }
        }, 100);
      })();`;

function summaryOf(h) {
  const skipped = h.skips.length ? `, ${h.skips.length} skipped (${h.opts.example})` : '';
  const shots = h.opts.out ? `; screenshots in ${h.opts.out}` : '';
  return `\n${h.passes.length} passed, ${h.failures.length} failed${skipped}${shots}`;
}

/** One check script's browser, servers, results and temporary folder. */
export class Harness extends Guard {
  /**
   * Makes the temporary folder and the empty results.
   * @param {Record<string, any>} opts as options() gives them
   */
  constructor(opts) {
    super(mkdtempSync(path.join(tmpdir(), 'agent-monitor-check-')));
    this.opts = opts;
    this.passes = [];
    this.failures = [];
    this.problems = [];
    this.hidden = [];
    this.skips = [];
    /** @type {string | undefined} */
    this.session = undefined;
    // One for each browser of this check, while JS_COVERAGE names a folder.
    /** @type {(() => Promise<unknown>)[]} */
    this.coverage = [];
    if (opts.out) mkdirSync(opts.out, { recursive: true });
  }

  /**
   * Records and prints one result.
   * @param {string} name
   * @param {unknown} ok
   * @param {string} [detail] printed with a failure
   * @returns {any} `ok`, as given
   */
  check(name, ok, detail = '') {
    if (ok) this.passes.push(name);
    else this.failures.push(name + (detail ? ': ' + detail : ''));
    console.log((ok ? 'ok    ' : 'FAIL  ') + name + (ok || !detail ? '' : ' (' + detail + ')'));
    return ok;
  }

  /**
   * A check that this run cannot make (for example the chosen example has
   * one bot): said, never counted as passed.
   * @param {string} name
   * @param {string} why
   */
  skip(name, why) {
    this.skips.push(name);
    console.log('skip  ' + name + ' (' + why + ')');
  }

  /**
   * Builds the program into the temporary folder. extra: more go build
   * arguments (for example -ldflags to make a different build).
   * @param {string} [name]
   * @param {string[]} [extra]
   * @returns {string} the binary's path
   */
  build(name = 'agent-monitor', extra = []) {
    const bin = path.join(this.work, platform() === 'win32' ? name + '.exe' : name);
    execFileSync('go', ['build', ...extra, '-o', bin, './cmd/agent-monitor'], { cwd: repo, stdio: 'inherit' });
    return bin;
  }

  /**
   * The environment of a server under test, with a home under the temporary folder, so that
   * no run reads or writes the user's.
   * @returns {NodeJS.ProcessEnv}
   */
  env() {
    const home = path.join(this.work, 'home');
    mkdirSync(home, { recursive: true });
    return serverEnv(home);
  }

  /**
   * Writes a configuration (an object) into the temporary folder as
   * <name>.json and returns its path, for -config.
   * @param {string} name
   * @param {unknown} cfg
   * @returns {string}
   */
  writeConfig(name, cfg) {
    const file = path.join(this.work, name + '.json');
    writeFileSync(file, JSON.stringify(cfg, null, 2));
    return file;
  }

  /**
   * Starts the program; returns {child, base, port}. It is given its configuration: with
   * -config or -example, never the one it would find on this machine.
   * @param {string} bin
   * @param {string[]} args
   * @param {number} [port] 0 lets the program choose
   * @param {NodeJS.ProcessEnv} [extraEnv]
   */
  async serve(bin, args, port = 0, extraEnv = {}) {
    if (FORBIDDEN_PORTS.has(Number(port))) throw new Error('refusing to use port ' + port);
    if (!args.includes('-config') && !args.includes('-example'))
      throw new Error('refusing to start a server without a configuration of its own (-config or -example)');
    const child = startGroup(
      bin,
      [...args, '-port', String(port)],
      { env: Object.assign(this.env(), extraEnv), stdio: ['ignore', 'pipe', 'pipe'] },
      this,
    );
    child.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
    const m = await waitForLine(child.stdout, /running at (http:\/\/127\.0\.0\.1:(\d+)\/)/, 15000);
    if (FORBIDDEN_PORTS.has(Number(m[2]))) throw new Error('refusing to test on port ' + m[2]);
    return { child, base: m[1], port: Number(m[2]) };
  }

  /**
   * Stops a child that is still tracked and waits for it to exit.
   * @param {import('node:child_process').ChildProcess} child
   */
  async stopChild(child) {
    // A child that is gone and forgotten may have left its pid to another process.
    if (child && this.children.includes(child)) {
      await terminateGroup(child.pid);
      if (child.exitCode === null && child.signalCode === null) await new Promise((r) => child.once('exit', r));
      this.forget(child);
    }
  }

  /**
   * Starts Chrome and attaches to a fresh page.
   * @param {object} [options]
   * @param {boolean} [options.ready] false: no movable clock, no load counter and no
   *   "ready" mark of the Bot monitor page (for checks of other sections)
   * @param {((text: string) => boolean) | null} [options.ignoreLog] true for an error
   *   line of the browser's own log that the check provokes on purpose (it is not a
   *   problem)
   * @param {((msg: ProtocolMessage) => void) | null} [options.onMessage] sees every
   *   protocol message of the page
   * @param {boolean} [options.scrollbars] scroll bars that take room, whatever
   *   the system's setting is
   * @param {string[]} [options.edited] for the coverage take
   */
  async browser({ ready = true, ignoreLog = null, onMessage = null, scrollbars = false, edited = [] } = {}) {
    const chrome = startGroup(
      this.opts.chrome,
      chromeArgs(path.join(this.work, 'chrome'), [], scrollbars),
      { stdio: ['ignore', 'ignore', 'pipe'] },
      this,
    );
    const dm = await waitForLine(chrome.stderr, /DevTools listening on (ws:\/\/\S+)/, 20000);
    this.cdp = await CDP.connect(dm[1]);
    this.cdp.ws.addEventListener('close', () => {
      if (this.closing) return; // closed by us
      console.error('error: Chrome is gone, so the check ends here');
      this.close().finally(() => process.exit(2));
    });
    const take = collectCoverage(this.cdp, process.env.JS_COVERAGE, path.basename(process.argv[1] || 'check', '.mjs'), edited);
    if (take) this.coverage.push(take);
    const { targetId } = await this.cdp.send('Target.createTarget', { url: 'about:blank' });
    ({ sessionId: this.session } = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true }));
    this.cdp.on((msg) => this.#hear(msg, ignoreLog, onMessage));
    await this.page('Runtime.enable');
    await this.page('Log.enable');
    await this.page('Page.enable');
    await this.#preload(ready);
  }

  // One protocol message: what it says of the page under test is kept.
  #hear(msg, ignoreLog, onMessage) {
    if (msg.sessionId !== this.session) return;
    // A crashed page answers no further command: the check would hang.
    if (msg.method === 'Inspector.targetCrashed' && !this.closing) {
      console.error('error: the page under test crashed, so the check ends here');
      this.close().finally(() => process.exit(2));
    }
    const hidden = hiddenNote(msg);
    if (hidden) this.hidden.push(hidden);
    const problem = problemOf(msg, ignoreLog);
    if (problem) this.problems.push(problem);
    if (onMessage) onMessage(msg);
  }

  // The scripts every new document runs before its own: a movable clock, the
  // appearance asked for, the visibility and CSP watchers and, on a page to
  // wait for, a load counter that survives reloads and a ready mark.
  async #preload(ready) {
    if (ready) await this.page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK_SCRIPT });
    if (this.opts.theme) {
      if (!['light', 'dark', 'system'].includes(this.opts.theme)) throw new Error('--theme must be light, dark or system');
      console.log('appearance: ' + this.opts.theme + ' (every page of this check)');
      await this.page('Page.addScriptToEvaluateOnNewDocument', { source: themeScript(this.opts.theme) });
    }
    await this.page('Page.addScriptToEvaluateOnNewDocument', { source: VISIBILITY_WATCH });
    await this.page('Page.addScriptToEvaluateOnNewDocument', { source: ready ? readyScript(CSP_WATCH) : CSP_WATCH });
  }

  /**
   * Sends a DevTools command to the page under test.
   * @param {string} method
   * @param {Record<string, any>} [params]
   */
  page(method, params) {
    return this.cdp.send(method, params, this.session);
  }

  /**
   * Runs an expression in the page, awaiting a promise it gives.
   * @param {string} expr
   * @returns {Promise<any>} its value; rejects when the page throws
   */
  async evaluate(expr) {
    const r = await this.page('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails)
      throw new Error('page: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    // -0, NaN and the infinities come back by name, not as a value.
    if (r.result.unserializableValue != null && r.result.type === 'number') return Number(r.result.unserializableValue);
    return r.result.value;
  }

  /**
   * Asks the page again until the expression is truthy.
   * @param {string} expr
   * @param {number} [ms] how long at most
   * @param {number} [step] the pause between two asks
   * @returns {Promise<boolean>} false when the time ran out
   */
  async until(expr, ms = 10000, step = 100) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await this.evaluate(expr).catch(() => false)) return true;
      await sleep(step);
    }
    return false;
  }

  /**
   * The release of the button as a web view that comes late to it tells it: a
   * mouseup, no pointerup.
   */
  async lateRelease(x, y) {
    await this.evaluate(`addEventListener('pointerup', (e) => e.stopImmediatePropagation(), { capture: true, once: true })`);
    await this.mouse('mouseReleased', x, y);
  }

  /**
   * Sends one mouse event of the left button at (x, y), in CSS pixels. `type` is as
   * Input.dispatchMouseEvent names it; `extra` parameters override the defaults.
   */
  async mouse(type, x, y, extra = {}) {
    await this.page('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: 'left', clickCount: 1, pointerType: 'mouse' }, extra));
  }

  /**
   * Moves the mouse there in a few steps, like a hand would.
   */
  async move(x, y, steps = 4) {
    const from = this.pointer || [x, y];
    for (let i = 1; i <= steps; i++) {
      await this.mouse('mouseMoved', from[0] + ((x - from[0]) * i) / steps, from[1] + ((y - from[1]) * i) / steps, { button: 'none' });
    }
    this.pointer = [x, y];
  }

  /**
   * Moves to (x, y), in CSS pixels, and presses and releases there once;
   * `clickCount` is which click of a row of clicks the page is told it is.
   */
  async click(x, y, clickCount = 1) {
    await this.move(x, y, 2);
    await this.mouse('mousePressed', x, y, { clickCount });
    await this.mouse('mouseReleased', x, y, { clickCount });
  }

  /**
   * Every empty state inside `scope` draws the sad slime; a click on the first
   * is answered with the jump and the hearts, and they stay sad under the
   * pointer, through the jump and after it.
   * @param {string} scope a CSS selector
   * @returns {Promise<{ ok: boolean, detail: string }>} for check(): the faces seen,
   *   and what the click started
   */
  async sadSlimes(scope) {
    const all = JSON.stringify(scope + ' .empty-slime');
    const faces = `[...document.querySelectorAll(${all})].map((m) => m.dataset.mood + '/' + m.dataset.face).join()`;
    const rest = await this.evaluate(faces);
    const c = await this.evaluate(
      `(() => { const m = document.querySelector(${all}); if (!m) return null; m.scrollIntoView({ block: 'center' }); const r = m.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.6]; })()`,
    );
    if (!c) return { ok: false, detail: 'no sad slime in ' + scope };
    await this.move(c[0], c[1]);
    await sleep(500);
    const over = await this.evaluate(faces);
    await this.evaluate(
      `(() => { const m = document.querySelector(${all}), s = (window.__sad = { jump: false, hearts: false, faces: new Set() }), t0 = performance.now(); const step = () => { s.jump ||= m.classList.contains('m-joy'); s.hearts ||= !!m.querySelector('.m-heart'); s.faces.add(m.dataset.face); if (performance.now() - t0 < 1500) requestAnimationFrame(step); }; step(); return true; })()`,
    );
    await this.mouse('mousePressed', c[0], c[1]);
    await this.mouse('mouseReleased', c[0], c[1]);
    await sleep(500);
    const clicked = await this.evaluate(faces);
    const did = await this.evaluate(`({ jump: __sad.jump, hearts: __sad.hearts, faces: [...__sad.faces].join() })`);
    const sad = (f) => f !== '' && f.split(',').every((x) => x === 'waiting/sad');
    return {
      ok: sad(rest) && sad(over) && sad(clicked) && did.jump && did.hearts && did.faces === 'sad',
      detail: JSON.stringify({ rest, over, clicked, did }),
    };
  }

  /** Clicks twice at (x, y), the second time as the second click of a double click. */
  async dblclick(x, y) {
    await this.click(x, y, 1);
    await this.mouse('mousePressed', x, y, { clickCount: 2 });
    await this.mouse('mouseReleased', x, y, { clickCount: 2 });
  }

  /**
   * Presses and releases one key. `k` is its name as KeyboardEvent.key gives it;
   * `opts.shift` holds Shift.
   */
  async key(k, opts = {}) {
    const codes = {
      Tab: 9,
      Enter: 13,
      Escape: 27,
      ' ': 32,
      PageUp: 33,
      PageDown: 34,
      End: 35,
      Home: 36,
      ArrowLeft: 37,
      ArrowUp: 38,
      ArrowRight: 39,
      ArrowDown: 40,
    };
    const code = k === ' ' ? 'Space' : k;
    const base = { key: k, code, windowsVirtualKeyCode: codes[k] || 0, modifiers: opts.shift ? 8 : 0 };
    await this.page(
      'Input.dispatchKeyEvent',
      Object.assign({ type: 'keyDown' }, base, k === 'Enter' ? { text: '\r' } : k === ' ' ? { text: ' ' } : {}),
    );
    await this.page('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
  }

  /**
   * Sizes the page to width by height CSS pixels at twice the pixel density; under
   * 500 px wide it is a phone.
   */
  async viewport(width, height) {
    await this.page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 500 });
  }

  /**
   * Saves a picture of the page, when the run has a folder for them.
   * @param {string} name the file without .png
   */
  async shot(name) {
    if (!this.opts.out) return;
    const r = await this.page('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(this.opts.out, name + '.png'), Buffer.from(r.data, 'base64'));
  }

  /**
   * Opens the URL `url` (a string) and waits for its first drawn view; the run's
   * first load also checks that the page is visible.
   * @returns {Promise<boolean>} whether the view came within 15 s
   */
  async load(url) {
    await this.page('Page.navigate', { url });
    const ok = await this.until(`!!window.__amReady && !document.documentElement.hasAttribute('data-veil')`, 15000);
    await sleep(500);
    this.pointer = null;
    if (ok && !this.visibleChecked) {
      this.visibleChecked = true;
      this.check(VISIBLE_CHECK, await this.evaluate(VISIBLE_EXPR), JSON.stringify(await this.pageState()));
    }
    return ok;
  }

  /**
   * What the page's visibility is now, for the reasons of a failed check.
   * @returns {Promise<object>} with how many pages the browser has
   */
  async pageState() {
    const state = await this.evaluate(PAGE_STATE_EXPR).catch((err) => ({ error: err.message }));
    const { targetInfos } = await this.cdp.send('Target.getTargets').catch(() => ({ targetInfos: [] }));
    return Object.assign(state, { pages: targetInfos.filter((t) => t.type === 'page').length });
  }

  /** Checks at the end of a run that the page was never hidden and still draws frames. */
  async stayedVisible() {
    const drawn = await this.evaluate(VISIBLE_EXPR).catch(() => false);
    this.check(
      STAYED_VISIBLE_CHECK,
      drawn && this.hidden.length === 0,
      JSON.stringify({ hidden: this.hidden, now: await this.pageState() }),
    );
  }

  /**
   * The contrast audit of what is on screen now (contrastAuditExpr), as a
   * named check that says which theme it ran in.
   * @param {string} state what is on screen, for the check's name
   * @param {string[]} [extraExempt]
   * @returns {Promise<{ checked: number, failures: any[] }>}
   */
  async audit(state, extraExempt = []) {
    const theme = await this.evaluate(`document.documentElement.dataset.theme || 'dark'`);
    // Two painted frames first, and an audit that found nothing to measure
    // is asked again for a few seconds (a page still drawing is not an
    // empty one); it still fails when nothing is ever measured.
    await this.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    let r = await this.evaluate(contrastAuditExpr(extraExempt));
    for (let i = 0; i < 20 && r.checked === 0; i++) {
      await sleep(250);
      r = await this.evaluate(contrastAuditExpr(extraExempt));
    }
    this.check(
      `contrast (${theme}): ${state}: every text at least 4.5:1 (large 3:1), icons of controls 3:1`,
      r.checked > 0 && r.failures.length === 0,
      JSON.stringify({ checked: r.checked, failures: r.failures.slice(0, 8) }),
    );
    return r;
  }

  /**
   * Finds where to point at an element.
   * @param {string} sel
   * @returns {Promise<any>} [x, y] in CSS pixels of the centre of its first match, or null
   */
  center(sel) {
    return this.evaluate(
      `(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n) return null; const r = n.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
  }

  /** Takes the coverage, asks Chrome to close and stops everything started. */
  async close() {
    await super.close(async () => {
      // Before the browser goes, and with it what its pages ran.
      for (const take of this.coverage.splice(0)) {
        const script = path.basename(process.argv[1] || 'check', '.mjs');
        try {
          const done = await Promise.race([take().then(() => true), sleep(10000).then(() => false)]);
          if (!done) lostTake(script, 'not done in 10 s');
        } catch (err) {
          lostTake(script, err);
        }
      }
      try {
        if (this.cdp) await Promise.race([this.cdp.send('Browser.close'), sleep(2000)]);
      } catch {
        /* closing anyway */
      }
    });
  }

  /**
   * Runs the script with a Harness, holding one of the machine's heavy slots, and
   * exits with 0 when every check passed.
   * @param {(h: any) => Promise<unknown>} fn given the Harness
   */
  static async main(fn) {
    // The machine-wide limit of heavy runs (lib/heavyslot.mjs): held until this process ends, however it ends.
    const slot = await acquireSlot('browser check ' + path.basename(process.argv[1] || 'check'));
    if (slot.waited >= 500) console.log(`heavy-slot: waited ${(slot.waited / 1000).toFixed(1)} s for slot ${slot.n}`);
    // Says that the slot is held: run.mjs starts the time limit of the check on this line (lib/cap.mjs).
    console.log('SLOT held');
    const h = new Harness(options());
    let code = 0;
    // A promise nothing settles any more would let the process end here with 0 and no summary.
    process.once('beforeExit', () => {
      console.error('error: the check stopped before its end: nothing was left for it to wait for');
      h.close().finally(() => process.exit(2));
    });
    try {
      await fn(h);
      if (h.cdp) await h.stayedVisible();
    } catch (err) {
      console.error('error: ' + ((err && err.stack) || err));
      code = 2;
    } finally {
      await h.close();
      slot.release();
    }
    console.log(summaryOf(h));
    if (h.failures.length && !code) code = 1;
    process.exit(code);
  }
}
