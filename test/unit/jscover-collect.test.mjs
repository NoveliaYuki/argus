// The collecting of coverage from a check's browser (test/browser/lib/
// jscover.mjs) against a stand-in for the protocol connection. Run with:
// node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { collectCoverage } from '../browser/lib/jscover.mjs';

const URL_A = 'http://127.0.0.1:1/app/a.js';
const URL_FRAME = 'http://127.0.0.1:1/app/frame.js';

const fails = (message) => () => {
  throw new Error(message);
};
const never = () => new Promise(() => {});

/** A connection that writes down each command. A method named in `how` is
 *  answered by what is given for it. A take of the session 'frame' holds a
 *  script of its own.
 *  @param {Record<string, (params?: any) => any>} [how] */
function fakeCDP(how = {}) {
  const sent = [];
  const listeners = [];
  const send = async (method, params, sessionId) => {
    sent.push([method, sessionId, params]);
    if (method === 'Target.attachToTarget') return { sessionId: 's' + sent.length };
    if (how[method]) return how[method](params);
    if (method === 'Profiler.takePreciseCoverage') {
      const url = sessionId === 'frame' ? URL_FRAME : URL_A;
      return {
        result: [
          { scriptId: '7', url, functions: [] },
          { scriptId: '8', url: '', functions: [] },
        ],
      };
    }
    return {};
  };
  return { send, on: (fn) => listeners.push(fn), sent, listeners, plain: send };
}

/** @param {(dir: string) => Promise<void>} body */
async function inFolder(body) {
  const dir = mkdtempSync(path.join(tmpdir(), 'jscover-test-'));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('without a folder named nothing is installed', () => {
  for (const dir of [undefined, '']) {
    const cdp = fakeCDP();
    assert.equal(collectCoverage(cdp, dir, 'check'), undefined);
    assert.equal(cdp.send, cdp.plain);
    assert.equal(cdp.listeners.length, 0);
    assert.equal(cdp.sent.length, 0);
  }
});

test('a page is taken and written before its tab is closed, and only once', () =>
  inFolder(async (dir) => {
    const cdp = fakeCDP();
    const takeAll = collectCoverage(cdp, dir, 'check', ['app/a.js']);
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: 't1' });
    // What the collector's own session on the page hears of the script.
    const own = cdp.sent.find(([m]) => m === 'Profiler.enable')?.[1];
    assert.notEqual(own, sessionId);
    for (const listen of cdp.listeners) listen({ sessionId: own, method: 'Debugger.scriptParsed', params: { scriptId: '7', hash: 'abc' } });
    await cdp.send('Target.closeTarget', { targetId: 't1' });
    const methods = cdp.sent.map(([m]) => m);
    assert.ok(methods.indexOf('Profiler.startPreciseCoverage') > 0);
    assert.ok(methods.indexOf('Profiler.takePreciseCoverage') > 0);
    assert.ok(methods.indexOf('Profiler.takePreciseCoverage') < methods.indexOf('Target.closeTarget'));
    const files = readdirSync(dir);
    assert.equal(files.length, 1);
    assert.match(files[0], /^check-\d+-0\.json$/);
    const written = JSON.parse(readFileSync(path.join(dir, files[0]), 'utf8'));
    assert.deepEqual(
      written.result.map((s) => [s.url, s.hash]),
      [[URL_A, 'abc']],
    );
    assert.deepEqual(written.edited, ['app/a.js']);
    await takeAll?.();
    assert.equal(readdirSync(dir).length, 1);
  }));

test('a take that fails is said in one line', (t) =>
  inFolder(async (dir) => {
    const said = t.mock.method(console, 'error', () => {});
    const cdp = fakeCDP({ 'Profiler.takePreciseCoverage': fails('No target with given id\nand more of it') });
    const takeAll = collectCoverage(cdp, dir, 'check');
    await cdp.send('Target.attachToTarget', { targetId: 't1' });
    await takeAll?.();
    assert.deepEqual(
      said.mock.calls.map((c) => c.arguments),
      [['jscover: a take of check was lost: No target with given id']],
    );
    assert.equal(readdirSync(dir).length, 0);
  }));

