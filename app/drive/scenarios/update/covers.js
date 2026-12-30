// The controls the popup about versions lies over and nothing brings out from
// under it: not a scroll, and not a drag of the Agents diagram. Their number is
// left in window.__covered for the scenario to look at.
const box = document.querySelector('#argus-update');
if (!box) return 'no popup';
const popup = box.getBoundingClientRect();
// How far the content around an element can still be scrolled up.
const room = (e) => {
  let left = 0;
  for (let a = e.parentElement; a; a = a.parentElement) {
    const scrolls = a === document.documentElement || /auto|scroll/.test(getComputedStyle(a).overflowY);
    if (scrolls) left += Math.max(0, a.scrollHeight - a.clientHeight - a.scrollTop);
  }
  return left;
};
const hidden = [];
box.style.visibility = 'hidden';
for (const e of document.querySelectorAll('button, a[href], input, select, textarea, summary, [role="button"], [tabindex="0"]')) {
  const r = e.getBoundingClientRect();
  const left = Math.max(r.left, popup.left);
  const right = Math.min(r.right, popup.right);
  const top = Math.max(r.top, popup.top);
  const bottom = Math.min(r.bottom, popup.bottom);
  if (box.contains(e) || right - left < 1 || bottom - top < 1) continue;
  // The diagram and what is on it, and a tall part that shows enough above.
  if (e.closest('.ag-cv') || r.top <= popup.top - 24) continue;
  const at = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
  if (!at || !(at === e || e.contains(at)) || room(e) >= r.bottom - popup.top) continue;
  const name = e.getAttribute('aria-label') || e.textContent.trim().slice(0, 30);
  hidden.push(`${e.tagName.toLowerCase()}.${e.getAttribute('class')} "${name}" at ${Math.round(r.left)},${Math.round(r.top)}`);
}
box.style.visibility = '';
window.__covered = hidden.length;
const at = [popup.left, popup.top, popup.width, popup.height].map(Math.round);
return `popup ${at} over ${hidden.length}: ${hidden.join('; ')}`;
