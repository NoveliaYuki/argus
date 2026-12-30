// The steps of presses.txt, as window.__play: the halves of each press go out
// to the drive, which sends them to the web view as mouse events. On the side
// panels' edges (Memory's two, the details drawer, the file tree of the sample
// draft), on the map, and on the logo and a link of the bar. After play-lib.js.
const { sleep, until } = window.__t;
/** Where to press an element: its middle across, and that far down it. */
const middle = (n, down = 0.5) => {
  const r = n.getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height * down];
};
/** The pointer events since it was last emptied, for the lines of the expectations. */
const trail = [];
for (const type of /** @type {const} */ (['pointerdown', 'pointerup', 'mouseup', 'click']))
  window.addEventListener(type, (e) => trail.push(type + ' buttons ' + e.buttons), true);

/** A side panel's edge: a release told late ends its drag, and a press or a drag
 * on it opens, closes and pans nothing. */
async function* late(handle, panel, by) {
  const edge = () => {
    const [x, y] = middle(document.querySelector(handle));
    return [x, Math.min(y, innerHeight - 40)];
  };
  const wide = () => Math.round(document.querySelector(panel).getBoundingClientRect().width);
  const page = () =>
    [
      location.hash,
      !!document.querySelector('.ag-doc:not([hidden])'),
      document.querySelector('.ag-drawer:not([hidden])') ? 'drawer' : '',
      document.querySelector('.ag-world')?.style.transform,
    ].join();
  const at = edge(),
    was = wide(),
    still = page();
  // A press first: after a release told late the web view tells no pointerdown for the next one.
  yield { down: at };
  yield { up: at };
  await sleep(600);
  trail.length = 0;
  yield { down: at };
  yield { up: at, held: true };
  const told = trail.join(', ');
  yield { move: [at[0], at[1], at[0] + by, at[1], 6] };
  await sleep(500);
  let line = handle + ': a late release (' + told + ') ends the drag, ' + was + ' then ' + wide() + ' px';
  yield told.startsWith('pointerdown') && wide() === was && !document.querySelector('.is-dragging') ? { ok: line } : { fail: line };
  yield { down: at };
  yield { up: at };
  await sleep(600);
  yield { drag: [at[0], at[1], at[0] + by, at[1], 8] };
  await sleep(700);
  line = handle + ': a press and a drag by ' + by + ' took the panel from ' + was + ' to ' + wide() + ' px';
  yield wide() === was + Math.abs(by) && page() === still ? { ok: line } : { fail: line + ' ' + still + ' then ' + page() };
  yield { double: edge() };
  await sleep(700);
  line = handle + ': a double click set the usual width again, ' + wide() + ' px';
  yield wide() === was && page() === still ? { ok: line } : { fail: line };
}

const { look: lookNow, setLook } = await import('/app/look.js');

/** Memory: both side panels, then a press on the map whose release is told late. */
async function* memory() {
  location.hash = '#/memory';
  const map = () => document.querySelector('.mem-c3') && document.querySelector('.mem-c3')._mem3;
  if (!(await until(() => map() && map().probe().notes > 0 && map().probe().idle, 15000))) {
    yield { fail: 'no map' };
    return false;
  }
  await sleep(800);
  yield* late('.mem-resize-l', '.mem-left', 60);
  yield* late('.mem-resize-r', '.mem-side', -60);
  const id = /** @type {string} */ (
    map()
      .probe()
      .shown.find((n) => {
        const r = map().nodeScreenRect(n);
        return r && document.elementFromPoint(r.x, r.y)?.matches('.mem-c3-canvas');
      })
  );
  const note = map().nodeScreenRect(id);
  trail.length = 0;
  yield { down: [note.x, note.y] };
  yield { up: [note.x, note.y], held: true };
  const took = await until(() => map().probe().selected || document.querySelector('.mem-pile-note'), 1500);
  yield took ? { ok: 'the map takes a press whose release is told late' } : { fail: 'the map lost the press: ' + trail.join(', ') };
  location.hash = '#/agents';
  await sleep(800);

  return true;
}
/** The details drawer of the diagram, then the file tree of the sample draft. */
async function* panels() {
  const worn = lookNow();
  setLook('professional');
  await sleep(1500);
  document.querySelector('.ag-box .ag-open').click();
  if (await until(() => document.querySelector('.ag-drawer:not([hidden])'), 6000)) {
    await sleep(500);
    yield* late('.ag-dr-resize', '.ag-drawer', -60);
    document.querySelector('.ag-dr-close').click();
  } else yield { fail: 'no details drawer' };
  location.hash = '#/pr-previews';
  if (await until(() => document.querySelector('.pr-row-link'), 15000)) {
    location.hash = /** @type {string} */ (document.querySelector('.pr-row-link').getAttribute('href')).replace(/\/$/, '') + '/files';
    if (
      await until(() => document.querySelector('.pr-tree-file') && document.querySelector('.pr-tree-resize').getClientRects().length, 15000)
    ) {
      await sleep(800);
      yield* late('.pr-tree-resize', '.pr-tree', 60);
    } else yield { fail: 'no file tree at ' + innerWidth + ' px' };
  } else yield { fail: 'no sample draft' };
  setLook(worn);
  location.hash = '#/agents';
  await sleep(2000);
}

