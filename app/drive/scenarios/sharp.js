// Every way to zoom the Agents diagram, in the looks named by window.__only and
// at 2 and 1 pixels a point: everything in it holds the pixels it covers on the
// screen, no fewer and no more, once it rests and while it comes to rest. After
// sharp-lib.js and diagram-input.js.
const { sleep, drawn, unsharp, between } = window.__sharp;
const { mid, wheel } = window.__cv;
const cv = document.querySelector('.ag-cv');
/** The zoom the diagram stands at. */
const zoom = () => new DOMMatrix(document.querySelector('.ag-world').style.transform).a;

/** After a moment's rest every layer of the diagram is sharp; `change.from` is a zoom it must have left. */
async function* rests(what, change) {
  await sleep(600);
  yield { layers: true };
  const all = drawn('ag-world'),
    bad = unsharp(),
    off = between('ag-world');
  const words = `${what}, ${Math.round(zoom() * 100)} %`;
  if (change && zoom() === change.from) yield { fail: words + ': the zoom did not change' };
  else if (!all.length) yield { fail: words + ': no layer of the diagram was seen' };
  else if (bad.length) yield { fail: words + ': not drawn at this zoom (holds, needs): ' + JSON.stringify(bad.slice(0, 6)) };
  else if (off.length) yield { fail: words + ': between two pixels: ' + JSON.stringify(off.slice(0, 6)) };
  else yield { ok: words + ': sharp, ' + all.length + ' layers' };
}
/** While it comes to rest and is drawn anew the diagram never leaves the screen:
 * at each look its layers cover what they covered, and it stays where it is. */
async function* stays(what) {
  let least = Infinity,
    looks = 0,
    drawnAnew = 0,
    by = 0;
  const card = document.querySelector('.ag-box'),
    at = card.getBoundingClientRect(),
    painted = () => document.querySelector('.ag-drawing')?.style.transform,
    was = painted();
  for (const end = performance.now() + 450; performance.now() < end; looks++) {
    yield { layers: true };
    const r = cv.getBoundingClientRect(),
      all = drawn('ag-sheet').filter((l) => !l.what.startsWith('pr-turn'));
    // of a grid of points of the diagram's middle, the part that lies on one of its layers
    let on = 0;
    for (let i = 1; i < 10; i++)
      for (let j = 1; j < 10; j++) {
        const x = r.x + (r.width * i) / 10,
          y = r.y + (r.height * j) / 10;
        if (all.some((l) => x >= l.at[0] && y >= l.at[1] && x <= l.at[0] + l.at[2] && y <= l.at[1] + l.at[3])) on++;
      }
    least = Math.min(least, on);
    if (painted() !== was) drawnAnew++;
    const now = card.getBoundingClientRect();
    by = Math.max(by, Math.abs(now.x - at.x), Math.abs(now.y - at.y), Math.abs(now.width - at.width));
  }
  const words = `${what}: ${looks} looks, ${drawnAnew} after it was drawn anew, at least ${least} of 81 points on it, moved by ${by.toFixed(2)} px`;
  yield least >= 81 && drawnAnew && by <= 0.51 ? { ok: words } : { fail: words };
}

/** A click of the drive on the diagram's control of that name. */
const button = (label) => {
  const r = document.querySelector('.ag-controls [aria-label="' + label + '"]').getBoundingClientRect();
  return { press: [r.x + r.width / 2, r.y + r.height / 2] };
};
const key = (k) => cv.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
// As a trackpad's pinch reaches the page: wheel events with Control, one a frame.
const pinch = async (each, n) => {
  const at = mid();
  for (let i = 0; i < n; i++) {
    wheel({ ctrlKey: true, deltaY: each }, at);
    await new Promise(requestAnimationFrame);
  }
};

/** The diagram zoomed in and out by every means, with what it must be after each. */
async function* zooms() {
  let from = zoom();
  const did = () => {
    const c = { from };
    from = zoom();
    return c;
  };
  yield* rests('as it opens');
  yield { wheel: [...mid(), 6, 4, 30] };
  await sleep(700);
  yield* rests('two fingers moving');
  for (let i = 0; i < 30; i++) {
    wheel({ metaKey: true, deltaY: -12 }, mid());
    await new Promise(requestAnimationFrame);
  }
  await sleep(700);
  yield* rests('the wheel with Command', did());
  // The wheel can end at the largest zoom, where a pinch in changes nothing and
  // nothing is drawn anew (the Professional fit is large already): from 100 %.
  key('0');
  await sleep(700);
  did();
  await pinch(-6, 40);
  yield* stays('coming to rest');
  yield* rests('a trackpad pinch in', did());
  yield button('Fit all agents');
  await sleep(400);
  yield* rests('fit', did());
  for (let i = 0; i < 4; i++) {
    yield button('Zoom in');
    await sleep(380);
  }
  yield* rests('the + button', did());
  yield button('Zoom level');
  yield* rests('the percent button', did());
  for (let i = 0; i < 3; i++) {
    yield button('Zoom out');
    await sleep(380);
  }
  yield* rests('the - button', did());
  key('+');
  await sleep(400);
  yield* rests('the + key', did());
  await pinch(20, 40);
  yield* rests('a pinch all the way out', did());
  key('0');
  yield* rests('the 0 key', did());
}

const { setLook } = await import('/app/look.js');

async function* steps() {
  for (const look of window.__only) {
    await setLook(look);
    for (const density of [2, 1]) {
      yield { density };
      await sleep(500);
      yield { say: `${look}, ${devicePixelRatio} pixels a point` };
      yield button('Fit all agents');
      await sleep(700);
      yield* zooms();
      if (density === 1) continue;
      // Half a point is a whole pixel here and none on the next screen.
      cv.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          altKey: true,
          deltaY: new DOMMatrix(document.querySelector('.ag-world').style.transform).f % 1 ? 1 : 0.5,
        }),
      );
      await sleep(400);
      yield { density: 1 };
      await sleep(1000); // it is seen with the clocks of the cards
      yield* rests('moved to a screen of 1 pixel a point');
    }
  }
  yield { density: 0 };
}
window.__play = steps();
return 'ready';
