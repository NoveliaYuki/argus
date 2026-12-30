/*
 * The mascot's base drawing interface (part of Mascots, see mascots.js): the
 * mood and face names, theme-supplied body and face SVG lookup, a plain
 * geometric circle fallback when no theme mascot drawings are supplied, the
 * sleeping z and the heart, and the small drawing helpers the other files use.
 *
 * Everything is drawn in one 120 x 120 view box centered at x = 58.8 with
 * floor at y = 106.
 */
(function (root) {
  'use strict';
  var P = (root.MascotParts = root.MascotParts || /** @type {MascotParts} */ ({}));

  /** Every mood maps to one of the drawn faces. */
  var MOOD_FACE = {
    working: 'bright',
    awake: 'bright',
    busy: 'bright',
    sleeping: 'sleep',
    idle: 'sleep',
    waiting: 'sad',
    sad: 'sad',
    worried: 'sad',
    calm: 'calm',
    unknown: 'calm',
    happy: 'happy',
    delighted: 'delighted',
    joyful: 'joyful',
  };

  /** The moods a page may give a mascot; MOOD_FACE also takes their synonyms. */
  var MOODS = ['working', 'awake', 'sleeping', 'waiting', 'calm', 'happy', 'delighted', 'joyful'];

  /** The faces a live mascot holds, all drawn, one shown. */
  var FACES = ['bright', 'sleep', 'sad', 'calm', 'happy', 'delighted', 'joyful'];

  /**
   * Whether a table has the key itself: a name from outside ("constructor") is
   * not one of what every object inherits.
   */
  function has(/** @type {object} */ table, /** @type {string} */ key) {
    return Object.prototype.hasOwnProperty.call(table, key);
  }

  /** The mood as the engine knows it: anything else is awake. */
  function normMood(/** @type {unknown} */ m) {
    var mood = String(m || '').toLowerCase();
    return has(MOOD_FACE, mood) ? mood : 'awake';
  }

  function ol(color, w) {
    return ' stroke="' + color + '" stroke-width="' + (w || 1.5) + '" stroke-linejoin="round" stroke-linecap="round"';
  }

  /** Rounded to two decimals, which keeps the markup short and the same everywhere. */
  function fixed(n) {
    return Math.round(n * 100) / 100;
  }

  /** Four-pointed twinkle (the logo's sparkles). */
  function twinkle(cx, cy, r) {
    var q = r * 0.28;
    return (
      'M' +
      cx +
      ',' +
      fixed(cy - r) +
      ' Q' +
      fixed(cx + q) +
      ',' +
      fixed(cy - q) +
      ' ' +
      fixed(cx + r) +
      ',' +
      cy +
      ' Q' +
      fixed(cx + q) +
      ',' +
      fixed(cy + q) +
      ' ' +
      cx +
      ',' +
      fixed(cy + r) +
      ' Q' +
      fixed(cx - q) +
      ',' +
      fixed(cy + q) +
      ' ' +
      fixed(cx - r) +
      ',' +
      cy +
      ' Q' +
      fixed(cx - q) +
      ',' +
      fixed(cy - q) +
      ' ' +
      cx +
      ',' +
      fixed(cy - r) +
      ' Z'
    );
  }

  /**
   * The states a theme speaks of, and the faces (data-face) that show them;
   * a face's state.
   */
  var STATE_FACES = {
    working: ['bright'],
    calm: ['calm'],
    waiting: ['sad'],
    sleeping: ['sleep'],
    happy: ['happy', 'delighted'],
    click: ['joyful'],
  };

  /** The theme's state that each face shows. */
  var FACE_STATE = {
    bright: 'working',
    calm: 'calm',
    sad: 'waiting',
    sleep: 'sleeping',
    happy: 'happy',
    delighted: 'happy',
    joyful: 'click',
  };

  /** The only colours taken from outside: "#rgb" and "#rrggbb". */
  var COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

  /** A number from outside, or `def` when it is not a finite one. */
  function num(/** @type {unknown} */ v, /** @type {number} */ def) {
    v = Number(v);
    return isFinite(/** @type {number} */ (v)) ? /** @type {number} */ (v) : def;
  }

  /** The x the body is symmetric about, in the units of the 120 box. */
  var CX = 58.8,
    /** The y the body rests on, in the units of the 120 box. */
    FLOOR = 106,
    /** Radius of the plain geometric circle fallback. */
    BODY_R = 38,
    /** Radius of the flat variant fallback circle. */
    FLAT_R = 34,
    /** Top y of the fallback body at rest. */
    TOP_Y = FLOOR - BODY_R * 2,
    /** Where the flat body's floor lies. */
    FLAT_FLOOR = 101;

  /** Maps a round-body y to the flat variant's vertical span. */
  function flatY(y) {
    return fixed(FLAT_FLOOR - FLAT_R * 2 + (y - TOP_Y) * ((FLAT_R * 2) / (BODY_R * 2)));
  }

  /** The neutral shadow gradient under an id that begins with `p`. */
  function defs(p) {
    return (
      '<radialGradient id="' +
      p +
      '-shadow"><stop class="m-sh" offset="0" stop-color="#000" stop-opacity=".55"/>' +
      '<stop class="m-sh" offset=".75" stop-color="#000" stop-opacity=".35"/><stop class="m-sh" offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>'
    );
  }

  function themeMascot() {
    var t = P.pack && P.pack.theme;
    return t && t.mascot && typeof t.mascot === 'object' ? t.mascot : null;
  }

  function themeDrawing(file, px) {
    if (typeof file !== 'string' || !file || !P.drawingOf) return '';
    return P.drawingOf(file, px);
  }

  function circlePath(cx, cy, r) {
    return (
      'M' +
      fixed(cx) +
      ',' +
      fixed(cy - r) +
      ' A' +
      r +
      ',' +
      r +
      ' 0 1,1 ' +
      fixed(cx) +
      ',' +
      fixed(cy + r) +
      ' A' +
      r +
      ',' +
      r +
      ' 0 1,1 ' +
      fixed(cx) +
      ',' +
      fixed(cy - r) +
      ' Z'
    );
  }

  /**
   * The body of a shape ('flat' or round): uses the theme pack's sanitized
   * mascot SVG when supplied, otherwise a plain featureless geometric circle.
   */
  function body(p, shape) {
    var m = themeMascot();
    if (m) {
      var file = shape === 'flat' ? m.flatBody || m.body : m.body || m.flatBody;
      var custom = themeDrawing(file, p + '-body');
      if (custom) return custom;
    }
    var r = shape === 'flat' ? FLAT_R : BODY_R;
    var cy = (shape === 'flat' ? FLAT_FLOOR : FLOOR) - r;
    return '<path class="m-outline" d="' + circlePath(CX, cy, r) + '" fill="#d0d7de" stroke="#8b949e" stroke-width="1.6"/>';
  }

  /** Anchor point where a prop drink meets the mascot (box units at rest). */
  var MOUTH = [CX, 86.8];

  function themeFace(name, p) {
    var m = themeMascot();
    var file = m && m.faces && has(m.faces, name) ? m.faces[name] : '';
    return themeDrawing(file, (p || 'mascot') + '-' + name);
  }

  function neutralDots(y, op) {
    var a = op == null ? '' : ' opacity="' + op + '"';
    return (
      '<circle cx="' +
      fixed(CX - 10) +
      '" cy="' +
      y +
      '" r="3" fill="#23262e"' +
      a +
      '/>' +
      '<circle cx="' +
      fixed(CX + 10) +
      '" cy="' +
      y +
      '" r="3" fill="#23262e"' +
      a +
      '/>'
    );
  }

  /**
   * What draws each face, by its name, and the drinking face: uses the theme
   * pack's sanitized mascot face SVG when supplied, otherwise neutral minimal
   * geometric indicator dots.
   */
  var FACE_DRAW = {
    /** Working face: theme SVG or neutral pointer-following dots. */
    bright: function (p) {
      return themeFace('bright', p) || '<g class="m-look">' + neutralDots(68) + '</g>';
    },
    /** Calm face: theme SVG or neutral pointer-following dots. */
    calm: function (p) {
      return themeFace('calm', p) || '<g class="m-look">' + neutralDots(68) + '</g>';
    },
    /** Sleeping face: theme SVG or dimmed neutral dots. */
    sleep: function (p) {
      return themeFace('sleep', p) || neutralDots(68, 0.45);
    },
    /** Waiting face: theme SVG or lowered neutral dots. */
    sad: function (p) {
      return themeFace('sad', p) || '<g class="m-look">' + neutralDots(70) + '</g>';
    },
    /** Happy face: theme SVG or minimal neutral indicator dots. */
    happy: function (p) {
      return themeFace('happy', p) || neutralDots(66) + '<circle cx="' + CX + '" cy="76" r="2" fill="#23262e"/>';
    },
    /** Delighted face: theme SVG or minimal neutral indicator dots. */
    delighted: function (p) {
      return themeFace('delighted', p) || neutralDots(66) + '<circle cx="' + CX + '" cy="76" r="2" fill="#23262e"/>';
    },
    /** Click reaction face: theme SVG or minimal neutral indicator dots. */
    joyful: function (p) {
      return themeFace('joyful', p) || neutralDots(66) + '<circle cx="' + CX + '" cy="76" r="2" fill="#23262e"/>';
    },
    /** Drinking face: theme SVG or neutral indicator dots with anchor mark. */
    drink: function (p) {
      return themeFace('drink', p) || neutralDots(68, 0.7) + '<circle cx="' + MOUTH[0] + '" cy="' + MOUTH[1] + '" r="2" fill="#23262e"/>';
    },
  };

  function zPath(x, y, s) {
    return 'M' + x + ',' + y + ' h' + s + ' l' + -s + ',' + s + ' h' + s;
  }

  /** Three small "z" letters beside the head while sleeping. */
  function zzz() {
    var c = '#a4aed0';
    return (
      '<g class="m-zzz">' +
      '<path class="m-z m-z1" d="' +
      zPath(94, 33, 3.6) +
      '" fill="none"' +
      ol(c, 1.1) +
      '/>' +
      '<path class="m-z m-z2" d="' +
      zPath(102, 19, 4.6) +
      '" fill="none"' +
      ol(c, 1.2) +
      '/>' +
      '<path class="m-z m-z3" d="' +
      zPath(110, 8, 3.4) +
      '" fill="none"' +
      ol(c, 1.1) +
      '/>' +
      '</g>'
    );
  }

  /** A heart about the origin. */
  var HEART = 'M0,3.6 C-5.2,0 -4.8,-4.2 -2.2,-4.2 C-1,-4.2 -0.3,-3.4 0,-2.6 C0.3,-3.4 1,-4.2 2.2,-4.2 ' + 'C4.8,-4.2 5.2,0 0,3.6 Z';

  Object.assign(P, {
    BODY_R: BODY_R,
    COLOR: COLOR,
    CX: CX,
    FACES: FACES,
    FACE_DRAW: FACE_DRAW,
    FACE_STATE: FACE_STATE,
    FLAT_FLOOR: FLAT_FLOOR,
    FLAT_R: FLAT_R,
    FLOOR: FLOOR,
    HEART: HEART,
    MOODS: MOODS,
    MOOD_FACE: MOOD_FACE,
    MOUTH: MOUTH,
    STATE_FACES: STATE_FACES,
    TOP_Y: TOP_Y,
    body: body,
    defs: defs,
    fixed: fixed,
    flatY: flatY,
    has: has,
    normMood: normMood,
    num: num,
    twinkle: twinkle,
    zzz: zzz,
  });
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