const look = await import('/app/appearance.js');
const turn = async () => {
  look.setChoice(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
  await sleep(60);
};
// A menu over a thing, that closes at a press outside it.
const cover = (n) => {
  const m = document.createElement('button'),
    [x, y] = middle(n);
  m.style.cssText = 'position:fixed;z-index:9999;width:40px;height:40px;left:' + (x - 20) + 'px;top:' + (y - 20) + 'px';
  document.body.append(m);
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.target !== m) m.remove();
    },
    { capture: true, once: true },
  );
};
/** @typedef {(() => unknown) | null} Step */
/** The logo, the link and the cases, looked up when the presses begin: the page is back on the diagram then. */
const bar = () => {
  const logo = document.querySelector('.mascot.logo'),
    link = document.querySelector('.rail-link[href="#/usage"]');
  const anew = () => {
    const was = /** @type {string} */ (logo.dataset.item);
    window.Mascots.setItem(logo, was === 'plain' ? 'none' : 'plain');
    window.Mascots.setItem(logo, was);
  };
  /** What is pressed, the change before the release, its words, one before the press, the clicks wanted, where the release goes. */
  const cases = /** @type {[string, HTMLElement, Step, string, Step?, number?, number[]?][]} */ ([
    ['logo', logo, null, 'nothing in between'],
    ['logo', logo, anew, 'drawn anew'],
    ['logo', logo, turn, 'a change of theme'],
    ['link', link, null, 'nothing in between'],
    ['link', link, turn, 'a change of theme'],
    ['logo', logo, null, 'in the fade', turn],
    ['link', link, null, 'in the fade', turn],
    ['link', link, turn, 'let go elsewhere in the fade', null, 0, [60, 60]],
    [
      'link',
      link,
      null,
      'on a menu over it that closes, in the fade',
      async () => {
        cover(link);
        await turn();
      },
      0,
    ],
  ]);
  return { logo, link, cases };
};

/** Each case is pressed and released, and the clicks the logo or the link took are counted. */
async function* barPresses() {
  const { logo, link, cases } = bar();
  const got = { logo: 0, link: 0 };
  logo.addEventListener('mascotclick', () => got.logo++);
  link.addEventListener('click', (e) => {
    e.preventDefault();
    got.link++;
  });
  for (const [name, n, change, what, before, want = 1, off = [0, 0]] of cases) {
    await until(() => !logo.classList.contains('m-joy'), 4000);
    await sleep(400);
    const at = middle(n, name === 'logo' ? 0.65 : 0.5);
    got[name] = 0;
    if (before) await before();
    trail.length = 0;
    yield { down: at };
    if (change) await change();
    yield { up: [at[0] + off[0], at[1] + off[1]] };
    await until(() => got[name], want ? 1500 : 400);
    await sleep(300);
    const line = 'a press on the ' + name + ', ' + what + ': ' + got[name] + ' click';
    yield got[name] === want ? { ok: line } : { fail: line + ' ' + trail.join(', ') };
  }
}

async function* steps() {
  if (!(yield* memory())) return;
  yield* panels();
  yield* barPresses();
}
window.__play = steps();
return 'ready';
