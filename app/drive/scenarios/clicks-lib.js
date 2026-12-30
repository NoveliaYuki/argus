// A slime and its clicks, for clicks.js, as window.__clicks. Where to click a
// drawing comes from its drawn shapes, never from the engine's own hit test.
// The page's repainting is held off the slimes under test, and each click says
// what must come of it: a trusted press, the slime's own click, its jump and
// hearts, and nothing opened. After play-lib.js.
const { sleep, frame, until } = window.__t;
/** Whether a shape of the slime m can be seen: nothing up to m hides or fades it. */
const shown = (n, stop) => {
  let o = 1;
  for (let x = n; x && x !== stop; x = x.parentElement) {
    const c = getComputedStyle(x);
    if (c.display === 'none' || c.visibility === 'hidden') return false;
    if (!x.classList.contains('mascot') && !x.matches('svg.m-svg')) o *= Number(c.opacity);
  }
  return o > 0.3;
};
/** What the slime m shows under root that a press can hit. */
const shapes = (root, m) =>
  [...root.querySelectorAll('path,circle,ellipse,rect,polygon,polyline,line,image,use')].filter(
    (n) => !n.closest('[data-hit="no"],defs,clipPath,mask,.m-hearts,.m-shadow') && shown(n, m),
  );
const inBox = (b, p) => p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
const has = (n, x, y) => {
  const t = n.getScreenCTM && n.getScreenCTM();
  if (!t || !(t.a * t.d - t.b * t.c)) return false;
  const p = new DOMPoint(x, y).matrixTransform(t.inverse());
  if (!(n instanceof SVGGeometryElement)) return inBox(n.getBBox(), p);
  const c = getComputedStyle(n);
  return (c.fill !== 'none' && n.isPointInFill(p)) || (c.stroke !== 'none' && n.isPointInStroke(p));
};
/** A point well inside one of the shapes, on top of everything if there is one. */
const pointIn = (list, prefer) => {
  const rs = list.map((n) => n.getBoundingClientRect()).filter((r) => r.width && r.height);
  if (!rs.length) return null;
  const x0 = Math.min(...rs.map((r) => r.left)),
    x1 = Math.max(...rs.map((r) => r.right)),
    y0 = Math.min(...rs.map((r) => r.top)),
    y1 = Math.max(...rs.map((r) => r.bottom));
  /** @type {{ x: number, y: number, score: number } | null} */
  let best = null;
  for (let i = 1; i < 16; i++)
    for (let j = 1; j < 16; j++) {
      const x = x0 + ((x1 - x0) * i) / 16,
        y = y0 + ((y1 - y0) * j) / 16;
      if (!list.some((n) => has(n, x, y))) continue;
      const top = document.elementFromPoint(x, y);
      const deep = [
        [-3, 0],
        [3, 0],
        [0, -3],
        [0, 3],
      ].filter(([a, b]) => list.some((n) => has(n, x + a, y + b))).length;
      const score = (top && prefer(top) ? 1000 : 0) + deep * 100 - Math.hypot(i - 8, j - 8);
      if (!best || score > best.score) best = { x, y, score };
    }
  return best;
};

/** The lowest of the moons, as a point. */
const lowestMoon = (m) =>
  [...m.querySelectorAll('.m-odot')]
    .map((d) => {
      const r = d.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })
    .sort((a, b) => b.y - a.y)[0] || null;
