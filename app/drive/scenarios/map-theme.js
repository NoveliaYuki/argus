// One step of map-theme.txt, each on a page loaded anew; the next step's number
// and theme are kept for it. First the Memory page is timed, on the first visit
// and on a later one; then the map's drawn colours are compared: a map first
// built in a theme, and one built in the other and back on the page after the
// theme was switched on another page. After perf-lib.js.
const { sleep, act, press, until, pageSig } = window.__m;
/** A click on the rail's link to that page. */
const rail = (p) => press(document.querySelector('a.rail-link[href="#/' + p + '"]'));
const map = () => document.querySelector('.mem-c3');
/** The canvas of the memory map. */
const canvas = () => /** @type {HTMLCanvasElement} */ (document.querySelector('.mem-c3-canvas'));
/** Waits for the map to have its notes and to rest. */
const drawn = async () => {
  await until(() => map() && map()._mem3.probe().notes > 0 && map()._mem3.probe().idle, 20000);
  await sleep(800);
};
/** Switches the theme and waits out its fade. */
const theme = async (t) => {
  (await import('/app/appearance.js')).setChoice(t);
  const fading = () => document.getAnimations().some((a) => a.effect?.pseudoElement?.startsWith('::view-transition'));
  await until(() => document.documentElement.dataset.theme === t && !fading());
  await sleep(300);
};
/** How many pixels of two pictures of the map differ. */
const differ = async (a, b) => {
  const read = async (url) => {
    const i = new Image();
    i.src = url;
    await i.decode();
    const c = document.createElement('canvas');
    c.width = i.width;
    c.height = i.height;
    const x = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
    x.drawImage(i, 0, 0);
    return x.getImageData(0, 0, i.width, i.height).data;
  };
  const p = await read(a),
    q = await read(b);
  if (p.length !== q.length) return -1;
  let n = 0;
  for (let i = 0; i < p.length; i += 4)
    if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) + Math.abs(p[i + 3] - q[i + 3]) > 12) n++;
  return n;
};

const visit = (n) =>
  async function* () {
    yield* act('Memory first visit ' + n, rail('memory'), pageSig, 1200);
    await drawn();
    yield rail('agents');
    await sleep(1200);
    yield* act('Memory later visit ' + n, rail('memory'), pageSig, 1200);
  };
const first = (t) =>
  async function* () {
    yield rail('memory');
    await drawn();
    localStorage.setItem('map-theme.' + t, canvas().toDataURL());
    yield { shot: 'map-first-' + t };
  };
const switched = (from, to) =>
  async function* () {
    yield rail('memory');
    await drawn();
    yield rail('agents');
    await sleep(800);
    await theme(to);
    yield rail('memory');
    await drawn();
    const got = canvas().toDataURL();
    const off = await differ(got, localStorage.getItem('map-theme.' + to));
    const apart = await differ(localStorage.getItem('map-theme.dark'), localStorage.getItem('map-theme.light'));
    yield { shot: 'map-' + from + '-to-' + to };
    const said =
      from +
      ' to ' +
      to +
      ' on another page: ' +
      off +
      ' pixels differ from the map first built ' +
      to +
      ' (the two themes differ in ' +
      apart +
      ')';
    // a stale palette redraws every name and line; single pixels differ from one raster to the next
    yield off >= 0 && off < 1500 && apart > 20000 ? { ok: said } : { fail: said };
  };

// [the theme the page is loaded in, what is done on it]
/** @typedef {[string, () => AsyncGenerator]} Step */
const steps = /** @type {Step[]} */ ([
  ...[1, 2, 3, 4, 5].map((n) => /** @type {Step} */ (['dark', visit(n)])),
  ['dark', first('dark')],
  ['light', first('light')],
  ['dark', switched('dark', 'light')],
  ['light', switched('light', 'dark')],
]);
const at = Number(localStorage.getItem('map-theme.at') || 0);
window.__play = (async function* () {
  if (at < 0 || at >= steps.length) return;
  yield* steps[at][1]();
  localStorage.setItem('map-theme.at', String(at + 1));
  if (steps[at + 1]) await theme(steps[at + 1][0]);
})();
return 'step ' + at;
