// What shows of the page's focus: the element that has it, whether the skip
// link matches :focus and :focus-visible, where the link is (above 0 it is off
// the window), every element that draws a ring, and the tips, the freshness
// table and the map's hints that show.
const link = document.querySelector('.skip-link');
const name = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : e.classList[0] ? '.' + e.classList[0] : '');
const box = link.getBoundingClientRect();
const ringed = [...document.querySelectorAll(':focus-visible, .pr-viewed:focus-within, .theme-card:has(:focus-visible)')].filter((e) => {
  const s = getComputedStyle(e);
  return s.outlineStyle !== 'none' && s.outlineColor !== 'rgba(0, 0, 0, 0)';
});
const tips = [...document.querySelectorAll('#tooltip, .ag-tip, #fresh-pop, .mem-help, .mem-tip')].filter((e) => {
  const s = getComputedStyle(e);
  return !e.hidden && s.visibility === 'visible' && Number(s.opacity) > 0.1 && e.getClientRects().length > 0;
});
return (
  'active=' +
  name(document.activeElement) +
  ' focus=' +
  +link.matches(':focus') +
  ' visible=' +
  +link.matches(':focus-visible') +
  ' shown=' +
  +(box.bottom > 0 && link.matches(':focus')) +
  ' left=' +
  Math.round(box.left) +
  ' top=' +
  Math.round(box.top) +
  ' rings=' +
  ringed.map(name).join() +
  ' tips=' +
  tips.map(name).join()
);
