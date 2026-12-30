// A double-click on an empty part of the bar asks the app to fill the screen,
// or to put the window back. Empty is what drags the window (window.css).
//
// MyGo's own script hears a press on a drag area before this one, and at the
// second press of a double-click does what the system's title bar setting says,
// beside the fill. So to it the bar drags nothing (window.css), and a single
// press on it is handed on once more, while the bar's mark is in force: MyGo's
// script drags with that one, and can never meet a second press.
//
// A modal dialog's cover hides the bar from the pointer, and a press drags
// only from inside an element's own box: each open one gets a strip over the
// bar that drags and fills as the bar does, and hands a click to the cover.
// The first click may close the dialog, so the double-click is told by where
// its first press was, and its second press and click reach nothing under the
// cover. A release far from its press ended a drag, and closes nothing.
let onCover = false;
let pressed = [];
let handing = false;

// hand runs f while the bar's own mark is in force.
function hand(f) {
  const root = document.documentElement;
  root.setAttribute('data-argus-hand', '');
  try {
    return f();
  } finally {
    root.removeAttribute('data-argus-hand');
  }
}

// drags tells an empty part of the bar.
function drags(t) {
  return (
    t instanceof Element &&
    hand(function () {
      return getComputedStyle(t).getPropertyValue('--app-region').trim() === 'drag';
    })
  );
}

window.addEventListener(
  'mousedown',
  function (e) {
    if (handing) {
      // MyGo's script has had it, and it is for nothing else.
      e.stopImmediatePropagation();
      return;
    }
    if (e.button !== 0 || !drags(e.target)) return;
    e.preventDefault();
    if (e.detail === 2) return;
    handing = true;
    hand(function () {
      /** @type {EventTarget} */ (e.target).dispatchEvent(
        new MouseEvent('mousedown', {
          bubbles: true,
          cancelable: true,
          view: window,
          detail: 1,
          button: 0,
          buttons: 1,
          clientX: e.clientX,
          clientY: e.clientY,
          screenX: e.screenX,
          screenY: e.screenY,
        }),
      );
    });
    handing = false;
  },
  true,
);

new MutationObserver(function (changes) {
  changes.forEach(function (c) {
    const d = c.target;
    if (!(d instanceof HTMLDialogElement) || !d.matches(':modal') || d.querySelector(':scope > .argus-cover')) return;
    const strip = d.appendChild(document.createElement('div'));
    strip.className = 'argus-cover';
    strip.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!(Math.hypot(e.screenX - pressed[0], e.screenY - pressed[1]) > 4)) d.click();
    });
  });
}).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['open'] });

window.addEventListener(
  'mousedown',
  function (e) {
    if (e.detail < 2) {
      onCover = e.target instanceof Element && e.target.classList.contains('argus-cover');
      pressed = [e.screenX, e.screenY];
    } else if (onCover) {
      // Not the immediate stop: what else listens for the press here still does.
      e.preventDefault();
      e.stopPropagation();
    }
  },
  true,
);

window.addEventListener(
  'click',
  function (e) {
    if (!onCover || e.detail < 2) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  },
  true,
);

window.addEventListener(
  'dblclick',
  function (e) {
    const t = e.target instanceof Element ? e.target : null;
    if (e.button !== 0 || !t || (!onCover && !drags(t))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    window.mygo.call('Filling.Toggle');
  },
  true,
);
