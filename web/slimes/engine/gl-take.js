/*
 * What the canvas needs of a slime before it can show it (part of MascotGL, see
 * gl.js): its reading, and a texture of its size and colours. One slime at a time
 * is read. One picture at a time is painted too, but for a zoom under way, which
 * may have several on their way. Those with the same drawing and state share
 * both.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  if (!doc) return;
  var P = (root.MascotGLParts = /** @type {MascotGLParts} */ (root.MascotGLParts || {}));

  // A texture serves only its own size on screen, but for the noise of measuring
  // it: stretched by even a little, its edges are soft.
  var EXACT = 0.001;
  /** Readings by drawing and state (keyOf in gl-read.js). @type {Map<string, GlReading>} */
  var readings = new Map();
  /** The reading under way. @type {GlJob | null} */
  var job = null;
  var painting = 0;
  // How long painting ahead of a zoom may hold one frame (ms), and what one
  // picture held it for of late: together they say how many may be on their way
  // at once, for all of them may arrive in the same frame.
  var FRAME = 8,
    cost = FRAME / 2;
  // The frame pictures of a zoom last arrived in, and how long they held it.
  var arrivedIn = /** @type {unknown} */ (null),
    spent = 0;

  /** The theme the page is in. */
  function themeNow() {
    return doc.documentElement.getAttribute('data-theme');
  }
  function other(/** @type {string | null} */ theme) {
    return theme === 'light' ? 'dark' : theme === 'dark' ? 'light' : null;
  }
  /**
   * A slime's key with the theme it starts with replaced.
   * @param {GlActor} a
   * @param {string | null} theme
   */
  function keyIn(a, theme) {
    var key = /** @type {string} */ (a.key);
    return theme + key.slice(key.indexOf('|'));
  }
  /** Whether one on the canvas is still in colours the page has left. */
  function stale(/** @type {GlActor} */ a) {
    return a.state === 'gl' && !!a.R && a.R.theme !== themeNow();
  }
  // The reading of the same drawing in the other theme.
  function link(/** @type {GlReading} */ R, /** @type {GlReading} */ twin) {
    R.twin = twin;
    twin.twin = R;
  }

  /**
   * Whether a size on screen is the one a picture was painted for.
   * @param {number} res
   * @param {number} painted
   */
  function exact(res, painted) {
    return Math.abs(res / painted - 1) <= EXACT;
  }
  /**
   * A reading's texture for a canvas at exactly this size.
   * @param {GlReading} R
   * @param {GlSurface} surface
   * @param {number} res
   * @returns {GlTexture | null}
   */
  function textureOf(R, surface, res) {
    for (var i = 0; i < R.textures.length; i++) {
      var T = R.textures[i];
      if (T.surface === surface && exact(res, T.res)) return T;
    }
    return null;
  }
  /**
   * One of another size: good enough for a slime out of sight, which is painted
   * at its own size once it is back.
   * @param {GlReading} R
   * @param {GlSurface} surface
   * @returns {GlTexture | null}
   */
  function anyOf(R, surface) {
    return (
      R.textures.find(function (T) {
        return T.surface === surface;
      }) || null
    );
  }
  /**
   * Leaves out the textures of a canvas that lost its context.
   * @param {GlSurface} s
   */
  function forgetTextures(s) {
    readings.forEach(function (R) {
      R.textures = R.textures.filter(function (T) {
        return T.surface !== s;
      });
    });
  }

  /** The clock of a movement the drawing did not have when it was taken. @type {GlClock} */
  var STILL = { name: '', paused: true, time: 0, start: 0, rate: 1, delay: 0, duration: 1, period: 1, iterations: 1, fill: 'both' };
  /**
   * The canvas takes the slime over, its movements where they are now.
   * @param {GlActor} a
   * @param {GlReading} R
   * @param {GlTexture} T
   */
  function take(a, R, T) {
    var again = a.state === 'gl';
    a.T = T;
    a.res = T.res;
    R.used = T.used = performance.now();
    P.stats.bakes++;
    // Already on the canvas, only painted anew at another size: its clocks stay.
    // The drawing no longer says when its movements began.
    if (again && a.R === R) return;
    // Its key starts with the colours it is in.
    if (again && a.R && a.R.theme !== R.theme) a.key = keyIn(a, R.theme);
    // One held still while it waited goes on from where it stood.
    P.unhold(a);
    var roots = P.rootsOf(a.el),
      saved = again ? a.saved : P.clocksOf(roots),
      els = P.elementsOf(roots);
    var at = function (/** @type {number[] | undefined} */ p) {
      return /** @type {Element} */ (p && els[p[0]] && els[p[0]][p[1]]);
    };
    a.clocks = R.clocks.map(function (c) {
      var k = saved.get(at(c.at));
      return (k && k[c.name]) || STILL;
    });
    a.els = R.nodes.map(function (n) {
      return at(n.at) || null;
    });
    a.shown = [];
    a.saved = saved;
    a.R = R;
    a.world = R.nodes.map(function () {
      return P.ID.slice();
    });
    a.alpha = R.nodes.map(function () {
      return 1;
    });
    a.local = R.nodes.map(function (n) {
      return (n.base || P.ID).slice();
    });
    if (!again) {
      a.lean = null;
      P.hide(a, true);
      a.hooks.take();
      a.state = 'gl';
    }
    P.changed = /** @type {GlSurface} */ (a.surface).moved = true;
    // Its drawing is covered from this frame on: the canvas shows it in the same one.
    P.poke();
  }

  function piece(/** @type {number} */ from) {
    var held = performance.now() - from;
    P.stats.holdMs += held;
    P.stats.holdMax = Math.max(P.stats.holdMax, held);
    return held;
  }

  // Puts a painted picture on the graphics processor.
  function upload(/** @type {GlSurface} */ surface, /** @type {GlAtlas} */ atlas, /** @type {number} */ res) {
    var gl = surface.gl,
      tex = /** @type {WebGLTexture} */ (gl.createTexture());
    P.bind(surface, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas.picture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    atlas.picture.removeAttribute('src');
    return {
      tex: tex,
      places: atlas.places,
      bytes: atlas.width * atlas.height * 4,
      res: res,
      fine: atlas.fine,
      surface: surface,
      used: performance.now(),
    };
  }
  // Those of a zoom that arrive together are put on the graphics processor over
  // as many frames as it takes for none of them to pass FRAME.
  function inTurn(/** @type {() => number} */ put) {
    var frame = doc.timeline.currentTime;
    if (frame !== arrivedIn) {
      arrivedIn = frame;
      spent = 0;
    }
    if (spent && spent + cost > FRAME)
      root.requestAnimationFrame(function () {
        inTurn(put);
      });
    else spent += put();
  }
  // Paints a reading's parts at `res` and puts them on the graphics
  // processor, then lets the slime have them; `spare` ones are only kept.
  /**
   * @param {GlActor} a
   * @param {GlReading} R
   * @param {number} res
   * @param {boolean} spare
   * @param {number} [real] when `res` is painted ahead of a zoom: its size on screen
   *   at the look that asked, painted instead if `res` cannot be
   */
  function paint(a, R, res, spare, real) {
    var token = a.token,
      surface = /** @type {GlSurface} */ (a.surface),
      began = performance.now(),
      again = !spare && a.state === 'gl';
    a.painting = true;
    painting++;
    if (real) R.coming = true;
    var made = P.paintAtlas(R, res),
      built = performance.now() - began;
    // How long it held the page; nothing where nobody wants it any more.
    var land = function (/** @type {GlAtlas} */ atlas) {
      a.painting = false;
      painting--;
      if (real) R.coming = false;
      if (!P.actors.has(a.el) || surface.lost) return 0;
      var from = performance.now(),
        T = upload(surface, atlas, res);
      R.textures.push(T);
      var held = piece(from);
      cost = Math.max(built + held, cost * 0.8);
      // The others of its design take it, and the next is started, at once.
      if (real) P.soon();
      if (again) {
        P.stats.repaints++;
        P.stats.repaintMs += performance.now() - began;
      }
      // Not one of the colours the page has left meanwhile.
      if (!spare && a.token === token && R.theme === themeNow()) take(a, R, T);
      P.run();
      return held;
    };
    made.then(
      function (atlas) {
        if (!real) land(atlas);
        else
          inTurn(function () {
            return land(atlas);
          });
      },
      function (e) {
        a.painting = false;
        painting--;
        if (real) R.coming = false;
        // A try ahead of a zoom costs nobody anything: the real size is next.
        if (real) return missed(a, R, res, real, token, e);
        P.stats.failed++;
        if (spare) R.failed = true;
        else fails(a, e, token);
      },
    );
  }
  // How long after a failed try ahead another is left (ms).
  var AFRESH = 500;
  // A try ahead at `res` failed, which the counts say with why: the size on
  // screen then, and no size ahead of it is asked for until the zoom rests. When
  // that does not fit a texture either, what it shows stays until the zoom rests;
  // after any other failure it is tried again a moment later.
  function missed(
    /** @type {GlActor} */ a,
    /** @type {GlReading} */ R,
    /** @type {number} */ res,
    /** @type {number} */ real,
    /** @type {number} */ token,
    /** @type {any} */ e,
  ) {
    var why = String((e && e.message) || e);
    P.stats.missed[why] = (P.stats.missed[why] || 0) + 1;
    // Handed back or read anew meanwhile: nothing is known of what it needs now.
    if (a.token !== token) return;
    if (res > real) {
      a.aheadFailed = true;
      paint(a, R, real, false, real);
    } else if (e && e.tooLarge) a.tooLarge = real;
    else a.after = performance.now() + AFRESH;
  }
  // This one stays a drawing.
  function fails(/** @type {GlActor} */ a, /** @type {unknown} */ e, /** @type {number} */ token) {
    a.failed = String((e && /** @type {Error} */ (e).message) || e);
    // One handed back meanwhile may be held again since: it is not coming.
    if (a.token === token) P.give(a);
    else P.unhold(a);
  }

  // Ends the reading under way, its copy taken off the page.
  function drop(/** @type {GlJob} */ was) {
    was.bench.forEach(function (n) {
      n.remove();
    });
    if (!was.base) was.a.painting = false;
    job = null;
  }
  /**
   * Ends the reading under way: that of one slime, or whichever it is.
   * @param {GlActor} [a]
   */
  function stopReading(a) {
    if (job && (!a || job.a === a)) drop(job);
  }

  // The other theme's waits while anything on the page does.
  function idle() {
    return !job || (!!job.base && !!P.waiting);
  }
  /** One piece of the reading under way. */
  function work() {
    if (idle()) return;
    var now = /** @type {GlJob} */ (job),
      a = now.a,
      began = performance.now(),
      step;
    if (a.token !== now.token || !a.el.isConnected) {
      drop(now);
      return;
    }
    P.until = began + P.SLICE;
    try {
      step = now.gen.next();
    } catch (e) {
      P.stats.failed++;
      drop(now);
      if (now.base) now.base.failed = true;
      else fails(a, e, a.token);
      return;
    }
    piece(began);
    if (!step.done) return;
    drop(now);
    readings.set(now.key, step.value);
    if (now.base) link(now.base, step.value);
    // The other theme's can wait for its turn to be painted (ahead).
    if (!now.base || !painting) paint(a, step.value, now.res, !!now.base);
  }

  // Starts reading `a` for the theme; `base`: the reading it is to be the twin of.
  function begin(
    /** @type {GlActor} */ a,
    /** @type {string} */ key,
    /** @type {number} */ res,
    /** @type {string | null} */ theme,
    /** @type {GlReading | null} */ base,
  ) {
    // The other theme's is read beside: its slime is painted as ever meanwhile.
    if (!base) a.painting = true;
    var bench = P.benchOf(a.el, theme);
    job = { a: a, token: a.token, key: key, res: res, bench: bench, gen: P.read(a, bench), base: base };
  }

  // The reading of a slime's drawing, when there is one. One still a drawing is known by its key.
  function readingOf(/** @type {GlActor} */ a) {
    if (stale(a)) return turnedReading(a);
    if (a.state === 'gl') return a.R;
    if (!a.key) a.key = P.keyOf(a);
    return readings.get(a.key) || null;
  }
  // The one in the page's colours for a slime the canvas has in others.
  function turnedReading(/** @type {GlActor} */ a) {
    var R = /** @type {GlReading} */ (a.R),
      theme = themeNow();
    if (R.twin && R.twin.theme === theme) return R.twin;
    return readings.get(keyIn(a, theme)) || null;
  }
  // How far a picture may be enlarged while its own size is painted.
  var STRETCH = 1.4;
  // A zoom under way: how far it may enlarge a picture before one is painted for
  // it, and how far ahead of the zoom that one is painted.
  var OUTGROWN = 1.25,
    AHEAD = 1.5;
  // Of the pictures that hold enough, the one nearest in size.
  function nearest(/** @type {GlTexture[]} */ list, /** @type {number} */ res) {
    var best = /** @type {GlTexture | null} */ (null);
    list.forEach(function (T) {
      if (!best || Math.abs(Math.log(T.res / res)) < Math.abs(Math.log(best.res / res))) best = T;
    });
    return best;
  }
  /**
   * The zoom under way goes past what the slime's picture holds: it takes one of
   * its design that holds enough, or has one painted.
   * @param {GlActor} a
   * @param {number} now its size on screen
   * @param {number} next the size it is asked for: `now`, or what it will be at the next look
   * @param {number} room how far the zoom can still grow from `now`, as a factor
   */
  function sharpen(a, now, next, room) {
    var res = a.aheadFailed ? now : next;
    var holds = function (/** @type {GlTexture} */ T) {
      return T.surface === a.surface && T.res * T.fine * OUTGROWN >= res;
    };
    if (holds(/** @type {GlTexture} */ (a.T))) return;
    var R = /** @type {GlReading} */ (a.R),
      T = nearest(R.textures.filter(holds), res);
    if (T) take(a, R, T);
    else if (!R.coming && oneMore() && !(now >= a.tooLarge) && !(performance.now() < a.after))
      paint(a, R, res * Math.max(1, Math.min(AHEAD, (room * now) / res)), false, now);
  }
  // Whether one more picture may be on its way.
  function oneMore() {
    return !painting || (painting + 1) * cost <= FRAME;
  }
  /**
   * The picture of this design nearest in size that holds enough for `res`: what
   * a slime new to a crowded diagram shows until one of its own size is painted.
   * @param {GlReading} R
   * @param {GlSurface} surface
   * @param {number} res
   * @returns {GlTexture | null}
   */
  function standIn(R, surface, res) {
    return nearest(
      R.textures.filter(function (T) {
        return T.surface === surface && T.res * STRETCH >= res;
      }),
      res,
    );
  }
  // A drawing still in a transition is not read or taken: it is asked again shortly.
  function moving(/** @type {GlActor} */ a) {
    if (a.state === 'gl' || !P.unsettled(P.rootsOf(a.el))) return false;
    a.quiet = performance.now() + 150;
    return true;
  }
  // Outside a zoom (sharpen) one painting at a time and one reading, side by
  // side: a reading takes many frames, and a design already read must not wait
  // for it. The reading of the
  // other theme (ahead) does not count: it gives way to one that is wanted now.
  function busy(/** @type {GlReading | null} */ R) {
    return painting > 0 || (!R && !!job && !job.base);
  }
  /**
   * Gets the slime what it needs to be painted at `res`: at once when another
   * of the same drawing has it, else by painting or reading.
   * @param {GlActor} a
   * @param {number} res
   * @returns {boolean} whether it has to wait for its turn
   */
  function serve(a, res) {
    // Its key is read from a drawing at rest.
    if (!a.key && moving(a)) return false;
    var R = readingOf(a),
      T = R && pictureFor(a, R, res);
    // Before anything is asked of the page: many may be waiting, every frame.
    if (!T && busy(R)) return true;
    if (moving(a)) return false;
    if (T) take(a, /** @type {GlReading} */ (R), T);
    else make(a, R, res);
    return false;
  }
  // The picture the slime can have now: of its size, or for one new to a
  // crowded diagram the design's last.
  function pictureFor(/** @type {GlActor} */ a, /** @type {GlReading} */ R, /** @type {number} */ res) {
    var s = /** @type {GlSurface} */ (a.surface),
      T = textureOf(R, s, res);
    return T || ((a.state !== 'gl' || stale(a)) && P.crowded(a) ? standIn(R, s, res) : null);
  }
  // Paints it from the reading there is, or else reads it first.
  function make(/** @type {GlActor} */ a, /** @type {GlReading | null} */ R, /** @type {number} */ res) {
    if (a.state !== 'gl') a.state = 'baking';
    if (R) return paint(a, R, res, false);
    stopReading();
    var theme = themeNow(),
      key = stale(a) ? keyIn(a, theme) : /** @type {string} */ (a.key);
    begin(a, key, res, theme, null);
  }

  /**
   * With nothing else to do, a slime on the canvas in view gets its pictures
   * in the other theme, so that a change of theme has them at once.
   * @param {GlActor} a
   */
  function ahead(a) {
    if (job || painting) {
      P.stir();
      return;
    }
    var R = /** @type {GlReading} */ (a.R),
      theme = other(themeNow());
    if (!theme || R.failed || R.theme !== themeNow()) return;
    var key = keyIn(a, theme),
      known = !R.twin && readings.get(key);
    if (known) link(R, known);
    if (R.twin) paintTwin(a, R.twin);
    else readTwin(a, R, key, theme);
  }
  function readTwin(/** @type {GlActor} */ a, /** @type {GlReading} */ R, /** @type {string} */ key, /** @type {string} */ theme) {
    if (!a.el.closest('.sl-off') && !P.unsettled(P.rootsOf(a.el))) begin(a, key, a.res, theme, R);
    P.stir();
  }
  function paintTwin(/** @type {GlActor} */ a, /** @type {GlReading} */ twin) {
    if (twin.failed || textureOf(twin, /** @type {GlSurface} */ (a.surface), a.res)) return;
    paint(a, twin, a.res, true);
    P.stir();
  }

  // Whether a slime shows this texture, or would after a change of theme.
  function needed(/** @type {GlReading} */ R, /** @type {GlTexture} */ T) {
    var used = false;
    P.actors.forEach(function (a) {
      if (a.T === T || (a.R && a.R.twin === R && a.surface === T.surface && exact(a.res, T.res))) used = true;
    });
    return used;
  }
  /** Lets go of the readings and textures nobody has used for a while. */
  function sweep() {
    var now = performance.now();
    readings.forEach(function (R, key) {
      R.textures = R.textures.filter(function (T) {
        if (needed(R, T)) {
          T.used = R.used = now;
          return true;
        }
        if (now - T.used < 6000) return true;
        P.letGo(T);
        return false;
      });
      if (!R.textures.length && now - R.used > 12000) {
        if (R.twin && R.twin.twin === R) R.twin.twin = null;
        readings.delete(key);
      }
    });
    // What was sampled is only worth keeping while slimes are being read.
    if (!job && P.sampleCache.size) P.sampleCache.clear();
  }

  /** Whether a slime is being read now. */
  P.reading = function () {
    return !!job;
  };
  P.readings = readings;
  P.themeNow = themeNow;
  P.keyIn = keyIn;
  P.exact = exact;
  P.stale = stale;
  P.textureOf = textureOf;
  P.anyOf = anyOf;
  P.forgetTextures = forgetTextures;
  P.take = take;
  P.stopReading = stopReading;
  P.work = work;
  P.serve = serve;
  P.sharpen = sharpen;
  /** For checks: takes `ms` as what a picture holds a frame for. */
  P.costs = function (/** @type {number} */ ms) {
    cost = ms;
  };
  P.ahead = ahead;
  P.sweep = sweep;
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
