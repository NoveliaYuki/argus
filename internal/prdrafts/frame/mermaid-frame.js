// The diagram frame of the PR previews' "Render like GitHub" mode.
//
// This document runs in a sandboxed frame (an opaque origin, no network:
// its Content-Security-Policy allows nothing to be fetched) together with
// the program's own copy of mermaid. The page sends it one diagram's
// source and the colour scheme; it draws the diagram here, inside the
// frame, and answers only with its height (or a short error text). Nothing
// it draws ever reaches the page.
(function () {
  'use strict';
  var parentWin = window.parent;
  var root = /** @type {HTMLElement} */ (document.getElementById('diagram'));
  var count = 0;
  var lastHeight = -1;
  var FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif';

  function post(msg) {
    // The page checks that the message comes from this frame; the frame's
    // origin is opaque, so "*" is the only target that reaches it. Only
    // numbers and a short text are ever sent.
    parentWin.postMessage(msg, '*');
  }

  function measure() {
    var h = Math.ceil(root.getBoundingClientRect().height);
    if (h !== lastHeight) {
      lastHeight = h;
      post({ type: 'size', height: h });
    }
  }

  // The page sends the colours of its own tokens (resolved, as #rrggbb);
  // anything else is ignored. The diagram is drawn with them, so it sits
  // on the app's surfaces in both themes.
  var HEX = /^#[0-9a-f]{6}$/i;
  function clean(p) {
    var out = {};
    var keys = ['bg', 'text', 'muted', 'line', 'fill', 'fillAlt', 'accentBorder', 'danger'];
    for (var i = 0; i < keys.length; i++) {
      var v = p && p[keys[i]];
      if (typeof v === 'string' && HEX.test(v)) out[keys[i]] = v;
    }
    return out;
  }

  // The diagram's theme variables: the app's colours when the main ones came,
  // else the font alone.
  function themeVariables(pal) {
    if (!(pal.bg && pal.text && pal.line && pal.fill)) return { fontFamily: FONT };
    var border = pal.accentBorder || pal.line;
    var alt = pal.fillAlt || pal.fill;
    return {
      fontFamily: FONT,
      background: pal.bg,
      mainBkg: pal.fill,
      primaryColor: pal.fill,
      primaryTextColor: pal.text,
      primaryBorderColor: border,
      secondaryColor: alt,
      tertiaryColor: alt,
      lineColor: pal.muted || pal.line,
      textColor: pal.text,
      nodeBorder: border,
      clusterBkg: alt,
      clusterBorder: pal.line,
      edgeLabelBackground: pal.bg,
      titleColor: pal.text,
      noteBkgColor: alt,
      noteTextColor: pal.text,
      noteBorderColor: pal.line,
      errorBkgColor: pal.fill,
      errorTextColor: pal.danger || pal.text,
    };
  }

  function settings(dark, vars) {
    return {
      startOnLoad: false,
      securityLevel: 'strict',
      theme: vars.background ? 'base' : dark ? 'dark' : 'default', // 'base' only with the app's colours
      darkMode: dark,
      look: 'classic', // GitHub's look: flat shapes, no shadows
      fontFamily: FONT,
      maxTextSize: 50000,
      maxEdges: 2000,
      // Labels may never bring images or other things that load: the
      // frame's policy would block them, but they are not even asked for.
      dompurifyConfig: {
        FORBID_TAGS: [
          'style',
          'img',
          'image',
          'picture',
          'source',
          'video',
          'audio',
          'track',
          'iframe',
          'object',
          'embed',
          'link',
          'meta',
          'base',
          'form',
          'input',
        ],
        FORBID_ATTR: ['src', 'srcset', 'background', 'poster', 'action', 'formaction'],
      },
      // Settings a diagram's own %%{init}%% directive may not change.
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'dompurifyConfig'],
      themeVariables: vars,
    };
  }

  function render(code, scheme, palette) {
    var dark = scheme !== 'light';
    var pal = clean(palette);
    var vars = themeVariables(pal);
    if (vars.background) {
      document.documentElement.style.background = pal.bg;
      document.documentElement.style.color = pal.text;
    }
    document.documentElement.setAttribute('data-scheme', dark ? 'dark' : 'light');
    window.mermaid.initialize(settings(dark, vars));
    count += 1;
    var id = 'diagram-' + count;
    return window.mermaid.render(id, code).then(
      function (out) {
        root.innerHTML = out.svg;
        lastHeight = -1;
        measure();
      },
      function (err) {
        // Mermaid may leave a half-drawn element behind.
        var left = document.getElementById('d' + id);
        if (left) left.remove();
        root.textContent = '';
        var text = String((err && err.message) || err || 'The diagram could not be drawn.');
        post({ type: 'error', message: text.slice(0, 600) });
      },
    );
  }

  var busy = Promise.resolve();
  window.addEventListener('message', function (e) {
    if (e.source !== parentWin) return;
    var m = e.data;
    if (!m || m.type !== 'render' || typeof m.code !== 'string' || m.code.length > 50000) return;
    busy = busy.then(function () {
      return render(m.code, m.scheme, m.palette);
    });
  });

  if (typeof ResizeObserver === 'function') {
    // (Not before there is a drawing: an empty frame's height is not its size.)
    new ResizeObserver(function () {
      if (root.firstChild) measure();
    }).observe(root);
  }
  window.addEventListener('resize', measure);
  post({ type: 'ready', ok: typeof window.mermaid === 'object' });
})();
