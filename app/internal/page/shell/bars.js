// The phone draws the window's colour under its status and navigation bars:
// the app is told the colour of the page's top bar, at the start and whenever
// the theme changes (bars.go: Bars.Paint).
(function () {
  const root = document.documentElement;
  let said = '';
  function say() {
    const theme = root.getAttribute('data-theme');
    const bar = document.querySelector('.topbar');
    if (!theme || !bar) return;
    const parts = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(getComputedStyle(bar).backgroundColor);
    if (!parts) return;
    const colour =
      '#' +
      parts
        .slice(1)
        .map(function (n) {
          return Number(n).toString(16).padStart(2, '0');
        })
        .join('');
    if (theme + colour === said) return;
    said = theme + colour;
    window.mygo.call('Bars.Paint', theme, colour);
  }
  new MutationObserver(say).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  // The bar and its stylesheets are there once the page is loaded.
  window.addEventListener('load', say);
})();