/** The thin ring, as far from every moon as it gets. */
const onRing = (m) => {
  const n = m.querySelector('[data-item="moons"] ellipse[stroke-dasharray]');
  if (!n) return null;
  const t = n.getScreenCTM(),
    moons = [...m.querySelectorAll('.m-odot')].map((d) => d.getBoundingClientRect());
  /** @type {{ x: number, y: number, far: number } | null} */
  let best = null;
  for (let a = 0; a < 360; a += 4) {
    const p = new DOMPoint(
      n.cx.baseVal.value + n.rx.baseVal.value * Math.cos((a * Math.PI) / 180),
      n.cy.baseVal.value + n.ry.baseVal.value * Math.sin((a * Math.PI) / 180),
    ).matrixTransform(t);
    const far = Math.min(...moons.map((r) => Math.hypot(p.x - r.left - r.width / 2, p.y - r.top - r.height / 2)));
    if (!best || far > best.far) best = { x: p.x, y: p.y, far };
  }
  return best;
};
/** What can be clicked on the slime m: each name with a function that finds its point. */
const targets = (m) => {
  const svg = m.querySelector('svg');
  const jelly = svg.querySelector('.m-jelly > path');
  /** @type {[string, () => { x: number, y: number } | null][]} */
  const list = [['body', () => pointIn([jelly], (t) => !!t.closest('.m-jelly') && m.contains(t))]];
  const worn = [...svg.querySelectorAll('.m-item,.m-item-back,.m-ground,.m-ground-back,.m-float,.m-apart,.m-free')].filter(
    (g) => shapes(g, m).length,
  );
  // One thing worn for each item, the largest of its groups.
  const items = new Map();
  for (const g of worn) {
    const name = (g.closest('[data-item]') || g).getAttribute('data-item') || 'item';
    const r = g.getBoundingClientRect(),
      size = r.width * r.height;
    if (!items.has(name) || items.get(name)[1] < size) items.set(name, [g, size]);
  }
  for (const [name, [g]] of items) list.push(['worn ' + name, () => pointIn(shapes(g, m), (t) => g.contains(t))]);
  if (svg.querySelector('[data-item="moons"] ellipse[stroke-dasharray]')) list.push(['ring', () => onRing(m)]);
  if (svg.querySelector('.m-odot')) list.push(['moon', () => lowestMoon(m)]);
  return list;
};

const M = window.Mascots,
  keep = {
    /** The page's own setItem, for when the slimes under test are let go. */
    setItem: M.setItem,
    /** The page's own setMood, the same way. */
    setMood: M.setMood,
  };
const wear = window.MascotOutfits.wear;
// The page repaints its slimes and dresses the logo at any time: held off for
// those under test.
/** The page's setItem, but for the slimes under test. */
M.setItem = (/** @type {HTMLElement} */ el, /** @type {string} */ v) => {
  if (!el.dataset.probe) keep.setItem(el, v);
};
/** The page's setMood, but for the slimes under test. */
M.setMood = (/** @type {HTMLElement} */ el, /** @type {string} */ v) => {
  if (!el.dataset.probe) keep.setMood(el, v);
};
/** The page dresses nothing: the scripts dress the logo themselves. */
window.MascotOutfits.wear = () => null;
/** Whether the slime is painted by the canvas (gl), or how it is drawn instead. */
const stateOf = (m) => (window.MascotGL.of(m) || { state: 'none' }).state;
/** An empty spot of the diagram, where the pointer rests between clicks. */
const empty = () => {
  const r = document.querySelector('.ag-cv').getBoundingClientRect();
  for (let y = r.top + 8; y < r.bottom; y += 20)
    for (let x = r.left + 8; x < r.right; x += 20) {
      const t = document.elementFromPoint(x, y);
      if (t && t.closest('.ag-cv') && !t.closest('.ag-box, .ag-controls, .ag-llabel, .mascot')) return [x, y];
    }
  return [r.left + 2, r.top + 2];
};

/** The last mouse events the page was given, for the line of a failure. */
const trail = [];
for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'mouseup', 'click']) {
  window.addEventListener(
    type,
    (event) => {
      const e = /** @type {MouseEvent} */ (event),
        on = /** @type {Element} */ (e.target);
      trail.push(
        type +
          ' ' +
          Math.round(e.clientX) +
          ',' +
          Math.round(e.clientY) +
          ' buttons ' +
          e.buttons +
          ' on ' +
          (on.tagName || '') +
          '.' +
          ((on.getAttribute && on.getAttribute('class')) || ''),
      );
    },
    true,
  );
}

