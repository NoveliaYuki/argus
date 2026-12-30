// Where the back button of an opened page stands (bar.mjs with a mouse,
// mobile-pages.mjs with a finger): a round button on the page left of the
// content, over none of it, also when the page is scrolled.

/**
 * An expression for Harness.evaluate: what is wrong with the back button on the
 * page shown, an empty list being good. Scrolls the page and puts it back.
 * @param {number} size the button's, in px
 * @returns {string}
 */
export const backPlace = (size) => `(async () => {
  const b = document.querySelector('.section-head:not([hidden]) .page-back:not([hidden])');
  if (!b) return ['no back button'];
  const bad = [], r = b.getBoundingClientRect(), s = getComputedStyle(b);
  const main = document.getElementById('main').getBoundingClientRect();
  const sec = document.querySelector('.section.is-current');
  if (r.top < document.getElementById('topbar').getBoundingClientRect().bottom) bad.push('it is in the bar');
  if (r.left < main.left) bad.push('it is over the rail');
  if (Math.round(r.width) !== ${size} || Math.round(r.height) !== ${size} || s.borderTopLeftRadius !== '50%') bad.push('not a round button of ${size} px: ' + r.width + 'x' + r.height);
  if (b.querySelector('span').getClientRects().length) bad.push('it shows a word');
  const name = 'Back to ' + b.textContent;
  if (b.getAttribute('aria-label') !== name || b.dataset.tip !== name) bad.push('name or tooltip: ' + b.getAttribute('aria-label') + ' / ' + b.dataset.tip);
  if (document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).closest('.page-back') !== b) bad.push('something lies over it');
  // What paints something and starts inside the page (a ground that runs from edge to edge is not content).
  const covered = () => [...sec.querySelectorAll('*')].filter((n) => {
    const q = n.getBoundingClientRect(), t = getComputedStyle(n);
    if (!q.width || !q.height || t.visibility !== 'visible' || q.left < main.left + 1) return false;
    if (q.left >= r.right || q.right <= r.left || q.top >= r.bottom || q.bottom <= r.top) return false;
    return parseFloat(t.borderLeftWidth) > 0 || t.backgroundColor !== 'rgba(0, 0, 0, 0)' || [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
  }).map((n) => 'over ' + n.tagName + '.' + n.getAttribute('class'));
  bad.push(...covered().slice(0, 3));
  const scrolled = [...sec.querySelectorAll('*')].filter((n) => n.scrollHeight > n.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(n).overflowY)).map((n) => [n, n.scrollTop]);
  for (const [n] of scrolled) n.scrollTop += 200;
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const now = b.getBoundingClientRect();
  if (now.top !== r.top || now.left !== r.left) bad.push('it moves as the page scrolls');
  bad.push(...covered().slice(0, 3));
  for (const [n, at] of scrolled) n.scrollTop = at;
  return bad;
})()`;
