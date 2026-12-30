// Asks the app once a second whether the server answers, and loads the page
// when it does.
(function ask() {
  setTimeout(function () {
    fetch('shell/ready', { cache: 'no-store' }).then(function (r) {
      if (r.ok) location.reload();
      else ask();
    }, ask);
  }, 1000);
})();
