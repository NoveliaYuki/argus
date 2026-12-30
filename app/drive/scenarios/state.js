// What the first page holds now: slimes, those out of view or standing still,
// the running movements and the zoom.
const stage = document.querySelector('.ag-stage');
const running = document.getAnimations().filter((a) => a.playState === 'running');
return {
  window: [innerWidth, innerHeight, devicePixelRatio],
  slimes: [...document.querySelectorAll('.mascot')].map((m) => {
    const r = m.getBoundingClientRect();
    const off = m.closest('.sl-off') ? ' off' : '';
    return `${m.getAttribute('data-item')} ${m.getAttribute('data-mood')} ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}${off}${m.classList.contains('m-paused') ? ' paused' : ''}`;
  }),
  running: running.length,
  stage: stage ? stage.style.transform : '',
};
