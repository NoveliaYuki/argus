/*
 * Taking a slime's drawing apart (part of MascotGL, see gl.js): into nodes, which
 * move, and parts, which are painted once or as a row of pictures.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  if (!doc) return;
  var P = (root.MascotGLParts = /** @type {MascotGLParts} */ (root.MascotGLParts || {}));

  var ID = P.ID,
    PAINT = P.PAINT,
    mul = P.mul,
    over = P.over,
    isIdentity = P.isIdentity,
    localMatrix = P.localMatrix,
    bboxOf = P.bboxOf,
    seekPhase = P.seekPhase;

  var SHAPES = { path: 1, circle: 1, ellipse: 1, rect: 1, line: 1, polyline: 1, polygon: 1, text: 1, image: 1, use: 1 };
  var DEFS = { defs: 1, clipPath: 1, mask: 1, linearGradient: 1, radialGradient: 1, filter: 1, pattern: 1, symbol: 1, marker: 1 };
  var PROPS = [
    ['fill', 'fill', ''],
    ['fill-opacity', 'fillOpacity', '1'],
    ['fill-rule', 'fillRule', 'nonzero'],
    ['stroke', 'stroke', 'none'],
    ['stroke-width', 'strokeWidth', ''],
    ['stroke-opacity', 'strokeOpacity', '1'],
    ['stroke-linecap', 'strokeLinecap', 'butt'],
    ['stroke-linejoin', 'strokeLinejoin', 'miter'],
    ['stroke-miterlimit', 'strokeMiterlimit', '4'],
    ['stroke-dasharray', 'strokeDasharray', 'none'],
    ['stroke-dashoffset', 'strokeDashoffset', '0px'],
    ['clip-path', 'clipPath', 'none'],
    ['clip-rule', 'clipRule', 'nonzero'],
    ['mask', 'mask', 'none'],
    ['filter', 'filter', 'none'],
    ['paint-order', 'paintOrder', 'normal'],
    ['visibility', 'visibility', 'visible'],
  ];
  var DROP = {
    style: 1,
    class: 1,
    transform: 1,
    opacity: 1,
    'data-hit': 1,
    'data-part': 1,
    'data-item': 1,
    'data-key': 1,
    'data-anchor': 1,
  };
  // What of an attribute is not said again: the look is written from the computed style.
  var SAID = /** @type {Record<string, number>} */ ({});
  PROPS.forEach(function (p) {
    SAID[p[0]] = 1;
  });

  function esc(/** @type {unknown} */ s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  }
  // An address of the page, as it is said inside a picture.
  function localUrl(/** @type {string} */ v) {
    return v.replace(/url\(\s*(["']?)[^)"']*?#([^)"']+)\1\s*\)/g, 'url(#$2)');
  }
  // An element's attributes but for those of its look.
  function attributesOf(/** @type {Element} */ node) {
    var s = '',
      stop = node.tagName === 'stop';
    [].forEach.call(node.attributes, function (/** @type {Attr} */ a) {
      if (DROP[a.name] || SAID[a.name] || /^(xmlns|aria-)/.test(a.name)) return;
      if (stop && /^stop-(color|opacity)$/.test(a.name)) return;
      s += ' ' + a.name + '="' + esc(a.value) + '"';
    });
    return s;
  }
  // The opening of an element with its computed look written on it.
  function open(
    /** @type {Element} */ node,
    /** @type {GlLook} */ cs,
    /** @type {GlMatrix | null} */ matrix,
    /** @type {number} */ opacity,
  ) {
    var tag = node.tagName,
      s = '<' + tag + attributesOf(node);
    if (tag === 'stop') return s + ' stop-color="' + esc(cs.stopColor) + '" stop-opacity="' + cs.stopOpacity + '">';
    PROPS.forEach(function (p) {
      var v = cs[p[1]];
      if (v && v !== p[2]) s += ' ' + p[0] + '="' + esc(localUrl(String(v))) + '"';
    });
    if (opacity < 1) s += ' opacity="' + opacity + '"';
    if (matrix && tag !== 'svg') s += placed(matrix);
    return s + '>';
  }
  function placed(/** @type {GlMatrix} */ m) {
    return isIdentity(m) ? '' : ' transform="matrix(' + m.join(' ') + ')"';
  }
  // A whole element and what is in it, as it looks now.
  function whole(/** @type {Element} */ node, /** @type {boolean} */ self) {
    var tag = node.tagName,
      cs = root.getComputedStyle(node);
    if (cs.display === 'none' && !DEFS[tag] && tag !== 'stop') return '';
    var s = open(node, cs, self ? null : localMatrix(node, cs), self ? 1 : +cs.opacity);
    if (tag === 'text') s += esc(node.textContent);
    else for (var c = node.firstElementChild; c; c = c.nextElementSibling) s += whole(c, false);
    return s + '</' + tag + '>';
  }

  // The box of a shape's paint, through matrix m, added to `box`.
  function grow(
    /** @type {number[]} */ box,
    /** @type {Element} */ node,
    /** @type {CSSStyleDeclaration} */ cs,
    /** @type {GlMatrix} */ m,
  ) {
    var b = bboxOf(node);
    if (!b) return;
    var pad = (cs.stroke !== 'none' ? (parseFloat(cs.strokeWidth) || 0) * 0.8 : 0) + 0.6 + (cs.filter !== 'none' ? 8 : 0);
    var x0 = b.x - pad,
      y0 = b.y - pad,
      x1 = b.x + b.width + pad,
      y1 = b.y + b.height + pad;
    [
      [x0, y0],
      [x1, y0],
      [x0, y1],
      [x1, y1],
    ].forEach(function (p) {
      var x = m[0] * p[0] + m[2] * p[1] + m[4],
        y = m[1] * p[0] + m[3] * p[1] + m[5];
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    });
  }
  function emptyBox() {
    return [Infinity, Infinity, -Infinity, -Infinity];
  }

  function scriptKind(/** @type {Element} */ node) {
    var c = node.classList;
    if (c.contains('m-look')) return 'look';
    if (c.contains('m-faces')) return 'faces';
    if (c.contains('m-lean')) return 'lean';
    if (c.contains('m-free')) return 'free';
    if (c.contains('m-bob')) return 'bob';
    return '';
  }

  // Starts a new part with the next shape.
  function flush(/** @type {GlWalk} */ w) {
    w.part = null;
  }
  // The part that shapes on node `at` under these open groups go into: the one
  // being written, or a new one. (The groups are what stands still above.)
  function partFor(/** @type {GlWalk} */ w, /** @type {number} */ at, /** @type {GlGroup[]} */ groups) {
    var open = groups
      .map(function (g) {
        return g.id;
      })
      .join();
    if (w.part && w.part.node === at && w.part.open === open) return w.part;
    var close = groups.map(function (g) {
      return '</' + g.tag + '>';
    });
    w.part = { node: at, open: open, body: '', close: close.reverse().join(''), box: emptyBox(), frames: null, clip: w.under };
    groups.forEach(function (g) {
      /** @type {GlTakenPart} */ (w.part).body += g.text;
    });
    w.out.parts.push(w.part);
    return w.part;
  }

  // What is known of an element when the walk meets it.
  function meet(/** @type {GlWalk} */ w, /** @type {Element} */ node, /** @type {CSSStyleDeclaration} */ cs) {
    var tr = w.tracks.get(node),
      script = scriptKind(node),
      frames = w.clipped.get(node),
      mask = w.masks.get(node);
    return {
      node: node,
      cs: cs,
      tr: tr,
      script: script,
      frames: frames,
      mask: mask,
      moves: !!(tr || script || frames || mask),
      fades: tr && tr.o.length ? tr.o : null,
      opacity: +cs.opacity,
      local: localMatrix(node, cs),
    };
  }
  // Makes an element that moves a node of its own; where what is in it hangs.
  function hang(/** @type {GlWalk} */ w, /** @type {GlMet} */ e, /** @type {GlSpot} */ on) {
    flush(w);
    var tr = e.tr;
    w.out.nodes.push({
      parent: on.at,
      pre: on.acc,
      base: e.local,
      track: tr && tr.m.length ? tr.m : null,
      fade: e.fades,
      inv: tr ? tr.inv : ID,
      o0: tr ? tr.o0 : 1,
      opacity: e.fades ? 1 : e.opacity,
      still: on.alpha,
      script: e.script,
      el: e.node,
    });
    return { at: w.out.nodes.length - 1, acc: ID, alpha: 1, groups: [] };
  }

  // A shape with each of the paints it goes through.
  function repainted(/** @type {GlMet} */ e, /** @type {string[]} */ paints) {
    return paints.map(function (paint) {
      var now = paint.split(';'),
        look = /** @type {Record<string, string>} */ ({});
      PROPS.forEach(function (p) {
        look[p[1]] = e.cs[p[1]];
      });
      PAINT.forEach(function (k, i) {
        if (k in look) look[k] = now[i];
      });
      return open(e.node, look, null, 1) + '</' + e.node.tagName + '>';
    });
  }
  // A row of pictures: the same element at each phase.
  function addPictures(
    /** @type {GlWalk} */ w,
    /** @type {GlSpot} */ on,
    /** @type {string[]} */ frames,
    /** @type {GlSampling<string>} */ track,
    /** @type {number[]} */ box,
  ) {
    w.out.parts.push({ node: on.at, open: '', body: '', close: '', box: box, frames: frames, track: track, clip: w.under });
    flush(w);
  }
  function addShape(/** @type {GlWalk} */ w, /** @type {GlMet} */ e, /** @type {GlSpot} */ on) {
    var tag = e.node.tagName,
      words = tag === 'text' ? esc(e.node.textContent) : '',
      part = partFor(w, on.at, on.groups);
    part.body += open(e.node, e.cs, e.moves ? null : e.local, e.moves ? 1 : e.opacity) + words + '</' + tag + '>';
    grow(part.box, e.node, e.cs, e.moves ? ID : mul(on.acc, e.local));
    if (e.moves) flush(w);
  }
  // What is not looked into: an element pictured whole, or a shape.
  function addLeaf(/** @type {GlWalk} */ w, /** @type {GlMet} */ e, /** @type {GlSpot} */ on) {
    var paints = e.tr && e.tr.p;
    if (e.frames) addPictures(w, on, e.frames.text, e.frames.track, e.frames.box);
    else if (paints) {
      var box = emptyBox();
      grow(box, e.node, e.cs, ID);
      addPictures(w, on, repainted(e, paints.v), paints, box);
    } else addShape(w, e, on);
  }
  // A group: what is in it, on the node it hangs on or inside it as it stands.
  function* walkInto(/** @type {GlWalk} */ w, /** @type {GlMet} */ e, /** @type {GlSpot} */ on) {
    var was = w.under,
      node = e.node;
    if (e.mask) {
      // What is under it is painted whole and cut to this shape on screen.
      w.out.parts.push({ node: on.at, open: '', body: e.mask.body, close: '', box: e.mask.box, frames: null, clip: -1, mask: true });
      w.under = w.out.parts.length - 1;
    }
    if (!e.moves) {
      var group = { id: ++w.groups, tag: node.tagName, text: open(node, e.cs, e.local, e.opacity) };
      on = { at: on.at, acc: mul(on.acc, e.local), alpha: on.alpha * e.opacity, groups: on.groups.concat([group]) };
    }
    for (var c = node.firstElementChild; c; c = c.nextElementSibling) yield* walk(w, c, on);
    w.under = was;
    if (e.moves) flush(w);
  }
  /** What of a drawing is words about it. @type {Record<string, number>} */
  var WORDS = { title: 1, style: 1, desc: 1 };
  function* walk(/** @type {GlWalk} */ w, /** @type {Element} */ node, /** @type {GlSpot} */ on) {
    var tag = node.tagName;
    if (DEFS[tag] || WORDS[tag]) return;
    if (over()) yield;
    var cs = root.getComputedStyle(node);
    if (cs.display === 'none') return;
    var e = meet(w, node, cs);
    if (e.opacity === 0 && !e.fades) return;
    if (e.moves) on = hang(w, e, on);
    if (e.frames || SHAPES[tag]) addLeaf(w, e, on);
    else yield* walkInto(w, e, on);
  }

  /**
   * Walks one svg of a slime into nodes (what moves) and parts (what is painted
   * once), piece by piece. Runs while the drawing is in its still state.
   * @param {Element} svg
   * @param {GlTracks} tracks
   * @param {Map<Element, GlPictured>} clipped
   * @param {Map<Element, GlShapes>} masks
   * @param {GlTaken} out what is found is added here
   * @returns {Generator<undefined, void, unknown>}
   */
  function* takeApart(svg, tracks, clipped, masks, out) {
    var all = Object.keys(DEFS).join(', ');
    svg.querySelectorAll(all).forEach(function (n) {
      if (!(/** @type {Element} */ (n.parentElement).closest('defs, clipPath, mask, pattern, symbol, marker'))) out.defs += whole(n, false);
    });
    var w = /** @type {GlWalk} */ ({ out: out, tracks: tracks, clipped: clipped, masks: masks, part: null, under: -1, groups: 0 });
    for (var c = svg.firstElementChild; c; c = c.nextElementSibling) yield* walk(w, c, { at: 0, acc: ID, alpha: 1, groups: [] });
  }

  // The element a clip or a mask is made of, when it is one of the page's.
  function namedBy(/** @type {string} */ value, /** @type {string} */ tag) {
    var found = /url\(["']?[^)"']*#([^)"']+)["']?\)/.exec(value || ''),
      def = found && doc.getElementById(found[1]);
    return def && def.tagName === tag ? def : null;
  }
  function masked(/** @type {CSSStyleDeclaration} */ cs) {
    return !!cs.mask && cs.mask !== 'none' && cs.mask.indexOf('url') >= 0;
  }
  function clips(/** @type {Element} */ node) {
    var cs = root.getComputedStyle(node);
    return (!!cs.clipPath && cs.clipPath !== 'none') || masked(cs);
  }
  function inOwnUnits(/** @type {SVGMaskElement} */ mask) {
    return mask.getAttribute('maskUnits') === 'userSpaceOnUse' && mask.getAttribute('maskContentUnits') !== 'objectBoundingBox';
  }
  // The drawing of an element's mask and its box, in the element's space; or
  // null when it moves or is in the units of the element's box.
  function maskShapes(/** @type {CSSStyleDeclaration} */ cs, /** @type {GlTracks} */ tracks) {
    var def = /** @type {SVGMaskElement | null} */ (/** @type {unknown} */ (namedBy(cs.mask, 'mask')));
    if (!def || !inOwnUnits(def)) return null;
    if (cs.clipPath && cs.clipPath !== 'none') return null;
    var moves = Array.from(def.querySelectorAll('*')).some(function (n) {
      return tracks.has(n);
    });
    if (moves) return null;
    var x = def.x.baseVal.value,
      y = def.y.baseVal.value,
      width = def.width.baseVal.value,
      height = def.height.baseVal.value,
      body = '';
    for (var c = def.firstElementChild; c; c = c.nextElementSibling) body += whole(c, false);
    return body && width > 0 && height > 0 ? { body: body, box: [x, y, x + width, y + height] } : null;
  }
  var GEOMETRY = ['d', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height', 'points'];
  /** Shapes a clip may hold that the canvas does not cut with. @type {Record<string, number>} */
  var UNCUT = { use: 1, text: 1, image: 1 };
  // One shape of a clip path, white.
  function whiteShape(/** @type {Element} */ c, /** @type {CSSStyleDeclaration} */ style, /** @type {GlMatrix} */ m) {
    var text = '<' + c.tagName;
    GEOMETRY.forEach(function (name) {
      var v = c.getAttribute(name);
      if (v !== null) text += ' ' + name + '="' + esc(v) + '"';
    });
    return text + ' fill="#fff" fill-rule="' + (style.clipRule || 'nonzero') + '"' + placed(m) + '></' + c.tagName + '>';
  }
  // The shapes of an element's clip path, white, and their box in its space;
  // or null when the canvas cannot cut with it (a clip in the units of the
  // box, a clip that moves or holds anything but plain shapes). The canvas
  // cuts by the tile's brightness, which is what a mask means and, for a
  // white shape, what a clip means.
  function clipShapes(/** @type {Element} */ node, /** @type {GlTracks} */ tracks) {
    var cs = root.getComputedStyle(node);
    if (masked(cs)) return maskShapes(cs, tracks);
    var def = namedBy(cs.clipPath, 'clipPath');
    if (!def || def.getAttribute('clipPathUnits') === 'objectBoundingBox') return null;
    var own = localMatrix(def, root.getComputedStyle(def)),
      body = '',
      box = emptyBox();
    for (var c = def.firstElementChild; c; c = c.nextElementSibling) {
      if (!SHAPES[c.tagName] || UNCUT[c.tagName] || tracks.has(c)) return null;
      var style = root.getComputedStyle(c),
        m = localMatrix(c, style);
      body += whiteShape(c, style, m);
      grow(box, c, style, mul(own, m));
    }
    if (!body) return null;
    return { body: isIdentity(own) ? body : '<g' + placed(own) + '>' + body + '</g>', box: box };
  }

  // The topmost elements with a clip or a mask over something that moves.
  function clippedTops(/** @type {GlTracks} */ tracks) {
    var tops = /** @type {Set<Element>} */ (new Set());
    tracks.forEach(function (tr, node) {
      var top = /** @type {Element | null} */ (null);
      for (var p = /** @type {Element | null} */ (node); p && p.tagName !== 'svg'; p = p.parentElement) if (clips(p)) top = p;
      // A clip on the moving element itself that does not move is fine.
      if (top && top !== node) tops.add(top);
    });
    return tops;
  }
  // The box of all that is drawn in `top`, through its matrices, added to `box`.
  function growBy(/** @type {number[]} */ box, /** @type {Element} */ top) {
    top.querySelectorAll('*').forEach(function (leaf) {
      if (!SHAPES[leaf.tagName] || leaf.closest('defs, clipPath, mask')) return;
      var m = ID;
      for (var p = /** @type {Element | null} */ (leaf); p && p !== top; p = p.parentElement)
        m = mul(localMatrix(p, root.getComputedStyle(p)), m);
      grow(box, leaf, root.getComputedStyle(leaf), m);
    });
  }
  // What moves under a clip, or is moved from above it by custom properties. What is held
  // still there counts too: it is a part of its own, which the clip has to cut as well.
  function movesIn(/** @type {Element} */ top, /** @type {GlDescribed[]} */ list) {
    return list.filter(function (d) {
      return d.duration && (top.contains(d.target) || (d.custom && d.target.contains(top)));
    });
  }
  function clipsInside(/** @type {Element} */ node) {
    return !node.closest('defs, clipPath, mask') && clips(node);
  }
  // An element pictured whole at each phase of the longest movement running in it; once, as
  // it stands, when all in it is held still.
  function* pictured(/** @type {Element} */ top, /** @type {GlDescribed[]} */ inside) {
    var running = inside.filter(function (d) {
      return !d.paused;
    });
    var lead = (running.length ? running : inside).reduce(function (a, b) {
      return b.period > a.period ? b : a;
    });
    var n = running.length ? Math.max(12, Math.min(90, Math.ceil((lead.period / 1000) * 15))) : 0,
      text = /** @type {string[]} */ ([]),
      box = emptyBox();
    for (var i = 0; i <= n; i++) {
      if (over()) yield;
      for (var d of running) seekPhase(d, d.period === lead.period ? i / n : (((i / n) * lead.period) / d.period) % 1);
      var s = '';
      for (var c = top.firstElementChild; c; c = c.nextElementSibling) if (!DEFS[c.tagName]) s += whole(c, false);
      text.push(open(top, root.getComputedStyle(top), null, 1) + s + '</' + top.tagName + '>');
      growBy(box, top);
    }
    inside.forEach(function (d) {
      d.anim.currentTime = d.time;
    });
    return { text: text, box: box, track: { d: lead, v: text } };
  }

  /**
   * Elements under a clip or a mask with something inside that moves, or is held
   * still on its way: the movement would take the clip along. A still clip path or
   * mask is left to the canvas (see clipShapes), noted in `masks`; anything else
   * is pictured whole at each phase, and what moves in it is taken out of `tracks`.
   * @param {GlTracks} tracks
   * @param {GlDescribed[]} list
   * @param {Map<Element, GlShapes>} masks
   * @returns {Generator<undefined, Map<Element, GlPictured>, unknown>}
   */
  function* clippedOf(tracks, list, masks) {
    var out = /** @type {Map<Element, GlPictured>} */ (new Map());
    for (var top of clippedTops(tracks)) {
      var inside = movesIn(top, list);
      if (!inside.length) continue;
      var alone = !Array.from(top.querySelectorAll('*')).some(clipsInside);
      if (over()) yield;
      var shapes = alone && clipShapes(top, tracks);
      if (shapes) {
        masks.set(top, shapes);
        continue;
      }
      out.set(top, yield* pictured(top, inside));
      top.querySelectorAll('*').forEach(function (node) {
        tracks.delete(node);
      });
    }
    return out;
  }

  P.takeApart = takeApart;
  P.clippedOf = clippedOf;
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
