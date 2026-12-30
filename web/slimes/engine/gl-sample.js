/*
 * The movements of a slime (part of MascotGL, see gl.js): matrices, and each CSS
 * animation of a drawing sampled over its period into tables.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  if (!doc) return;
  var P = (root.MascotGLParts = /** @type {MascotGLParts} */ (root.MascotGLParts || {}));

  // A reading stops for the next frame once it has had this long (ms).
  var SLICE = 5;
  P.until = 0;
  /** Whether the reading has had its time in this frame. */
  function over() {
    return performance.now() >= P.until;
  }

  /** The matrix that changes nothing. */
  var ID = [1, 0, 0, 1, 0, 0];
  /**
   * One matrix after another: what `n` places, placed by `m`.
   * @param {GlMatrix} m
   * @param {GlMatrix} n
   * @returns {GlMatrix}
   */
  function mul(m, n) {
    return [
      m[0] * n[0] + m[2] * n[1],
      m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3],
      m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4],
      m[1] * n[4] + m[3] * n[5] + m[5],
    ];
  }
  /**
   * A matrix about the point (ox, oy) instead of the origin.
   * @param {GlMatrix} m
   * @param {number} ox
   * @param {number} oy
   * @returns {GlMatrix}
   */
  function about(m, ox, oy) {
    return [m[0], m[1], m[2], m[3], m[4] + ox - m[0] * ox - m[2] * oy, m[5] + oy - m[1] * ox - m[3] * oy];
  }
  function parseMatrix(/** @type {string} */ t) {
    var n = t
      .slice(t.indexOf('(') + 1, t.lastIndexOf(')'))
      .split(',')
      .map(Number);
    return n.length === 16 ? [n[0], n[1], n[4], n[5], n[12], n[13]] : n;
  }
  /**
   * Whether a matrix changes nothing one could see.
   * @param {GlMatrix} m
   * @returns {boolean}
   */
  function isIdentity(m) {
    return (
      Math.abs(m[0] - 1) < 1e-6 &&
      Math.abs(m[1]) < 1e-6 &&
      Math.abs(m[2]) < 1e-6 &&
      Math.abs(m[3] - 1) < 1e-6 &&
      Math.abs(m[4]) < 1e-4 &&
      Math.abs(m[5]) < 1e-4
    );
  }

  // The transform an element is given: by its style, else by its attribute.
  function givenMatrix(/** @type {SVGGraphicsElement} */ node, /** @type {CSSStyleDeclaration} */ cs) {
    if (cs.transform && cs.transform !== 'none') return parseMatrix(cs.transform);
    var list = node.transform && node.transform.baseVal;
    if (!list || !list.numberOfItems) return null;
    var x = /** @type {SVGTransform} */ (list.consolidate()).matrix;
    return [x.a, x.b, x.c, x.d, x.e, x.f];
  }
  // Where an svg inside another one puts what is in it.
  function innerMatrix(/** @type {SVGSVGElement} */ node) {
    var at = [1, 0, 0, 1, node.x.baseVal.value, node.y.baseVal.value],
      vb = node.viewBox && node.viewBox.baseVal;
    if (!vb || !vb.width) return mul(at, ID);
    var fit = [node.width.baseVal.value / vb.width, 0, 0, node.height.baseVal.value / vb.height, 0, 0];
    return mul(at, mul(fit, [1, 0, 0, 1, -vb.x, -vb.y]));
  }
  // The point an element's transform is about.
  function originOf(/** @type {Element} */ node, /** @type {CSSStyleDeclaration} */ cs) {
    var o = (cs.transformOrigin || '0px 0px').split(' '),
      b = cs.transformBox === 'fill-box' ? bboxOf(node) : null;
    return [(parseFloat(o[0]) || 0) + (b ? b.x : 0), (parseFloat(o[1]) || 0) + (b ? b.y : 0)];
  }
  /**
   * An element's own transform in its parent's space, from its computed style
   * (CSS wins over the attribute, as in the browser).
   * @param {Element} node
   * @param {CSSStyleDeclaration} cs
   * @returns {GlMatrix}
   */
  function localMatrix(node, cs) {
    var m = givenMatrix(/** @type {SVGGraphicsElement} */ (node), cs);
    if (node.tagName === 'svg' && /** @type {SVGSVGElement} */ (node).ownerSVGElement) {
      var inner = innerMatrix(/** @type {SVGSVGElement} */ (node));
      return m ? mul(m, inner) : inner;
    }
    if (!m) return ID;
    var o = originOf(node, cs);
    return o[0] || o[1] ? about(m, o[0], o[1]) : m;
  }
  /**
   * The box of an element's drawing, or null when it has none.
   * @param {Element} node
   * @returns {DOMRect | null}
   */
  function bboxOf(node) {
    try {
      return /** @type {SVGGraphicsElement} */ (node).getBBox();
    } catch {
      return null;
    }
  }

  /** What of a style is paint: a movement of it is a row of pictures. */
  var PAINT = [
    'fill',
    'stroke',
    'strokeOpacity',
    'fillOpacity',
    'strokeDasharray',
    'strokeDashoffset',
    'strokeWidth',
    'visibility',
    'stopColor',
    'stopOpacity',
    'd',
  ];
  function paintOf(/** @type {GlLook} */ cs) {
    var s = '';
    for (var i = 0; i < PAINT.length; i++) s += cs[PAINT[i]] + ';';
    return s;
  }
  var SKIP_KEYS = { offset: 1, computedOffset: 1, easing: 1, composite: 1 };
  /**
   * The CSS animations of these elements and all in them.
   * @param {Element[]} roots
   * @returns {GlAnimation[]}
   */
  function cssAnimations(roots) {
    var out = /** @type {GlAnimation[]} */ ([]);
    roots.forEach(function (r) {
      r.getAnimations({ subtree: true }).forEach(function (a) {
        if (/** @type {GlAnimation} */ (a).animationName && a.effect && /** @type {GlAnimation} */ (a).effect.target)
          out.push(/** @type {GlAnimation} */ (a));
      });
    });
    return out;
  }
  /**
   * Whether anything but a CSS animation is still under way (a transition, a
   * script's animation): then the drawing is not at rest.
   * @param {Element[]} roots
   * @returns {boolean}
   */
  function unsettled(roots) {
    return roots.some(function (r) {
      return r.getAnimations({ subtree: true }).some(function (a) {
        return !(/** @type {CSSAnimation} */ (a).animationName) && (a.playState === 'running' || a.pending);
      });
    });
  }

  /** Every @keyframes rule of the page, by name. */
  function keyframeRules() {
    var out = /** @type {Record<string, CSSKeyframesRule>} */ ({});
    var walk = function (/** @type {CSSRuleList} */ list) {
      for (var i = 0; i < list.length; i++) {
        var r = list[i];
        if (r.type === 7) out[/** @type {CSSKeyframesRule} */ (r).name] = /** @type {CSSKeyframesRule} */ (r);
        else if (/** @type {CSSGroupingRule} */ (r).cssRules) walk(/** @type {CSSGroupingRule} */ (r).cssRules);
        else if (/** @type {CSSImportRule} */ (r).styleSheet)
          walk(/** @type {CSSStyleSheet} */ (/** @type {CSSImportRule} */ (r).styleSheet).cssRules);
      }
    };
    [].slice
      .call(doc.styleSheets)
      .concat([].slice.call(doc.adoptedStyleSheets || []))
      .forEach(function (/** @type {CSSStyleSheet} */ sheet) {
        try {
          walk(sheet.cssRules);
        } catch {
          /* another origin's sheet */
        }
      });
    return out;
  }

  // What a movement sets and the shares of it at which its keyframes stand. The
  // rule is needed because getKeyframes() leaves custom properties out in some
  // browsers (WebKit), where a movement made of them would seem to set nothing.
  function keysOf(/** @type {GlAnimation} */ a, /** @type {CSSKeyframesRule | undefined} */ rule) {
    var keys = /** @type {Record<string, boolean>} */ ({}),
      stops = /** @type {number[]} */ ([]);
    a.effect.getKeyframes().forEach(function (k) {
      Object.keys(k).forEach(function (n) {
        if (!SKIP_KEYS[n]) keys[n] = true;
      });
      stops.push(k.computedOffset);
    });
    [].forEach.call(rule ? rule.cssRules : [], function (/** @type {CSSKeyframeRule} */ f) {
      f.keyText.split(',').forEach(function (x) {
        stops.push(/from/.test(x) ? 0 : /to/.test(x) ? 1 : parseFloat(x) / 100);
      });
      (f.style.cssText.match(/--[\w-]+(?=\s*:)/g) || []).forEach(function (n) {
        keys[n] = true;
      });
    });
    return { keys: Object.keys(keys), stops: stops };
  }
  /**
   * The clock of a running animation: its times and its state now.
   * @param {GlAnimation} a
   * @param {number} now ms of the page's timeline
   * @returns {GlClock}
   */
  function clockOf(a, now) {
    var t = a.effect.getTiming(),
      duration = typeof t.duration === 'number' ? t.duration : 0,
      alternate = String(t.direction).indexOf('alternate') >= 0;
    return {
      name: a.animationName,
      paused: a.playState === 'paused',
      time: a.currentTime == null ? 0 : Number(a.currentTime),
      start: a.startTime != null ? /** @type {number} */ (a.startTime) : now - /** @type {number} */ (a.currentTime || 0),
      rate: a.playbackRate || 1,
      delay: t.delay || 0,
      duration: duration,
      period: duration * (alternate ? 2 : 1),
      iterations: t.iterations == null ? 1 : t.iterations,
      fill: t.fill,
    };
  }
  /**
   * What one animation is, from the running object and its rule.
   * @param {GlAnimation} a
   * @param {number} now ms of the page's timeline
   * @param {Record<string, CSSKeyframesRule>} rules
   * @returns {GlDescribed}
   */
  function describe(a, now, rules) {
    var set = keysOf(a, rules[a.animationName]);
    var custom = set.keys.some(function (k) {
      return k.indexOf('--') === 0;
    });
    return Object.assign(clockOf(a, now), {
      anim: a,
      target: a.effect.target,
      keys: set.keys,
      stops: set.stops,
      custom: !set.keys.length || custom,
    });
  }

  /**
   * Seeks an animation to phase p (0..1 of a period).
   * @param {GlDescribed} d
   * @param {number} p
   */
  function seekPhase(d, p) {
    var lead = d.delay < 0 ? Math.ceil(-d.delay / d.period) + 1 : 1;
    if (lead % 2) lead++;
    var at = d.delay + (lead + Math.min(p, 0.99999)) * d.period;
    if (d.iterations !== Infinity) at = d.delay + Math.min(p, 0.99999) * d.period;
    d.anim.currentTime = at;
  }

  // At most `n` steps of a table, evenly spaced, its ends kept.
  /** @template V */
  function few(/** @type {V[]} */ v, /** @type {number} */ n) {
    if (v.length <= n + 1) return v;
    var out = /** @type {V[]} */ ([]);
    for (var i = 0; i <= n; i++) out.push(v[Math.round((i * (v.length - 1)) / n)]);
    return out;
  }

  // The phases at which a custom property's movement is looked at, to find
  // which elements it moves: spread out, and at and between the rule's stops.
  function phasesOf(/** @type {GlDescribed} */ d) {
    var out = [0, 0.13, 0.31, 0.5, 0.71, 0.87, 0.97],
      twice = d.period > d.duration;
    var stops = d.stops.filter(isFinite).sort(function (x, y) {
      return x - y;
    });
    stops.forEach(function (o, i) {
      [o, i ? (o + stops[i - 1]) / 2 : o].forEach(function (x) {
        if (twice) out.push(x / 2, 1 - x / 2);
        else out.push(Math.min(x, 0.999));
      });
    });
    return out;
  }
  /** @template V */
  function varies(/** @type {V[]} */ list, /** @type {(a: V, b: V) => boolean} */ same) {
    return list.some(function (v) {
      return !same(v, list[0]);
    });
  }
  function sameMatrix(/** @type {GlMatrix} */ a, /** @type {GlMatrix} */ b) {
    return a.every(function (v, j) {
      return Math.abs(v - b[j]) < 1e-5;
    });
  }
  function same(/** @type {unknown} */ a, /** @type {unknown} */ b) {
    return a === b;
  }
  function inverse(/** @type {GlMatrix} */ m) {
    var det = m[0] * m[3] - m[1] * m[2];
    if (Math.abs(det) < 1e-9) return ID;
    return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
  }
  // Two tables' matrices at a fraction between their steps.
  function between(/** @type {GlMatrix[]} */ v, /** @type {number} */ i, /** @type {number} */ k) {
    var p = v[i],
      q = v[i + 1] || p;
    return [
      p[0] + (q[0] - p[0]) * k,
      p[1] + (q[1] - p[1]) * k,
      p[2] + (q[2] - p[2]) * k,
      p[3] + (q[3] - p[3]) * k,
      p[4] + (q[4] - p[4]) * k,
      p[5] + (q[5] - p[5]) * k,
    ];
  }

  // Every movement at its start, so that what is read does not depend on
  // when it is read.
  function rest(/** @type {GlDescribed} */ d) {
    if (d.duration && !d.paused) seekPhase(d, 0);
    else d.anim.currentTime = d.time;
  }

  // What has the same words has the same tables: the movement, its element and
  // what the slime wears, does and stands in. Null for a movement held still.
  function wordsOf(/** @type {HTMLElement} */ el, /** @type {GlDescribed} */ d, /** @type {number} */ reached) {
    if (d.paused) return null;
    var cs = root.getComputedStyle(d.target),
      box = cs.transformBox === 'fill-box' ? bboxOf(d.target) : undefined;
    return [
      d.name,
      d.period,
      d.delay < 0 ? 0 : d.delay,
      d.target.getAttribute('class'),
      reached,
      el.getAttribute('data-face'),
      el.getAttribute('data-mood'),
      el.getAttribute('data-item'),
      el.getAttribute('data-theme'),
      /** @type {HTMLElement} */ (d.target).style.cssText,
      cs.transformOrigin,
      el.style.getPropertyValue('--m-crest'),
      box === undefined ? '' : JSON.stringify([box && box.x, box && box.y]),
    ].join('|');
  }

  // Which of the elements it reaches a movement really changes, by their number.
  function* movedBy(/** @type {GlDescribed} */ d, /** @type {Element[]} */ all) {
    var every = all.map(function (node, i) {
      return i;
    });
    if (!d.custom || d.paused) return every;
    var seen = /** @type {string[]} */ ([]),
      moved = /** @type {boolean[]} */ ([]),
      phases = phasesOf(d);
    for (var p = 0; p < phases.length; p++) {
      seekPhase(d, phases[p]);
      for (var i = 0; i < all.length; i++) {
        var cs = root.getComputedStyle(all[i]),
          sign = cs.transform + cs.opacity + paintOf(cs);
        if (!p) seen[i] = sign;
        else if (sign !== seen[i]) moved[i] = true;
      }
      if (over()) yield;
    }
    return every.filter(function (i) {
      return moved[i];
    });
  }

  // How each of these elements looks at every step of a movement.
  function* tablesOf(/** @type {GlDescribed} */ d, /** @type {Element[]} */ nodes) {
    var steps = d.paused ? 0 : Math.max(8, Math.min(180, Math.ceil((d.period / 1000) * 60)));
    var tables = nodes.map(function () {
      return { m: /** @type {GlMatrix[]} */ ([]), o: /** @type {number[]} */ ([]), p: /** @type {string[]} */ ([]) };
    });
    for (var s = 0; s <= steps; s++) {
      if (d.paused) d.anim.currentTime = d.time;
      else seekPhase(d, s / steps);
      for (var i = 0; i < nodes.length; i++) {
        var cs = root.getComputedStyle(nodes[i]),
          paint = paintOf(cs),
          had = tables[i].p;
        tables[i].m.push(localMatrix(nodes[i], cs));
        tables[i].o.push(+cs.opacity);
        // (The same words again are kept once.)
        had.push(s && had[s - 1] === paint ? had[s - 1] : paint);
      }
      if (over()) yield;
    }
    return tables;
  }
  // Of an element's tables only what is used later.
  function usedOf(/** @type {GlDescribed} */ d, /** @type {{ m: GlMatrix[], o: number[], p: string[] }} */ t) {
    var moves = ['transform', 'translate', 'rotate', 'scale'].some(function (k) {
      return d.keys.indexOf(k) >= 0;
    });
    return {
      m: (d.custom ? varies(t.m, sameMatrix) : moves) ? t.m : null,
      o: (d.custom && varies(t.o, same)) || d.keys.indexOf('opacity') >= 0 ? t.o : null,
      p: varies(t.p, same) ? few(t.p, Math.max(32, Math.min(90, Math.ceil((d.period / 1000) * 15)))) : null,
    };
  }

  /** The tables of movements read lately, by their words (wordsOf). @type {Map<string, GlSampled>} */
  var sampleCache = new Map();
  // One movement's tables, read or read before.
  function* sampled(/** @type {HTMLElement} */ el, /** @type {GlDescribed} */ d, /** @type {Element[]} */ all) {
    var words = wordsOf(el, d, all.length),
      known = words && sampleCache.get(words);
    if (known) return known;
    var which = yield* movedBy(d, all);
    var tables = yield* tablesOf(
      d,
      which.map(function (i) {
        return all[i];
      }),
    );
    rest(d);
    var made = {
      which: which,
      tables: tables.map(function (t) {
        return usedOf(d, t);
      }),
    };
    if (words) {
      if (sampleCache.size > 400) sampleCache.clear();
      sampleCache.set(words, made);
    }
    return made;
  }

  // Adds one movement's tables to the tracks of the elements it moves.
  function addTracks(
    /** @type {GlTracks} */ tracks,
    /** @type {GlDescribed} */ d,
    /** @type {Element[]} */ all,
    /** @type {GlSampled} */ made,
  ) {
    made.which.forEach(function (index, i) {
      var node = all[index],
        t = made.tables[i],
        tr = tracks.get(node) || { m: [], o: [], p: null, inv: ID, o0: 1 };
      if (t.m) tr.m.push({ d: d, v: t.m });
      if (t.o) tr.o.push({ d: d, v: t.o });
      if (t.p) tr.p = { d: d, v: t.p };
      if (tr.m.length || tr.o.length || tr.p) tracks.set(node, tr);
    });
  }

  // How far a point in the middle of the box lands from where the page puts it,
  // in units of the 120 box, with an element's tables put together at one moment.
  function offAt(/** @type {Element} */ node, /** @type {GlMoves} */ tr, /** @type {number} */ from) {
    var m = /** @type {GlMatrix | null} */ (null);
    tr.m.forEach(function (x, j) {
      if (x.d.paused) return;
      var p = (from + j * 0.17) % 1,
        n = x.v.length - 1,
        i = Math.min(n - 1, Math.floor(p * n));
      seekPhase(x.d, p);
      var value = between(x.v, i, p * n - i);
      m = m ? mul(m, mul(tr.inv, value)) : value;
    });
    if (!m) return -1;
    var real = localMatrix(node, root.getComputedStyle(node));
    return Math.hypot(
      m[0] * 60 + m[2] * 60 + m[4] - real[0] * 60 - real[2] * 60 - real[4],
      m[1] * 60 + m[3] * 60 + m[5] - real[1] * 60 - real[3] * 60 - real[5],
    );
  }
  // An element with several tables: the value at the start of all of them, and
  // a look at how well they add up at another moment.
  function combine(/** @type {GlMoves} */ tr, /** @type {Element} */ node) {
    if (tr.m.length < 2 && tr.o.length < 2) return;
    var cs = root.getComputedStyle(node);
    tr.inv = inverse(localMatrix(node, cs));
    tr.o0 = +cs.opacity;
    [0.29, 0.63].forEach(function (from) {
      var off = offAt(node, tr, from);
      if (off < 0) return;
      P.stats.combined++;
      P.stats.combinedOff = Math.max(P.stats.combinedOff, off);
      tr.m.forEach(function (x) {
        rest(x.d);
      });
    });
  }

  /**
   * Reads what every animation does to the elements it reaches, piece by piece: per
   * element tracks of matrices, opacities and paints. An element moved by several
   * animations (its transform made of custom properties set here and above) has a
   * table for each, read with the others at their start, and they are put together
   * as M1 x start^-1 x M2; how far that is from the page's own value is noted.
   * Clipped elements are pictured instead (clippedOf in gl-parts.js).
   * @param {HTMLElement} el
   * @param {GlDescribed[]} list
   * @returns {Generator<undefined, GlTracks, unknown>}
   */
  function* sample(el, list) {
    var tracks = /** @type {GlTracks} */ (new Map());
    list.forEach(function (d) {
      d.anim.pause();
      rest(d);
    });
    for (var d of list) {
      if (!d.duration) continue;
      if (over()) yield;
      var all = d.custom ? [d.target].concat([].slice.call(d.target.querySelectorAll('*'))) : [d.target];
      addTracks(tracks, d, all, yield* sampled(el, d, all));
    }
    tracks.forEach(combine);
    return tracks;
  }

  P.SLICE = SLICE;
  P.over = over;
  P.ID = ID;
  P.mul = mul;
  P.about = about;
  P.isIdentity = isIdentity;
  P.localMatrix = localMatrix;
  P.bboxOf = bboxOf;
  P.PAINT = PAINT;
  P.cssAnimations = cssAnimations;
  P.unsettled = unsettled;
  P.keyframeRules = keyframeRules;
  P.clockOf = clockOf;
  P.describe = describe;
  P.seekPhase = seekPhase;
  P.sampleCache = sampleCache;
  P.sample = sample;
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
