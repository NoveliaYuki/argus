// What the perf-*.txt scenarios and map-theme.txt work the page with, as
// window.__m. Each gesture is recorded: a reading arms itself, has the drive
// send one gesture, and notes every animation frame, for the time from the event
// to the first frame in which the page differs, the longest gap between frames
// and the frames a second. The same frames are then read with the page's body
// taken away (an empty page), to tell the machine from the app.
/** A number of milliseconds or frames without its fraction. */
const round = (n) => (n == null ? null : Math.round(n));

/** What the noted frames say of the event at t0; `first` and `last` are the frames that changed. */
const reading = (times, t0, first, last) => {
  // The frame that holds the change is on screen by the next one.
  const shown = (i) => (i == null ? null : (times[i + 1] ?? performance.now()) - t0);
  const gaps = [];
  for (let i = 1; i < times.length; i++) if (times[i] > t0) gaps.push(times[i] - times[i - 1]);
  const after = times.filter((t) => t > t0);
  return {
    event: true,
    first: round(shown(first)),
    settled: round(shown(last)),
    gap: round(Math.max(0, ...gaps)),
    fps: after.length > 1 ? round(((after.length - 1) * 1000) / (after[after.length - 1] - after[0])) : 0,
  };
};
/** Lets the page go on for that long. */
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Resolves at the next frame the page draws, with its time. */
const frame = () => new Promise((done) => requestAnimationFrame(done));
/** Frames for a while, with nothing asked of the page. */
async function still(ms) {
  const times = [];
  const end = performance.now() + ms;
  while (performance.now() < end) times.push(await frame());
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  return { gap: round(Math.max(0, ...gaps)), fps: round((gaps.length * 1000) / (times[times.length - 1] - times[0])) };
}
/** The same frames with the page taken away. */
async function empty() {
  document.body.style.display = 'none';
  await sleep(100);
  const got = await still(500);
  document.body.style.display = '';
  await sleep(350);
  return got;
}

/** One reading: name, the gesture (a step of play), what shows the answer (sig),
 * for how long, and the element the event must land on. */
async function* act(name, step, sig, ms = 700, on = null) {
  const recorded = record(sig, ms, on);
  await frame();
  await frame();
  yield step;
  const got = await recorded;
  yield { row: JSON.stringify({ name, ...got, empty: await empty() }) };
}

/** @type {{ t0: number | null, on?: Element | null } | null} */
let armed = null;
for (const type of [
  'pointerdown',
  'pointermove',
  'mouseover',
  'wheel',
  'gesturestart',
  'argus:preferences',
  'argus:refresh',
  'argus:back',
]) {
  window.addEventListener(
    type,
    (e) => {
      const r = armed;
      if (!r || r.t0 != null || (!e.isTrusted && !type.startsWith('argus'))) return;
      if (r.on && !(e.target instanceof Node && r.on.contains(e.target))) return;
      r.t0 = e.timeStamp;
    },
    { capture: true, passive: true },
  );
}
/** Records one gesture: armed now, it ends `ms` after the event; `on` is where the event must land. */
function record(sig, ms, on) {
  const r = (armed = { t0: /** @type {number | null} */ (null), on });
  const times = [];
  let before = sig(),
    first = /** @type {number | null} */ (null),
    last = /** @type {number | null} */ (null);
  return new Promise((done) => {
    const began = performance.now();
    const tick = (t) => {
      times.push(t);
      const now = sig();
      if (r.t0 == null)
        before = now; // what moves by itself before the event is not an answer
      else if (now !== before) {
        if (first == null) first = times.length - 1;
        last = times.length - 1;
        before = now;
      }
      const at = performance.now();
      if ((r.t0 != null && at - r.t0 >= ms) || at - began > ms + 2500) return finish();
      requestAnimationFrame(tick);
    };
    const finish = () => {
      armed = null;
      if (r.t0 == null) return done({ event: false });
      done(reading(times, /** @type {number} */ (r.t0), first, last));
    };
    requestAnimationFrame(tick);
  });
}

/** Whether the element is there and takes room. */
const seen = (e) => !!e && !e.hidden && e.getClientRects().length > 0;
/** Every element of the selector that is seen. */
const all = (s) => [...document.querySelectorAll(s)].filter(seen);
/** The first element that is in the window and on top at its own middle. */
const reachable = (s) =>
  all(s).find((e) => {
    const b = e.getBoundingClientRect();
    const x = b.x + b.width / 2,
      y = b.y + b.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
    const top = document.elementFromPoint(x, y);
    return !!top && (e.contains(top) || top.contains(e));
  });
