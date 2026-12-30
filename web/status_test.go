package web

import (
	"os"
	"os/exec"
	"testing"
)

// The one status of what could not be read, run in Node.
const statusScript = `
const s = await import('./app/status.js');
const said = (section) => s.readFailures(section).join('; ');
const want = (got, exp, what) => { if (got !== exp) throw new Error(what + ': ' + JSON.stringify(got) + ', want ' + JSON.stringify(exp)); };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const later = () => { let done, fail; const p = new Promise((a, b) => { done = a; fail = b; }); return { p, done, fail }; };
const round = (ask, sources, limit) => new Promise((end) => s.refreshRound({ ask, sources, end, limit }));

// A reading of what is open counts only while it is open.
s.openThing('page/draft', 'a');
s.readResult('page/draft', 'no', 'a');
want(said('page'), 'no', 'the open draft');
want(said('other'), '', 'another section');
s.openThing('page/draft', 'b');
want(said('page'), '', 'after leaving the draft');
s.readResult('page/draft', 'late', 'a');
want(said('page'), '', 'a late answer of a left draft');

// What the server says it could not read goes with the next good reading.
await round(async () => [{ key: 'u/data', reason: 'usage: broken' }], [['u/data', async () => s.readResult('u/data', '')]]);
want(said('u'), 'usage: broken', 'ok:false');
s.readResult('u/data', '');
want(said('u'), '', 'recovered without another press');

// A source without readings of its own: its next round or push clears it.
await round(async () => [], [['c/list', async () => { throw new Error('503'); }]]);
want(said('c'), '503', 'a refused read');
await round(async () => [], [['c/list', async () => {}]]);
want(said('c'), '', 'read by the next round');

// The page's own failed read is not taken back by the server's "ok": in the
// same round, or in a later one. Its own next good read clears it.
const ok = async () => [{ key: 'd/list', reason: '' }];
await round(ok, [['d/list', async () => { throw new Error('own 503'); }]]);
want(said('d'), 'own 503', 'the server ok in the same round');
await round(ok, []);
want(said('d'), 'own 503', 'the server ok in a later round');
await round(ok, [['d/list', async () => {}]]);
want(said('d'), '', 'its own good read');

// The same when the page wrote the failure itself and the server then fails too.
s.readResult('e/data', 'own broken');
await round(async () => [{ key: 'e/data', reason: 'server broken' }], []);
await round(async () => [{ key: 'e/data', reason: '' }], []);
want(said('e'), 'server broken', 'the server ok after the page failed');
s.readResult('e/data', '');
want(said('e'), '', 'the page read it');

// A server that does not answer at all.
await round(async () => { throw new Error('down'); }, []);
want(said('x'), 'Refresh: down', 'no server');
await round(async () => [], []);
want(said('x'), '', 'the server answers again');

// A round that takes too long ends; its late answer is a reading.
const slow = later();
let ends = 0;
s.refreshRound({ ask: async () => [{ key: 't/a', reason: '' }], sources: [['t/a', () => slow.p]], end: () => ends++, limit: 20 });
want(s.refreshRound({ ask: async () => [], sources: [], end() {} }), false, 'one round at a time');
await tick(50);
want(ends, 1, 'ended at the limit');
want(said('t'), 't a not read after 0.02 s', 'unread, though the server read it');
slow.done();
await tick();
want(said('t'), '', 'the late answer');
want(ends, 1, 'ended once');

// A late answer of an old round does not touch the next one.
const old = later(), next = later();
await round(async () => [], [['t/a', () => old.p]], 10);
const second = round(async () => [], [['t/a', () => next.p]], 1000);
await tick();
old.fail(new Error('old'));
await tick();
want(said('t'), 't a not read after 0.01 s', 'the old failure is not written');
next.done();
await second;
want(said('t'), '', 'the next round read it');

// While a stream brings a list, a Refresh that fails does not date what is
// shown: it is current, however long ago the last change came.
const clock = Date.now;
let ahead = 0;
Date.now = () => clock() + ahead;
for (const key of ['v/list', 'w/list']) s.streamed(key, true);
s.readResult('k/data', '');
ahead = 3600000;
const refused = async () => { throw new Error('503'); };
await round(async () => [], [['v/list', refused], ['w/list', refused], ['k/data', refused]]);
ahead = 7200000;
want(said('v'), '503', 'the failure is still told');
want(s.unreadSince('v'), 0, 'an hour after, with the stream up and quiet: no age');
const age = (section) => Math.round((Date.now() - s.unreadSince(section)) / 3600000);
want(age('k'), 2, 'without a stream the age is that of the last good reading');
// The stream stops: what is kept was current until then.
s.streamed('w/list', false);
s.readResult('w/list', 'broken');
ahead = 10800000;
want(age('w'), 1, 'counted from the stop');
Date.now = clock;
s.readResult('v/list', '');
s.streamed('v/list', false);

// A server that answers after the limit.
const srv = later();
await round(() => srv.p, [], 10);
want(said('x'), 'Refresh not read after 0.01 s', 'no answer in time');
srv.done([{ key: 'm/graph', reason: 'memory: no' }]);
await tick();
want(said('x'), '', 'it answered');
want(said('m'), 'memory: no', 'and what it said counts');
`

func TestTheOneStatusOfWhatCouldNotBeRead(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		if os.Getenv("CI") != "" || os.Getenv("AGENT_MONITOR_NEED_NODE") != "" {
			t.Fatal("node is not installed: CI and make check run this test, so install Node")
		}
		t.Skip("no node")
	}
	out, err := exec.Command(node, "--input-type=module", "-e", statusScript).CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}
