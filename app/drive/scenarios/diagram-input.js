// Input made in the page on the Agents diagram, as window.__cv: for the scripts
// that measure or picture it without the drive's pointer.
const cv = () => document.querySelector('.ag-cv');
/** Where the middle of the diagram's view is. */
const mid = () => {
  const r = cv().getBoundingClientRect();
  return [r.x + r.width / 2, r.y + r.height / 2];
};
/** A pointer event of the first button at (x, y); `more` adds to what it says. */
const point = (type, x, y, more) =>
  cv().dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      clientX: x,
      clientY: y,
      ...more,
    }),
  );
/** A wheel event over the middle of the diagram, or over `at`. */
const wheel = (how, [x, y] = mid()) =>
  cv().dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: x, clientY: y, ...how }));
window.__cv = { mid, point, wheel };
return 'diagram input ready';
