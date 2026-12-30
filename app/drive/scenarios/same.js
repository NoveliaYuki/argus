// For comparing pictures.
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
/** Holds every CSS movement at the same instant, so two pictures differ only if they are drawn differently. */
window.__frame = async () => {
  await wait(1200);
  for (const a of document.getAnimations()) {
    if (!a.animationName) continue;
    a.pause();
    a.currentTime = 1700;
  }
  await wait(900);
  return { zoom: document.querySelector('.ag-zoomword').textContent };
};
/** Lets run again what the page's own style lets run. */
window.__go = async () => {
  for (const a of /** @type {(Animation & { effect: { target: Element } })[]} */ (document.getAnimations()))
    if (a.animationName && getComputedStyle(a.effect.target).animationPlayState === 'running') a.play();
  return 'running';
};
return 'ready';
