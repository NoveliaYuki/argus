// What takes the time in the readings above a limit, for perf-causes.txt: the
// map's drag, a long document, and the page switch with 200 cards.
const { sleep, act, all, mid, press, go, rail, board, many } = window.__m;
/** One drag of the map, with a line of what was handled and drawn when. */
async function* mapDrag() {
  await go('#/memory', () => !!document.querySelector('.mem-c3-canvas'));
  await sleep(2000);
  const map = document.querySelector('.mem-c3-canvas');
  const clear = CanvasRenderingContext2D.prototype.clearRect;
  let log = [],
    t0 = /** @type {number | null} */ (null);
  const note = (what) => {
    if (t0 != null) log.push(what + Math.round(performance.now() - t0));
  };
  CanvasRenderingContext2D.prototype.clearRect = function (...a) {
    if (this.canvas === map) note('draw@');
    return clear.apply(this, a);
  };
  map.addEventListener(
    'pointerdown',
    (e) => {
      t0 = e.timeStamp;
      note('down-handled@');
    },
    { once: true },
  );
  map.addEventListener('pointermove', (e) => {
    if (log.filter((l) => l.startsWith('move')).length < 14)
      note('move(made@' + Math.round(e.timeStamp - /** @type {number} */ (t0)) + ',x' + Math.round(e.clientX) + ')@');
  });
  const [x, y] = mid(map);
  yield { drag: [x - 120, y, x + 120, y + 60, 40] };
  await sleep(1200);
  yield { say: 'map drag: ' + log.slice(0, 30).join(' ') };
  CanvasRenderingContext2D.prototype.clearRect = clear;
}

const { canvas, view } = board;
const { workers } = many();

/** Draws the 200 cards, then times the switch to the diagram in the three states. */
async function* switches() {
  window.dispatchEvent(new CustomEvent('argus:refresh'));
  await sleep(6000);
  await board.fit(1500);
  const style = document.head.appendChild(document.createElement('style'));
  const out = () => {
    const v = view();
    let n = 0;
    for (const b of document.querySelectorAll('.ag-box')) {
      const r = b.getBoundingClientRect();
      const off = r.right < v.left || r.left > v.right || r.bottom < v.top || r.top > v.bottom;
      if (off) {
        b.style.display = 'none';
        n++;
      }
    }
    return n;
  };
  for (const [what, set] of /** @type {[string, () => string][]} */ ([
    ['as it is', () => ''],
    [
      'without slimes',
      () => {
        style.textContent = '.ag-box .mascot { display: none !important; }';
        return '';
      },
    ],
    [
      'without cards out of view',
      () => {
        style.textContent = '';
        return ' (' + out() + ' of ' + document.querySelectorAll('.ag-box').length + ' cards taken out)';
      },
    ],
  ])) {
    const extra = set();
    yield { say: what + extra + ', ' + workers() + ' worker cards' };
    for (let n = 0; n < 3; n++) {
      await go('#/memory');
      yield* act(
        '200 cards switch, ' + what,
        press(rail('agents')),
        () => location.hash + String(!!canvas() && canvas().getClientRects().length),
        1200,
      );
      await sleep(800);
    }
  }
}

/** A long document: the first one with something to scroll. */
async function* longDocument() {
  await go('#/agents', () => all('.ag-box').length > 0);
  const hrefs = [...new Set(all('.ag-box a[href^="#/agents/"]').map((a) => a.getAttribute('href')))];
  for (const href of hrefs.slice(0, 12)) {
    await go(href);
    const s = [...document.querySelectorAll('.ag-doc, .ag-doc *')].find(
      (e) => e.clientHeight > 250 && e.scrollHeight > e.clientHeight + 200 && /auto|scroll/.test(getComputedStyle(e).overflowY),
    );
    if (!s) continue;
    const r = s.getBoundingClientRect();
    yield { say: 'long document ' + href + ': ' + (s.scrollHeight - s.clientHeight) + ' px to scroll' };
    for (let n = 0; n < 3; n++) {
      s.scrollTop = 0;
      await sleep(500);
      yield* act('scroll a long document', { wheel: [r.x + r.width / 2, r.y + r.height / 2, 0, -16, 40] }, () => String(s.scrollTop), 750);
    }
    break;
  }
}
async function* steps() {
  yield* mapDrag();
  yield* longDocument();
  await go('#/agents', () => all('.ag-box').length > 0);
  await sleep(500);
  yield* switches();
}
window.__play = steps();
return 'ready';
