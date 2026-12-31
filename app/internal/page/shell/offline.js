// Asks the app once a second whether the server answers, and loads the page
// when it does. Where the app exposes Server.Get (Android), a minimal URL form
// lets the person configure the monitor server before any connection exists.
(function () {
  let timer = 0;
  let checking = false;
  function stop() {
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
  }
  function ask() {
    stop();
    timer = setTimeout(check, 1000);
  }
  function check() {
    stop();
    if (checking) return;
    checking = true;
    fetch('shell/ready', { cache: 'no-store' }).then(
      function (r) {
        checking = false;
        if (r.ok) location.reload();
        else ask();
      },
      function () {
        checking = false;
        ask();
      },
    );
  }
  function el(tag, props) {
    return Object.assign(document.createElement(tag), props);
  }
  ask();

  const call = window.mygo && typeof window.mygo.call === 'function' ? window.mygo.call.bind(window.mygo) : null;
  if (!call) return;
  call('Server.Get').then(
    function (current) {
      const form = el('form', { className: 'server-form' });
      const label = el('label', { textContent: 'Monitor server', htmlFor: 'server-url' });
      const row = el('div', { className: 'server-row' });
      const input = el('input', {
        id: 'server-url',
        type: 'url',
        autocomplete: 'off',
        autocapitalize: 'off',
        spellcheck: false,
        inputMode: 'url',
        value: typeof current === 'string' ? current : '',
      });
      const button = el('button', { type: 'submit', textContent: 'Save' });
      const err = el('p', { className: 'server-err', hidden: true });
      err.setAttribute('role', 'alert');
      row.append(input, button);
      form.append(label, row, err);
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        err.hidden = true;
        err.textContent = '';
        call('Server.Set', input.value).then(
          function (saved) {
            if (typeof saved === 'string') input.value = saved;
            stop();
            check();
          },
          function (failure) {
            err.textContent = failure instanceof Error ? failure.message : String(failure);
            err.hidden = false;
          },
        );
      });
      document.body.append(form);
    },
    function () {},
  );
})();
