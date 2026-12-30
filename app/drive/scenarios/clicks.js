// The steps of clicks.txt, as window.__play: each press goes out to the drive,
// which sends it to the web view as a mouse event. On one slime each thing of
// it that can be clicked and the card beside it, with something happening
// between press and release in clicks-amid.txt and clicks-theme.txt, then the
// logo: its body, the glass of its sunny outfit and the lamp of its night one.
const { sleep, frame, until } = window.__t;
const { keep, wear, stateOf, trail, rest, back, clickSlime, targets, pointIn } = window.__clicks;
const { wheel } = window.__cv;
/** The slime dressed anew is clicked at the thing of that name, once the canvas has it. */
async function* thing(m, what, name, dress, late) {
  yield* rest(late);
  dress();
  if (!(await until(() => stateOf(m) === 'gl', 8000))) {
    yield { fail: what + ': the canvas did not take the slime, ' + stateOf(m) + ' ' + m.className };
    return;
  }
  // Looked up again: dressing the slime draws it anew.
  const now = targets(m).find(([n]) => n === name.replace(/ again$/, ''));
  const at = now && now[1]();
  if (!at) {
    yield { fail: what + ': no point to click' };
    return;
  }
  yield* clickSlime(m, what, at);
}
/** Once the jump is over a press on the card's words opens it. */
async function* card(m, box, words) {
  await until(() => !m.classList.contains('m-joy'), 4000);
  const t = box.querySelector('.sl-text').getBoundingClientRect();
  yield { press: [t.left + t.width / 2, t.top + t.height / 2] };
  const opened = await until(
    () => location.hash.startsWith('#/agents/') && !!document.querySelector('.ag-doc') && !document.querySelector('.ag-doc').hidden,
    6000,
  );
  yield opened ? { ok: words + ' the card beside it opens' } : { fail: words + ' the card did not open: ' + location.hash };
  await back(m, 400);
}

/** All the clicks of one design; `first` is the design the presses with a change between are made on. */
async function* design(m, box, name, zoom, first) {
  const dress = () => {
    keep.setItem(m, name === 'plain' ? 'none' : 'plain');
    keep.setItem(m, name);
    keep.setMood(m, 'working');
    m.classList.remove('m-joy');
  };
  yield* rest();
  dress();
  await sleep(100);
  const list = window.__amid ? [] : targets(m);
  // The suspect of the report is tried at more moments.
  if (name === 'cloud+moons') list.push(...list.map(([n, at]) => /** @type {(typeof list)[number]} */ ([n + ' again', at])));
  for (const [part] of list) yield* thing(m, name + ' ' + zoom + '% ' + part, part, dress, window.__busy && name === 'banner');
  if (window.__amid && first) yield* amid(m, box, name, dress);
  yield* card(m, box, name + ' ' + zoom + '%');
}

