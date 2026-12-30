// One short line the app shows over the page: a file was saved or was not, or
// a link could not be opened (notice.go). It goes away by itself.
(function () {
  let line, timer;
  window.mygo.on('argus:notice', function (text) {
    if (!line) {
      line = document.createElement('p');
      line.id = 'argus-notice';
      line.setAttribute('role', 'status');
    }
    line.textContent = String(text);
    document.body.append(line);
    clearTimeout(timer);
    timer = setTimeout(function () {
      line.remove();
    }, 5000);
  });
})();
