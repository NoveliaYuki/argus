// The page's theme, set before the first paint. A classic
// script loaded first in <head>, without defer: it runs before any
// stylesheet applies and before <body> exists, so the very first paint
// already has the right colours.
//
// The appearance comes from, the first that is set:
//   1. the browser's own choice in Preferences (localStorage
//      "agent-monitor.theme": "dark", "light" or "system", as JSON, the
//      way app/util.js keeps every setting);
//   2. the configuration's ui.theme, which the program writes on the root
//      element as data-ui-theme when it serves the page;
//   3. dark.
// "system" follows the operating system (prefers-color-scheme). The
// result is data-theme="dark" or "light" on the root element; the choice
// itself is data-theme-choice. app/appearance.js takes over from here
// (the live system setting, the Preferences panel, a new default).
(function () {
  var root = document.documentElement;
  /** @type {Record<string, number>} */
  var ok = { dark: 1, light: 1, system: 1 };
  var choice = /** @type {string | null} */ (null);
  try {
    var v = JSON.parse(/** @type {string} */ (localStorage.getItem('agent-monitor.theme')));
    if (ok[v] === 1) choice = v;
  } catch {
    /* storage unavailable or not JSON: no choice */
  }
  var source = choice ? 'browser' : 'config';
  if (!choice) {
    var d = /** @type {string} */ (root.getAttribute('data-ui-theme'));
    choice = ok[d] === 1 ? d : 'dark';
  }
  var theme = choice;
  if (choice === 'system') {
    theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  root.setAttribute('data-theme', /** @type {string} */ (theme));
  root.setAttribute('data-theme-choice', /** @type {string} */ (choice));
  root.setAttribute('data-theme-from', source);
  var meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.setAttribute('content', /** @type {string} */ (theme));
})();

// The slime engine's files and the modules that draw with it. A page that starts
// in Slimes has them written below, ahead of its modules (deferred, so they run
// in order with them); a Professional one asks for none of them and app/look.js
// fetches them on a change to Slimes.
(function () {
  window.AgentMonitorEngine = {
    ran: {}, // the scripts below that have run, so that app/look.js runs none twice
    written: false, // whether this page has the files below written into it
    // The modules only Slimes draws with, the last one the one that is run.
    modules: ['v3/slime-skin.js', 'v3/slime-still.js', 'app/logo-outfits.js', 'app/slimes-start.js'],
    styles: ['slimes/engine/mascots.css', 'slimes/engine/outfits.css'],
    scripts: [
      'slimes/engine/pictures.js',
      'slimes/engine/mascot-art.js',
      'slimes/engine/mascot-pack.js',
      'slimes/engine/mascot-markup.js',
      'slimes/engine/mascot-motion.js',
      'slimes/engine/mascot-pointer.js',
      'slimes/engine/mascot-jump.js',
      'slimes/engine/mascot-click.js',
      'slimes/engine/mascot-drink.js',
      'slimes/engine/mascots.js',
      'slimes/engine/gl-sample.js',
      'slimes/engine/gl-parts.js',
      'slimes/engine/gl-read.js',
      'slimes/engine/gl-paint.js',
      'slimes/engine/gl-shaders.js',
      'slimes/engine/gl-compose.js',
      'slimes/engine/gl-draw.js',
      'slimes/engine/gl-canvas.js',
      'slimes/engine/gl-take.js',
      'slimes/engine/gl.js',
      'slimes/engine/outfit-pack.js',
      'slimes/engine/outfit-dress.js',
      'slimes/engine/outfit-props.js',
      'slimes/engine/outfit-play.js',
      'slimes/engine/outfits.js',
    ],
  };
})();

// The first response's data block (internal/server/page.go): the
// picture, the theme pack and its id, parsed once for the look bootstrap,
// app/store.js and slimes/engine/mascots.js, which read them instead of
// asking the program.
(function () {
  /** @type {BootData | null} */
  var boot = null;
  try {
    var node = document.getElementById('am-boot');
    if (node) boot = JSON.parse(/** @type {string} */ (node.textContent));
  } catch {
    /* no data block: the page asks for everything */
  }
  window.AgentMonitorBoot = boot && typeof boot === 'object' ? boot : null;
})();

// The page's look, "slimes" or "professional" (Preferences > Appearance,
// localStorage "agent-monitor.look" as JSON), on the root element as
// data-look before the first paint, so no slime is drawn first and hidden
// after. Default: "professional" when no loaded theme pack provides slime
// designs (hasSlimes !== true); "slimes" only when a pack supplies them.
// A browser that chose a view in the old Agents switch
// ("agent-monitor.agents.mode") and has made no choice here keeps it.
// app/look.js takes over from here.
(function () {
  // The look this browser chose, or ''.
  function storedLook() {
    try {
      var v = JSON.parse(/** @type {string} */ (localStorage.getItem('agent-monitor.look')));
      if (v === 'slimes' || v === 'professional') return v;
      var old = JSON.parse(/** @type {string} */ (localStorage.getItem('agent-monitor.agents.mode')));
      return old === 'professional' ? old : '';
    } catch {
      return ''; // storage unavailable or not JSON: the default
    }
  }
  function hasBootSlimes() {
    var boot = window.AgentMonitorBoot;
    return !!(boot && boot.theme && boot.theme.hasSlimes === true);
  }
  var hasSlimes = hasBootSlimes();
  var look = hasSlimes ? storedLook() || 'slimes' : 'professional';
  var drawSlimes = hasSlimes && look !== 'professional';
  document.documentElement.setAttribute('data-look', look);
  // Only the page with data-engine wants the engine's files written.
  var engine = /** @type {NonNullable<Window['AgentMonitorEngine']>} */ (window.AgentMonitorEngine);
  if (drawSlimes && document.currentScript && document.currentScript.hasAttribute('data-engine')) {
    engine.written = true;
    document.addEventListener(
      'load',
      function (e) {
        var node = /** @type {Element} */ (e.target);
        if (node.tagName === 'SCRIPT') engine.ran[/** @type {string} */ (node.getAttribute('src'))] = true;
      },
      true,
    );
    document.write(
      engine.styles
        .map(function (f) {
          return '<link rel="stylesheet" href="' + f + '">';
        })
        .join('') +
        engine.scripts
          .map(function (f) {
            return '<script src="' + f + '" defer></script>';
          })
          .join('') +
        // Run in its place among the deferred scripts: after the engine, before the page's modules.
        engine.modules
          .map(function (f) {
            return '<link rel="modulepreload" href="' + f + '">';
          })
          .join('') +
        '<script type="module" src="' +
        engine.modules[engine.modules.length - 1] +
        '"></script>',
    );
  }
  // The program's preload hints for the slimes' pictures are inert until
  // here: under the Professional look none is fetched.
  var hints = /** @type {HTMLTemplateElement | null} */ (document.getElementById('am-pictures'));
  if (hints && drawSlimes) document.head.appendChild(hints.content.cloneNode(true));
})();

// The power choice (app/power.js, localStorage "agent-monitor.power" as JSON):
// data-power="saver" on the root element while saving, before anything is drawn.
(function () {
  try {
    var v = JSON.parse(/** @type {string} */ (localStorage.getItem('agent-monitor.power')));
    if (v && v.saving) document.documentElement.setAttribute('data-power', 'saver');
  } catch {
    /* storage unavailable or not JSON: full power */
  }
})();

// An installed app (the browser's "standalone" display mode, or iOS's
// navigator.standalone) is marked on the root element as data-standalone, so
// app/mobile.css can dress the status bar's strip.
(function () {
  var on = false;
  try {
    on = !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  } catch {
    /* no media queries: a browser tab */
  }
  if (on) document.documentElement.setAttribute('data-standalone', '');
})();

/**
 * Lifts the veil: <html data-veil> hides the body (index.html) until
 * app/main.js has drawn the whole first view. A page that cannot get there
 * (a failing script, a program that does not answer) must never stay
 * hidden: after a few seconds the veil goes anyway.
 */
window.AgentMonitorUnveil = function () {
  document.documentElement.removeAttribute('data-veil');
};
setTimeout(window.AgentMonitorUnveil, 3500);
