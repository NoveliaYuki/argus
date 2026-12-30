// Which parts of the page's scripts a check runs: Chrome's precise coverage,
// block detail, on every page the check attaches to and on the frames of
// another process in it (the sandboxed diagram frame is one). Collected only
// while JS_COVERAGE names a folder; devtools/jscover.mjs joins what is there.
//
// The counts live in the page's renderer and go with its document, so they are
// taken before a tab is closed, before the browser's end and before a page is
// left. Before the check sends the page elsewhere the take is made first. When
// the page leaves by itself, a listener for "beforeunload" stops in the
// debugger, the take is made, the page goes on. (A request held by Fetch would
// be too late: DevTools holds its messages for the page while a navigation is
// under way.) All of it is on a second session of each page, so the check's own
// session is left alone.
// What runs after the take (the "pagehide" handlers) is not seen.
//
// Chrome (seen in 159) crashes a page that is stopped in "beforeunload" when a
// step in the history or an address of the same document reaches it. A page
// often steps back just as a check sends it on, so those leavings do not stop.
// A page that steps back and leaves by itself at once may still crash; the
// check then ends with a line (harness.mjs).
//
// The pause makes leaving a page last longer, and a check could read the old
// page where it expects the new one: its commands to a page that is being
// left wait for the new document (Fetch's do not, the document may be theirs).
//
// Each take is written at once, as { result: [...] } like the files of
// NODE_V8_COVERAGE, and with each script the hash of the text that ran, so
// that a take of another text is told from one of the file as it is now.
// A take resets the counts: the takes are joined later.
// A take that fails, or gets no answer in a few seconds, is said in one line
// and the page goes on: the figure lacks what it held. A mark that could not
// be taken back from a page that did not leave is said in one line too, and so
// is a stopped page that could not be let go.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { OUTSIDE, sha256 } from '../../../devtools/jscover.mjs';

const outside = new Set(OUTSIDE.map((name) => sha256(readFileSync(new URL('../../../' + name, import.meta.url), 'utf8'))));

// How long a page may take to answer, and then to come to its new document.
const ANSWER_MS = 3000;
const ARRIVE_MS = 3000;

// The page stops when it leaves, but for a leaving that was already taken.
const STOP_ON_LEAVING = `{
  let taken = false;
  addEventListener('jscover', (e) => { taken = e.detail; });
  addEventListener('beforeunload', () => { if (taken) taken = false; else debugger; });
}`;
const setTaken = (taken) => `dispatchEvent(new CustomEvent('jscover', { detail: ${taken} }))`;

/** One line, on stderr: the runner reads stdout. */
function warn(what, err) {
  console.error(`jscover: ${what}: ${String((err && err.message) || err).split('\n')[0]}`);
}

/**
 * Says on stderr that the coverage of a script could not be taken.
 * @param {string} name
 * @param {unknown} err
 */
export function lostTake(name, err) {
  warn(`a take of ${name} was lost`, err);
}

/** What the promise holds, or an error when a page does not answer in time. */
async function answered(promise) {
  let t;
  const late = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error(`no answer in ${ANSWER_MS / 1000} s`)), ANSWER_MS);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(t);
  }
}

// One connection's collecting: the folder and what is known of its pages.
function collector(cdp, dir, name, edited) {
  return {
    cdp,
    dir,
    name,
    edited,
    send: cdp.send.bind(cdp),
    // our session on a page -> its target
    pages: new Map(),
    // the check's session on a page -> its target
    theirs: new Map(),
    // target being left -> { done, arrived, wait }
    leaving: new Map(),
    // session and script id -> what V8 says is the SHA-256 of its text
    hashes: new Map(),
    // our session on a frame -> our session on the page it is in
    frames: new Map(),
    takes: { count: 0 },
  };
}

// The target is being left, for ms at most: a navigation that never ends in a
// document (a download) is let go. Said again, the time starts again.
function leave(c, target, ms = ARRIVE_MS) {
  const { leaving } = c;
  if (!leaving.has(target)) {
    let t,
      arrived = () => {};
    const done = new Promise((resolve) => {
      arrived = () => {
        clearTimeout(t);
        resolve(undefined);
      };
    }).then(() => {
      leaving.delete(target);
    });
    const wait = (time) => {
      clearTimeout(t);
      t = setTimeout(arrived, time);
    };
    leaving.set(target, { done, arrived, wait });
  }
  leaving.get(target).wait(ms);
}

async function take(c, session) {
  const { send, hashes, dir, name, edited, takes } = c;
  try {
    const r = await answered(send('Profiler.takePreciseCoverage', {}, session));
    // A served script, or the text of one from outside web/. Not the
    // libraries inlined in the frame: their counts are large and not wanted.
    const result = r.result
      .map((s) => ({ ...s, hash: hashes.get(session + ' ' + s.scriptId) }))
      .filter((s) => outside.has(s.hash) || (s.url.startsWith('http') && /\.js(\?|$)/.test(s.url)));
    if (result.length) writeFileSync(path.join(dir, `${name}-${process.pid}-${takes.count++}.json`), JSON.stringify({ result, edited }));
  } catch (err) {
    lostTake(name, err);
  }
}

function framesOf(c, page) {
  return [...c.frames].filter(([, p]) => p === page).map(([frame]) => frame);
}

function takePage(c, page) {
  return Promise.all([page, ...framesOf(c, page)].map((session) => take(c, session)));
}

// Tells the page whether its next leaving is taken. Fails when the page is
// gone or busy.
function tell(c, page, taken) {
  return answered(c.send('Runtime.evaluate', { expression: setTaken(taken) }, page));
}

