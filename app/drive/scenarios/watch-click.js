// The first coordinator's slime, and what the next click on it starts.
window.__id = document.querySelector('.ag-box[data-type="coordinator"]').dataset.id;
window.__click = null;
document.addEventListener(
  'mousedown',
  (e) => {
    window.__trusted = e.isTrusted;
  },
  { once: true, capture: true },
);
document.addEventListener(
  'mascotclick',
  (e) => {
    const on = /** @type {Element} */ (e.target),
      m = on.closest('.mascot') || on;
    window.__click = { hearts: m.querySelectorAll('.m-heart').length };
  },
  { once: true },
);
return { id: window.__id, hash: location.hash };
