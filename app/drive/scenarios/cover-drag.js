// As window.__play: one drag along the bar's strip while a dialog covers the
// page, from the point cover-bar.js presses.
async function* steps() {
  const bar = document.querySelector('.topbar').getBoundingClientRect();
  const x = bar.x + bar.width / 2,
    y = bar.y + bar.height / 2;
  yield { drag: [x, y, x + 120, y, 20] };
}
window.__play = steps();
return 'ready';