test('a take without an answer is said lost and the page goes on', { timeout: 5000 }, (t) =>
  inFolder(async (dir) => {
    const said = t.mock.method(console, 'error', () => {});
    const { own, tell, of, taken } = await withPage(dir, { 'Profiler.takePreciseCoverage': never });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    tell('Debugger.paused', {});
    await settle();
    assert.ok(!of(own).includes('Debugger.resume'));
    t.mock.timers.tick(3000);
    await settle();
    assert.deepEqual(
      said.mock.calls.map((c) => c.arguments),
      [['jscover: a take of check was lost: no answer in 3 s']],
    );
    assert.equal(of(own).at(-1), 'Debugger.resume');
    assert.deepEqual(taken(), []);
  }),
);

test('a page the check sends elsewhere is taken first and told not to stop', () =>
  inFolder(async (dir) => {
    const { cdp, own, of, taken, session, tell } = await withPage(dir);
    for (const method of ['Page.navigate', 'Page.reload']) {
      const from = cdp.sent.length;
      await cdp.send(method, { url: URL_A }, session);
      assert.deepEqual(
        cdp.sent
          .slice(from)
          .map(([m, s]) => [m, s])
          .slice(0, 3),
        [
          ['Runtime.evaluate', own],
          ['Profiler.takePreciseCoverage', own],
          [method, session],
        ],
      );
    }
    assert.equal(taken().length, 2);
    assert.ok(!of(own).includes('Debugger.resume'));
    // The reload's document: ends the wait for it.
    tell('Page.frameNavigated', {});
  }));

test('a page stops when it leaves by itself, not when it was just taken', () =>
  inFolder(async (dir) => {
    const { cdp, session } = await withPage(dir);
    const { source } = cdp.sent.find(([m]) => m === 'Page.addScriptToEvaluateOnNewDocument')[2];
    await cdp.send('Page.navigate', { url: URL_A }, session);
    // The fake answers without a loaderId, as Chrome does for the same document.
    const [taken, stays] = cdp.sent.filter(([m]) => m === 'Runtime.evaluate').map(([, , p]) => p.expression);
    const page = new EventTarget();
    let stops = 0;
    const context = vm.createContext({
      addEventListener: page.addEventListener.bind(page),
      dispatchEvent: page.dispatchEvent.bind(page),
      CustomEvent,
      stop: () => {
        stops++;
      },
    });
    const run = (text) => vm.runInContext(text.replace('debugger', 'stop()'), context);
    const leaves = () => {
      page.dispatchEvent(new Event('beforeunload'));
      return stops;
    };
    run(source);
    assert.equal(leaves(), 1);
    run(taken);
    assert.equal(leaves(), 1);
    assert.equal(leaves(), 2, 'only the leaving that was taken goes without a stop');
    run(taken);
    run(stays);
    assert.equal(leaves(), 3, 'an address of the same document is no leaving');
  }));

test('a frame announced while auto-attach is asked for is counted and let go', () =>
  inFolder(async (dir) => {
    const cdp = fakeCDP();
    const send = cdp.send;
    // Chrome announces the frames a page already has before it answers.
    cdp.send = async (method, params, sessionId) => {
      const r = await send(method, params, sessionId);
      if (method === 'Target.setAutoAttach')
        for (const listen of cdp.listeners)
          listen({ sessionId, method: 'Target.attachedToTarget', params: { sessionId: 'frame', targetInfo: { type: 'iframe' } } });
      return r;
    };
    collectCoverage(cdp, dir, 'check');
    await cdp.send('Target.attachToTarget', { targetId: 't1' });
    assert.deepEqual(
      cdp.sent.filter(([, s]) => s === 'frame').map(([m]) => m),
      ['Profiler.enable', 'Profiler.startPreciseCoverage', 'Debugger.enable', 'Runtime.runIfWaitingForDebugger'],
    );
  }));

