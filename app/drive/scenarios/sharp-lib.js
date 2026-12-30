// What the screen gets of the page, as window.__sharp. A layer that holds fewer
// pixels than it covers is enlarged on the screen, and so blurred; one that
// holds more is shrunk, and so coarse. Either was not drawn at its zoom. The
// layers command reads them from the web view; a canvas says itself how many
// pixels it has.
/** Lets the page go on for that long. */
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const NEAR = 0.01;
/** Whether any of the box [x, y, width, height] shows in the window. */
const inWindow = ([x, y, w, h]) => w > 0 && h > 0 && x < innerWidth && y < innerHeight && x + w > 0 && y + h > 0;
const short = (name) => (/class='([^']*)'?/.exec(name) || /id='([^']*)'?/.exec(name) || [0, name.slice(0, 40)])[1];
/**
 * The layers in the window with a drawing of their own; a tile goes by the name
 * of what it is a part of. `within`: only those under a layer of that class.
 */
function drawn(within) {
  const all = window.__layers;
  const up = (l, test) => {
    for (; l; l = all[l.above]) if (test(l)) return l;
    return null;
  };
  const named = (l) => /'|0x/.test(l.name);
  return all
    .filter(
      (l) =>
        l.drawn &&
        !/ CANVAS /.test((up(l, named) || l).name) &&
        inWindow(l.at) &&
        !up(l, (a) => a.hidden) &&
        (!within || up(l, (a) => short(a.name).split(' ').includes(within))),
    )
    .map((l) => ({ ...l, what: short((up(l, named) || l).name) }));
}
/** Those not drawn at their zoom, each kind once: what it is, the pixels a point it holds and needs. */
function unsharp(within) {
  const bad = new Map();
  for (const l of drawn(within)) {
    const needs = l.scale * devicePixelRatio;
    if (Math.abs(l.holds / needs - 1) > NEAR && !bad.has(l.what)) bad.set(l.what, [l.what, +l.holds.toFixed(2), +needs.toFixed(2)]);
  }
  for (const c of document.querySelectorAll('canvas')) {
    const r = c.getBoundingClientRect();
    if (!c.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || !inWindow([r.x, r.y, r.width, r.height])) continue;
    if (c.width < r.width * devicePixelRatio * (1 - NEAR) - 1)
      bad.set(c, ['canvas ' + c.className, +(c.width / r.width).toFixed(2), devicePixelRatio]);
  }
  return [...bad.values()];
}
/**
 * Those of a layer that lie between two pixels of the screen, and so are
 * blurred: the place of each. (What turns lies as it turns.)
 */
function between(within) {
  const off = (v) => Math.abs(v * devicePixelRatio - Math.round(v * devicePixelRatio));
  return drawn(within)
    .filter((l) => !l.what.startsWith('pr-turn') && (off(l.at[0]) > 0.02 || off(l.at[1]) > 0.02))
    .map((l) => [l.what, l.at[0], l.at[1]]);
}
window.__sharp = { sleep, drawn, unsharp, between, inWindow };
return 'ready';
