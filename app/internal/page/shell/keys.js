// The system hands the web view the keyboard as Tab would, with no key pressed,
// which focuses the first thing of the page: the skip link. A focus on it that
// no Tab brought is given back at once. Every other focus is left alone.
(function () {
  const MODIFIERS = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'];
  // A Tab is down; the focus is in a frame, where no key is heard here; the
  // link was given back and nothing pressed since.
  let tab = false,
    framed = false,
    given = false;
  // A key pressed alone, with no modifier held.
  const alone = function (e) {
    return !(e.shiftKey || e.ctrlKey || e.altKey || e.metaKey);
  };
  const link = function (e) {
    return e instanceof Element && e.classList.contains('skip-link');
  };

  function focused(event) {
    const e = event.target;
    if (!link(e) || tab || framed) return;
    event.stopImmediatePropagation();
    given = true;
    e.blur();
  }
  window.addEventListener('focus', focused, true);
  window.addEventListener('focusin', focused, true);

  window.addEventListener(
    'keydown',
    function (e) {
      framed = false;
      if (MODIFIERS.indexOf(e.key) >= 0) return;
      const to = given && e.key === 'Tab' && alone(e) && document.querySelector('.skip-link');
      given = false;
      if (e.key !== 'Tab') return;
      tab = true;
      // Said here, or the Tab would go on from what the page focused by itself
      // meanwhile, as its map at a start.
      if (!to) return;
      to.focus();
      if (document.activeElement === to) e.preventDefault();
    },
    true,
  );
  window.addEventListener(
    'keyup',
    function (e) {
      if (e.key === 'Tab') tab = false;
    },
    true,
  );
  window.addEventListener(
    'pointerdown',
    function (e) {
      tab = framed = false;
      if (link(document.activeElement) && !link(e.target)) /** @type {HTMLElement} */ (document.activeElement).blur();
      given = false;
    },
    true,
  );
  window.addEventListener(
    'blur',
    function (e) {
      if (e.target !== window) return;
      tab = false;
      framed = !!document.activeElement && document.activeElement.tagName === 'IFRAME';
    },
    true,
  );
})();
