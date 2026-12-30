/*
 * Painting a reading's parts into one texture (part of MascotGL, see gl.js).
 */
(function (root) {
  'use strict';

  var doc = root.document;
  if (!doc) return;
  var P = (root.MascotGLParts = /** @type {MascotGLParts} */ (root.MascotGLParts || {}));

  /** @returns {Promise<HTMLImageElement>} */
  function picture(/** @type {string} */ text) {
    return new Promise(function (done, fail) {
      var img = new Image(),
        url = root.URL.createObjectURL(new root.Blob([text], { type: 'image/svg+xml' }));
      // The address is taken back at once, so the picture is not kept after use.
      img.onload = function () {
        root.URL.revokeObjectURL(url);
        done(img);
      };
      img.onerror = function () {
        root.URL.revokeObjectURL(url);
        fail(new Error('a part could not be painted'));
      };
      img.src = url;
    });
  }

  // The largest side of a texture and of one tile in it.
  var LARGEST = 4096,
    LARGEST_TILE = 2040;

  // The tiles of a reading's parts at `res` pixels a unit, one for each phase of
  // a part, and the place of each part in the slime's box (null for an empty one).
  function tilesOf(/** @type {GlReading} */ taken, /** @type {number} */ res) {
    var tiles = /** @type {GlTile[]} */ ([]);
    var places = taken.parts.map(function (p, n) {
      var b = p.box;
      if (!(b[2] > b[0] && b[3] > b[1])) return null;
      // Whole pixels about the box's origin, so that a part that stands still
      // meets the screen's pixels as the drawing does.
      var x0 = Math.floor(b[0] * res) - 1,
        y0 = Math.floor(b[1] * res) - 1;
      var w = Math.min(LARGEST_TILE, Math.ceil(b[2] * res) + 1 - x0),
        h = Math.min(LARGEST_TILE, Math.ceil(b[3] * res) + 1 - y0);
      (p.frames || [p.body]).forEach(function (body, i) {
        tiles.push({ n: n, i: i, w: w, h: h, x: 0, y: 0, view: [x0 / res, y0 / res, w / res, h / res].join(' '), body: body + p.close });
      });
      return /** @type {GlPlace} */ ({ rect: [x0 / res, y0 / res, (x0 + w) / res, (y0 + h) / res], uv: [] });
    });
    return { tiles: tiles, places: places };
  }
  // Lays the tiles out in rows, the tallest first, a pixel between them; the size they take.
  function layOut(/** @type {GlTile[]} */ tiles) {
    var area = 0,
      widest = 0;
    tiles.forEach(function (t) {
      area += (t.w + 1) * (t.h + 1);
      widest = Math.max(widest, t.w + 2);
    });
    var width = Math.min(LARGEST, Math.max(widest, Math.ceil(Math.sqrt(area) * 1.15)));
    var x = 1,
      y = 1,
      row = 0;
    tiles
      .slice()
      .sort(function (a, b) {
        return b.h - a.h;
      })
      .forEach(function (t) {
        if (x + t.w + 1 > width) {
          x = 1;
          y += row + 1;
          row = 0;
        }
        t.x = x;
        t.y = y;
        x += t.w + 1;
        row = Math.max(row, t.h);
      });
    return { width: width, height: y + row + 1 };
  }
  function tileText(/** @type {GlTile} */ t) {
    var place = '<svg x="' + t.x + '" y="' + t.y + '" width="' + t.w + '" height="' + t.h + '" viewBox="' + t.view + '"';
    return place + ' preserveAspectRatio="none" overflow="hidden">' + t.body + '</svg>';
  }
  // The tiles as one picture, or null when they do not fit a texture.
  function atlasOf(/** @type {GlReading} */ taken, /** @type {number} */ res, /** @type {number} */ fine) {
    var made = tilesOf(taken, res),
      size = layOut(made.tiles),
      width = size.width,
      height = size.height;
    if (height > LARGEST) return null;
    made.tiles.forEach(function (t) {
      var uv = /** @type {GlPlace} */ (made.places[t.n]).uv;
      uv[t.i] = [t.x / width, t.y / height, (t.x + t.w) / width, (t.y + t.h) / height];
    });
    var open =
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' + width + '" height="' + height + '">';
    return picture(open + '<defs>' + taken.defs + '</defs>' + made.tiles.map(tileText).join('') + '</svg>').then(function (img) {
      img.onload = img.onerror = null;
      return { picture: img, width: width, height: height, places: made.places, fine: fine };
    });
  }

  // The one failure that says the size is the matter: a smaller one may still do.
  function tooLarge() {
    return Object.assign(new Error('the parts do not fit a texture'), { tooLarge: true });
  }

  /**
   * Paints all of a slime's parts as tiles of one picture. They are painted at twice
   * the size asked for where they fit a texture (fine = 2), so that a part that is
   * stretched or falls between pixels is averaged over each pixel, as the drawing is.
   * @param {GlReading} taken
   * @param {number} res texture pixels per unit of the slime's box on screen
   * @returns {Promise<GlAtlas>} the picture and, per part, where it lies in the slime's box and in the texture
   */
  function paintAtlas(taken, res) {
    return atlasOf(taken, res * 2, 2) || atlasOf(taken, res, 1) || Promise.reject(tooLarge());
  }

  P.paintAtlas = paintAtlas;
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