test('a script parsed before the collector attached still has its hash', () =>
  inFolder(async (dir) => {
    const cdp = fakeCDP();
    const send = cdp.send;
    // Debugger.enable tells of the scripts a page already holds before it answers.
    cdp.send = async (method, params, sessionId) => {
      if (method === 'Debugger.enable')
        for (const listen of cdp.listeners)
          listen({ sessionId, method: 'Debugger.scriptParsed', params: { scriptId: '7', hash: 'early' } });
      return send(method, params, sessionId);
    };
    const takeAll = collectCoverage(cdp, dir, 'check');
    await cdp.send('Target.attachToTarget', { targetId: 't1' });
    await takeAll?.();
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(dir, readdirSync(dir)[0]), 'utf8')).result.map((s) => s.hash),
      ['early'],
    );
  }));

/** What the page was told of its next leaving, in order: true for "taken". */
const marks = (sent) => sent.filter(([m]) => m === 'Runtime.evaluate').map(([, , p]) => p.expression.includes('detail: true'));

test('the mark of a page that did not leave is taken back, also when the command fails', (t) =>
  inFolder(async (dir) => {
    const said = t.mock.method(console, 'error', () => {});
    for (const [method, how, error] of /** @type {const} */ ([
      ['Page.navigate', fails('Cannot navigate to invalid URL'), /invalid URL/],
      ['Page.navigate', () => ({ loaderId: 'l1', errorText: 'net::ERR_ABORTED' }), null],
      ['Page.reload', fails('Not attached to an active page'), /Not attached/],
    ])) {
      const { cdp, session } = await withPage(dir, { [method]: how });
      const answer = cdp.send(method, { url: URL_A }, session);
      if (error) await assert.rejects(answer, error);
      else await answer;
      assert.deepEqual(marks(cdp.sent), [true, false], method);
    }
    assert.equal(said.mock.callCount(), 0);
  }));

test('a mark that could not be taken back is said in one line', (t) =>
  inFolder(async (dir) => {
    const said = t.mock.method(console, 'error', () => {});
    const { cdp, session } = await withPage(dir, {
      'Page.navigate': fails('Cannot navigate to invalid URL'),
      'Runtime.evaluate': (p) => {
        if (p.expression.includes('detail: false')) throw new Error('Target closed\nand more of it');
        return {};
      },
    });
    // The command's own error still reaches the check.
    await assert.rejects(cdp.send('Page.navigate', { url: URL_A }, session), /invalid URL/);
    assert.deepEqual(
      said.mock.calls.map((c) => c.arguments),
      [["jscover: a mark of check was not taken back, a page's next leaving may be lost: Target closed"]],
    );
  }));

const settle = () => new Promise((r) => setImmediate(r));

test('a stopped page that could not be let go is said in one line', (t) =>
  inFolder(async (dir) => {
    const said = t.mock.method(console, 'error', () => {});
    const { tell, own, of } = await withPage(dir, { 'Debugger.resume': fails('Can only perform operation while paused.\nand more of it') });
    tell('Debugger.paused', {});
    await settle();
    await settle();
    assert.equal(of(own).at(-1), 'Debugger.resume');
    assert.deepEqual(
      said.mock.calls.map((c) => c.arguments),
      [['jscover: a page of check stopped for a take was not let go: Can only perform operation while paused.']],
    );
    // Ends the wait for the document that the pause began.
    tell('Page.frameNavigated', {});
  }));

const commands = (cdp) => cdp.sent.map(([m]) => m);

test('a page too busy to be told does not hold the check', { timeout: 5000 }, (t) =>
  inFolder(async (dir) => {
    const { cdp, session } = await withPage(dir, { 'Runtime.evaluate': never, 'Page.navigate': () => ({ loaderId: 'l1' }) });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const answer = cdp.send('Page.navigate', { url: URL_A }, session);
    await settle();
    assert.ok(!commands(cdp).includes('Page.navigate'));
    t.mock.timers.tick(3000);
    await settle();
    assert.ok(commands(cdp).includes('Page.navigate'));
    await answer;
  }),
);