function count(c, session) {
  return [
    c.send('Profiler.enable', {}, session),
    c.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true }, session),
    c.send('Debugger.enable', {}, session),
  ];
}

// A target the page's renderer does not hold waits until it is counted.
function child(c, page, { sessionId, targetInfo }) {
  const { send, frames, name } = c;
  const counted = targetInfo.type === 'iframe' ? count(c, sessionId) : [];
  if (counted.length) frames.set(sessionId, page);
  Promise.all([...counted, send('Runtime.runIfWaitingForDebugger', {}, sessionId)]).catch((err) => lostTake(name, err));
}

async function watch(c, targetId) {
  const { send, pages } = c;
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await Promise.all(count(c, sessionId));
  // Written down first: the frames a page already has are announced, and
  // held, before Target.setAutoAttach answers.
  pages.set(sessionId, targetId);
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
  await send('Page.enable', {}, sessionId);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: STOP_ON_LEAVING }, sessionId);
}

// What a session of ours says of its frames and, for a page, of its leaving.
function heard(c, msg) {
  const { pages, frames } = c;
  if (msg.method === 'Target.attachedToTarget') child(c, msg.sessionId, msg.params);
  if (msg.method === 'Target.detachedFromTarget') frames.delete(msg.params.sessionId);
  if (pages.has(msg.sessionId)) heardFromPage(c, msg);
}

function heardFromPage(c, msg) {
  const { pages, leaving, send, name } = c;
  const target = pages.get(msg.sessionId);
  if (msg.method === 'Page.frameNavigated' || msg.method === 'Page.navigatedWithinDocument') leaving.get(target)?.arrived();
  if (msg.method !== 'Debugger.paused') return;
  // The check waits for as long as the page is stopped, and then for the document.
  leave(c, target, ANSWER_MS + ARRIVE_MS);
  takePage(c, msg.sessionId)
    .then(() => {
      leave(c, target);
      return send('Debugger.resume', {}, msg.sessionId);
    })
    .catch((err) => warn(`a page of ${name} stopped for a take was not let go`, err));
}

// The session of the page a command of the check takes to another document.
function goingPage(c, method, own) {
  const { pages } = c;
  const goes = own && (method === 'Page.navigate' || method === 'Page.reload');
  return goes && [...pages].find(([, target]) => target === own)?.[0];
}

async function closing(c, targetId) {
  const { pages, frames } = c;
  for (const [session, target] of pages) {
    if (target !== targetId) continue;
    await takePage(c, session);
    for (const frame of framesOf(c, session)) frames.delete(frame);
    pages.delete(session);
  }
}

// Without a new document there was no leaving, and the mark would keep the
// next one from being taken. A reload that is answered has one; a navigation
// has a loaderId, and no errorText (a download has one).
async function settle(c, r, method, own, page) {
  const { leaving, name } = c;
  const came = r && (method === 'Page.reload' || (r.loaderId && !r.errorText));
  // A refused reload brings no document: the next command does not wait for one.
  if (method === 'Page.reload' && !came) leaving.get(own)?.arrived();
  if (page && !came)
    await tell(c, page, false).catch((err) => warn(`a mark of ${name} was not taken back, a page's next leaving may be lost`, err));
}

// The connection's send, with what collecting does before and after a command.
function collectingSend(c) {
  const { cdp, send, theirs, leaving } = c;
  cdp.send = async (method, params, sessionId) => {
    const own = theirs.get(sessionId);
    if (own && !method.startsWith('Fetch.')) await leaving.get(own)?.done;
    const page = goingPage(c, method, own);
    // Unmarked, it stops as it does when it leaves by itself: nothing is lost.
    if (page) await Promise.all([tell(c, page, true).catch(() => {}), takePage(c, page)]);
    if (own && method === 'Page.reload') leave(c, own);
    if (method === 'Target.closeTarget') await closing(c, params.targetId);
    // Ours first. Attached after the check's session, ours lost the insets of a
    // notch that the check emulates, at the next navigation (mobile.mjs).
    if (method === 'Target.attachToTarget') await watch(c, params.targetId);
    let r;
    try {
      r = await send(method, params, sessionId);
    } finally {
      await settle(c, r, method, own, page);
    }
    if (method === 'Target.attachToTarget') theirs.set(r.sessionId, params.targetId);
    return r;
  };
}

/**
 * Makes the connection collect coverage into folder. name starts the files'
 * names. Returns the function that takes what every open page has now.
 * Without a folder the connection is left as it is and nothing is returned.
 * @param {{ send: (method: string, params?: any, sessionId?: string) => Promise<any>,
 *   on: (fn: (msg: any) => void) => void }} cdp
 * @param {string | undefined} folder
 * @param {string} name
 * @param {string[]} [edited] the scripts this check changes in the copy of
 *   web/ that it serves; their takes may be of another text
 */
export function collectCoverage(cdp, folder, name, edited = []) {
  if (!folder) return undefined;
  mkdirSync(folder, { recursive: true });
  const c = collector(cdp, folder, name, edited);

  cdp.on((msg) => {
    // Before the filter: Debugger.enable tells of the scripts a page already
    // holds while watch() has not yet written the page down.
    if (msg.method === 'Debugger.scriptParsed') c.hashes.set(msg.sessionId + ' ' + msg.params.scriptId, msg.params.hash);
    if (c.pages.has(msg.sessionId) || c.frames.has(msg.sessionId)) heard(c, msg);
  });

  collectingSend(c);
  return () => Promise.all([...c.pages.keys()].map((page) => takePage(c, page)));
}
