// A point on the drawn slime itself, nearest to its middle.
const m = document.querySelector('.ag-box[data-id="' + window.__id + '"] .mascot');
const r = m.getBoundingClientRect();
/** @type {number[] | null} */
let best = null;
let near = Infinity;
for (let i = 0; i <= 14; i++) {
  for (let j = 0; j <= 14; j++) {
    const x = r.left + 1 + ((r.width - 2) * i) / 14;
    const y = r.top + 1 + ((r.height - 2) * j) / 14;
    const at = document.elementFromPoint(x, y);
    if (!at || !m.contains(at) || !window.Mascots.hitTest(m, x, y, 0)) continue;
    const d = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height * 0.6));
    if (d < near) {
      near = d;
      best = [x, y];
    }
  }
}
return best;