/**
 * Takes the pointer off what it last pressed. A window that is not key gets no
 * hover from a bare mouse move, so this is a press on the empty spot.
 * `late`: the page is told that a button is still down with the release, as when
 * the next press is made before a busy app has come to it.
 */
async function* rest(late) {
  yield { down: empty() };
  yield { up: empty(), held: !!late };
  await sleep(150);
}

/** Goes back to the diagram and waits until the slime shows there, then `settle` more. */
const back = async (m, settle) => {
  location.hash = '#/agents';
  await until(() => !document.querySelector('.ag-canvas').hidden && m.getBoundingClientRect().width > 0, 8000);
  await sleep(settle);
};

/** Notes what the next press does to the slime and its card, until stop(). */
const watch = (m) => {
  const seen = { trusted: /** @type {boolean | null} */ (null), state: /** @type {string | null} */ (null), took: false, reached: false };
  const box = m.closest('.ag-box');
  const down = (e) => {
    seen.trusted = e.isTrusted;
    seen.state = stateOf(m);
  };
  const took = () => {
    seen.took = true;
  };
  const reached = (e) => {
    seen.reached = !e.defaultPrevented;
  };
  document.addEventListener('mousedown', down, { capture: true, once: true });
  m.addEventListener('mascotclick', took, { once: true });
  if (box) box.addEventListener('click', reached, { once: true });
  const stop = () => {
    document.removeEventListener('mousedown', down, { capture: true });
    m.removeEventListener('mascotclick', took);
    if (box) box.removeEventListener('click', reached);
  };
  return { seen, stop };
};
/** Looks at up to 60 frames for the jump and the hearts. */
const answered = async (m) => {
  let moved = false,
    hearts = false;
  for (let i = 0; i < 60 && !(moved && hearts); i++) {
    await frame();
    const t = getComputedStyle(m.querySelector('.m-jump')).transform;
    if (t !== 'none' && t !== 'matrix(1, 0, 0, 1, 0, 0)') moved = true;
    if ([...m.querySelectorAll('.m-heart')].some((n) => Number(getComputedStyle(n).opacity) > 0.2)) hearts = true;
  }
  return { moved, hearts };
};

/** An element as its tag and classes, or nothing. */
const named = (n) => (n ? n.tagName + ' ' + (n.getAttribute('class') || '') : '');

/** Presses the spot and says what came of it on the slime. */
async function* clickSlime(
  m,
  what,
  at,
  /** @type {() => Iterable<unknown> | AsyncIterable<unknown>} */ press = () => [{ press: [at.x, at.y] }],
) {
  const { seen, stop } = watch(m);
  const hash = location.hash,
    was = stateOf(m),
    top = document.elementFromPoint(at.x, at.y);
  yield* press();
  const { moved, hearts } = await answered(m);
  stop();
  const drawing = getComputedStyle(m.querySelector('svg')).opacity === '1';
  const good = seen.trusted === true && seen.took && moved && hearts && drawing && !seen.reached && location.hash === hash;
  const line = what + ' at ' + Math.round(at.x) + ',' + Math.round(at.y) + ' (' + was + ')';
  if (good) yield { ok: line };
  else
    yield {
      fail:
        line +
        ' ' +
        JSON.stringify(
          Object.assign(seen, {
            moved,
            hearts,
            drawing,
            hash: location.hash,
            painted: m.classList.contains('m-gl'),
            onTop: named(top),
            trail: trail.slice(-8),
          }),
        ),
    };
}

window.__clicks = {
  keep,
  /** The page's own dressing of the logo, held off during the test. */
  wear,
  stateOf,
  trail,
  rest,
  back,
  clickSlime,
  targets,
  pointIn,
};
return 'clicks ready';
