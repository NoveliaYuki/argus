/**
 * The end of a drag that began with the pointerdown `down` on `el`: `end` is
 * called once, with the event that ended it and whether the drag was broken off.
 * A context menu takes the release with it, so one that opens ends a drag of the
 * mouse; a cancelled one opens nothing, and a finger held still keeps its drag.
 * A web engine that comes late to the release of a mouse button, when one is down
 * again, tells it as a mouseup without a pointerup; left to that, the drag would go
 * on with the next move. (A pointerdown that is prevented has no mouseup: prevent
 * the mousedown instead.)
 */
export function onRelease(el, down, end) {
  const done = (e) => {
    const other =
      e.type === 'contextmenu'
        ? e.defaultPrevented || down.pointerType !== 'mouse'
        : e.type === 'mouseup'
          ? down.pointerType !== 'mouse' || e.button !== down.button
          : e.pointerId !== down.pointerId;
    if (other) return;
    for (const type of OWN) el.removeEventListener(type, done);
    document.removeEventListener('mouseup', done, true);
    window.removeEventListener('contextmenu', done);
    end(e, e.type !== 'pointerup' && e.type !== 'mouseup');
  };
  for (const type of OWN) el.addEventListener(type, done);
  document.addEventListener('mouseup', done, true);
  // Last of all: by then whoever cancels it has done so.
  window.addEventListener('contextmenu', done);
}
const OWN = ['pointerup', 'pointercancel', 'lostpointercapture'];

/**
 * Follows a press of the mouse from its mousedown `down` until that button is up:
 * `end` is then called once, with the mouseup and whether the press is to be
 * answered. It is when the main button alone went down and came up on the same
 * thing, as `same` says of the mouseup, or within 4 px of where it went down; not
 * with Control held, with another button or after a context menu. A press whose
 * release never comes ends unheard with the next one: `end` is then given no
 * event.
 */
export function onPress(down, same, end) {
  let good = down.button === 0 && !down.ctrlKey && !(down.buttons & ~1);
  const stop = () => {
    for (const type of SPOIL) document.removeEventListener(type, spoil, true);
    document.removeEventListener('mouseup', up, true);
  };
  const spoil = (e) => {
    if (e === down) return;
    good = false;
    if (e.type === 'mousedown' && e.button === down.button) {
      stop();
      end(null, false);
    }
  };
  const up = (e) => {
    if (e.button !== down.button) return;
    stop();
    end(e, good && (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 4 || !!same(e)));
  };
  for (const type of SPOIL) document.addEventListener(type, spoil, true);
  document.addEventListener('mouseup', up, true);
}
const SPOIL = ['mousedown', 'contextmenu'];
