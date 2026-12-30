/*
 * Drawing a frame (part of MascotGL, see gl.js): the slimes of a canvas one after
 * another, each put together by gl-compose.js, then the spinners and the badges.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  if (!doc) return;
  var P = (root.MascotGLParts = /** @type {MascotGLParts} */ (root.MascotGLParts || {}));

  var UNITS = P.UNITS,
    STRIDE = P.STRIDE,
    compose = P.compose;

  // The unit that has a texture, or gets it: an empty one, else the next in
  // turn that `held` (a bit for each) does not keep for the quads waiting to be
  // drawn. -1 when all are kept.
  function unitOf(/** @type {GlSurface} */ s, /** @type {WebGLTexture} */ tex, /** @type {number} */ held) {
    var n = s.units.indexOf(tex);
    if (n >= 0) return n;
    n = s.units.indexOf(null);
    for (var i = 0; n < 0 && i < UNITS; i++) {
      s.next = (s.next + 1) % UNITS;
      if (!((held >> s.next) & 1)) n = s.next;
    }
    if (n < 0) return n;
    s.units[n] = tex;
    s.gl.activeTexture(s.gl.TEXTURE0 + n);
    s.gl.bindTexture(s.gl.TEXTURE_2D, tex);
    P.stats.binds++;
    return n;
  }
  /** Puts a new texture in reach, to be filled next. */
  P.bind = function (s, tex) {
    unitOf(s, tex, 0);
  };
  /** Deletes a texture nobody uses any more. */
  P.letGo = function (T) {
    var n = T.surface.units.indexOf(T.tex);
    if (n >= 0) T.surface.units[n] = null;
    T.surface.gl.deleteTexture(T.tex);
  };
  // Draws the quads that wait.
  function batch(/** @type {GlSurface} */ s, /** @type {number} */ count) {
    if (!count) return;
    var gl = s.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, s.inst);
    gl.bufferData(gl.ARRAY_BUFFER, s.data.subarray(0, count * STRIDE), gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    P.stats.uploads++;
    P.stats.draws++;
  }

  // Where the canvas and a slime on it are, in its pixels. Read from the page
  // only when something there may have moved (s.moved, set by gl.js) and there is
  // something to draw: at rest a frame reads nothing, nor does one of the bar
  // while its slime is not on the canvas.
  function measure(/** @type {GlSurface} */ s) {
    var canvas = s.canvas;
    s.w = /** @type {HTMLElement} */ (s.host).clientWidth;
    s.h = /** @type {HTMLElement} */ (s.host).clientHeight;
    if (!s.diagram) {
      var el = /** @type {HTMLElement} */ (s.around),
        m = 44;
      s.w = el.offsetWidth + 2 * m;
      s.h = el.offsetHeight + 2 * m;
      var place = el.offsetLeft - m + ',' + (el.offsetTop - m) + ',' + s.w + ',' + s.h;
      if (place !== s.was) {
        s.was = place;
        canvas.style.left = el.offsetLeft - m + 'px';
        canvas.style.top = el.offsetTop - m + 'px';
        canvas.style.width = s.w + 'px';
        canvas.style.height = s.h + 'px';
      }
    }
    s.frame = canvas.getBoundingClientRect();
    s.round = (s.round || 0) + 1;
  }
  function locate(/** @type {GlActor} */ a, /** @type {GlSurface} */ s, /** @type {number} */ k) {
    var r = a.el.getBoundingClientRect(),
      frame = s.frame,
      reach = r.width * 1.5;
    a.round = s.round;
    // Far outside the canvas: nothing to put together.
    a.far =
      !r.width ||
      r.right + reach < frame.left ||
      r.left - reach > frame.right ||
      r.bottom + reach < frame.top ||
      r.top - reach > frame.bottom;
    if (a.far) return;
    a.stands = a.left === r.left && a.top === r.top && a.width === r.width;
    a.left = r.left;
    a.top = r.top;
    a.width = r.width;
    a.x = (r.left - frame.left) * k;
    a.y = (r.top - frame.top) * k;
    a.unit = (r.width / 120) * k;
  }

  // The canvas being drawn and how far it is. One for all frames, so that none makes its own.
  var pass = /** @type {GlPass} */ ({ s: null, k: 1, now: 0, dt: 0, count: 0, held: 0, drawn: 0, any: false });
  function noteTaken(/** @type {GlActor} */ a) {
    if (a.surface === pass.s && a.state === 'gl' && a.R) pass.any = true;
  }
  // How long a slime the page moved is followed closely (ms).
  var HOLD = 300;
  // At rest nothing is drawn faster than every other frame of the screen: what
  // turns fast (a spinner, a pinwheel) takes steps of that pace.
  var QUICKEST = 33;
  function flush(/** @type {GlSurface} */ s) {
    batch(s, pass.count);
    pass.drawn += pass.count;
    pass.count = pass.held = 0;
  }
  // Whether a slime is on this canvas and near its view; where it is has been read then.
  function near(/** @type {GlActor} */ a, /** @type {GlSurface} */ s) {
    if (a.surface !== s || a.state !== 'gl' || !a.R || !a.el.isConnected) return false;
    if (a.round !== s.round) {
      var seen = a.left !== undefined;
      locate(a, s, pass.k);
      // The page moves it: it is followed frame by frame.
      if (seen && !a.far && !a.stands && P.boost) P.boost(HOLD);
    } else a.stands = true;
    return !a.far;
  }
  function drawSlime(/** @type {GlActor} */ a) {
    var s = /** @type {GlSurface} */ (pass.s);
    if (!near(a, s)) return;
    // A picture painted at the screen's own size is copied pixel for pixel
    // while the slime stands still: its box sits on whole pixels.
    var T = /** @type {GlTexture} */ (a.T),
      whole = a.stands && T.fine < 2;
    var slot = unitOf(s, T.tex, pass.held);
    if (slot < 0) {
      flush(s);
      slot = unitOf(s, T.tex, pass.held);
    }
    var before = pass.count,
      x = whole ? Math.round(a.x) : a.x,
      y = whole ? Math.round(a.y) : a.y;
    compose(a, pass, x, y, slot);
    // How long this picture will do, where that is asked (P.peeks) and still open.
    if (s.lasts > QUICKEST) s.lasts = Math.max(QUICKEST, Math.min(s.lasts, P.lasts(a, pass, before, x, y)));
    if (pass.count === before) return;
    pass.held |= 1 << slot;
    s.shown++;
  }

  /**
   * Whether a slime is on this canvas.
   * @param {GlSurface} s
   * @returns {boolean}
   */
  function holds(s) {
    pass.s = s;
    pass.any = false;
    P.actors.forEach(noteTaken);
    pass.s = null; // a canvas let go of is not kept
    return pass.any;
  }
  // Measures the canvas anew when something there may have moved.
  function settle(/** @type {GlSurface} */ s) {
    var dpr = root.devicePixelRatio || 1;
    if (!s.moved && s.dpr === dpr) return;
    s.moved = false;
    s.dpr = dpr;
    measure(s);
  }
  // Whether there is anything to draw, once the canvas is measured.
  function wanted(/** @type {GlSurface} */ s, /** @type {boolean} */ spins) {
    if (!pass.any && !s.drew && !spins) return false;
    if (s.w && s.h) return true;
    s.moved = true;
    return false;
  }
  // The canvas at its size, empty and ready for slimes.
  function clear(/** @type {GlSurface} */ s, /** @type {number} */ W, /** @type {number} */ H) {
    var gl = s.gl,
      canvas = s.canvas;
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    P.stats.passes++;
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(s.prog);
    gl.bindVertexArray(s.vao);
    gl.uniform2f(s.uView, W, H);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  // All of a canvas's slimes, in their order.
  function drawSlimes(/** @type {GlSurface} */ s, /** @type {number} */ k, /** @type {number} */ now, /** @type {number} */ dt) {
    pass.s = s;
    pass.k = k;
    pass.now = now;
    pass.dt = dt;
    pass.count = pass.held = pass.drawn = s.shown = 0;
    s.lasts = P.peeks ? P.AHEAD : 0;
    P.actors.forEach(drawSlime);
    flush(s);
    pass.s = null;
    P.stats.instances = pass.drawn;
  }

  /**
   * Draws what a canvas shows.
   * @param {GlSurface} s
   * @param {number} now ms of the page's timeline
   * @param {number} dt seconds since the last frame; 0 to draw the same moment again
   * @returns {boolean} whether it shows anything
   */
  function draw(s, now, dt) {
    if (s.lost) return false;
    if (!holds(s) && !s.drew && !s.diagram) return false;
    settle(s);
    var spins = spinning(s);
    if (!wanted(s, !!spins)) return false;
    var W = Math.round(s.w * s.dpr),
      H = Math.round(s.h * s.dpr),
      k = s.frame.width ? W / s.frame.width : s.dpr;
    clear(s, W, H);
    drawSlimes(s, k, now, dt);
    spin(s, spins, k, W, H, dt);
    s.drew = pass.drawn > 0 || !!spins;
    if (s.drew) punch(s, k, W, H, now);
    return s.drew;
  }

  function anyInView(/** @type {GlSurface} */ s, /** @type {GlSpinners} */ t) {
    var v = t.view();
    for (var i = 0; i < t.spots.length; i += 3) {
      var x = t.spots[i] * v.k + v.x,
        y = t.spots[i + 1] * v.k + v.y,
        r = t.spots[i + 2] * v.k;
      if (x > -r && y > -r && x < s.w + r && y < s.h + r) return true;
    }
    return false;
  }
  // The spinners the page has for this diagram (MascotGL.spin), when one of them is in view.
  function spinning(/** @type {GlSurface} */ s) {
    var t = s.diagram && P.set.turns ? P.spins.get(/** @type {HTMLElement} */ (s.host)) : null;
    // (With no slime at all nothing would turn them.)
    return t && t.spots.length && P.actors.size && anyInView(s, t) ? t : null;
  }
  // How far they are turned: a turn a second. Held still, they stay as they were.
  function angleOf(/** @type {GlSurface} */ s, /** @type {GlSpinners} */ t, /** @type {number} */ dt) {
    var full = 2 * Math.PI;
    if (P.set.time != null) return ((P.set.time / 1000) * full) % full;
    return t.still() ? s.angle || 0 : ((s.angle || 0) + dt * full) % full;
  }
  // Their places and colour, sent again only when they changed.
  function sendSpots(/** @type {GlSurface} */ s, /** @type {GlSpinners} */ t) {
    var gl = s.gl;
    if (s.spots !== t.spots) {
      s.spots = t.spots;
      gl.bindBuffer(gl.ARRAY_BUFFER, s.spotBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, t.spots, gl.STATIC_DRAW);
      s.tint = null;
    }
    if (s.tint && P.repaint === s.repaint) return;
    s.repaint = P.repaint;
    s.tint = tintOf(t.node);
  }
  function spin(
    /** @type {GlSurface} */ s,
    /** @type {GlSpinners | null} */ t,
    /** @type {number} */ k,
    /** @type {number} */ W,
    /** @type {number} */ H,
    /** @type {number} */ dt,
  ) {
    if (!s.diagram) return;
    var host = /** @type {HTMLElement} */ (s.host);
    // While they are painted here the page's own are not shown.
    if (host.hasAttribute('data-spun') !== !!t) host.toggleAttribute('data-spun', !!t);
    P.stats.turns = t ? t.spots.length / 3 : 0;
    if (!t) return;
    var gl = s.gl,
      v = t.view();
    s.angle = angleOf(s, t, dt);
    // While they turn the picture does not last.
    if (!t.still()) s.lasts = Math.min(s.lasts, QUICKEST);
    gl.useProgram(s.spin);
    gl.bindVertexArray(s.spinVao);
    sendSpots(s, t);
    gl.uniform2f(s.uSpin.view, W, H);
    gl.uniform3f(s.uSpin.world, v.x * k, v.y * k, v.k * k);
    gl.uniform1f(s.uSpin.turn, s.angle);
    gl.uniform4fv(s.uSpin.tint, /** @type {number[]} */ (s.tint));
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, t.spots.length / 3);
    gl.bindVertexArray(s.vao);
    // The clock goes on for them too when no slime is on the canvas just now.
    if (!s.shown) s.shown = 1;
  }
  // The colour a node has, premultiplied.
  function tintOf(/** @type {Element} */ node) {
    var c = root.getComputedStyle(node).color,
      n = (c.match(/[\d.]+(?:e-?\d+)?/g) || []).map(Number);
    var by = /^rgb/.test(c) ? 255 : 1,
      a = n.length > 3 ? n[3] : 1;
    return [(n[0] / by) * a, (n[1] / by) * a, (n[2] / by) * a, a];
  }

  // The badges stand above their cards' slimes.
  function punch(
    /** @type {GlSurface} */ s,
    /** @type {number} */ k,
    /** @type {number} */ W,
    /** @type {number} */ H,
    /** @type {number} */ now,
  ) {
    if (!s.diagram) return;
    if (now - s.badgesAt > 500) {
      s.badgesAt = now;
      s.badges = [].slice.call(/** @type {HTMLElement} */ (s.host).querySelectorAll('.ag-need'));
      s.holes = null;
    }
    if (!s.badges.length) return;
    if (!s.holes || s.holesOf !== s.round) {
      var frame = s.frame;
      s.holesOf = s.round;
      s.holes = s.badges.map(function (n) {
        var r = n.getBoundingClientRect();
        return r.width
          ? [(r.left - frame.left) * k, (r.top - frame.top) * k, (r.right - frame.left) * k, (r.bottom - frame.top) * k, (r.height / 2) * k]
          : null;
      });
    }
    var gl = s.gl;
    gl.useProgram(s.punch);
    gl.uniform2f(s.uView2, W, H);
    gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
    s.holes.forEach(function (h) {
      if (!h) return;
      gl.uniform4f(s.uRect, h[0], h[1], h[2], h[3]);
      gl.uniform1f(s.uRadius, h[4]);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      P.stats.punched++;
    });
  }

  P.holds = holds;
  P.draw = draw;
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
