// A link that offers a download (the container log) is saved by the app
// (download.go): the window's web view saves nothing of the app's own scheme.
window.addEventListener(
  'click',
  function (e) {
    const link = e.target instanceof Element && /** @type {HTMLAnchorElement | null} */ (e.target.closest('a[download]'));
    if (!link) return;
    e.preventDefault();
    window.mygo.call('Downloads.Save', link.href);
  },
  true,
);
