// The middle of the bar's strip while a dialog covers the page: what is there
// is the dialog's, and it drags the window.
const bar = document.querySelector('.topbar').getBoundingClientRect();
const x = bar.x + bar.width / 2,
  y = bar.y + bar.height / 2;
const e = document.elementFromPoint(x, y);
// The mark is read as fill.js reads it.
document.documentElement.setAttribute('data-argus-hand', '');
const drag = e && e.closest('dialog:modal') && getComputedStyle(e).getPropertyValue('--app-region').trim() === 'drag';
document.documentElement.removeAttribute('data-argus-hand');
return drag ? [x, y] : null;
