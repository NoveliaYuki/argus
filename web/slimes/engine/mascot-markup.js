/*
 * A slime's SVG (part of Mascots, see mascots.js): what it wears, layer by
 * layer, about the body and faces, and how far that reaches out of the box.
 */
(function (root) {
  'use strict';
  var P = (root.MascotParts = root.MascotParts || /** @type {MascotParts} */ ({}));
  var COLOR = P.COLOR,
    CX = P.CX,
    FACES = P.FACES,
    FACE_DRAW = P.FACE_DRAW,
    FACE_STATE = P.FACE_STATE,
    FLAT_FLOOR = P.FLAT_FLOOR,
    FLOOR = P.FLOOR,
    NONE = P.NONE,
    TOP_Y = P.TOP_Y,
    body = P.body,
    defs = P.defs,
    fixed = P.fixed,
    flatY = P.flatY,
    has = P.has,
    itemOf = P.itemOf,
    num = P.num,
    pack = P.pack,
    partsOf = P.partsOf,
    zzz = P.zzz;

  /**
   * A drawing of the pack, its ids made this slime's own and its project
   * colour filled in.
   * @param {unknown} file
   * @param {string} px
   * @param {MascotTint} [ctx]
   */
  function drawingOf(file, px, ctx) {
    var s = typeof file === 'string' ? pack.draw[file] : null;
    if (typeof s !== 'string') return '';
    var color = ctx && COLOR.test(ctx.color || '') ? ctx.color : (pack.theme && pack.theme.projectColor) || '#8b949e';
    return s
      .replace(/(\s)id="([^"]+)"/g, '$1id="' + px + '-$2"')
      .replace(/url\(#([^)]+)\)/g, 'url(#' + px + '-$1)')
      .replace(/(\s(?:xlink:)?href)="#([^"]+)"/g, '$1="#' + px + '-$2"')
      .replace(/var\(--project\)/g, /** @type {string} */ (color));
  }

  // The orbit: one dot per project in its colour, on a squashed ring.
  function orbitMarkup(/** @type {MascotOrbit} */ o, /** @type {string} */ px, /** @type {MascotTint | undefined} */ ctx) {
    var r = num(o.r, 26),
      list =
        ctx && ctx.orbit && ctx.orbit.length
          ? ctx.orbit
          : (Array.isArray(o.sample) ? o.sample : []).map(function (c, i) {
              return { key: 'p' + (i + 1), color: c };
            });
    var dots = list.slice(0, Math.max(0, Math.min(12, num(o.max, 12)))),
      n = dots.length,
      s = '';
    var at = function (deg) {
      var a = (deg * Math.PI) / 180;
      return 'translate(' + fixed(r * Math.cos(a)) + ' ' + fixed(r * Math.sin(a)) + ')';
    };
    dots.forEach(function (d, i) {
      var deg = 90 + (i * 360) / n,
        c = { color: d.color };
      (Array.isArray(o.trail) ? o.trail : []).forEach(function (t, k) {
        s +=
          '<g class="m-otrail" data-hit="no" transform="' +
          at(deg - num(t.behind, 0)) +
          '"><g class="m-odot-spin">' +
          drawingOf(t.drawing, px + '-t' + i + '-' + k, c) +
          '</g></g>';
      });
      s +=
        '<g class="m-odot" data-key="' +
        d.key +
        '" transform="' +
        at(deg) +
        '"><g class="m-odot-spin">' +
        drawingOf(o.dot, px + '-d' + i, c) +
        '</g></g>';
    });
    return (
      '<g transform="translate(' +
      num(o.cx, 58.8) +
      ' ' +
      num(o.cy, 14) +
      ') scale(1 ' +
      num(o.squash, 0.2) +
      ')"><g class="m-orbit">' +
      s +
      '</g></g>'
    );
  }

  // The drawing a part shows for a face: in a still picture the one of the
  // face's state when it has one, else its own.
  function fileOf(/** @type {MascotPart} */ part, /** @type {string | null | undefined} */ face) {
    var stt = face ? FACE_STATE[/** @type {keyof typeof FACE_STATE} */ (face)] : null;
    if (!stt) return part.drawing;
    if (part.still && part.still[stt]) return part.still[stt];
    return (part.states && part.states[stt]) || part.drawing;
  }

  // The part's drawing and its live per-state ones, of which CSS shows one.
  function stateMarkup(
    /** @type {string} */ base,
    /** @type {Record<string, string>} */ states,
    /** @type {number} */ j,
    /** @type {string} */ px,
    /** @type {MascotTint | undefined} */ ctx,
  ) {
    var s = '<g class="m-var-base m-var-base-' + j + '">' + base + '</g>';
    Object.keys(states).forEach(function (k) {
      if (/^[a-z]+$/.test(k)) s += '<g class="m-var m-var-' + j + '-' + k + '">' + drawingOf(states[k], px + '-' + k, ctx) + '</g>';
    });
    return s;
  }

  // One part of an item: its drawing, its live per-state drawings, or its orbit.
  function partMarkup(
    /** @type {MascotPart} */ part,
    /** @type {number} */ j,
    /** @type {string} */ pi,
    /** @type {string | null | undefined} */ face,
    /** @type {MascotTint | undefined} */ ctx,
  ) {
    var px = pi + '-' + j;
    if (part.orbit) return orbitMarkup(part.orbit, px, ctx);
    // A part given as pictures: sprite sheets played by pictures.js.
    if (part.pictures) return root.MascotPictures ? root.MascotPictures.markup(part) : '';
    var base = drawingOf(fileOf(part, face), px, ctx);
    if (face || !part.states || typeof part.states !== 'object') return base;
    return stateMarkup(base, part.states, j, px, ctx);
  }

  // An item placed by its anchor and size relative to the body.
  function placeOf(/** @type {MascotPlace} */ pl) {
    var a = Array.isArray(pl.anchor) ? pl.anchor : [60, 108],
      at = Array.isArray(pl.at) ? pl.at : [0, 0];
    return (
      'translate(' +
      fixed(CX + num(at[0], 0)) +
      ' ' +
      fixed(FLOOR + num(at[1], 0)) +
      ') scale(' +
      fixed(num(pl.scale, 1)) +
      ') translate(' +
      -num(a[0], 60) +
      ' ' +
      -num(a[1], 108) +
      ')'
    );
  }
  // The drawing of a look, layer by layer. An item's kind decides where its
  // parts go: worn and held parts move with the body (`back` behind it,
  // `front` and, for a part that bobs, `float` in front of it); ground
  // parts lie on the floor outside the body's motion (`groundBack`,
  // `ground`); a companion's parts float in their own layer and follow the
  // body on a spring (`freeBack`, `free`, each wrapped in m-free with its
  // anchor and m-free-bob for its own float); an independent item's parts
  // float on their own and share nothing of the body's motion (`apart`,
  // `apartBack`). Each item's parts of one layer sit in one group that
  // places the item (data-item names it). ctx: the orbit's dots, the
  // project's colour.
  var SLOTS = {
    worn: ['back', 'front'],
    held: ['back', 'front'],
    ground: ['groundBack', 'ground'],
    companion: ['freeBack', 'free'],
    independent: ['apartBack', 'apart'],
  };
  /** @param {string} look @param {string} p @param {string | null} [face] @param {MascotTint} [ctx] */
  function layersOf(look, p, face, ctx) {
    var out = { back: '', front: '', float: '', ground: '', groundBack: '', free: '', freeBack: '', apart: '', apartBack: '' };
    partsOf(look).forEach(function (name, i) {
      var it = pack.items[name];
      if (!it || !it.parts.length) return;
      var pi = i ? p + '-' + i : p,
        slots = has(SLOTS, it.kind) ? SLOTS[/** @type {keyof typeof SLOTS} */ (it.kind)] : SLOTS.worn,
        by = /** @type {Record<string, string>} */ ({}),
        order = /** @type {string[]} */ ([]);
      var open = '<g data-item="' + name + '"' + (it.place ? ' transform="' + placeOf(it.place) + '"' : '') + '>';
      it.parts.forEach(function (part, j) {
        var slot = part.layer === 'back' ? slots[0] : slots[1];
        if (slot === 'front' && part.bob) slot = 'float';
        // The parts of an item marked roams are grouped apart from the
        // others (an independent item's parts, either layer).
        var key = it.roam && part.roams && (slot === 'apart' || slot === 'apartBack') ? slot + '#roam' : slot;
        if (by[key] == null) {
          by[key] = '';
          order.push(key);
        }
        by[key] += partMarkup(part, j, pi, face, ctx);
      });
      order.forEach(function (key) {
        var roams = /#roam$/.test(key),
          slot = key.replace('#roam', '');
        var s = open + by[key] + '</g>';
        if (slot === 'apart' || slot === 'apartBack') {
          s =
            '<g class="m-apart' +
            (roams ? ' m-roam' : '') +
            '" data-part="' +
            name +
            '"><g class="m-apart-float m-apart-float-' +
            name +
            '">' +
            s +
            '</g></g>';
        } else if (slot === 'free' || slot === 'freeBack') {
          var a = it.spring && Array.isArray(it.spring.anchor) ? it.spring.anchor : [CX, 60];
          s =
            '<g class="m-free' +
            (slot === 'freeBack' ? ' m-free-back' : '') +
            '" data-part="' +
            name +
            '" data-anchor="' +
            num(a[0], CX) +
            ',' +
            num(a[1], 60) +
            '">' +
            '<g class="m-free-bob m-free-bob-' +
            name +
            '">' +
            s +
            '</g></g>';
        }
        out[/** @type {keyof typeof out} */ (slot)] += s;
      });
    });
    return out;
  }

  // The opening tag. A still picture is framed to include an item that reaches
  // above the box (the live drawing simply overflows its box).
  function svgOpen(/** @type {string} */ item, /** @type {boolean} */ live) {
    var r = live ? 0 : Math.ceil(reachOf(item, root.document)),
      box = fixed(-r / 2) + ' ' + -r + ' ' + (120 + r) + ' ' + (120 + r);
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' +
      (live ? '0 0 120 120' : box) +
      '"' +
      (live ? ' class="m-svg" aria-hidden="true" focusable="false"' : ' width="120" height="120"') +
      '>'
    );
  }

  function shadowMarkup(/** @type {string} */ shape, /** @type {string} */ p) {
    return (
      '<ellipse class="m-shadow" cx="' +
      CX +
      '" cy="' +
      (shape === 'flat' ? fixed(FLAT_FLOOR + 2.4) : 108.6) +
      '" rx="41" ry="3.6" fill="url(#' +
      p +
      '-shadow)"/>'
    );
  }

  // What is drawn before the body, down to the group the body is in.
  function behindMarkup(/** @type {ReturnType<typeof layersOf>} */ it) {
    return (
      (it.groundBack ? '<g class="m-ground m-ground-back">' + it.groundBack + '</g>' : '') +
      it.apartBack +
      it.freeBack +
      '<g class="m-drink"><g class="m-jump"><g class="m-bob">' +
      (it.back ? '<g class="m-lag"><g class="m-ride m-item-back">' + it.back + '</g></g>' : '') +
      '<g class="m-jelly">'
    );
  }

  // Each face is one group (cheeks, eyes with their pointer-following pupils,
  // lids, brows, mouth, tear), so a change of face cross-fades whole faces
  // (mascots.css). A still picture has the one face.
  function facesMarkup(/** @type {string | null} */ face, /** @type {boolean} */ live, /** @type {string} */ p) {
    if (!live) return '<g class="m-face">' + FACE_DRAW[/** @type {string} */ (face)](p) + '</g>';
    var s = '<g class="m-faces">';
    FACES.forEach(function (f) {
      s += '<g class="m-face m-face-' + f + '">' + FACE_DRAW[f](p) + '</g>';
    });
    return s + '<g class="m-face m-face-drink">' + FACE_DRAW.drink(p) + '</g></g>';
  }

  // What is drawn after the body: what it wears, then what is around it.
  function frontMarkup(/** @type {ReturnType<typeof layersOf>} */ it) {
    return (
      '</g>' +
      (it.front ? '<g class="m-lag"><g class="m-ride m-item">' + it.front + '</g></g>' : '') +
      (it.float ? '<g class="m-lag"><g class="m-ride"><g class="m-float">' + it.float + '</g></g></g>' : '') +
      '</g></g></g>' +
      (it.ground ? '<g class="m-ground">' + it.ground + '</g>' : '') +
      it.apart +
      // Companions ride outside the body's motion: the spring loop moves
      // each m-free after the body, m-free-bob floats it on its own.
      it.free +
      '</g>'
    );
  }

  /**
   * Builds the SVG markup. With `live`, every face is included (the CSS
   * shows the current one); otherwise only `face` is drawn, which makes a
   * self-contained picture (favicons, images).
   * @param {string} item
   * @param {string | null} face
   * @param {boolean} live
   * @param {string} p
   * @param {string | null} [shape]
   * @param {MascotTint} [ctx]
   */
  function markup(item, face, live, p, shape, ctx) {
    shape = shape || itemOf(item).body;
    var it = layersOf(item, p, live ? null : face, ctx);
    var s =
      svgOpen(item, live) +
      '<defs>' +
      defs(p) +
      '</defs>' +
      shadowMarkup(shape, p) +
      '<g class="m-lean">' +
      behindMarkup(it) +
      body(p, shape) +
      facesMarkup(face, live, p) +
      frontMarkup(it);
    if (live || face === 'sleep') s += zzz();
    if (live) s += '<g class="m-hearts"></g>';
    return s + '</svg>';
  }

  // How far an item reaches above the top of the drawing box, in its
  // units (outline included): measured once per item in a hidden drawing.
  // Published on the element as --m-reach, so that a container can keep
  // room for it and the hover bounce never lifts it out (mascots.css).
  // The crest is the highest drawn point of the slime with its item, in
  // the box's units (negative above the box): the hover hop stretches the
  // slime up from its floor, so a container uses it to keep the hop inside
  // (--m-crest, mascots.css).
  var reachCache = {},
    crestCache = {};

  /** A new pack's items are measured anew. */
  function forgetMeasures() {
    reachCache = {};
    crestCache = {};
    sideCache = {};
  }

  /** The highest drawn point of a slime with its item, in box units. */
  function crestOf(item, doc, shape) {
    var body = (shape || itemOf(item).body) === 'flat' ? flatY(TOP_Y) : TOP_Y;
    reachOf(item, doc);
    return crestCache[item] == null ? body : Math.min(body, crestCache[item]);
  }

  var MEASURED = ['groundBack', 'apartBack', 'freeBack', 'back', 'front', 'float', 'ground', 'apart', 'free'];
  // A hidden 120 px drawing of an item's layers, in the page to be measured.
  function hiddenDrawing(it, doc) {
    var host = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    host.setAttribute('viewBox', '0 0 120 120');
    host.setAttribute('width', '120');
    host.setAttribute('height', '120');
    host.setAttribute('aria-hidden', 'true');
    host.style.setProperty('position', 'absolute');
    host.style.setProperty('left', '-10000px');
    host.style.setProperty('top', '0');
    host.style.setProperty('visibility', 'hidden');
    var layers = MEASURED.map(function (k) {
      return it[k] || '';
    });
    host.innerHTML = '<defs>' + (it.defs || '') + '</defs><g>' + layers.join('') + '</g>';
    doc.body.appendChild(host);
    return host;
  }
  // How far a drawing of the item reaches above the box (units, outline
  // included), measured in a hidden 120 px drawing; with `boxes`, turned
  // groups count with their whole turned box (as a browser reports them).
  function measureReach(it, doc, boxes, sides) {
    var host = hiddenDrawing(it, doc);
    var hb = host.getBoundingClientRect(),
      base = hb.top,
      top = -Infinity,
      left = 0,
      right = 0;
    host
      .querySelectorAll(boxes ? 'g g, path, circle, ellipse, rect, line, polygon' : 'path, circle, ellipse, rect, line, polygon')
      .forEach(function (n) {
        var r = n.getBoundingClientRect();
        if (!r.width && !r.height) return;
        var sw = (parseFloat(n.getAttribute('stroke-width')) || 0) * 0.7;
        top = Math.max(top, base - r.top + sw);
        left = Math.max(left, hb.left - r.left + sw);
        right = Math.max(right, r.right - hb.right + sw);
      });
    host.parentNode.removeChild(host);
    return sides ? [left, right] : top;
  }
  // How far a look's drawing reaches out of the box at its left and its
  // right (units, outline included): published as --m-left and --m-right,
  // so a container can keep room beside the slime.
  var sideCache = {};

  /** How far a look reaches out of the box at its left and its right. */
  function sidesOf(item, doc) {
    if (sideCache[item]) return sideCache[item];
    if (!doc || !doc.body || !doc.createElementNS) return [0, 0];
    var s = measureReach(layersOf(item, 'reach', null), doc, false, true);
    return (sideCache[item] = [Math.round(s[0] * 10) / 10, Math.round(s[1] * 10) / 10]);
  }

  /** How far a look reaches above the box, measured once per look. */
  function reachOf(item, doc) {
    if (reachCache[item] != null) return reachCache[item];
    if (!doc || !doc.body || !doc.createElementNS) return 0;
    var it = layersOf(item, 'reach', null);
    var top = /** @type {number} */ (measureReach(it, doc));
    // The crest takes turned groups whole, the highest pose of a part that
    // turns with the face (a still drawing per state) and the rise of
    // parts that bob; the parts on the ground and the independent ones do
    // not rise with the hop, so they are left out of it.
    var moving = function (x) {
      return Object.assign({}, x, { ground: '', groundBack: '', apart: '', apartBack: '' });
    };
    var high = /** @type {number} */ (measureReach(moving(it), doc, true));
    FACES.forEach(function (f) {
      var alt = layersOf(item, 'reach', f);
      if (alt.front !== it.front || alt.back !== it.back || alt.free !== it.free || alt.freeBack !== it.freeBack)
        high = Math.max(high, /** @type {number} */ (measureReach(moving(alt), doc, true)));
    });
    // A part that bobs with the breathing rises 1.6 units above its place,
    // and its own animation `rise` units more.
    var floats = 0;
    partsOf(item).forEach(function (n) {
      ((pack.items[n] || NONE).parts || []).forEach(function (q) {
        if (q.bob || q.rise) floats = Math.max(floats, (q.bob ? 1.6 : 0) + Math.max(0, num(q.rise, 0)));
      });
    });
    if (high !== -Infinity) crestCache[item] = Math.round((-high - floats) * 10) / 10;
    return (reachCache[item] = Math.round(Math.max(0, top) * 10) / 10);
  }

  Object.assign(P, {
    crestOf: crestOf,
    drawingOf: drawingOf,
    forgetMeasures: forgetMeasures,
    markup: markup,
    reachOf: reachOf,
    sidesOf: sidesOf,
  });
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
