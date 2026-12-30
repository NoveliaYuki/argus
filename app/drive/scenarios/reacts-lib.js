// Helpers for reacts.txt. A slime is either on the canvas ("gl") or shown by
// its own drawing ("svg"); each step says which, and what the page shows.
/** @type {Record<string, any>} */
const act = {}; // the helpers, for the steps that follow
window.__act = act;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
act.sleep = sleep;
act.logo = () => document.querySelector('.mascot.logo');
act.pick = () =>
  [...document.querySelectorAll('.ag-box .mascot:not(.m-paused)')].find((m) => {
    const o = MascotGL.of(m),
      r = m.getBoundingClientRect();
    return o && o.state === 'gl' && r.right < innerWidth && r.bottom < innerHeight && r.left > 0 && r.top > 0;
  });
// The moving slimes of the diagram that are in view.
act.inView = () =>
  [...document.querySelectorAll('.ag-box .mascot:not(.m-paused)')].filter((m) => {
    const r = m.getBoundingClientRect(),
      c = document.querySelector('.ag-cv').getBoundingClientRect();
    return r.width > 0 && r.right > c.left && r.left < c.right && r.bottom > c.top && r.top < c.bottom;
  });
act.state = (m) => (MascotGL.of(m) || { state: 'none' }).state;
// The oldest and youngest running movement of a slime, in ms: one that began
// again from its start would be young.
act.ages = (m) => {
  const t = m
    .getAnimations({ subtree: true })
    .filter((a) => a.animationName && a.playState === 'running' && a.effect.getTiming().iterations === Infinity)
    .map((a) => Math.round(a.currentTime));
  return t.length ? [Math.min(...t), Math.max(...t)] : [];
};
act.point = (node, type, x, y) =>
  node.dispatchEvent(
    new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1, clientX: x, clientY: y }),
  );
// A point of the slime's body.
act.body = (m) => {
  const r = m.getBoundingClientRect();
  return [r.x + r.width / 2, r.y + r.height * 0.6];
};
act.until = async (test, ms) => {
  const began = performance.now();
  while (!test() && performance.now() - began < ms) await sleep(50);
  return Math.round(performance.now() - began);
};
// The page dresses the logo for the weather at any time: held off here, so
// that a step keeps the outfit it asked for.
const wear = MascotOutfits.wear;
MascotOutfits.wear = () => null;
act.wear = (name) => wear(act.logo(), name, { animate: false });
return 'ready';
