const drag = (s) => {
  const e = document.querySelector(s);
  if (!e) return 'absent';
  // The mark is read as fill.js reads it.
  document.documentElement.setAttribute('data-argus-hand', '');
  const region = getComputedStyle(e).getPropertyValue('--app-region').trim();
  document.documentElement.removeAttribute('data-argus-hand');
  return region;
};
const box = (s) => {
  const e = document.querySelector(s);
  if (!e) return 'absent';
  const b = e.getBoundingClientRect();
  return [b.left, b.right, b.top, b.bottom].map(Math.round).join(' ');
};
return {
  bar: drag('.topbar'),
  title: drag('.section-head:not([hidden]) .section-title'),
  logo: drag('#logo-slot'),
  live: drag('.tb-btn.live'),
  logoBox: box('#logo-slot .mascot'),
};
