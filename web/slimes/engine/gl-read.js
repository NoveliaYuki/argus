/*
 * Reading a slime (part of MascotGL, see gl.js): what tells its drawing from
 * another, and its movements (gl-sample.js) and parts (gl-parts.js) read on a
 * hidden copy, piece by piece.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  if (!doc) return;
  var P = (root.MascotGLParts = /** @type {MascotGLParts} */ (root.MascotGLParts || {}));

  /**
   * The element with a slime's props beside it, if it has any.
   * @param {Element} el
   * @returns {HTMLElement | null}
   */
  function propsOf(el) {
    var b = /** @type {HTMLElement | null} */ (el.nextElementSibling);
    return b && b.classList.contains('mo-props') ? b : null;
  }
  /**
   * What a slime is drawn in: its element and that of its props.
   * @param {HTMLElement} el
   * @returns {HTMLElement[]}
   */
  function rootsOf(el) {
    var p = propsOf(el);
    return p ? [el, p] : [el];
  }

  /**
   * The drawing and state of a slime as words, without what is its own alone
   * (its ids, its phase, where its eyes and followers are).
   * @param {GlActor} a
   * @returns {string}
   */
  function keyOf(a) {
    var box = a.el.closest('.ag-box');
    var words = rootsOf(a.el)
      .map(function (r) {
        return r.outerHTML;
      })
      .join('')
      .replace(/\b(mascot|mo)\d+\b/g, '$1')
      .replace(/(--m-(phase|lx|ly|ex|ey|lean-x|lean-y|lean-r)|--mo-[xywh]|(?<![\w-])transform)\s*:[^;"]*;?\s*/g, '')
      .replace(/ m-gl(-wait)?(?![\w-])/g, '');
    return [
      doc.documentElement.getAttribute('data-theme'),
      root.matchMedia && root.matchMedia('(prefers-color-scheme: light)').matches,
      /** @type {GlSurface} */ (a.surface).diagram,
      box && box.getAttribute('data-state'),
      box && box.getAttribute('data-type'),
      words,
    ].join('|');
  }

  /**
   * Every element of the slime and its props, so that one can be named by
   * its place and found again in another slime of the same drawing.
   * @param {Element[]} roots
   * @returns {Element[][]}
   */
  function elementsOf(roots) {
    return roots.map(function (r) {
      return [r].concat([].slice.call(r.querySelectorAll('*')));
    });
  }
  /**
   * The clocks of a slime's movements now: by element and name.
   * @param {Element[]} roots
   * @returns {GlClocks}
   */
  function clocksOf(roots) {
    var out = /** @type {GlClocks} */ (new Map()),
      now = /** @type {number} */ (doc.timeline.currentTime);
    P.cssAnimations(roots).forEach(function (x) {
      var k = out.get(x.effect.target);
      if (!k) out.set(x.effect.target, (k = {}));
      k[x.animationName] = P.clockOf(x, now);
    });
    return out;
  }

  /**
   * A hidden copy of the slime beside it, its ids its own, in the colours of
   * `theme` (the page's tokens hold for whatever carries data-theme).
   * @param {HTMLElement} el
   * @param {string | null} theme
   * @returns {HTMLElement[]}
   */
  function benchOf(el, theme) {
    return rootsOf(el).map(function (r) {
      var c = /** @type {HTMLElement} */ (r.cloneNode(false));
      c.innerHTML = r.innerHTML.replace(/\b(mascot|mo)(\d+)-/g, '$1$2b-');
      // (The props' buttons come after their drawing: no place changes.)
      c.querySelectorAll('button').forEach(function (b) {
        b.remove();
      });
      c.classList.remove('m-gl', 'm-gl-rest', 'm-gl-wait', 'logo');
      if (theme) c.setAttribute('data-theme', theme);
      c.setAttribute('data-bench', '');
      c.setAttribute('aria-hidden', 'true');
      [
        ['position', 'absolute'],
        ['left', r.offsetLeft + 'px'],
        ['top', r.offsetTop + 'px'],
        ['width', r.offsetWidth + 'px'],
        ['height', r.offsetHeight + 'px'],
        ['margin', '0'],
        ['opacity', '0'],
        ['pointer-events', 'none'],
      ].forEach(function (p) {
        c.style.setProperty(p[0], p[1]);
      });
      /** @type {ParentNode & Node} */ (r.parentNode).appendChild(c);
      return c;
    });
  }
  function svgsOfBench(/** @type {HTMLElement[]} */ bench) {
    var out = [bench[0].querySelector('svg.m-svg')];
    if (bench[1]) out.push(bench[1].querySelector('svg'));
    return /** @type {Element[]} */ (out.filter(Boolean));
  }
  // Each movement still running on the copy, described, its time the slime's own.
  function* describeAll(/** @type {GlActor} */ a, /** @type {HTMLElement[]} */ bench, /** @type {Map<Element, number[]>} */ places) {
    // A drawing the canvas covers has no movements of its own: those it had when taken are its clocks.
    var live = a.state === 'gl' ? a.saved : clocksOf(rootsOf(a.el)),
      mine = elementsOf(rootsOf(a.el)),
      rules = P.keyframeRules(),
      now = /** @type {number} */ (doc.timeline.currentTime),
      list = /** @type {GlDescribed[]} */ ([]);
    for (var x of P.cssAnimations(bench)) {
      var p = places.get(x.effect.target),
        own = p && mine[p[0]][p[1]] && live.get(mine[p[0]][p[1]]),
        clock = own && own[x.animationName];
      // Over in the drawing: over in the copy too.
      if (!clock) {
        x.cancel();
        continue;
      }
      var d = P.describe(x, now, rules);
      d.time = clock.time;
      list.push(d);
      if (P.over()) yield;
    }
    return list;
  }
  // Nothing of the copy is kept: elements by their place, movements by their
  // element and name, which are the clocks it returns.
  function nameAll(/** @type {GlTaken} */ taken, /** @type {Map<Element, number[]>} */ places) {
    var clocks = /** @type {GlReading['clocks']} */ ([]),
      seen = /** @type {Map<GlDescribed, number>} */ (new Map());
    /** @template V */
    var named = function (/** @type {GlSampling<V> | GlTrack<V>} */ t) {
      var d = /** @type {GlSampling<V>} */ (t).d,
        n = seen.get(d);
      if (n === undefined) {
        n = clocks.push({ at: /** @type {number[]} */ (places.get(d.target)), name: d.name }) - 1;
        seen.set(d, n);
      }
      return { c: n, v: t.v };
    };
    taken.nodes.forEach(function (node) {
      if (node.el) {
        node.at = places.get(node.el);
        delete node.el;
      }
      if (node.track) node.track = node.track.map(named);
      if (node.fade) node.fade = node.fade.map(named);
    });
    taken.parts.forEach(function (part) {
      if (part.frames) part.track = named(/** @type {GlSampling<string>} */ (part.track));
    });
    return clocks;
  }

  /**
   * Reads the slime on its copy, piece by piece: each step ends when its time in the frame is over.
   * @param {GlActor} a
   * @param {HTMLElement[]} bench the copy (benchOf)
   * @returns {Generator<undefined, GlReading, unknown>}
   */
  function* read(a, bench) {
    yield;
    var places = /** @type {Map<Element, number[]>} */ (new Map());
    elementsOf(bench).forEach(function (els, r) {
      els.forEach(function (el, i) {
        places.set(el, [r, i]);
      });
    });
    var list = yield* describeAll(a, bench, places);
    var masks = /** @type {Map<Element, GlShapes>} */ (new Map());
    var tracks = yield* P.sample(bench[0], list);
    var clipped = yield* P.clippedOf(tracks, list, masks);
    // In the still state, as it stands without its movements.
    bench[0].classList.add('m-gl');
    yield;
    var taken = /** @type {GlTaken} */ ({ nodes: [/** @type {GlTakenNode} */ ({ parent: -1 })], parts: [], defs: '' });
    for (var svg of svgsOfBench(bench)) yield* P.takeApart(svg, tracks, clipped, masks, taken);
    taken.clocks = nameAll(taken, places);
    taken.theme = bench[0].getAttribute('data-theme');
    taken.textures = [];
    taken.used = performance.now();
    return /** @type {GlReading} */ (taken);
  }

  P.propsOf = propsOf;
  P.rootsOf = rootsOf;
  P.keyOf = keyOf;
  P.elementsOf = elementsOf;
  P.clocksOf = clocksOf;
  P.benchOf = benchOf;
  P.read = read;
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
