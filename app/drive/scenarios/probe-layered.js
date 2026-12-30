// A rough trial of the two ways together: each whole drawing breathes (a layer
// the graphics card moves), and only the small movements stay inside it.
let timer = 0;
let held = [];
const style = document.createElement('style');
style.textContent =
  '.mascot .m-bob { animation: none !important; } .mascot > .m-svg { animation: probe-breathe 4.1s ease-in-out infinite; transform-origin: 50% 88%; } @keyframes probe-breathe { 50% { transform: scale(.98, 1.02); } }';
document.head.append(style);
/** With a rate above 0 one timer steps the small movements that often a second; with 0 they run as usual. */
window.__layered = (rate) => {
  clearInterval(timer);
  for (const a of held) a.play();
  held = [];
  if (!rate) return document.getAnimations().filter((a) => a.playState === 'running').length + ' running';
  held = document.getAnimations().filter((a) => a.animationName && a.animationName !== 'probe-breathe' && a.playState === 'running');
  for (const a of held) a.pause();
  timer = setInterval(() => {
    for (const a of held) a.currentTime = Number(a.currentTime) + 1000 / rate;
  }, 1000 / rate);
  return `${held.length} small movements, ${rate} steps a second`;
};
return 'ready';
