// The first move, drag and pinch of the diagram, one gesture on a page loaded
// anew each time (perf-first.txt): right after the cards are whole, or after
// they have rested 10 s. window.__case says which and how many cards.
const { sleep, frame, record, all, mid, board, many } = window.__m;
const { canvas, view, world, empty } = board;
const LIMIT = 34; // ms: no frame of a first gesture may take longer
const { cards, gesture, rest } = window.__case;
const boxes = () => document.querySelectorAll('.ag-box[data-type="worker"]').length;

// Whole: every card has its picture, a still that is loaded or a slime the canvas
// shows, and nothing of that has changed for half a second.
function pictures() {
  const stills = /** @type {HTMLImageElement[]} */ ([...document.querySelectorAll('.ag-box img.sl-still')]);
  const state = window.MascotGL.state();
  const lacking = stills.filter((i) => !i.complete || !i.getAttribute('src')).length;
  const bare = [...document.querySelectorAll('.ag-box .sl-pic')].filter((p) => !p.firstElementChild).length;
  return { key: [boxes(), stills.length, state.slimes, state.painted].join(), lacking: lacking + bare };
}
async function whole() {
  const end = performance.now() + 30000;
  let last = '',
    since = performance.now();
  while (performance.now() < end) {
    const { key, lacking } = pictures();
    if (key !== last || lacking) since = performance.now();
    last = key;
    if (performance.now() - since > 500) return true;
    await frame();
  }
  return false;
}

const GESTURES = {
  'two fingers move': () => ({ wheel: [...mid(canvas()), 6, 4, 40] }),
  drag: () => ({ drag: [...empty(), view().left + 300, view().bottom - 180, 40] }),
  'pinch zoom': () => ({ pinch: [...mid(canvas()), 0.02, 40] }),
};

/** Draws 200 worker cards in place of the demo's own, and waits for them. */
async function* crowd() {
  many();
  yield { menu: 'Refresh' };
  const end = performance.now() + 8000;
  while (boxes() < 200 && performance.now() < end) await sleep(50);
}
const name = cards + ' cards, first ' + gesture + (rest ? ' after ' + rest / 1000 + ' s at rest' : ' as soon as whole');

/** What kept a gesture from passing: nothing, when it passed. */
function failures(got, ready, moved, there) {
  return [
    !ready && 'the cards did not become whole',
    !got.event && "the gesture's event did not arrive",
    got.event && got.gap > LIMIT && 'longest frame ' + got.gap + ' ms, limit ' + LIMIT,
    !moved && 'the view did not move',
    there < cards && there + (cards === 200 ? ' worker cards of ' : ' cards of ') + cards,
  ].filter(Boolean);
}

async function* steps() {
  if (cards === 200) yield* crowd();
  board.fit(0);
  const ready = await whole();
  if (rest) await sleep(rest);
  const before = world();
  // perf-lib.js listens since it was loaded: a wheel listener put on the window
  // now would have the whole page styled again, within the reading.
  // 1500 ms: 40 steps and the rest after them, when the view settles.
  const recorded = record(world, 1500, null);
  await frame();
  await frame();
  yield GESTURES[gesture]();
  const got = await recorded;
  const moved = world() !== before;
  // The crowd is 200 worker cards; the demo's own are counted whatever they are.
  const there = cards === 200 ? boxes() : all('.ag-box').length;
  yield { row: JSON.stringify({ name, ...got, whole: ready, moved, there }) };
  const failed = failures(got, ready, moved, there);
  yield failed.length ? { fail: name + ': ' + failed.join(', ') } : { ok: name + ': longest frame ' + got.gap + ' ms' };
}
window.__play = steps();
return 'ready';
