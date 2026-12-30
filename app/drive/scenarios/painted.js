// How the slimes of the page are shown now.
const all = [...document.querySelectorAll('.mascot')];
const s = MascotGL.state();
return {
  onCanvas: s.painted,
  slimes: all.length,
  drawings: all
    .filter((m) => (MascotGL.of(m) || {}).state !== 'gl')
    .map((m) => `${m.getAttribute('data-face')}${m.classList.contains('m-paused') ? ' paused' : ''}`),
  outOfView: document.querySelectorAll('.sl-off').length,
  movements: document.getAnimations().filter((a) => a.playState === 'running').length,
  parts: s.parts,
  quads: s.instances,
  textureMB: s.textureMB,
  readings: s.bakes,
  repaints: s.repaints,
  holdMs: s.holdMs,
  longestHoldMs: s.holdMax,
  failed: s.failed,
};