test('a take without an answer does not hold a page the check sends elsewhere', { timeout: 5000 }, (t) =>
  inFolder(async (dir) => {
    const said = t.mock.method(console, 'error', () => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
    for (const method of ['Page.navigate', 'Page.reload']) {
      const { cdp, session } = await withPage(dir, { 'Profiler.takePreciseCoverage': never });
      const answer = cdp.send(method, { url: URL_A }, session);
      await settle();
      assert.ok(!commands(cdp).includes(method), method);
      t.mock.timers.tick(3000);
      await settle();
      assert.ok(commands(cdp).includes(method), method);
      await answer;
    }
    assert.deepEqual(
      said.mock.calls.map((c) => c.arguments),
      Array(2).fill(['jscover: a take of check was lost: no answer in 3 s']),
    );
  }),
);

test('a page on its way to a new document keeps its mark', () =>
  inFolder(async (dir) => {
    for (const method of ['Page.navigate', 'Page.reload']) {
      const { cdp, session, tell } = await withPage(dir, { 'Page.navigate': () => ({ loaderId: 'l1' }) });
      await cdp.send(method, { url: URL_A }, session);
      assert.deepEqual(marks(cdp.sent), [true], method);
      tell('Page.frameNavigated', {});
    }
  }));

test('a command waits for a stopped page longer than a take may last', { timeout: 5000 }, (t) =>
  inFolder(async (dir) => {
    t.mock.method(console, 'error', () => {});
    const { cdp, session, own, tell, of } = await withPage(dir, { 'Profiler.takePreciseCoverage': never });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    tell('Debugger.paused', {});
    const answer = cdp.send('DOM.getDocument', {}, session);
    // The take is given up, and the page let go: its document is yet to come.
    t.mock.timers.tick(3000);
    await settle();
    assert.equal(of(own).at(-1), 'Debugger.resume');
    assert.ok(!commands(cdp).includes('DOM.getDocument'));
    tell('Page.frameNavigated', {});
    await settle();
    assert.ok(commands(cdp).includes('DOM.getDocument'));
    await answer;
  }),
);

test('after the take a command waits for the new document for a limited time', { timeout: 5000 }, (t) =>
  inFolder(async (dir) => {
    const { cdp, session, tell } = await withPage(dir);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    tell('Debugger.paused', {});
    const answer = cdp.send('DOM.getDocument', {}, session);
    await settle();
    t.mock.timers.tick(2999);
    await settle();
    assert.ok(!commands(cdp).includes('DOM.getDocument'));
    t.mock.timers.tick(1);
    await settle();
    assert.ok(commands(cdp).includes('DOM.getDocument'));
    await answer;
  }),
);

test('after a refused reload the next command does not wait for a document', { timeout: 5000 }, (t) =>
  inFolder(async (dir) => {
    const { cdp, session } = await withPage(dir, { 'Page.reload': fails('Not attached to an active page') });
    // No time passes: a wait for a document would never end.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await assert.rejects(cdp.send('Page.reload', {}, session), /Not attached/);
    const answer = cdp.send('DOM.getDocument', {}, session);
    await settle();
    assert.ok(commands(cdp).includes('DOM.getDocument'));
    await answer;
  }),
);

test('after a reload a command waits for the new document', { timeout: 5000 }, (t) =>
  inFolder(async (dir) => {
    const { cdp, session, tell } = await withPage(dir);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await cdp.send('Page.reload', {}, session);
    const answer = cdp.send('DOM.getDocument', {}, session);
    await settle();
    assert.ok(!commands(cdp).includes('DOM.getDocument'));
    tell('Page.frameNavigated', {});
    await answer;
    assert.ok(commands(cdp).includes('DOM.getDocument'));
  }),
);

test('an address changed within the document ends the wait for one', { timeout: 5000 }, (t) =>
  inFolder(async (dir) => {
    const { cdp, session, tell } = await withPage(dir);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    tell('Debugger.paused', {});
    const answer = cdp.send('DOM.getDocument', {}, session);
    await settle();
    assert.ok(!commands(cdp).includes('DOM.getDocument'));
    tell('Page.navigatedWithinDocument', {});
    await settle();
    assert.ok(commands(cdp).includes('DOM.getDocument'));
    await answer;
  }),
);

test('a request the check holds is answered while its page is leaving', { timeout: 5000 }, (t) =>
  inFolder(async (dir) => {
    const { cdp, session, tell } = await withPage(dir);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    tell('Debugger.paused', {});
    // The new document may be the very request this lets through.
    const answer = cdp.send('Fetch.continueRequest', { requestId: '1' }, session);
    await settle();
    assert.ok(commands(cdp).includes('Fetch.continueRequest'));
    await answer;
    tell('Page.frameNavigated', {});
  }),
);

/** A collected page with a tab open; tell() is a message of its own session.
 *  @param {string} dir
 *  @param {Record<string, (params?: any) => any>} [how] */
async function withPage(dir, how = {}) {
  const cdp = fakeCDP(how);
  const takeAll = /** @type {() => Promise<unknown>} */ (collectCoverage(cdp, dir, 'check'));
  const { sessionId: session } = await cdp.send('Target.attachToTarget', { targetId: 't1' });
  const own = cdp.sent.find(([m]) => m === 'Profiler.enable')?.[1];
  const tell = (method, params, sessionId = own) => {
    for (const listen of cdp.listeners) listen({ sessionId, method, params });
  };
  const attach = (type, sessionId = 'frame') => tell('Target.attachedToTarget', { sessionId, targetInfo: { type } });
  const of = (sessionId) => cdp.sent.filter(([, s]) => s === sessionId).map(([m]) => m);
  const taken = () =>
    readdirSync(dir)
      .flatMap((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')).result.map((s) => s.url))
      .sort();
  return { cdp, takeAll, own, session, tell, attach, of, taken };
}

test('a frame held for the collector is counted, let go and taken with its page', () =>
  inFolder(async (dir) => {
    const { cdp, attach, of, taken, tell } = await withPage(dir);
    attach('iframe');
    assert.deepEqual(of('frame'), [
      'Profiler.enable',
      'Profiler.startPreciseCoverage',
      'Debugger.enable',
      'Runtime.runIfWaitingForDebugger',
    ]);
    tell('Debugger.scriptParsed', { scriptId: '7', hash: 'in-frame' }, 'frame');
    await cdp.send('Target.closeTarget', { targetId: 't1' });
    assert.deepEqual(taken(), [URL_A, URL_FRAME]);
    const file = readdirSync(dir)
      .map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')).result[0])
      .find((s) => s.url === URL_FRAME);
    assert.equal(file.hash, 'in-frame');
  }));

test('a held target that is no frame is let go and not counted', () =>
  inFolder(async (dir) => {
    const { takeAll, attach, of, taken } = await withPage(dir);
    attach('worker', 'w');
    assert.deepEqual(of('w'), ['Runtime.runIfWaitingForDebugger']);
    await takeAll();
    assert.deepEqual(of('w'), ['Runtime.runIfWaitingForDebugger']);
    assert.deepEqual(taken(), [URL_A]);
  }));

test('a frame that left its page is taken no more', () =>
  inFolder(async (dir) => {
    const { takeAll, tell, attach, of, taken } = await withPage(dir);
    attach('iframe');
    tell('Target.detachedFromTarget', { sessionId: 'frame' });
    await takeAll();
    assert.ok(!of('frame').includes('Profiler.takePreciseCoverage'));
    assert.deepEqual(taken(), [URL_A]);
  }));

test('the frames of a closed tab are forgotten', () =>
  inFolder(async (dir) => {
    const { cdp, takeAll, tell, attach, of } = await withPage(dir);
    attach('iframe');
    await cdp.send('Target.closeTarget', { targetId: 't1' });
    const before = of('frame').length;
    await takeAll();
    assert.equal(of('frame').length, before);
    // Nor is what its session still says acted on.
    tell('Target.attachedToTarget', { sessionId: 'later', targetInfo: { type: 'iframe' } }, 'frame');
    assert.deepEqual(of('later'), []);
  }));
