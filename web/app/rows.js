// Where a box that scrolls inside a page ends: after a whole row, not through
// one, where its scroll bar says there is more; a box without a bar ends through
// a row, which says it instead.

/**
 * The max-height that ends `box`, at most `cap` pixels high, after the last of
 * `rows` that fits whole; '' when all fit, or not even one. Rows that are not
 * shown do not count.
 */
export function rowsHeight(box, cap, rows) {
  const top = box.getBoundingClientRect().top - box.scrollTop;
  // What lies under the rows: the lower border and a sideways scrollbar.
  const under = box.offsetHeight - box.clientHeight - parseFloat(getComputedStyle(box).borderTopWidth);
  let end = 0;
  let whole = 0;
  for (const row of rows) {
    if (!row.getClientRects().length) continue;
    end = row.getBoundingClientRect().bottom - top + under;
    if (end > cap + 0.5) break;
    whole = end;
  }
  return end > cap + 0.5 && whole ? whole + 'px' : '';
}

/**
 * The max-height that ends `box`, at most `cap` pixels high, through the middle
 * of the last of `rows` whose middle it can reach; '' when all fit, or not even
 * half of one.
 */
export function cutHeight(box, cap, rows) {
  const top = box.getBoundingClientRect().top - box.scrollTop;
  let end = 0;
  let cut = 0;
  for (const row of rows) {
    if (!row.getClientRects().length) continue;
    const r = row.getBoundingClientRect();
    end = r.bottom - top;
    if (r.top + r.height / 2 - top <= cap) cut = r.top + r.height / 2 - top;
  }
  return end > cap + 0.5 && cut ? cut + 'px' : '';
}
