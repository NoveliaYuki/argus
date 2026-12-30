/*
 * The canvases of the slimes (part of MascotGL, see gl.js): one over a diagram, or
 * about one slime, with its context, its place in the page and what may move it.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  if (!doc) return;
  var P = (root.MascotGLParts = /** @type {MascotGLParts} */ (root.MascotGLParts || {}));

  /** The canvases by the element each is in. @type {Map<Element, GlSurface>} */
  var surfaces = new Map();
  P.supported = !!root.WebGL2RenderingContext;

  function unspun(/** @type {GlSurface} */ s) {
    if (s.diagram && s.host) s.host.removeAttribute('data-spun');
  }

  function contextOf(/** @type {HTMLCanvasElement} */ canvas) {
    return canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });
  }
  // Its slimes are drawings while the context is lost; what was painted went with it.
  function heed(/** @type {GlSurface} */ s) {
    s.canvas.addEventListener('webglcontextlost', function (e) {
      if (s.released) return; // let go of on purpose
      e.preventDefault();
      s.lost = true;
      unspun(s);
      P.stats.lost++;
      P.actors.forEach(function (a) {
        if (a.surface !== s) return;
        P.give(a);
        a.R = a.T = null;
      });
      P.forgetTextures(s);
    });
    s.canvas.addEventListener('webglcontextrestored', function () {
      s.lost = !P.setup(s);
      s.moved = true;
      P.changed = true;
      P.stir();
      P.run();
    });
  }
  // In a diagram the canvas stands right over the world of its cards; else after
  // the slime and its props.
  function put(/** @type {GlSurface} */ s) {
    var host = /** @type {HTMLElement} */ (s.host),
      el = s.around;
    if (!el) {
      var world = host.querySelector('.ag-world');
      host.insertBefore(s.canvas, world ? world.nextSibling : null);
      return;
    }
    var after = el.nextElementSibling;
    host.insertBefore(s.canvas, after && after.classList.contains('mo-props') ? after.nextSibling : el.nextSibling);
  }

  /**
   * The canvas of a slime's place: over the whole diagram, or about one slime (the
   * logo, in its bar). Made when there is none yet.
   * @param {HTMLElement} el
   * @returns {GlSurface | null} null without WebGL2
   */
  function surfaceFor(el) {
    if (!P.supported) return null;
    var cv = /** @type {HTMLElement | null} */ (el.closest('.ag-cv')),
      host = cv || el.parentElement;
    if (!host) return null;
    var s = kept(host, el);
    if (s) return s;
    var canvas = doc.createElement('canvas');
    canvas.className = 'm-gl-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    s = /** @type {GlSurface} */ (
      /** @type {Partial<GlSurface>} */ ({
        host: host,
        canvas: canvas,
        gl: contextOf(canvas),
        diagram: !!cv,
        around: cv ? null : el,
        lost: false,
        badges: [],
        badgesAt: 0,
        was: '',
        drew: false,
        moved: true,
      })
    );
    if (!s.gl || !P.setup(s)) {
      giveUp();
      return null;
    }
    heed(s);
    put(s);
    surfaces.set(host, s);
    follow(s);
    return s;
  }

  // Slimes are where they were until something about them is placed anew: in a
  // diagram its cards, its zoom, its size; the logo by its slot and by the bar
  // the slot stands in, whose padding counts too (not told by its own style: its
  // lean changes that with every move of the pointer). Each look at the slimes
  // (gl.js) measures once more, for what this does not hear of.
  function follow(/** @type {GlSurface} */ s) {
    s.watch = new MutationObserver(function (records) {
      // What a drawing moves of its own (the followers of one under the pointer,
      // every frame) places no slime anew.
      if (!s.moved && !records.every(within)) {
        s.moved = true;
        P.poke();
      }
    });
    s.watch.observe(/** @type {HTMLElement} */ (s.host), {
      subtree: s.diagram,
      childList: true,
      attributes: true,
      attributeFilter: s.diagram ? ['style', 'data-skin', 'data-state'] : ['class', 'style'],
    });
    if (!root.ResizeObserver) return;
    // Told before the frame is shown, which already has the new size.
    s.sized = new ResizeObserver(function () {
      s.moved = true;
      P.boost();
      P.stir();
      if (s.drew && s.host && !away(s)) P.draw(s, /** @type {number} */ (doc.timeline.currentTime), 0);
    });
    s.sized.observe(/** @type {HTMLElement} */ (s.host));
    if (!s.around) return;
    s.sized.observe(s.around);
    if (s.around.offsetParent) s.sized.observe(s.around.offsetParent);
  }
  function within(/** @type {MutationRecord} */ r) {
    var over = r.target.parentElement;
    return !!over && !!over.closest('.mascot');
  }
  function unfollow(/** @type {GlSurface} */ s) {
    if (s.watch) s.watch.disconnect();
    if (s.sized) s.sized.disconnect();
  }

  // The canvas a place has already. One about another slime, which is gone and
  // whose place this one has taken, goes first.
  function kept(/** @type {Element} */ host, /** @type {HTMLElement} */ el) {
    var s = surfaces.get(host);
    if (!s || !s.around || s.around === el || P.actors.has(s.around)) return s;
    drop(host, s);
    return undefined;
  }
  // Takes one canvas about a slime off the page, with its context.
  function drop(/** @type {Element} */ host, /** @type {GlSurface} */ s) {
    s.released = true;
    unfollow(s);
    s.canvas.remove();
    surfaces.delete(host);
    P.forgetTextures(s);
    var lose = s.gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    s.host = s.around = null;
  }
  /** Lets go of the canvases about slimes that have gone for good: a page holds only so many. */
  function prune() {
    surfaces.forEach(function (s, host) {
      if (s.around && !s.around.isConnected && !P.actors.has(s.around)) drop(host, s);
    });
  }

  /** Takes every canvas off the page. */
  function removeAll() {
    surfaces.forEach(function (s) {
      unspun(s);
      unfollow(s);
      s.canvas.remove();
    });
    surfaces.clear();
  }
  // Without a context there is no canvas at all: every slime stays a drawing
  // and nothing is asked for again.
  function giveUp() {
    P.supported = false;
    Array.from(P.actors.keys()).forEach(P.forget);
    removeAll();
  }
  /** Takes every canvas off the page for good, with its context, textures and buffers. */
  function releaseAll() {
    var gone = Array.from(surfaces.values());
    gone.forEach(function (s) {
      s.released = true;
    });
    removeAll();
    gone.forEach(function (s) {
      var lose = s.gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      // Its listeners may outlive it a while: they must hold no element.
      s.host = s.around = null;
      s.badges = [];
    });
  }

  /**
   * Whether the place of a canvas is out of sight: it is left as it was drawn.
   * @param {GlSurface} s
   * @returns {boolean}
   */
  function away(s) {
    return !!(/** @type {HTMLElement} */ (s.host).closest('[hidden]'));
  }
  /**
   * Clears a canvas whose slimes have gone. Out of sight nothing is drawn, but a
   * picture of them must not be there on the way back.
   * @param {GlSurface} s
   */
  function tidy(s) {
    if (!s.canvas.isConnected) return;
    if (!away(s)) P.draw(s, /** @type {number} */ (doc.timeline.currentTime), 0);
    else if (!P.holds(s) && !s.lost) {
      s.gl.clear(s.gl.COLOR_BUFFER_BIT);
      s.drew = false;
    }
  }

  P.surfaces = surfaces;
  P.surfaceFor = surfaceFor;
  P.prune = prune;
  P.removeAll = removeAll;
  P.releaseAll = releaseAll;
  P.away = away;
  P.tidy = tidy;
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
