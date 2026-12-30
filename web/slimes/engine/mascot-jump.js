/*
 * The path of a click's jump (part of Mascots, see mascots.js): the plain one,
 * the logo's, and the assisted one an item declares, fitted to the room the
 * page leaves.
 */
(function (root) {
  'use strict';
  var P = (root.MascotParts = root.MascotParts || /** @type {MascotParts} */ ({}));
  var BODY_R = P.BODY_R,
    CX = P.CX,
    FLAT_FLOOR = P.FLAT_FLOOR,
    FLAT_R = P.FLAT_R,
    FLOOR = P.FLOOR,
    TOP_Y = P.TOP_Y,
    crestOf = P.crestOf,
    fixed = P.fixed,
    flatY = P.flatY,
    pack = P.pack,
    partsOf = P.partsOf,
    state = P.state;

  // The click reaction of the original, measured every 1/60 s on a card
  // (CSS px at a 59.2 px drawing box): [ms, top of the drawing, height,
  // width]. At rest the box is 58.4 high, 60.2 wide, its foot at 71.9.
  // The logo's jump takes its squash and stretch from the height and
  // width (one keyframe per row, below); the bots' leap takes its pose
  // from CLICK_ROWS and the path of its floor from FLOOR_PATH.
  var JUMP_ROWS = [
    [0, 13.5, 58.4, 60.2],
    [17, 15.8, 55.8, 62.6],
    [33, 18.8, 52.7, 65.4],
    [50, 21.1, 50, 67.7],
    [67, 24.3, 46.7, 70.7],
    [83, 26.6, 44.1, 72.7],
    [100, 29.8, 40.8, 75.6],
    [117, 32.5, 37.9, 77.9],
    [133, 33.3, 36.9, 78.9],
    [150, 29.7, 39.5, 77.4],
    [167, 23.2, 44.4, 75.3],
    [183, 13.9, 51.5, 71.9],
    [200, 1.8, 61, 67.6],
    [217, -11.7, 71.7, 62.6],
    [233, -23.5, 81.3, 58],
    [250, -33.6, 89.7, 54],
    [267, -40.6, 95.6, 51.1],
    [283, -43.3, 98, 49.8],
    [300, -44, 98.5, 49.5],
    [317, -42.1, 96.2, 49.7],
    [333, -40.9, 93.5, 49.3],
    [350, -37, 87.9, 49],
    [367, -34.4, 82.3, 47.8],
    [383, -32.4, 80.3, 49.5],
    [400, -32.7, 81.5, 52.5],
    [417, -32.2, 81.8, 54.8],
    [433, -32.4, 82.3, 55.8],
    [450, -30.9, 81.3, 56.6],
    [467, -28.8, 79.8, 57.3],
    [483, -23.2, 75.6, 59.2],
    [500, -15.1, 69.5, 61.6],
    [517, -4.4, 61.6, 64.6],
    [533, 6.4, 53.9, 67.2],
    [550, 15.6, 49.5, 73.9],
    [567, 22.9, 46, 79.8],
    [583, 27.3, 43.8, 83.4],
    [600, 29.8, 42.6, 85.4],
    [617, 29.4, 42.9, 84.9],
    [633, 27.9, 44.3, 82.8],
    [650, 24, 47.6, 77.6],
    [667, 19.3, 51.6, 71.1],
    [683, 13.5, 56.3, 63.7],
    [700, 7.6, 62.7, 60.6],
    [717, 2.5, 68.1, 58],
    [733, 0.2, 70.5, 56.9],
    [750, -0.8, 71.3, 56.4],
    [767, 0.5, 70, 56.8],
    [783, 2.2, 68, 57.1],
    [800, 5.7, 64.4, 58.1],
    [817, 8.5, 61.5, 58.8],
    [833, 10, 60.6, 60.6],
    [850, 10.4, 60.4, 61.3],
    [867, 10.4, 60.4, 61.2],
    [883, 10.1, 60.7, 60.6],
    [900, 9.6, 61.1, 59.5],
    [917, 9.3, 61.4, 58.5],
    [933, 8.9, 61.6, 57.7],
    [950, 9.2, 61.4, 57.7],
  ];
  // The pose of the body during the original's click reaction, measured
  // every 1/30 s about the middle of the body's floor line: [ms, sideways
  // shift of that point (px on a card about 164 px wide, whose drawing box
  // is about 96.7 px: PX units of the 120 box per px), width, height,
  // tilt (degrees; negative leans the top to the left)]. A deep squash, a
  // leap with a stretch while tilting to one side (about -15 degrees near
  // 300 ms) and swinging the other way near the top (about +11 near
  // 450 ms), a landing squash (about 600 ms) and a damped rocking (about
  // -3, +4, -1 degrees) until it is settled at about 1 s; the body sways
  // sideways with the tilt and the worn item turns with the head.
  var PX = 120 / 96.7;

  var CLICK_ROWS = [
    [0, 0, 1.002, 1.002, 0],
    [33, -0.14, 1.1, 0.893, 0],
    [67, -0.28, 1.197, 0.786, 0],
    [100, -0.41, 1.293, 0.679, 0],
    [133, -0.5, 1.354, 0.609, -0.02],
    [167, -0.2, 1.275, 0.716, -0.56],
    [200, 0.71, 1.104, 0.952, -2.66],
    [233, 1.9, 0.911, 1.225, -7.46],
    [267, 2.83, 0.79, 1.409, -12.86],
    [300, 3.38, 0.759, 1.463, -14.67],
    [333, 2.72, 0.757, 1.456, -10.93],
    [367, 0.82, 0.768, 1.418, -2.01],
    [400, -1.52, 0.793, 1.367, 6.64],
    [433, -2.88, 0.808, 1.341, 10.68],
    [467, -2.55, 0.819, 1.326, 10.18],
    [500, -1.42, 0.897, 1.211, 5.42],
    [533, -0.12, 1.039, 1.005, 0.2],
    [567, 0.5, 1.167, 0.82, -2.23],
    [600, 0.13, 1.222, 0.742, -2.81],
    [633, 0.02, 1.199, 0.772, -2.66],
    [667, 0.02, 1.087, 0.921, -1.44],
    [700, -0.03, 0.945, 1.107, 1.56],
    [733, -0.07, 0.879, 1.192, 3.77],
    [767, -0.04, 0.894, 1.171, 3.19],
    [800, 0.01, 0.952, 1.092, 0.95],
    [833, 0.03, 1.007, 1.018, -0.67],
    [867, 0.01, 1.021, 0.999, -0.89],
    [900, 0.01, 1.007, 1.009, -0.51],
    [933, 0.02, 0.989, 1.021, -0.06],
    [967, 0.02, 0.991, 1.017, 0],
    [1000, 0.01, 0.995, 1.011, 0],
    [1033, 0.01, 0.998, 1.007, 0],
    [1067, 0, 1, 1, 0],
  ];
  // The path of the body's floor during the original's click reaction,
  // every 25 ms from 0 to 1100 ms: how far the bottom of the body (its
  // lowest light pixel row, to a fraction of a pixel) is above its resting
  // floor, in body widths at rest, measured on frozen frames of a real
  // click (test/mascots/pixels.mjs, the jump25 part). The jelly sinks a
  // little below its floor in the squash (about 0.06 near 125 ms), takes
  // off near 165 ms, rises without a dip to about 0.53 near 450 ms, lands
  // near 580 ms and sinks again in the landing squash (about 0.03), makes
  // a second hop of about 0.065 near 750 ms and settles slowly, about 0.013
  // up until near 975 ms, back on its floor by 1100 ms. (The settling rows
  // were made non-increasing: the frames rise there by 0.003, a fifth of a
  // pixel on a card, as the breathing begins again.)
  var FLOOR_PATH = [
    0, -0.012, -0.026, -0.038, -0.049, -0.061, -0.039, 0.031, 0.14, 0.258, 0.352, 0.403, 0.414, 0.429, 0.465, 0.511, 0.517, 0.522, 0.526,
    0.498, 0.414, 0.283, 0.132, 0.018, -0.03, -0.026, -0.006, 0.027, 0.051, 0.06, 0.063, 0.057, 0.041, 0.022, 0.013, 0.013, 0.013, 0.013,
    0.013, 0.013, 0.012, 0.009, 0.007, 0.003, 0,
  ];

  var FLOOR_STEP = 25;
  /** The body's width at rest (units of the 120 box). */
  var BODY_W = 2 * 49.4;
  // Between the measured rows the floor follows a monotone cubic through
  // them (Fritsch-Carlson): smooth, and never above or below its two
  // neighbouring rows, so it adds no bump and no dip of its own.
  var FLOOR_SLOPES = (function (y) {
    var n = y.length,
      d = [],
      m = [],
      i;
    for (i = 0; i < n - 1; i++) d.push(y[i + 1] - y[i]);
    for (i = 0; i < n; i++) m.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] > 0 ? (d[i - 1] + d[i]) / 2 : 0);
    for (i = 0; i < n - 1; i++) {
      if (d[i] === 0) {
        m[i] = m[i + 1] = 0;
        continue;
      }
      var a = m[i] / d[i],
        b = m[i + 1] / d[i],
        h = a * a + b * b;
      if (h > 9) {
        m[i] = ((3 * a) / Math.sqrt(h)) * d[i];
        m[i + 1] = ((3 * b) / Math.sqrt(h)) * d[i];
      }
    }
    return m;
  })(FLOOR_PATH);

  function floorRise(t) {
    var y = FLOOR_PATH,
      m = FLOOR_SLOPES,
      x = Math.max(0, t) / FLOOR_STEP,
      i = Math.floor(x);
    if (i >= y.length - 1) return y[y.length - 1];
    var s = x - i,
      s2 = s * s,
      s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * y[i] + (s3 - 2 * s2 + s) * m[i] + (-2 * s3 + 3 * s2) * y[i + 1] + (s3 - s2) * m[i + 1];
  }
  /** Points along the body's circular boundary, for its lowest point in a pose. */
  function outlinePoints(shape) {
    var r = shape === 'flat' ? FLAT_R : BODY_R;
    var cy = (shape === 'flat' ? FLAT_FLOOR : FLOOR) - r;
    var out = [];
    for (var i = 0; i < 64; i++) {
      var a = (i * 2 * Math.PI) / 64;
      out.push([CX + r * Math.sin(a), cy - r * Math.cos(a)]);
    }
    return out;
  }

  /** Points along each body shape's outline, made once per shape. */
  var OUTLINE_PTS = {};
  // How much further than at rest the lowest point of the body reaches
  // below the middle of its floor line when it is scaled and tilted about
  // that point (units): a tilted body touches the ground with a corner, so
  // its pivot is lifted by this much more for its bottom to be where the
  // floor path says.
  function dropOf(sx, sy, deg, shape) {
    var pts = OUTLINE_PTS[shape] || (OUTLINE_PTS[shape] = outlinePoints(shape));
    var floorY = shape === 'flat' ? FLAT_FLOOR : FLOOR,
      r = (deg * Math.PI) / 180,
      c = Math.cos(r),
      sn = Math.sin(r);
    var low = -Infinity,
      rest = -Infinity;
    for (var i = 0; i < pts.length; i++) {
      var x = pts[i][0] - CX,
        y = pts[i][1] - floorY;
      low = Math.max(low, x * sx * sn + y * sy * c);
      rest = Math.max(rest, y);
    }
    return low - rest;
  }

  /** How long the plain click jump lasts. */
  var JUMP_MS = 1100;
  // The pivot (the middle of the body's floor) from the foot of the box,
  // where the jump group's transform origin is.
  var PIVOT_X = fixed(CX - 60),
    PIVOT_Y = fixed(FLOOR - 120);

  function aboutFloor(dx, dy, r, sx, sy, py) {
    py = py == null ? PIVOT_Y : py;
    return (
      'translate(' +
      fixed(PIVOT_X + dx) +
      'px,' +
      fixed(py + dy) +
      'px) rotate(' +
      fixed(r) +
      'deg) scale(' +
      sx +
      ',' +
      sy +
      ') translate(' +
      fixed(-PIVOT_X) +
      'px,' +
      fixed(-py) +
      'px)'
    );
  }

  function row(table, t, i) {
    for (var k = 1; k < table.length; k++) {
      var a = table[k - 1],
        b = table[k];
      if (t <= b[0]) return a[i] + ((b[i] - a[i]) * (t - a[0])) / (b[0] - a[0]);
    }
    return table[table.length - 1][i];
  }
  // The times of the keyframes: 60 per second up to `ms`, plus every time
  // the tilt (column `col` of `table`) passes through upright: between
  // keyframes the browser moves the lift in a straight line, and a body
  // tilting from one side to the other is lowest-cornered on both sides
  // but not upright between, so a keyframe there keeps its floor on the
  // path.
  function jumpTimes(ms, table, col) {
    var out = [];
    for (var t = 0; t < ms; t += 1000 / 60) out.push(Math.round(t * 10) / 10);
    for (var k = 1; k < table.length; k++) {
      var a = table[k - 1],
        b = table[k];
      if (a[col] * b[col] < 0) out.push(Math.round((a[0] + ((b[0] - a[0]) * a[col]) / (a[col] - b[col])) * 10) / 10);
    }
    return out
      .sort(function (x, y) {
        return x - y;
      })
      .concat([ms]);
  }
  // The pose of every keyframe, computed once: [ms, sideways
  // shift, lift of the pivot, tilt, width, height, rise of the floor]. The
  // pivot is lifted by the floor path's rise plus the posed body's reach
  // below it, so the body's lowest point follows the floor path exactly:
  // on the ground in the squashes and after landing (where the rocking
  // body rolls on its bottom), one smooth arc in the air.
  // The leap is higher than the floor path alone gives (the owner, 2026-12-12:
  // "the slime reaches lower when it jumps"): the main arc by JUMP_GAIN and
  // the small second hop by HOP_GAIN, so that the body's top follows the
  // reference table (about 0.97 box widths above its rest at the apex,
  // 300 ms) in the same timing, squash and landing.
  var JUMP_GAIN = 1.57,
    HOP_GAIN = 1.25;

  function plainRise(t) {
    return floorRise(t) * (t < 600 ? JUMP_GAIN : HOP_GAIN);
  }

  var jumpPoses = /** @type {number[][] | null} */ (null);

  /** The pose of every keyframe of the plain jump, computed once. */
  function posesOfJump() {
    return (
      jumpPoses ||
      (jumpPoses = jumpTimes(JUMP_MS, CLICK_ROWS, 4).map(function (t) {
        var sx = fixed(row(CLICK_ROWS, t, 2) * 1000) / 1000,
          sy = fixed(row(CLICK_ROWS, t, 3) * 1000) / 1000,
          r = row(CLICK_ROWS, t, 4);
        var rise = plainRise(t) * BODY_W;
        return [t, row(CLICK_ROWS, t, 1) * PX, rise + dropOf(sx, sy, r, 'round'), r, sx, sy, rise];
      }))
    );
  }
  // Where the highest point of the body is while it poses: [x, y] in the
  // box's units, for a pose that shifts the floor's middle by (dx, dy),
  // turns by `deg` and is scaled (sx, sy) about it. The x is the dome's
  // apex (smooth), the y the highest of the outline.
  function topUnder(dx, dy, deg, sx, sy) {
    var pts = OUTLINE_PTS.round || (OUTLINE_PTS.round = outlinePoints('round'));
    var r = (deg * Math.PI) / 180,
      c = Math.cos(r),
      sn = Math.sin(r),
      top = Infinity;
    for (var i = 0; i < pts.length; i++) {
      top = Math.min(top, FLOOR + dy + (pts[i][0] - CX) * sx * sn + (pts[i][1] - FLOOR) * sy * c);
    }
    return [CX + dx + (TOP_Y - FLOOR) * sy * -sn, top];
  }
  /** The path of that point through a list of poses: [[ms, x, y]]. */
  function topPath(poses) {
    return poses.map(function (p) {
      var t = topUnder(p[1], -p[2], p[3], p[4], p[5]);
      return [p[0], t[0], t[1], p[4]];
    });
  }

  /** The body's top at `t` ms of a path as topPath gives it: [x, y, width]. */
  function topAt(path, t) {
    var n = path.length;
    if (t <= path[0][0]) return [path[0][1], path[0][2], path[0][3] || 1];
    for (var k = 1; k < n; k++) {
      if (t <= path[k][0]) {
        var a = path[k - 1],
          b = path[k],
          s = (t - a[0]) / (b[0] - a[0] || 1);
        return [a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s, (a[3] || 1) + ((b[3] || 1) - (a[3] || 1)) * s];
      }
    }
    return [path[n - 1][1], path[n - 1][2], path[n - 1][3] || 1];
  }

  /** The keyframes of the jump group through `poses` (the plain jump's). */
  function jumpFrames(poses, ms) {
    ms = ms || JUMP_MS;
    return (poses || posesOfJump()).map(function (p) {
      return { offset: p[0] / ms, transform: aboutFloor(p[1], -p[2], p[3], p[4], p[5]) };
    });
  }
  /**
   * The ground shadow follows the body sideways and in width, and shrinks
   * and fades as the body's floor leaves the ground.
   */
  function shadowFrames(poses, ms) {
    ms = ms || JUMP_MS;
    return (poses || posesOfJump()).map(function (p) {
      var f = Math.max(0.35, Math.min(1, 1 - p[6] / 36));
      return {
        offset: p[0] / ms,
        transform: 'translateX(' + fixed(p[1]) + 'px) scale(' + fixed(p[4] * f) + ',' + fixed(f) + ')',
        opacity: fixed(0.25 + 0.75 * f),
      };
    });
  }
  /**
   * The logo's own jump, as the original's: the same squash and stretch,
   * but about the body's floor and almost without leaving it, so the logo
   * stays mostly on screen: the top of its head rises about 25 px on the
   * 54 px logo, near 380 ms. It takes off
   * a little later than a card's slime (LOGO_TIME maps the card's times to
   * the logo's) and wobbles while stretched; LOGO_TILT is [ms, degrees]
   * (negative leans the top to the left), fitted to frames of the
   * original. Its floor follows the bots' floor path at its own height
   * (LOGO_ARC times the bots' rise, at the card's time of each frame): the
   * same one smooth arc, no dip, and the small second hop.
   * After landing it rocks like the bots (about -3, +4, -1 degrees, at the
   * card's times mapped by LOGO_TIME) and its body sways sideways against
   * the tilt (LOGO_SWAY units per degree, as the bots' measured sway: about
   * 3 px at 15 degrees on their card) while it is in the air.
   */
  var LOGO_MS = 950;

  var LOGO_TIME = [
    [0, 0],
    [300, 340],
    [950, 950],
  ];

  var LOGO_TILT = [
    [0, 0],
    [200, 0],
    [340, -2],
    [400, -13],
    [425, -2],
    [450, 10],
    [500, 4],
    [560, 0],
    [621, -2.8],
    [746, 3.8],
    [872, -0.9],
    [950, 0],
  ];

  var LOGO_ARC = 0.08;

  var LOGO_SWAY = -0.28;

  function along(table, t) {
    return row(table, t, 1);
  }
  // The logo's times back to the card's.
  var LOGO_CARD = LOGO_TIME.map(function (p) {
    return [p[1], p[0]];
  });

  var logoPoses = /** @type {number[][] | null} */ (null);

  function posesOfLogo() {
    return (
      logoPoses ||
      (logoPoses = jumpTimes(LOGO_MS, LOGO_TILT, 1).map(function (t) {
        var card = along(LOGO_CARD, t),
          tilt = along(LOGO_TILT, t);
        var sx = fixed((row(JUMP_ROWS, card, 3) / 60.2) * 1000) / 1000,
          sy = fixed((row(JUMP_ROWS, card, 2) / 58.4) * 1000) / 1000;
        var rise = LOGO_ARC * floorRise(card) * BODY_W;
        return [t, t < 560 ? LOGO_SWAY * tilt : 0, rise + dropOf(sx, sy, tilt, 'flat'), tilt, sx, sy, rise];
      }))
    );
  }
  // A pose with `fit` (0..1) of its way up: the rise, the sway, the tilt and
  // a stretch are cut down to it, a squash (which only lowers) plays in full.
  function fitted(p, fit) {
    var k = p[5] > 1 ? fit : 1;
    return [p[0], fit * p[1], fit * p[2], fit * p[3], 1 + k * (p[4] - 1), 1 + k * (p[5] - 1), fit * p[6]];
  }
  /** `fit` is how much of the jump there is room for (logoFit). */
  function logoJumpFrames(fit) {
    var py = fixed(FLAT_FLOOR - 120);
    return posesOfLogo()
      .map(function (pose) {
        var p = fitted(pose, fit);
        return { offset: p[0] / LOGO_MS, transform: aboutFloor(p[1], -p[2], p[3], p[4], p[5], py) };
      })
      .concat([{ offset: 1, transform: aboutFloor(0, 0, 0, 1, 1, py) }]);
  }
  /**
   * Its shadow stays on the bar, follows the body's width and fades a
   * little while the floor is off the bar.
   */
  function logoShadowFrames(fit) {
    return posesOfLogo()
      .map(function (pose) {
        var p = fitted(pose, fit),
          f = 1 - p[6] / 20;
        return { offset: p[0] / LOGO_MS, transform: 'scale(' + fixed(p[4] * f) + ',' + fixed(f) + ')', opacity: fixed(f) };
      })
      .concat([{ offset: 1, transform: 'scale(1,1)', opacity: 1 }]);
  }
  // The window's top edge is the logo's ceiling: how much of the jump keeps
  // everything it moves (the body and what it wears now) 2 px below it.
  // What flies on its own (data-flies) takes no room: it may pass the edge.
  // Heights are taken from the body's top, so a hop or a breath under way at
  // the click does not count.
  var LOGO_LEAST = 0.36;

  /** How much of the logo's jump the window has room for, 0 to 1. */
  function logoFit(el) {
    var svg = el.querySelector('.m-svg'),
      body = el.querySelector('.m-jelly > path');
    if (!svg || !body || !svg.getBoundingClientRect) return 1;
    var r = svg.getBoundingClientRect(),
      k = r.width / 120;
    if (!k) return 1;
    var b = body.getBoundingClientRect(),
      rest = flatY(TOP_Y),
      ceiling = (2 - r.top) / k,
      points = [];
    [].forEach.call(
      el.querySelectorAll('.m-jump path, .m-jump circle, .m-jump ellipse, .m-jump rect, .m-jump line, .m-jump polygon, .m-jump polyline'),
      function (/** @type {Element} */ n) {
        if (n.closest('[data-flies]')) return;
        var q = n.getBoundingClientRect();
        // Not the outfits it does not wear (not displayed, so without a box).
        if (!q.width && !q.height) return;
        var y = rest + (q.top - b.top) / k;
        points.push([(q.left - r.left) / k, y], [(q.right - r.left) / k, y]);
      },
    );
    var fit = 1;
    posesOfLogo().forEach(function (p) {
      var a = (p[3] * Math.PI) / 180,
        sn = Math.sin(a),
        c = Math.cos(a);
      points.forEach(function (q) {
        var y = FLAT_FLOOR - p[2] + (q[0] - CX) * p[4] * sn + (q[1] - FLAT_FLOOR) * p[5] * c,
          up = q[1] - y;
        if (up > 0) fit = Math.min(fit, Math.max(0, q[1] - ceiling) / up);
      });
    });
    // It always leaves the floor in plain sight: what is held highest (the
    // open umbrella) may touch the edge for that moment.
    return Math.max(LOGO_LEAST, fit);
  }

  function pose(y, r, sx, sy) {
    return 'translateY(' + fixed(y) + 'px) rotate(' + r + 'deg) scale(' + sx + ',' + sy + ')';
  }

  // A worn item may declare `jump` (docs/THEMES.md): a lift factor, an
  // airtime and the moments of its beats. A slime wearing one jumps by
  // this plan instead of the plain one: the plain crouch and take-off
  // (the first 175 ms are the plain jump's own), a climb of one boost per
  // beat of `climb` (the body rises with each beat and sags a little
  // before the next), a brief hover at the top with a small bob at each
  // beat of `hover`, a gentle glide down, and the plain jump's own landing
  // squash and settling (shifted in time), on the floor afterwards. The
  // item's own animation uses four numbers the engine animates on the
  // slime for the length of the jump (it also has the class m-assist):
  //   --m-air    0..1  the jump is on: up over the crouch, down over the
  //                    landing;
  //   --m-beat   0..1  0 just before each beat, 1 at the end of its
  //                    downstroke, back to 0 by the next beat;
  //   --m-glide  0..1  1 during the glide down;
  //   --m-land   0..1  a pulse around touching down.
  // A plain jump (no such item) never reaches any of this. Under reduced
  // motion: a single plain hop of the same height, class m-assist-still.
  var ASSIST_LAND = 525; // the plain landing's tail: touch-down at 575 ms of 1100

  /** The jump of the first item of the look that declares one, or null. */
  function assistOf(/** @type {string} */ look) {
    var j = /** @type {MascotJump | null | undefined} */ (null);
    partsOf(look).forEach(function (n) {
      var it = pack.items[n];
      if (!j && it && it.jump && Array.isArray(it.jump.climb)) j = it.jump;
    });
    return j;
  }
  // A monotone cubic through points [t, y] (any spacing): never above or
  // below its two neighbours (as FLOOR_SLOPES, for uneven steps).
  function monotone(pts) {
    var n = pts.length,
      d = [],
      m = [],
      i;
    for (i = 0; i < n - 1; i++) d.push((pts[i + 1][1] - pts[i][1]) / (pts[i + 1][0] - pts[i][0]));
    for (i = 0; i < n; i++) m.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] > 0 ? (d[i - 1] + d[i]) / 2 : 0);
    for (i = 0; i < n - 1; i++) {
      if (d[i] === 0) {
        m[i] = m[i + 1] = 0;
        continue;
      }
      var a = m[i] / d[i],
        b = m[i + 1] / d[i],
        h = a * a + b * b;
      if (h > 9) {
        m[i] = ((3 * a) / Math.sqrt(h)) * d[i];
        m[i + 1] = ((3 * b) / Math.sqrt(h)) * d[i];
      }
    }
    return function (t) {
      if (t <= pts[0][0]) return pts[0][1];
      for (var k = 1; k < n; k++) {
        if (t <= pts[k][0]) {
          var h = pts[k][0] - pts[k - 1][0],
            s = (t - pts[k - 1][0]) / h,
            s2 = s * s,
            s3 = s2 * s;
          return (
            (2 * s3 - 3 * s2 + 1) * pts[k - 1][1] + (s3 - 2 * s2 + s) * h * m[k - 1] + (-2 * s3 + 3 * s2) * pts[k][1] + (s3 - s2) * h * m[k]
          );
        }
      }
      return pts[n - 1][1];
    };
  }
  // The floor's path of an assisted jump to `peak` body widths: [[ms, rise]],
  // with when its last beat is over and when the glide down begins.
  function assistFloor(plan, peak) {
    var pts = [],
      k,
      prev = -1;
    function add(t, y) {
      t = Math.max(t, prev + 10);
      pts.push([t, y]);
      prev = t;
    }
    for (k = 0; k <= 7; k++) add(k * FLOOR_STEP, FLOOR_PATH[k] * JUMP_GAIN);
    var c = plan.beats.slice(0, plan.climbs);
    add(c[0], 0.12 * peak);
    c.forEach(function (b, i) {
      var gap = i + 1 < plan.climbs ? c[i + 1] - b : 400,
        lvl = plan.climbs > 1 ? peak * (0.35 + (0.65 * i) / (plan.climbs - 1)) : peak;
      var up = Math.min(190, 0.62 * gap);
      add(b + up, lvl);
      if (i + 1 < plan.climbs) add(c[i + 1], lvl - 0.1 * peak);
    });
    plan.beats.slice(plan.climbs).forEach(function (b, i, all) {
      var gap = i + 1 < all.length ? all[i + 1] - b : 500,
        up = Math.min(240, 0.6 * gap);
      add(b, 0.8 * peak);
      add(b + up, peak);
    });
    var last = prev,
      glideAt = last + 200;
    add(glideAt, 0.96 * peak);
    var landRise = floorRise(565);
    add(Math.max(prev + 60, (glideAt + plan.stitch) / 2 + 40), 0.3 * peak);
    add(Math.max(prev + 60, plan.stitch), landRise);
    return { pts: pts, last: last, glideAt: glideAt };
  }
  // The pose's rows, as CLICK_ROWS': the plain take-off, a stretch at each
  // beat, then the plain landing shifted to the end.
  function assistRows(plan, glideAt) {
    var rows = [],
      pt = -1;
    function put(t, dx, sx, sy, r) {
      if (t <= pt + 20) return;
      rows.push([t, dx, sx, sy, r]);
      pt = t;
    }
    CLICK_ROWS.forEach(function (r) {
      if (r[0] <= 200) put(r[0], r[1], r[2], r[3], r[4]);
    });
    plan.beats.forEach(function (b, i) {
      var sign = i % 2 ? 1 : -1,
        hov = i >= plan.climbs;
      put(b - 60, 0.4 * sign, hov ? 0.99 : 0.96, hov ? 1.02 : 1.06, 1.2 * sign);
      put(b + 70, 0, hov ? 0.96 : 0.88, hov ? 1.07 : 1.2, -1.2 * sign);
      put(b + (hov ? 280 : 250), 0.2 * sign, 0.985, 1.025, 1.4 * sign);
    });
    put(glideAt, 0, 1.01, 0.99, 0);
    put(plan.stitch - 70, 0, 1, 1, 0);
    var land = plan.T - ASSIST_LAND - 575;
    CLICK_ROWS.concat([
      [1067, 0, 1, 1, 0],
      [1100, 0, 1, 1, 0],
    ]).forEach(function (r) {
      if (r[0] >= 533) put(r[0] + land, r[1], r[2], r[3], r[4]);
    });
    return rows;
  }
  // The poses (as posesOfJump's) of those rows over the floor's path.
  function assistPoses(rows, T, rise) {
    var poseT = jumpTimes(T, rows, 4).filter(function (t) {
      return t <= T;
    });
    return poseT.map(function (t) {
      var sx = fixed(row(rows, t, 2) * 1000) / 1000,
        sy = fixed(row(rows, t, 3) * 1000) / 1000,
        r = row(rows, t, 4);
      var rs = rise(t) * BODY_W;
      return [t, row(rows, t, 1) * PX, rs + dropOf(sx, sy, r, 'round'), r, sx, sy, rs];
    });
  }
  // Keyframes of one of the four numbers, from [[ms, value]] over `T` ms.
  function track(list, T) {
    var out = [],
      at = -1;
    list.forEach(function (p) {
      var t = Math.max(0, Math.min(T, Math.max(p[0], at + 1)));
      out.push({ offset: t / T, value: p[1] });
      at = t;
    });
    if (out[0].offset > 0) out.unshift({ offset: 0, value: out[0].value });
    if (out[out.length - 1].offset < 1) out.push({ offset: 1, value: out[out.length - 1].value });
    return out;
  }

  function beatTrack(plan, last) {
    var list = [[0, 0]];
    plan.beats.forEach(function (b, i) {
      var gap = i + 1 < plan.beats.length ? plan.beats[i + 1] - b : 500,
        down = Math.min(i >= plan.climbs ? 260 : 150, 0.45 * gap);
      list.push([b, 0], [b + down, 1]);
    });
    list.push([Math.min(plan.T - 400, last + 500), 0]);
    return track(list, plan.T);
  }
  // The four numbers the item's own animation reads.
  function assistVars(plan, floor) {
    var touch = plan.T - ASSIST_LAND;
    var air = [
      [0, 0],
      [220, 1],
      [touch - 60, 1],
      [touch + 330, 0],
    ];
    var glide = [
      [0, 0],
      [floor.glideAt, 0],
      [Math.min(floor.glideAt + 240, touch - 200), 1],
      [touch - 90, 1],
      [touch + 120, 0],
    ];
    var land = [
      [0, 0],
      [touch - 30, 0],
      [touch + 90, 1],
      [touch + 480, 0],
    ];
    return {
      '--m-air': track(air, plan.T),
      '--m-beat': beatTrack(plan, floor.last),
      '--m-glide': track(glide, plan.T),
      '--m-land': track(land, plan.T),
    };
  }
  // The plan of one assisted jump: its poses, the animation of the four
  // numbers, and the length. `peak` is the rise at the top, in body widths.
  function assistPlan(j, peak) {
    var T = Math.round(j.ms);
    var plan = {
      T: T,
      stitch: T - ASSIST_LAND - 10,
      climbs: j.climb.length,
      beats: j.climb.concat(j.hover || []).map(function (f) {
        return f * T;
      }),
    };
    var floor = assistFloor(plan, peak);
    var floorOf = monotone(floor.pts);
    var rise = function (t) {
      return t >= plan.stitch ? plainRise(t - (T - ASSIST_LAND) + 575) : floorOf(t);
    };
    return { ms: T, poses: assistPoses(assistRows(plan, floor.glideAt), T, rise), vars: assistVars(plan, floor) };
  }
  // The lowest y (box units) that may be drawn at all in this page: 6 px
  // below the bottom of what the page marks `data-jump-ceiling` (the top
  // bar) above the slime and of the nearest ancestor that clips what is
  // drawn beyond its edge; null when nothing is above. The body's top keeps
  // HEADROOM units below it, room for what an item wears on the head (fins' tips, a ring) and for the
  // click's hearts above that (more for an item that reaches higher).
  var HEADROOM = 34;

  var HEART_ROOM = 28;
  // The lowest bottom edge of what the page marks as a ceiling above the
  // slime, whose box is `r`, or -Infinity.
  function ceilingsEdge(el, doc, r, side) {
    var edge = -Infinity;
    [].forEach.call(doc.querySelectorAll('[data-jump-ceiling]'), function (/** @type {Element} */ n) {
      if (n.contains(el)) return; // a slime inside what is marked (the logo) is not under it
      var b = n.getBoundingClientRect();
      if (b.height > 0 && b.right > r.left - side && b.left < r.right + side && b.top < r.top + r.height / 2)
        edge = Math.max(edge, b.bottom);
    });
    return edge;
  }
  // The edge, or the top of an ancestor that clips what is drawn above it.
  function clippedTop(el, doc, edge) {
    for (var c = el.parentElement; c && c !== doc.documentElement; c = c.parentElement) {
      if (root.getComputedStyle(c).overflowY !== 'visible') edge = Math.max(edge, c.getBoundingClientRect().top);
    }
    return edge;
  }

  /** The lowest y, in box units, that may be drawn above the slime; null when nothing is above it. */
  function jumpEdge(el, pad) {
    var svg = el.querySelector('.m-svg'),
      doc = root.document;
    if (!svg || !svg.getBoundingClientRect || !doc || !root.getComputedStyle) return null;
    var r = svg.getBoundingClientRect(),
      k = r.width / 120;
    if (!k) return null;
    var edge = clippedTop(el, doc, ceilingsEdge(el, doc, r, (pad || 0) * k));
    return edge === -Infinity ? null : (edge + 6 - r.top) / k;
  }
  /**
   * How far the highest drawn point of what the slime wears is above the
   * body's top at rest (units).
   */
  function itemRiseOf(st) {
    if (!st || !root.document) return 0;
    return Math.max(0, Math.min(40, TOP_Y - crestOf(st.item, root.document, 'round')));
  }
  // The lowest y the body's top may reach: the edge plus the room that the
  // item and the hearts above it need.
  function topLimit(el, st) {
    var e = jumpEdge(el);
    return e == null ? null : e + Math.max(HEADROOM, itemRiseOf(st) + HEART_ROOM);
  }

  /** The lowest y the body's top may reach in an assisted jump, or null. */
  function assistCeiling(el) {
    return topLimit(el, state && state.get(el));
  }
  // The body's height at rest, in box units.
  var BODY_H = FLOOR - 25.3;

  /**
   * The highest the body's top gets in a plan, in box units: the body,
   * stretched by each pose's height, over that pose's floor.
   */
  function topOfPlan(plan) {
    var y = Infinity;
    plan.poses.forEach(function (p) {
      y = Math.min(y, FLOOR - p[2] - BODY_H * p[5]);
    });
    return y;
  }
  /**
   * The item's lift as the rise of the floor at the top (body widths):
   * the body's TOP reaches `lift` times as high above its rest as the plain
   * jump's top does (the plain jump's top also gains the stretch of the
   * leap, which an assisted body, flying about in its own shape, has not,
   * so the floor must rise further to get as high).
   */
  function liftPeak(j) {
    if (j.peakFit) return j.peakFit;
    var rest = FLOOR - BODY_H,
      target = rest - j.lift * (rest - topOfPlan({ poses: posesOfJump() }));
    var lo = FLOOR_PATH[18] * j.lift,
      hi = lo * 3;
    if (topOfPlan(assistPlan(j, lo)) <= target) return (j.peakFit = lo);
    for (var i = 0; i < 12; i++) {
      var mid = (lo + hi) / 2;
      if (topOfPlan(assistPlan(j, mid)) > target) lo = mid;
      else hi = mid;
    }
    return (j.peakFit = hi);
  }
  /**
   * The plan for a slime in this page: the item's lift, or less where the
   * body would go above the top bar (never less than 0.12 body widths of
   * rise at the top).
   */
  function assistFit(j, el) {
    var peak = liftPeak(j),
      plan = assistPlan(j, peak),
      ceil = assistCeiling(el);
    if (ceil == null || topOfPlan(plan) >= ceil) return { peak: peak, plan: plan };
    var lo = 0.12,
      hi = peak;
    for (var i = 0; i < 9; i++) {
      var mid = (lo + hi) / 2;
      if (topOfPlan(assistPlan(j, mid)) >= ceil) lo = mid;
      else hi = mid;
    }
    return { peak: lo, plan: assistPlan(j, lo) };
  }
  /** The single plain hop of reduced motion. */
  function assistStill(peak) {
    return [
      { offset: 0, transform: 'none' },
      { offset: 0.5, transform: 'translateY(' + fixed(-peak * BODY_W) + 'px)' },
      { offset: 1, transform: 'none' },
    ];
  }

  /** Reduced motion: a short squash in place instead of the jump. */
  var SQUASH_FRAMES = [
    { offset: 0, transform: pose(0, 0, 1, 1) },
    { offset: 0.35, transform: pose(0, 0, 1.1, 0.88) },
    { offset: 0.7, transform: pose(0, 0, 0.98, 1.02) },
    { offset: 1, transform: pose(0, 0, 1, 1) },
  ];

  Object.assign(P, {
    BODY_H: BODY_H,
    BODY_W: BODY_W,
    JUMP_MS: JUMP_MS,
    LOGO_MS: LOGO_MS,
    OUTLINE_PTS: OUTLINE_PTS,
    SQUASH_FRAMES: SQUASH_FRAMES,
    assistCeiling: assistCeiling,
    assistFit: assistFit,
    assistOf: assistOf,
    assistStill: assistStill,
    itemRiseOf: itemRiseOf,
    jumpEdge: jumpEdge,
    jumpFrames: jumpFrames,
    liftPeak: liftPeak,
    logoFit: logoFit,
    logoJumpFrames: logoJumpFrames,
    logoShadowFrames: logoShadowFrames,
    outlinePoints: outlinePoints,
    posesOfJump: posesOfJump,
    shadowFrames: shadowFrames,
    topAt: topAt,
    topPath: topPath,
  });
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
