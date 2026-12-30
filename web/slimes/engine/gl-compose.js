/*
 * Putting one slime together (part of MascotGL, see gl.js): where each of its
 * movements stands at a moment, and the quads of its parts there.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  if (!doc) return;
  var P = (root.MascotGLParts = /** @type {MascotGLParts} */ (root.MascotGLParts || {}));

  var ID = P.ID,
    mul = P.mul,
    about = P.about,
    STRIDE = P.STRIDE;

  // The moment of a movement at `now` (ms of the page's timeline), from its start;
  // BASE when it does not show then.
  var BASE = -1;
  function momentOf(/** @type {GlClock} */ d, /** @type {number} */ now) {
    var x = (P.set.time != null ? P.set.time : (now - d.start) * d.rate) - d.delay;
    if (x < 0) return d.fill === 'backwards' || d.fill === 'both' ? 0 : BASE;
    if (d.iterations === Infinity || x < d.iterations * d.duration) return x;
    return d.fill === 'forwards' || d.fill === 'both' ? d.iterations * d.duration - 0.001 : BASE;
  }
  // Where a movement is at `now`, written to `at`: an index into its table and the
  // share of the way to the next. False when the element stands at its base.
  var at = { i: 0, k: 0 };
  function phase(/** @type {GlActor} */ a, /** @type {GlTrack<unknown>} */ t, /** @type {number} */ now) {
    var d = a.clocks[t.c],
      n = t.v.length - 1;
    at.i = 0;
    at.k = 0;
    if (d.paused) return true;
    var x = momentOf(d, now);
    if (x === BASE) return false;
    var f = ((x % d.period) / d.period) * n,
      i = Math.min(n - 1, Math.floor(f));
    if (i < 0) return true;
    at.i = i;
    at.k = f - i;
    return true;
  }

  function bezier(/** @type {number} */ x1, /** @type {number} */ y1, /** @type {number} */ x2, /** @type {number} */ y2) {
    return function (/** @type {number} */ x) {
      var lo = 0,
        hi = 1,
        t = x;
      for (var i = 0; i < 20; i++) {
        t = (lo + hi) / 2;
        var v = 3 * t * (1 - t) * (1 - t) * x1 + 3 * t * t * (1 - t) * x2 + t * t * t;
        if (v < x) lo = t;
        else hi = t;
      }
      return 3 * t * (1 - t) * (1 - t) * y1 + 3 * t * t * (1 - t) * y2 + t * t * t;
    };
  }
  var leanEase = bezier(0.3, 0.7, 0.4, 1);
  function turned(/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ deg) {
    var r = (deg * Math.PI) / 180,
      c = Math.cos(r),
      s = Math.sin(r);
    return [c, s, -s, c, x, y];
  }
  // The logo's lean as its transition has it.
  function leanMatrix(/** @type {GlActor} */ a, /** @type {number} */ now) {
    var s = a.el.style;
    var to = a.el.classList.contains('m-leans')
      ? [
          parseFloat(s.getPropertyValue('--m-lean-x')) || 0,
          parseFloat(s.getPropertyValue('--m-lean-y')) || 0,
          parseFloat(s.getPropertyValue('--m-lean-r')) || 0,
        ]
      : [0, 0, 0];
    var l = a.lean;
    if (!l) l = a.lean = { from: to, to: to, v: to, began: 0 };
    if (to[0] !== l.to[0] || to[1] !== l.to[1] || to[2] !== l.to[2]) {
      l.from = l.v;
      l.to = to;
      l.began = now;
    }
    var p = Math.min(1, (now - l.began) / 700),
      k = p < 1 ? leanEase(p) : 1;
    var held = /** @type {NonNullable<typeof l>} */ (l);
    l.v = [0, 1, 2].map(function (i) {
      return held.from[i] + (held.to[i] - held.from[i]) * k;
    });
    return about(turned(l.v[0], l.v[1], l.v[2]), 58.8, 106);
  }
  // Where a node stands that a script of the page moves: read from its style.
  function scripted(/** @type {GlActor} */ a, /** @type {GlNode} */ n, /** @type {HTMLElement} */ el, /** @type {number} */ now) {
    if (n.script === 'lean') return leanMatrix(a, now);
    var s = el.style;
    if (n.script === 'look')
      return [1, 0, 0, 1, parseFloat(s.getPropertyValue('--m-lx')) || 0, parseFloat(s.getPropertyValue('--m-ly')) || 0];
    var m = /translate\(\s*(-?[\d.]+)px,\s*(-?[\d.]+)px\)\s*rotate\((-?[\d.]+)deg\)/.exec(s.transform || '');
    return m ? about(turned(+m[1], +m[2], +m[3]), 58.8, 78) : ID;
  }
  /** The nodes scripted() reads; the body's bob and the followers are not among them. @type {Record<string, boolean>} */
  var SCRIPTED = { look: true, faces: true, lean: true };
  /** What of a node is taken as it is now, not from a movement's table. @type {Record<string, boolean>} */
  var LIVE = { free: true, look: true, faces: true, lean: true };

  // The matrices of a frame are written in place: nothing is made for them.
  function put(/** @type {GlMatrix} */ o, /** @type {GlMatrix} */ m) {
    o[0] = m[0];
    o[1] = m[1];
    o[2] = m[2];
    o[3] = m[3];
    o[4] = m[4];
    o[5] = m[5];
    return o;
  }
  function mulTo(/** @type {GlMatrix} */ o, /** @type {GlMatrix} */ m, /** @type {GlMatrix} */ n) {
    var a = m[0],
      b = m[1],
      c = m[2],
      d = m[3],
      e = m[4],
      f = m[5];
    var g = n[0],
      h = n[1],
      i = n[2],
      j = n[3],
      k = n[4],
      l = n[5];
    o[0] = a * g + c * h;
    o[1] = b * g + d * h;
    o[2] = a * i + c * j;
    o[3] = b * i + d * j;
    o[4] = a * k + c * l + e;
    o[5] = b * k + d * l + f;
    return o;
  }
  function betweenTo(/** @type {GlMatrix} */ o, /** @type {GlMatrix[]} */ v, /** @type {number} */ i, /** @type {number} */ k) {
    var p = v[i],
      q = v[i + 1] || p;
    for (var n = 0; n < 6; n++) o[n] = p[n] + (q[n] - p[n]) * k;
    return o;
  }
  var some = [1, 0, 0, 1, 0, 0],
    back = [1, 0, 0, 1, 0, 0];
  function inverseTo(/** @type {GlMatrix} */ o, /** @type {GlMatrix} */ m) {
    var a = m[0],
      b = m[1],
      c = m[2],
      d = m[3],
      e = m[4],
      f = m[5],
      det = a * d - b * c;
    if (Math.abs(det) < 1e-9) return put(o, ID);
    o[0] = d / det;
    o[1] = -b / det;
    o[2] = -c / det;
    o[3] = a / det;
    o[4] = (c * f - d * e) / det;
    o[5] = (b * e - a * f) / det;
    return o;
  }
  // What of a reading never changes: `as`, for each node, the one whose place it
  // has (itself, or the nearest one above that moves), and `pre` with its base
  // for one that only stands elsewhere.
  function still(/** @type {GlReading} */ R) {
    var same = function (/** @type {GlMatrix} */ m) {
      return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0;
    };
    R.fixed = R.nodes.map(function (n, i) {
      return i && !n.track && (!n.script || n.script === 'bob') ? (n.pre === ID ? n.base : mul(n.pre, n.base)) : null;
    });
    R.as = [];
    R.nodes.forEach(function (n, i) {
      /** @type {number[]} */ (R.as)[i] =
        /** @type {(GlMatrix | null)[]} */ (R.fixed)[i] && same(/** @type {GlMatrix} */ (/** @type {(GlMatrix | null)[]} */ (R.fixed)[i]))
          ? /** @type {number[]} */ (R.as)[n.parent]
          : i;
    });
  }

  // The place of a node by its own movements, put together; false with none to show.
  function tracked(/** @type {GlActor} */ a, /** @type {GlNode} */ n, /** @type {GlMatrix} */ o, /** @type {number} */ now) {
    var any = false;
    if (!n.track) return any;
    for (var t = 0; t < n.track.length; t++) {
      if (!phase(a, n.track[t], now)) continue;
      if (!any) betweenTo(o, n.track[t].v, at.i, at.k);
      else mulTo(o, o, mulTo(some, n.inv, betweenTo(some, n.track[t].v, at.i, at.k)));
      any = true;
    }
    return any;
  }
  // Every node where it stands in its parent now. Returns whether followers are to go after them.
  function moveNodes(/** @type {GlActor} */ a, /** @type {GlReading} */ R, /** @type {number} */ now, /** @type {boolean} */ ahead) {
    var nodes = R.nodes,
      fixed = /** @type {(GlMatrix | null)[]} */ (R.fixed),
      free = false;
    for (var i = 1; i < nodes.length; i++) {
      var n = nodes[i],
        el = a.els[i];
      if (n.script === 'free') free = true;
      if (tracked(a, n, a.local[i], now)) continue;
      // Looked at ahead, what a script or a spring moves stands where it is.
      if (ahead && LIVE[n.script]) continue;
      if (fixed[i] && n.script !== 'bob') continue;
      put(a.local[i], el && SCRIPTED[n.script] ? scripted(a, n, /** @type {HTMLElement} */ (el), now) : n.base);
    }
    return free;
  }
  // The followers go after the body on their springs, which take the body's
  // matrix about the middle of its floor.
  function follow(/** @type {GlActor} */ a, /** @type {GlNode[]} */ nodes, /** @type {number} */ dt) {
    var bob = /** @type {GlMatrix | null} */ (null),
      i;
    for (i = 1; i < nodes.length; i++) if (nodes[i].script === 'bob') bob = a.local[i];
    var springs = a.hooks.follow(bob && about(bob, -58.8, -106), P.set.time != null ? 0 : dt);
    for (i = 1; i < nodes.length; i++) {
      if (nodes[i].script !== 'free') continue;
      for (var j = 0; j < springs.length; j++) {
        if (springs[j].nodes.indexOf(/** @type {Element} */ (a.els[i])) < 0) continue;
        put(a.local[i], ID);
        a.local[i][4] = springs[j].x;
        a.local[i][5] = springs[j].y;
        break;
      }
    }
  }

  // How much of a node shows by its own movements now, written to its place in a.alpha.
  function fade(
    /** @type {GlActor} */ a,
    /** @type {number} */ i,
    /** @type {GlNode} */ n,
    /** @type {GlTrack<number>[]} */ tracks,
    /** @type {number} */ now,
  ) {
    var faded = -1;
    for (var f = 0; f < tracks.length; f++) {
      if (!phase(a, tracks[f], now)) continue;
      var v = tracks[f].v,
        next = v[at.i + 1] === undefined ? v[at.i] : v[at.i + 1],
        here = v[at.i] + (next - v[at.i]) * at.k;
      faded = faded < 0 ? here : (faded * here) / (n.o0 > 0.001 ? n.o0 : 1);
    }
    a.alpha[i] = faded < 0 ? n.opacity : Math.min(1, faded);
  }
  // Every node's matrix on the canvas and its opacity, its parent's before its own.
  function placeNodes(/** @type {GlActor} */ a, /** @type {GlReading} */ R, /** @type {number} */ now) {
    var nodes = R.nodes,
      as = /** @type {number[]} */ (R.as),
      fixed = /** @type {(GlMatrix | null)[]} */ (R.fixed),
      world = a.world;
    for (var i = 1; i < nodes.length; i++) {
      var n = nodes[i];
      if (as[i] === i) {
        var own = fixed[i] || (n.pre === ID ? a.local[i] : mulTo(some, n.pre, a.local[i]));
        mulTo(world[i], world[as[n.parent]], own);
      }
      if (n.fade) fade(a, i, n, n.fade, now);
      else a.alpha[i] = n.opacity;
      a.alpha[i] *= a.alpha[n.parent] * n.still;
    }
  }

  // The first `n` numbers of a list, written at `o`.
  function write(/** @type {Float32Array} */ data, /** @type {number} */ o, /** @type {number[]} */ list, /** @type {number} */ n) {
    for (var t = 0; t < n; t++) data[o + t] = list[t];
  }
  // The shape a part is cut to, of whose tile `cut` is the place, for the quad at `o`.
  function writeCut(/** @type {Float32Array} */ data, /** @type {number} */ o, /** @type {GlMatrix} */ m, /** @type {GlPlace} */ cut) {
    write(data, o + 17, inverseTo(back, m), 6);
    write(data, o + 23, cut.rect, 4);
    write(data, o + 27, cut.uv[0], 4);
  }
  // Which of a part's tiles shows now.
  function tileOf(/** @type {GlActor} */ a, /** @type {number} */ i, /** @type {GlPlace} */ place, /** @type {number} */ now) {
    var part = /** @type {GlReading} */ (a.R).parts[i];
    if (!part.frames) return place.uv[0];
    var shown = phase(a, /** @type {GlTrack<string>} */ (part.track), now);
    a.shown[i] = shown ? Math.min(place.uv.length - 1, at.i + (at.k >= 0.5 ? 1 : 0)) : 0;
    return place.uv[a.shown[i]];
  }
  // Writes the quad of part `i` at `o`; false when nothing of it shows.
  function writePart(
    /** @type {GlActor} */ a,
    /** @type {number} */ i,
    /** @type {Float32Array} */ data,
    /** @type {number} */ o,
    /** @type {number} */ now,
  ) {
    var R = /** @type {GlReading} */ (a.R),
      T = /** @type {GlTexture} */ (a.T),
      as = /** @type {number[]} */ (R.as),
      part = R.parts[i],
      place = T.places[i],
      shape = part.clip >= 0 ? R.parts[part.clip] : null,
      cut = shape && T.places[part.clip];
    if (!place || part.mask || (shape && !cut) || a.alpha[part.node] < 0.004) return false;
    write(data, o, a.world[as[part.node]], 6);
    write(data, o + 6, place.rect, 4);
    write(data, o + 10, tileOf(a, i, place, now), 4);
    data[o + 14] = a.alpha[part.node];
    data[o + 16] = T.fine;
    if (shape) writeCut(data, o, a.world[as[shape.node]], /** @type {GlPlace} */ (cut));
    else data.fill(0, o + 17, o + STRIDE);
    return true;
  }
  // Room for `count` quads, what is written so far kept.
  function makeRoom(/** @type {GlSurface} */ s, /** @type {number} */ count) {
    if (s.data.length >= count * STRIDE) return;
    var more = new Float32Array(count * STRIDE * 2);
    more.set(s.data);
    s.data = more;
  }

  // How long a picture lasts: until a corner of a part is STEP of a canvas pixel
  // from where it was, or a part is FADE more or less solid, or shows another of
  // its pictures. What is looked at is the slime AHEAD ms on, the longest that a
  // picture is kept while anything of it may move.
  var AHEAD = 100,
    STEP = 0.5,
    FADE = 1 / 16;
  // How far the quad at `o` of `p` and of `q` are apart, in steps.
  function apart(/** @type {Float32Array} */ p, /** @type {number} */ o, /** @type {Float32Array} */ q, /** @type {number} */ u) {
    for (var n = 10; n < 14; n++) if (p[o + n] !== q[u + n]) return 2;
    var most = Math.abs(p[o + 14] - q[u + 14]) / FADE;
    for (var c = 0; c < 4; c++) {
      var x = p[o + (c & 1 ? 8 : 6)],
        y = p[o + (c & 2 ? 9 : 7)];
      for (var i = 0; i < 2; i++) {
        var by = (q[u + i] - p[o + i]) * x + (q[u + i + 2] - p[o + i + 2]) * y + q[u + i + 4] - p[o + i + 4];
        most = Math.max(most, Math.abs(by) / STEP);
      }
    }
    return most;
  }
  // The slime composed AHEAD ms on, into places of its own: what it shows stays as it is.
  var aside = /** @type {GlPass} */ ({ s: { data: new Float32Array(STRIDE * 64) }, count: 0 });
  function peek(/** @type {GlActor} */ a, /** @type {GlPass} */ pass, /** @type {number} */ x, /** @type {number} */ y) {
    var real = { local: a.local, world: a.world, alpha: a.alpha, shown: a.shown },
      p = a.peek;
    if (!p || p.local.length !== real.local.length)
      p = a.peek = {
        local: real.local.map(function (m) {
          return m.slice();
        }),
        world: real.world.map(function (m) {
          return m.slice();
        }),
        alpha: real.alpha.slice(),
        shown: [],
      };
    for (var i = 0; i < real.local.length; i++) put(p.local[i], real.local[i]);
    Object.assign(a, p);
    aside.count = 0;
    aside.now = pass.now + AHEAD;
    put_together(a, aside, x, y, 0, true);
    Object.assign(a, real);
  }
  /**
   * How long (ms, AHEAD at the most) what was just composed of one slime stays
   * as good as what would be composed then.
   * @param {GlActor} a
   * @param {GlPass} pass
   * @param {number} from the count of quads before this slime's
   * @param {number} x
   * @param {number} y
   * @returns {number}
   */
  function lasts(a, pass, from, x, y) {
    peek(a, pass, x, y);
    var s = /** @type {GlSurface} */ (pass.s),
      n = pass.count - from;
    var most = n === aside.count ? 0 : 2;
    for (var i = 0; most < 8 && i < Math.min(n, aside.count); i++)
      most = Math.max(most, apart(s.data, (from + i) * STRIDE, /** @type {GlSurface} */ (aside.s).data, i * STRIDE));
    return most > 1 ? AHEAD / most : AHEAD;
  }

  /**
   * Puts one slime together at (x, y) and writes its quads after those of the pass.
   * @param {GlActor} a
   * @param {GlPass} pass the slimes drawn so far, whose count goes on
   * @param {number} x
   * @param {number} y
   * @param {number} slot the unit its texture is in
   */
  function compose(a, pass, x, y, slot) {
    put_together(a, pass, x, y, slot, false);
  }
  // compose(), or with `ahead` a look at another moment, which moves no spring.
  function put_together(
    /** @type {GlActor} */ a,
    /** @type {GlPass} */ pass,
    /** @type {number} */ x,
    /** @type {number} */ y,
    /** @type {number} */ slot,
    /** @type {boolean} */ ahead,
  ) {
    var R = /** @type {GlReading} */ (a.R),
      s = /** @type {GlSurface} */ (pass.s),
      now = pass.now,
      m = a.world[0];
    if (!R.as) still(R);
    if (moveNodes(a, R, now, ahead) && !ahead) follow(a, R.nodes, pass.dt);
    m[0] = m[3] = a.unit;
    m[1] = m[2] = 0;
    m[4] = x;
    m[5] = y;
    a.alpha[0] = 1;
    placeNodes(a, R, now);
    makeRoom(s, pass.count + R.parts.length);
    for (var i = 0; i < R.parts.length; i++) {
      var o = pass.count * STRIDE;
      if (!writePart(a, i, s.data, o, now)) continue;
      s.data[o + 15] = slot;
      pass.count++;
    }
  }

  /**
   * For checks: where each movement stood in the last frame composed, by the name of its animation.
   * @param {GlActor} a
   * @returns {Record<string, string>}
   */
  function poseOf(a) {
    var out = /** @type {Record<string, string>} */ ({});
    function note(/** @type {string} */ name, /** @type {string | number} */ v) {
      out[name] = (out[name] || '') + v + ';';
    }
    /** @type {GlReading} */ (a.R).nodes.forEach(function (n, i) {
      (n.track || []).forEach(function (t) {
        note(
          a.clocks[t.c].name,
          a.local[i]
            .map(function (v) {
              return v.toFixed(3);
            })
            .join(),
        );
      });
      (n.fade || []).forEach(function (t) {
        note(a.clocks[t.c].name, a.alpha[i].toFixed(3));
      });
    });
    /** @type {GlReading} */ (a.R).parts.forEach(function (p, i) {
      if (p.frames) note(a.clocks[/** @type {GlTrack<string>} */ (p.track).c].name, a.shown[i]);
    });
    return out;
  }

  P.compose = compose;
  P.AHEAD = AHEAD;
  P.lasts = lasts;
  P.poseOf = poseOf;
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
