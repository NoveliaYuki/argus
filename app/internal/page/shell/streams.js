// Android's web view never tells the app that the page closed an event stream,
// and the app would go on reading it. So each stream gets a name, and closing
// it says which (stream.go: Streams.Close). The name begins with this page's
// own, said at once: the app then ends what older pages left open. The page's
// name is when it began, which orders the pages however their words arrive. The
// window keeps the last one, so that a reload is newer even after the clock was
// set back.
(function () {
  const Native = window.EventSource;
  const kept = window.sessionStorage;
  const began = Math.max(Date.now(), Number(kept?.getItem('argus-page')) + 1 || 0);
  kept?.setItem('argus-page', String(began));
  const page = String(began);
  let last = 0;
  window.mygo.call('Streams.Page', page);
  window.EventSource = class extends Native {
    constructor(url, options) {
      const name = page + '-' + ++last;
      const named = new URL(url, location.href);
      named.searchParams.set('argus-stream', name);
      super(named.href, options);
      this.argusName = name;
    }
    close() {
      super.close();
      window.mygo.call('Streams.Close', this.argusName);
    }
  };
})();
