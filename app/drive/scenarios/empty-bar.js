// A point of the bar that drags the window: empty, not a control.
// The mark is read as fill.js reads it.
const root = document.documentElement;
root.setAttribute('data-argus-hand', '');
const bar = document.querySelector('.topbar').getBoundingClientRect();
const y = bar.y + bar.height / 2;
for (let x = bar.x + 90; x < bar.right - 20; x += 10) {
  const e = document.elementFromPoint(x, y);
  if (e && getComputedStyle(e).getPropertyValue('--app-region').trim() === 'drag') {
    root.removeAttribute('data-argus-hand');
    return [x, y];
  }
}
root.removeAttribute('data-argus-hand');
return null;
