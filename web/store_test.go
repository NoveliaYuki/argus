package web

import (
	"os"
	"os/exec"
	"strings"
	"testing"
)

// The page's store is run in Node with a stand-in browser: a window that only
// lost the focus keeps reading at its own rate, a hidden one does not read.
const storeScript = `
const listeners = {}, timers = [];
const on = (n, f) => (listeners[n] ||= []).push(f);
globalThis.window = { addEventListener: on };
globalThis.document = { hidden: false, addEventListener: on };
Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
globalThis.EventSource = class { addEventListener() {} close() {} };
globalThis.setTimeout = (fn, ms) => timers.push({ fn, ms });
globalThis.clearTimeout = (id) => { if (timers[id - 1]) timers[id - 1].fn = null; };
const store = await import('./app/store.js');
store.start();
for (const f of listeners.blur || []) f();
let reads = 0;
const loop = store.follow('other', () => { reads++; }, 5000);
await loop.start();
const fire = async () => {
  const t = timers.filter((x) => x.fn).pop();
  const fn = t.fn; t.fn = null; fn();
  await new Promise((r) => setImmediate(r));
  return t.ms;
};
let ms = await fire();
if (ms !== 5000 || reads !== 2) throw new Error('blurred: waited ' + ms + ' ms, ' + reads + ' reads');
document.hidden = true;
await fire();
if (reads !== 2) throw new Error('a hidden page read');
`

func TestAWindowWithoutFocusKeepsReading(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("no node")
	}
	out, err := exec.Command(node, "--input-type=module", "-e", storeScript).CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}

// A refused stream (the server is away behind the app, which answers 502) is
// tried again soon and then more slowly, at least every 5 seconds while the page
// is shown and seldom when hidden; after an answer it starts over.
const refusedScript = `
const timers = [];
const heard = {};
let source;
globalThis.window = { addEventListener() {} };
globalThis.document = { hidden: false, addEventListener() {} };
Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
globalThis.EventSource = class {
  static CLOSED = 2;
  constructor() { source = this; this.readyState = 0; }
  addEventListener(name, fn) { heard[name] = fn; }
  close() {}
};
globalThis.setTimeout = (fn, ms) => timers.push({ fn, ms });
globalThis.clearTimeout = () => {};
const store = await import('./app/store.js');
store.start();
const refused = () => {
  source.readyState = 2;
  source.onerror();
  const t = timers.at(-1);
  t.fn();
  return t.ms;
};
const expect = (what, got, want) => {
  if (String(got) !== String(want)) throw new Error(what + ': ' + got + ', want ' + want);
};
const times = (n) => Array.from({ length: n }, refused);
expect('shown', times(6), [1000, 2000, 4000, 5000, 5000, 5000]);
document.hidden = true;
expect('hidden', times(2), [30000, 30000]);
document.hidden = false;
expect('shown again', times(1), [5000]);
heard.heartbeat({ data: '{}' });
expect('after an answer', times(4), [1000, 2000, 4000, 5000]);
`

func TestARefusedStreamIsTriedAgainSoon(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("no node")
	}
	out, err := exec.Command(node, "--input-type=module", "-e", refusedScript).CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}

const retryScript = `
const { twice } = await import('./v3/memory/retry.js');
let n = 0;
const fails = (times) => async () => { if (++n <= times) throw new Error('no'); return 'note'; };
if (await twice(fails(1), 1) !== 'note' || n !== 2) throw new Error('not tried again');
n = 0;
let said = false;
await twice(fails(2), 1).catch(() => { said = true; });
if (!said || n !== 2) throw new Error('a second failure is not told');
`

func TestAFailedRereadIsTriedAgain(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("no node")
	}
	out, err := exec.Command(node, "--input-type=module", "-e", retryScript).CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}

// The lessons of an open coordinator are read again when the memory changes,
// and no longer once they are closed. The code is run in Node with a stand-in
// page, stream and server.
const lessonsScript = `
const listeners = {};
let stream = null;
globalThis.window = { addEventListener() {} };
globalThis.Node = class {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.childNodes = []; this.className = ''; this.own = ''; }
  setAttribute(k, v) { this.attrs[k] = v; }
  append(...kids) { this.childNodes.push(...kids); }
  replaceChildren(...kids) { this.childNodes = [...kids]; }
  set textContent(v) { this.own = v; this.childNodes = []; }
  get textContent() { return this.own + this.childNodes.map((c) => c.textContent).join(' '); }
  isEqualNode(o) { return this.textContent === o.textContent; }
};
globalThis.document = { hidden: false, addEventListener() {}, createElement: (t) => new Node(t) };
Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
globalThis.EventSource = class {
  constructor() { stream = this; }
  addEventListener(name, fn) { listeners[name] = fn; }
  close() {}
};
globalThis.setTimeout = () => 0;
globalThis.clearTimeout = () => {};
let title = 'Trim the wick';
let gets = 0;
let hold = null; // while set, the next answer waits for it
globalThis.fetch = async () => {
  gets++;
  const said = title, wait = hold;
  hold = null;
  if (wait) await wait;
  return { ok: true, status: 200, headers: { get: () => 'application/json' },
    json: async () => ({ nodes: [{ id: 'm1', kind: 'lesson', owner: 'North', title: said }] }) };
};
const store = await import('./app/store.js');
store.start();
const { createLessons } = await import('./v3/data.js');
const box = new Node('div');
const lessons = createLessons({ box: () => box, none: (t) => new Node(t), every: 5000 });
const changed = async (next) => {
  title = next;
  listeners.memory({ data: '{}' });
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};
lessons.watch();
await lessons.show('North', new Set());
if (!box.textContent.includes('Trim the wick')) throw new Error('not read: ' + box.textContent);
await changed('Oil the hinge');
if (!box.textContent.includes('Oil the hinge')) throw new Error('not read again: ' + box.textContent);
lessons.stop();
await changed('Polish the lens');
if (box.textContent.includes('Polish the lens')) throw new Error('read while closed');
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const wrong = [];
// Drawn again, as at every reading of the pipeline: nothing is read.
lessons.watch();
await lessons.show('North', new Set());
const before = gets;
for (let i = 0; i < 3; i++) await lessons.show('North', new Set(['T-' + i]));
if (gets !== before) wrong.push('read again for the same coordinator: ' + (gets - before) + ' times');
// An answer of an earlier opening that lands last is dropped.
lessons.stop();
lessons.watch();
let release;
hold = new Promise((r) => { release = r; });
title = 'Old words';
const old = lessons.show('North', new Set());
lessons.stop();
lessons.watch();
title = 'New words';
await lessons.show('North', new Set());
release();
await old;
await settle();
if (!box.textContent.includes('New words')) wrong.push('an older answer replaced a newer one: ' + box.textContent);
if (wrong.length) throw new Error(wrong.join('; '));
`

func TestTheLessonsFollowMemory(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("no node")
	}
	out, err := exec.Command(node, "--input-type=module", "-e", lessonsScript).CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}

// Every row of the stream's events stays inside one table.
func TestTheEventsTableHasNoGap(t *testing.T) {
	doc, err := os.ReadFile("../docs/ARCHITECTURE.md")
	if err != nil {
		t.Fatal(err)
	}
	s := string(doc)
	from, to := strings.Index(s, "| `heartbeat`"), strings.Index(s, "| `pushes`")
	if from < 0 || to < from || strings.Contains(s[from:to], "\n\n") {
		t.Error("the pushes row is outside the events table")
	}
}