const look = await import('/app/appearance.js');
const turn = () => look.setChoice(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');

/** In the middle of a change of theme's fade, a press with both halves. */
const fading = (at) =>
  async function* () {
    turn();
    await sleep(60);
    yield { press: at };
  };
/** A press with the change made between its halves. */
const halves = (at, change) =>
  async function* () {
    yield { down: at };
    await change();
    yield { up: at };
  };
/** Each change by its words, for a slime in that card; null is a release told late. */
const changes = (box, dress) => {
  const cards = box.querySelector('.ag-open');
  return /** @type {[string, any][]} */ ([
    ['nothing', async () => {}],
    [
      'a change of theme',
      async () => {
        turn();
        await sleep(60);
      },
    ],
    [
      'a change of theme and its fade',
      async () => {
        turn();
        await sleep(600);
      },
    ],
    [
      'the slime drawn anew',
      async () => {
        dress();
        await frame();
      },
    ],
    [
      'the card written anew',
      async () => {
        cards.replaceChildren(...cards.childNodes);
        await frame();
      },
    ],
    [
      'a second',
      async () => {
        await sleep(1000);
      },
    ],
    ['a release told late', null],
    ['in the fade', fading],
  ]);
};

/** One press on a spot of the slime with the change between its halves. */
async function* onSlime(m, what, spot, change, dress) {
  yield* rest(!change);
  dress();
  if (!(await until(() => stateOf(m) === 'gl', 8000))) {
    yield { fail: what + ': the canvas did not take the slime, ' + stateOf(m) };
    return;
  }
  const at = /** @type {[string, () => { x: number, y: number } | null]} */ (targets(m).find(([n]) => n === spot))[1]();
  if (!at) {
    yield { fail: what + ': no point to click' };
    return;
  }
  yield* clickSlime(m, what, at, change === fading ? fading([at.x, at.y]) : change ? halves([at.x, at.y], change) : undefined);
  await until(() => !m.classList.contains('m-joy'), 4000);
}
/** The same press on the card's words, which must open it. */
async function* onCard(m, box, what, change) {
  const t = box.querySelector('.sl-text').getBoundingClientRect(),
    at = [t.left + t.width / 2, t.top + t.height / 2];
  if (change === fading) yield* fading(at)();
  else if (change) yield* halves(at, change)();
  else {
    yield* rest(true);
    yield { press: at };
  }
  const opened = await until(() => location.hash.startsWith('#/agents/'), 4000);
  yield opened ? { ok: what } : { fail: what + ': did not open ' + JSON.stringify(trail.slice(-8)) };
  await back(m, 300);
}

/** Every change, on the slime's body, what it wears and its moon, then on its card. */
async function* amid(m, box, design, dress) {
  const list = changes(box, dress);
  const spots = targets(m)
    .map(([n]) => n)
    .filter((n) => n === 'body' || n.startsWith('worn') || n === 'moon');
  for (const [name, change] of list) {
    // Two halves, each a scenario of its own: with a change of theme, without.
    if (/theme|fade/.test(name) !== (window.__amid === 'theme')) continue;
    for (const spot of spots) yield* onSlime(m, design + ' 220% ' + spot + ', ' + name, spot, change, dress);
    yield* onCard(m, box, design + ' 220% the card, ' + name, change);
  }
}

/** The logo with the ways to its parts: the layer of its props, the prop's button and its middle. */
const parts = (m) => {
  const layer = () => /** @type {HTMLElement} */ (m.nextElementSibling);
  const button = () => [...layer().querySelectorAll('.mo-btn')].find((b) => b.offsetWidth);
  const middle = (n) => {
    const r = n.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  };
  const dress = async (outfit, mood) => {
    wear(m, outfit, { animate: false });
    keep.setMood(m, mood);
    await sleep(1500);
  };
  return { m, layer, button, middle, dress };
};
/** A press on the body of the cloudy logo makes it jump. */
async function* body({ m, dress }) {
  yield* rest();
  await dress('cloudy', 'working');
  await until(() => stateOf(m) === 'gl', 6000);
  const jelly = m.querySelector('.m-jelly > path');
  const at = pointIn([jelly], (t) => m.contains(t));
  if (at) yield* clickSlime(m, 'logo body', at);
  else yield { fail: 'logo body: no point to click' };
  await sleep(1500);
}
/** Every click on the logo. */
async function* logo() {
  const m = document.querySelector('.mascot.logo');
  if (!m) {
    yield { fail: 'no logo' };
    return;
  }
  m.dataset.probe = '1';
  const all = parts(m);
  yield* body(all);
  yield* glass(all);
  yield* lamp(all);
}

/** A press on the glass plays it and opens nothing. */
async function* glass({ m, layer, button, middle, dress }) {
  yield* rest();
  await dress('sunny', 'happy');
  await until(() => stateOf(m) === 'gl', 6000);
  const b = button();
  if (!b) yield { fail: 'sunny: no button' };
  else {
    // The glass in the built-in default theme; another theme has another prop.
    const prop = /** @type {string} */ (b.dataset.prop),
      drink = /glass|juice|lemon|drink/i.test(prop);
    const hash = location.hash,
      was = stateOf(m),
      spot = middle(b);
    let trusted = false;
    document.addEventListener(
      'mousedown',
      (e) => {
        trusted = e.isTrusted;
      },
      { capture: true, once: true },
    );
    yield { press: spot };
    const plays = () =>
      drink ? layer().classList.contains('mo-drinking') || m.classList.contains('m-drinking') : layer().hasAttribute('data-prop-playing');
    const played = await until(plays, 3000);
    if (drink) {
      await sleep(500);
      yield { shot: 'glass-sip' };
    }
    const line = prop + (drink ? ' (the sip)' : ' (not a drink)') + ', from ' + was;
    yield trusted && played && was === 'gl' && location.hash === hash
      ? { ok: line + ': drawn, nothing opened' }
      : { fail: line + ': ' + JSON.stringify({ trusted, played, hash: location.hash }) };
    await until(() => !plays(), 9000);
  }
}

/** A press on the lamp turns it off, another on again; neither opens anything. */
async function* lamp({ m, layer, button, middle, dress }) {
  const look = await import('/app/appearance.js');
  for (const theme of ['dark', 'light']) {
    look.setChoice(theme);
    await until(() => document.documentElement.dataset.theme === theme, 5000);
    yield* rest();
    await dress('night', 'sleeping');
    const name = () => /** @type {Attr} */ ([...layer().attributes].find((a) => a.name.startsWith('data-switch-')));
    let b = button();
    if (!b || !name()) {
      yield { fail: 'lamp: no switch' };
      continue;
    }
    const attr = name().name,
      r = m.getBoundingClientRect();
    const rect = [r.left - r.width, r.top - 10, r.width * 3, r.height + 20].map((v) => Math.round(v * devicePixelRatio));
    yield { say: 'BOX lamp-' + theme + ' ' + JSON.stringify(rect) };
    yield { shot: 'lamp-' + theme + '-before' };
    for (const want of ['off', 'on']) {
      await until(() => stateOf(m) === 'gl', 6000);
      const hash = location.hash,
        was = stateOf(m);
      b = button();
      yield { press: middle(b) };
      const turned = await until(() => layer().getAttribute(attr) === want, 3000);
      yield* rest();
      await sleep(2500);
      yield { shot: 'lamp-' + theme + '-' + want };
      yield turned && was === 'gl' && location.hash === hash
        ? { ok: 'lamp ' + theme + ' turned ' + want + ' from ' + was + ', face ' + m.dataset.face }
        : {
            fail:
              'lamp ' +
              theme +
              ' did not turn ' +
              want +
              ': ' +
              JSON.stringify({ is: layer().getAttribute(attr), was, hash: location.hash }),
          };
    }
  }
  look.setChoice('dark');
}

const view = () => document.querySelector('.ag-cv').getBoundingClientRect();
const word = () => document.querySelector('.ag-zoomword').textContent;

/** Puts the diagram at that zoom with the slime in the middle; false when it cannot. */
async function* zoomTo(m, zoom) {
  // The view is set up by events made in the page; only the clicks matter.
  document.querySelector('.ag-zoomword').click();
  await sleep(400);
  if (zoom !== 100) wheel({ deltaX: 0, deltaY: -Math.log(zoom / 100) / 0.0016, metaKey: true });
  for (let i = 0; i < 4; i++) {
    await sleep(250);
    const r = m.getBoundingClientRect(),
      v = view();
    const dx = r.left + r.width / 2 - (v.left + v.width / 2),
      dy = r.top + r.height / 2 - (v.top + v.height / 2);
    if (Math.abs(dx) < 30 && Math.abs(dy) < 30) break;
    wheel({ deltaX: dx || 0.01, deltaY: dy, altKey: true });
  }
  if (word() === zoom + '%') return true;
  yield { fail: 'zoom shows ' + word() + ', want ' + zoom + '%' };
  return false;
}

function designsFor(items) {
  if (window.__amid) return [items.includes('cloud') ? 'cloud+moons' : items[0]];
  if (items.includes('cloud')) return ['cloud+moons', 'beret', 'plain', 'banner'];
  if (items.includes('gear')) return ['gear', 'plain'];
  return [...items.slice(0, 2), 'plain'];
}

async function* steps() {
  const items = Object.keys(window.Mascots.themeData().items);
  const designs = designsFor(items);
  const box = document.querySelector('.ag-box[data-type="worker"][data-state="running"]');
  if (!box) {
    yield { fail: 'no running worker card' };
    return;
  }
  const m = box.querySelector('.mascot');
  m.dataset.probe = '1';
  const counts = window.MascotGL.state();
  yield { say: 'slimes: ' + counts.slimes + ', on the canvas ' + counts.painted };
  for (const zoom of window.__busy ? [220] : [100, 220]) {
    if (!(yield* zoomTo(m, zoom))) continue;
    for (const name of designs) yield* design(m, box, name, zoom, name === designs[0]);
  }
  document.querySelector('.ag-zoomword').click();
  if (!window.__busy) yield* logo();
}

// A page that is busy (clicks-busy.txt): long tasks, one after the other.
const toil = () => {
  const end = performance.now() + 50 + Math.random() * 250;
  while (performance.now() < end);
  setTimeout(toil, 60 + Math.random() * 240);
};
if (window.__busy) toil();
window.__play = steps();
return 'ready: ' + Object.keys(window.Mascots.themeData().items).join(' ');