/** The middle of an element. */
const mid = (e) => {
  const b = e.getBoundingClientRect();
  return [b.x + b.width / 2, b.y + b.height / 2];
};
/** A click of the drive on an element, as a step of play. */
const press = (e) => ({ press: mid(e) });
/** The pointer goes from a spot beside the element onto it. */
const hoverStep = (e, from) => ({ move: [...from, ...mid(e), 1] });
/** Waits until test() holds, at most `ms`, and says whether it did. */
const until = async (test, ms = 5000) => {
  const end = performance.now() + ms;
  while (!test()) {
    if (performance.now() > end) return false;
    await sleep(50);
  }
  return true;
};
/** Goes to the page of that address and lets it settle. */
const go = async (hash, test, ms) => {
  location.hash = hash;
  await until(test || (() => true), ms);
  await sleep(500);
};
/** The heading of the page. */
const title = () => (all('.section-title')[0] || {}).textContent;
/** What a page shows: its address, its heading and how many elements it holds. */
const pageSig = () => location.hash + title() + document.querySelector('main').getElementsByTagName('*').length;
/** The link of the rail to that page. */
const rail = (p) => document.querySelector('a.rail-link[href="#/' + p + '"]');
/** The largest thing on the page that scrolls. */
const scroller = () => {
  const found = [...document.querySelectorAll('html, main, main *')].filter(
    (e) =>
      e.clientHeight > 300 &&
      e.scrollHeight > e.clientHeight + 100 &&
      (e === document.documentElement || /auto|scroll/.test(getComputedStyle(e).overflowY)) &&
      e.getClientRects().length,
  );
  return found.sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0];
};

/** The view of the diagram. */
const canvas = () => document.querySelector('.ag-cv');
/** Where that view lies in the window. */
const view = () => canvas().getBoundingClientRect();
/** How the diagram is panned and zoomed. */
const world = () => document.querySelector('.ag-world').style.transform;
/** A spot of the view's lower left corner, with no card under it. */
const corner = () => [view().left + 6, view().bottom - 40];
/** Presses the diagram's Fit and waits `ms`. */
const fit = async (ms) => {
  const b = all('.ag-controls button').find((e) => /^Fit/.test(e.getAttribute('aria-label') || e.title));
  if (b) b.click();
  await sleep(ms);
};

/**
 * 200 worker cards: the answer for the diagram gets copies of its running jobs,
 * and Refresh draws them. Call it once a page; scale.js must not have run.
 */
function many() {
  /** How many worker cards the diagram holds. */
  const workers = () => document.querySelectorAll('.ag-box[data-type="worker"]').length;
  /** A line with what the diagram holds and how it is zoomed. */
  const count = () => ({
    say:
      workers() +
      ' worker cards, ' +
      document.querySelectorAll('.mascot').length +
      ' slimes, ' +
      document.querySelectorAll('.sl-off').length +
      ' out of view, zoom ' +
      document.querySelector('.ag-zoomword').textContent,
  });
  const copies = 200 - workers();
  const real = window.fetch;
  /** The page's fetch, with running jobs copied into the diagram's answer. */
  window.fetch = async (url, options) => {
    const answer = await real(url, options);
    if (!String(url).includes('/api/v3/pipeline')) return answer;
    const body = await answer.json();
    const tasks = body.lanes.filter((l) => l.kind !== 'orchestrator').flatMap((l) => l.tasks || []);
    const busy = tasks.filter((t) => (t.steps || []).some((s) => s.job && s.started && !s.ended));
    for (let i = 0; i < copies; i++) {
      const task = busy[i % busy.length];
      const step = task.steps.find((s) => s.job && s.started && !s.ended);
      task.steps.push({ ...step, job: 'J-' + (9000 + i) });
    }
    return new Response(JSON.stringify(body), { status: answer.status, headers: { 'content-type': 'application/json' } });
  };

  return { workers, count };
}

window.__m = {
  ...{ round, reading, sleep, frame, act, still, record },
  ...{ seen, all, reachable, mid, press, hoverStep, until, go, title, pageSig, rail, scroller },
  board: { canvas, view, world, empty: corner, fit },
  many,
};
return 'readings ready';
