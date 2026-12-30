// The logo as it is on the screen, frame by frame. It is its drawing, or, once
// the canvas has taken it (class m-gl), what the canvas beside it shows: then
// the drawing is not painted, so reading the drawing alone finds nothing.

// Starts a watch and keeps it in window.__logoWatch; calling that stops it and
// says how many frames there were, in how many nothing of the logo was to be
// seen, in how many the canvas had it and in how many its picture was read, and
// in how many that picture reached out of the bar.
export const WATCH_LOGO = `(() => {
  const logo = document.querySelector('.logo'), bar = document.getElementById('topbar');
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;left:-99px;top:0;width:1px;height:1px';
  document.body.append(probe);
  const copy = document.createElement('canvas'), x = copy.getContext('2d', { willReadFrequently: true });
  const seen = { frames: 0, empty: 0, outside: 0, canvas: 0, pictures: 0 };
  let ink, flip = 0, on = true;
  // The canvases that were drawn since the last look. Only one drawn in this frame can be read: the
  // count of the passes is every canvas's, and one not drawn anew reads as empty.
  const gl = window.WebGL2RenderingContext?.prototype, clear = gl?.clear, drew = new Set();
  if (gl) gl.clear = function (mask) { drew.add(this.canvas); clear.call(this, mask); };
  // The painted rows of the canvas, in the page's px; null when it shows nothing.
  const painted = (c) => {
    copy.width = c.width;
    copy.height = c.height;
    x.drawImage(c, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let first = -1, last = -1;
    for (let i = 3; i < d.length; i += 4) {
      if (d[i] <= 40) continue;
      const row = Math.floor(i / 4 / c.width);
      if (first < 0) first = row;
      last = row;
    }
    const r = c.getBoundingClientRect();
    return first < 0 || !r.height || getComputedStyle(c).visibility !== 'visible' ? null : [r.top + (first * r.height) / c.height, r.top + ((last + 1) * r.height) / c.height];
  };
  // Told after the frame's callbacks, so after the canvas has drawn, and before the frame is shown.
  const watcher = new ResizeObserver(() => {
    if (!on) return;
    const c = logo.parentElement.querySelector('canvas.m-gl-canvas');
    const taken = logo.classList.contains('m-gl');
    // A canvas that drew nothing anew still shows what it drew last.
    if (c && drew.has(c)) ink = painted(c);
    drew.clear();
    const svg = logo.querySelector('svg');
    const drawing = !!svg && Number(getComputedStyle(svg).opacity) > 0.05 && svg.getClientRects().length > 0;
    // Not counted: on the canvas since before the watch, and not drawn anew since.
    if (!drawing && ink === undefined) return;
    const picture = !!c && !!ink;
    seen.frames++;
    if (!drawing && !picture) seen.empty++;
    if (taken) seen.canvas++;
    if (taken && picture) seen.pictures++;
    const b = bar.getBoundingClientRect();
    if (taken && picture && (ink[0] < b.top - 0.5 || ink[1] > b.bottom + 0.5)) seen.outside++;
  });
  watcher.observe(probe);
  const tick = () => {
    if (!on) return;
    probe.style.width = 1 + (flip ^= 1) + 'px';
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__logoWatch = () => {
    on = false;
    if (gl) gl.clear = clear;
    watcher.disconnect();
    probe.remove();
    return seen;
  };
})()`;

// Whether the canvas has the logo, where there is a canvas to have it.
export const LOGO_TAKEN = `!window.MascotGL.state().supported || document.querySelector('.logo').classList.contains('m-gl')`;
