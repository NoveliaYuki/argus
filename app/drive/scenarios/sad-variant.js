// Sets how the small sad slimes of the page rest for the next reading: window.__sad is one of
// 'rest' (as the page is), 'layer' (resting, each on a composited layer of its own via
// will-change: transform), 'norest' (the drawings' own animations, the cards still on the
// canvas), 'off' (the drawings do not move at all).
const { resting } = await import('/app/sad-rest.js');
let s = document.getElementById('try-sad');
if (!s) {
  s = document.createElement('style');
  s.id = 'try-sad';
  document.head.append(s);
}
const small = '.v3s .empty-slime.mascot';
s.textContent =
  window.__sad === 'off'
    ? `${small} *, ${small} { animation: none !important; }`
    : window.__sad === 'layer'
      ? `${small} { will-change: transform; }`
      : '';
resting(window.__sad === 'rest' || window.__sad === 'layer');
await new Promise((done) => setTimeout(done, 1000));
const f0 = /** @type {Record<string, any>} */ (window.MascotGL.state()).frames;
const p0 = /** @type {Record<string, any>} */ (window.MascotGL.state()).passes;
await new Promise((done) => setTimeout(done, 3000));
const st = /** @type {Record<string, any>} */ (window.MascotGL.state());
const mine = [...document.querySelectorAll(small)];
return {
  sad: window.__sad,
  framesPerSecond: (st.frames - f0) / 3,
  passesPerSecond: (st.passes - p0) / 3,
  every: st.every,
  slimes: mine.length,
  painted: mine.filter((m) => m.classList.contains('m-gl')).length,
  running: mine.flatMap((m) => m.getAnimations({ subtree: true })).filter((a) => a.playState === 'running').length,
  each: mine.map((m) => {
    const r = m.getBoundingClientRect();
    const an = m.getAnimations({ subtree: true });
    return {
      w: Math.round(r.width),
      top: Math.round(r.top),
      vis: m.checkVisibility?.(),
      cls: m.className.slice(0, 60),
      parent: (m.parentElement?.className || '').slice(0, 30),
      run: an.filter((a) => a.playState === 'running').length,
      held: an.filter((a) => a.playState === 'paused').length,
    };
  }),
  held: mine.flatMap((m) => m.getAnimations({ subtree: true })).filter((a) => a.playState === 'paused').length,
};
