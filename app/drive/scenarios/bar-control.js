// The middle of the first control of the bar that is in view.
for (const e of document.querySelectorAll('.topbar button, .topbar a')) {
  const b = e.getBoundingClientRect();
  if (!b.width || !b.height) continue;
  const x = b.x + b.width / 2,
    y = b.y + b.height / 2;
  if (e.contains(document.elementFromPoint(x, y))) return [x, y];
}
return null;
