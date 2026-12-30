// One tooltip for the whole page. Any element with a `data-tip` attribute
// gets it: after a short delay on pointer hover, at once when a key moves the
// focus to it (not when a closed panel or menu hands the focus back).
// It lives at the end of <body>, so no scrolling box or overflow cuts it,
// and it is kept inside the window (below the element, else above it, else
// beside it for the rail). It never takes the pointer, so it never flickers.
// A finger has no hover: a long press on an element with `data-tip` or `title`
// shows its words, and the press then does not work the element.

const DELAY = 350;
let tip = /** @type {HTMLElement | null} */ (null);
let owner = /** @type {Element | null} */ (null);
let timer = 0;

function ensure() {
  if (tip) return tip;
  tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.id = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  return tip;
}

/**
 * Where a tooltip of this size goes beside the element: below it, else above, the rail's to its right.
 * @param {Element} el
 * @param {number} w
 * @param {number} h
 */
function spot(el, w, h) {
  const r = el.getBoundingClientRect();
  const vw = document.documentElement.clientWidth,
    vh = document.documentElement.clientHeight;
  const gap = 6,
    edge = 6;
  const side = el.getAttribute('data-tip-side') || (el.closest('.rail') ? 'right' : 'below');
  let x, y;
  if (side === 'right' && r.right + gap + w <= vw - edge) {
    x = r.right + gap + 4;
    y = r.top + r.height / 2 - h / 2;
  } else {
    x = r.left + r.width / 2 - w / 2;
    y = r.bottom + gap;
    if (side === 'above' || y + h > vh - edge) y = r.top - gap - h;
    if (y < edge) y = Math.min(vh - edge - h, r.bottom + gap);
  }
  return { x: Math.max(edge, Math.min(x, vw - edge - w)), y: Math.max(edge, Math.min(y, vh - edge - h)) };
}

function place(/** @type {Element} */ el) {
  const t = ensure();
  // Of a page element shown full screen only what is inside it is drawn.
  const home = document.fullscreenElement || document.querySelector('.v3-fs-fallback') || document.body;
  if (t.parentNode !== home) home.append(t);
  const text = el.getAttribute('data-tip') || el.getAttribute('title') || '';
  if (!text) {
    hide();
    return;
  }
  if (t.textContent !== text) t.textContent = text;
  t.hidden = false;
  t.classList.remove('show');
  const { x, y } = spot(el, t.offsetWidth, t.offsetHeight);
  t.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  owner = el;
  el.setAttribute('aria-describedby', 'tooltip');
  requestAnimationFrame(() => {
    if (owner === el && tip) tip.classList.add('show');
  });
}

/** The element's words go with it, where they are the ones shown. */
export function drop(/** @type {Element} */ el) {
  if (owner === el) hide();
}

/** Takes the tooltip down, and one still waiting to show. */
export function hide() {
  clearTimeout(timer);
  timer = 0;
  if (owner) {
    if (owner.getAttribute('aria-describedby') === 'tooltip') owner.removeAttribute('aria-describedby');
    owner = null;
  }
  if (tip) {
    tip.hidden = true;
    tip.classList.remove('show');
  }
}

/**
 * Shows the tooltip again with fresh text (the element's data-tip changed
 * while it is shown, for example "Expand activity" -> "Collapse activity").
 */
export function refresh(/** @type {Element} */ el) {
  if (owner === el) place(el);
}

function tipTarget(/** @type {EventTarget | null} */ target) {
  const node = /** @type {Element | null} */ (target);
  return node && node.closest ? node.closest('[data-tip]') : null;
}

const HOLD = 500;

// The long press. The charts of Usage show their own words at a touch.
function startLongPress() {
  let press = 0,
    from = /** @type {number[] | null} */ (null),
    held = false;
  const stop = () => {
    clearTimeout(press);
    press = 0;
  };
  document.addEventListener(
    'pointerdown',
    (e) => {
      stop();
      held = false;
      if (e.pointerType !== 'touch' || !e.isPrimary) {
        if (!e.isPrimary) from = null;
        return;
      }
      const target = /** @type {Element} */ (e.target);
      const el = target.closest && target.closest('[data-tip], [title]:not([title=""])');
      if (!el || el.closest('.v3u-svg, input, textarea, select')) return;
      from = [e.clientX, e.clientY];
      press = setTimeout(() => {
        if (!el.isConnected) return;
        held = true;
        place(el);
      }, HOLD);
    },
    true,
  );
  document.addEventListener(
    'pointermove',
    (e) => {
      if (press && from && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 10) stop();
    },
    true,
  );
  document.addEventListener('pointerup', stop, true);
  document.addEventListener('pointercancel', stop, true);
  document.addEventListener(
    'contextmenu',
    (e) => {
      if (press || held) e.preventDefault();
    },
    true,
  );
  window.addEventListener(
    'click',
    (e) => {
      if (!held) return;
      held = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
}

const MOVES = /^(Tab|Home|End|Arrow(Up|Down|Left|Right))$/;

// A shown tooltip goes with a press, with Escape and with what moves under it.
function bindDismiss() {
  document.addEventListener('pointerdown', () => hide(), true);
  // a shown tooltip uses the Escape up: what lies under it takes the next one.
  // Not the back button's: Escape on it goes back at once.
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || !owner) return;
      if (!owner.classList.contains('page-back')) e.preventDefault();
      hide();
    },
    true,
  );
  window.addEventListener('blur', hide);
  window.addEventListener('scroll', hide, true);
}

/** Starts the one tooltip: hover, the keyboard focus, the long press and Escape. */
export function startTooltips() {
  startLongPress();
  // Whether the last thing done was a key that moves the focus.
  let walking = false;
  document.addEventListener(
    'keydown',
    (e) => {
      walking = MOVES.test(e.key);
    },
    true,
  );
  document.addEventListener(
    'pointerdown',
    () => {
      walking = false;
    },
    true,
  );
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const el = tipTarget(e.target);
    if (el === owner && el) return;
    clearTimeout(timer);
    if (!el) {
      if (owner && !(document.activeElement && owner.contains(document.activeElement) && owner.matches(':focus-visible'))) hide();
      return;
    }
    if (owner) hide();
    timer = setTimeout(() => {
      if (el.isConnected) place(el);
    }, DELAY);
  });
  document.addEventListener('pointerout', (e) => {
    // A lifted finger "leaves": the words stay until the next touch.
    if (e.pointerType === 'touch') return;
    const el = tipTarget(e.target);
    if (!el || (e.relatedTarget && el.contains(/** @type {Node} */ (e.relatedTarget)))) return;
    clearTimeout(timer);
    if (owner === el) hide();
  });
  document.addEventListener('focusin', (e) => {
    const el = tipTarget(e.target);
    if (el && el === e.target && walking && el.matches(':focus-visible')) {
      clearTimeout(timer);
      place(el);
    } else if (owner && !owner.contains(/** @type {Node | null} */ (e.target))) {
      // (A long press gives the pressed element the focus: its words stay.)
      hide();
    }
  });
  document.addEventListener('focusout', (e) => {
    if (owner && owner === e.target) hide();
  });
  bindDismiss();
}
