// Brings the whole diagram into view (the page remembers where it was left)
// and says how many slimes are in view and how many movements run.
const fit = /** @type {HTMLElement} */ (
  [...document.querySelectorAll('.ag-controls button')].find((b) => /^Fit/.test(b.getAttribute('aria-label') || b.title))
);
fit.click();
await new Promise((done) => setTimeout(done, 1500));
return {
  slimes: document.querySelectorAll('.mascot').length,
  outOfView: document.querySelectorAll('.sl-off').length,
  running: document.getAnimations().filter((a) => a.playState === 'running').length,
  zoom: document.querySelector('.ag-zoomword').textContent,
};
