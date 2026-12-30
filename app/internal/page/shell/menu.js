// What the menus tell the page (internal/menu) is handed on as an event of
// that name on window, which is what the pages listen for.
['argus:preferences', 'argus:refresh', 'argus:back'].forEach(function (name) {
  window.mygo.on(name, function () {
    window.dispatchEvent(new CustomEvent(name));
  });
});
