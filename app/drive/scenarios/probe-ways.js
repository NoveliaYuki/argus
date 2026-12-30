// Rough trials of two ways to make standing still cheaper, made in the page
// without changing it.
let timer = 0;
let held = [];
/** Holds every running movement and steps it by one timer, `rate` times a second; 0 gives them back. */
window.__clock = (rate) => {
  clearInterval(timer);
  for (const a of held) a.play();
  held = [];
  if (!rate) return 'clock off';
  held = document.getAnimations().filter((a) => a.animationName && a.playState === 'running');
  for (const a of held) a.pause();
  timer = setInterval(() => {
    for (const a of held) a.currentTime = Number(a.currentTime) + 1000 / rate;
  }, 1000 / rate);
  return `${held.length} movements, ${rate} steps a second`;
};
/**
 * Stops all movement inside a drawing and lets each whole drawing breathe
 * instead: not the same look, it shows what moving whole layers would cost.
 */
window.__boxes = () => {
  const style = document.createElement('style');
  style.id = 'probe-boxes';
  style.textContent =
    '.mascot .m-svg * { animation: none !important; } .mascot > .m-svg { animation: probe-breathe 4.1s ease-in-out infinite; transform-origin: 50% 88%; } @keyframes probe-breathe { 50% { transform: scale(.98, 1.02); } }';
  document.head.append(style);
  return document.getAnimations().filter((a) => a.playState === 'running').length + ' running';
};
return 'ready';
