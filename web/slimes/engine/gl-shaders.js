/*
 * What a canvas has on the graphics processor (part of MascotGL, see gl.js): the
 * programs for the slimes, their badges and the spinners, and the buffers they read.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  if (!doc) return;
  var P = (root.MascotGLParts = /** @type {MascotGLParts} */ (root.MascotGLParts || {}));

  var VS =
    '#version 300 es\n' +
    'layout(location=0) in vec2 corner;\n' +
    'layout(location=1) in vec4 mat;\n' +
    'layout(location=2) in vec2 move;\n' +
    'layout(location=3) in vec4 rect;\n' +
    'layout(location=4) in vec4 uv;\n' +
    'layout(location=5) in vec3 alpha;\n' + // and the texture's place and make
    'layout(location=6) in vec4 cmat;\n' +
    'layout(location=7) in vec2 cmove;\n' +
    'layout(location=8) in vec4 crect;\n' +
    'layout(location=9) in vec4 cuv;\n' +
    'uniform vec2 view;\n' +
    'out vec2 at; out vec3 a; out vec2 ct; out vec2 cu; out float cut;\n' +
    'void main() {\n' +
    '  vec2 p = mix(rect.xy, rect.zw, corner);\n' +
    '  vec2 s = vec2(mat.x * p.x + mat.z * p.y, mat.y * p.x + mat.w * p.y) + move;\n' +
    '  gl_Position = vec4(s.x / view.x * 2.0 - 1.0, 1.0 - s.y / view.y * 2.0, 0.0, 1.0);\n' +
    '  at = mix(uv.xy, uv.zw, corner); a = alpha;\n' +
    // Where this corner falls in the tile of the shape that cuts it.
    '  cut = crect.z > crect.x ? 1.0 : 0.0;\n' +
    '  vec2 c = vec2(cmat.x * s.x + cmat.z * s.y, cmat.y * s.x + cmat.w * s.y) + cmove;\n' +
    '  ct = cut > 0.5 ? (c - crect.xy) / (crect.zw - crect.xy) : vec2(0.0);\n' +
    '  cu = mix(cuv.xy, cuv.zw, ct);\n' +
    '}';
  // As many textures at once as every WebGL2 has. Slimes are drawn together, in
  // their order, for as long as their textures fit.
  var UNITS = 16;
  var FS =
    '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D tex[' +
    UNITS +
    '];\n' +
    'in vec2 at; in vec3 a; in vec2 ct; in vec2 cu; in float cut; out vec4 color;\n' +
    '#define TAP(uv) textureLod(t, uv, 0.0)\n' +
    // A part that is turned or stretched falls between the texture's pixels,
    // where plain blending of neighbours blurs its edges. This curve through
    // four of them keeps them sharp, and on a pixel it is that pixel.
    'vec4 sharp(sampler2D t, vec2 uv) {\n' +
    '  vec2 size = vec2(textureSize(t, 0));\n' +
    '  vec2 c = floor(uv * size - 0.5) + 0.5, f = uv * size - c;\n' +
    '  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));\n' +
    '  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);\n' +
    '  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));\n' +
    '  vec2 w3 = f * f * (-0.5 + 0.5 * f);\n' +
    // The middle two are read at once, between them.
    '  vec2 w = w1 + w2, p = (c - 1.0) / size, q = (c + w2 / w) / size, r = (c + 2.0) / size;\n' +
    '  vec4 s = (TAP(p) * w0.x + TAP(vec2(q.x, p.y)) * w.x + TAP(vec2(r.x, p.y)) * w3.x) * w0.y\n' +
    '    + (TAP(vec2(p.x, q.y)) * w0.x + TAP(q) * w.x + TAP(vec2(r.x, q.y)) * w3.x) * w.y\n' +
    '    + (TAP(vec2(p.x, r.y)) * w0.x + TAP(vec2(q.x, r.y)) * w.x + TAP(r) * w3.x) * w3.y;\n' +
    // (Colours stay within their alpha, as premultiplied ones must.)
    '  float al = clamp(s.a, 0.0, 1.0);\n' +
    '  return vec4(clamp(s.rgb, 0.0, al), al);\n' +
    '}\n' +
    // Painted at twice the screen's size: the mean of the pixel's footprint,
    // four taps a quarter of a pixel off its middle.
    'vec4 mean(sampler2D t, vec2 uv, vec2 x, vec2 y) {\n' +
    '  return (TAP(uv - x - y) + TAP(uv + x - y) + TAP(uv - x + y) + TAP(uv + x + y)) * 0.25;\n' +
    '}\n' +
    'vec4 part(sampler2D t, vec2 x, vec2 y) {\n' +
    '  vec4 c = (a.z > 1.5 ? mean(t, at, x, y) : sharp(t, at)) * a.x;\n' +
    '  if (cut > 0.5) c *= any(lessThan(ct, vec2(0.0))) || any(greaterThan(ct, vec2(1.0))) ? 0.0 : dot(TAP(cu).rgb, vec3(0.2126, 0.7152, 0.0722));\n' +
    '  return c;\n' +
    '}\n' +
    'void main() {\n' +
    '  vec2 x = dFdx(at) * 0.25, y = dFdy(at) * 0.25;\n' +
    '  switch (int(a.y + 0.5)) {\n' +
    Array.from({ length: UNITS }, function (_, n) {
      return '    case ' + n + ': color = part(tex[' + n + '], x, y); break;\n';
    }).join('') +
    '  }\n' +
    '}';
  // Takes a rounded rectangle out of what is painted (what stands above the
  // slimes in the page: a card's badge).
  var VS2 =
    '#version 300 es\n' +
    'layout(location=0) in vec2 corner;\n' +
    'uniform vec2 view; uniform vec4 rect;\n' +
    'out vec2 p;\n' +
    'void main() {\n' +
    '  p = mix(rect.xy, rect.zw, corner);\n' +
    '  gl_Position = vec4(p.x / view.x * 2.0 - 1.0, 1.0 - p.y / view.y * 2.0, 0.0, 1.0);\n' +
    '}';
  var FS2 =
    '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform vec4 rect; uniform float radius;\n' +
    'in vec2 p; out vec4 color;\n' +
    'void main() {\n' +
    '  vec2 half_ = (rect.zw - rect.xy) * 0.5;\n' +
    '  float r = min(radius, min(half_.x, half_.y));\n' +
    '  vec2 q = abs(p - rect.xy - half_) - half_ + r;\n' +
    '  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;\n' +
    '  color = vec4(0.0, 0.0, 0.0, clamp(0.5 - d, 0.0, 1.0));\n' +
    '}';
  // The spinners of the cards: one arc, the drawing of a running worker's mark
  // (a ring of 4.2 in a box of 12, 1.5 wide, 19 of it drawn, with round ends),
  // worked out for each pixel and so sharp at every zoom. `spots`, their middles and
  // widths in px of the diagram, stay on the graphics processor.
  var VS3 =
    '#version 300 es\n' +
    'layout(location=0) in vec2 corner;\n' +
    'layout(location=1) in vec3 spot;\n' +
    'uniform vec2 view; uniform vec3 world;\n' +
    'out vec2 p; out float unit;\n' +
    'void main() {\n' +
    '  float r = spot.z * 0.5 * world.z;\n' +
    '  unit = r / 6.0;\n' +
    '  p = (corner * 2.0 - 1.0) * (r + 1.0);\n' +
    '  vec2 s = spot.xy * world.z + world.xy + p;\n' +
    '  gl_Position = vec4(s.x / view.x * 2.0 - 1.0, 1.0 - s.y / view.y * 2.0, 0.0, 1.0);\n' +
    '}';
  var FS3 =
    '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform float turn; uniform vec4 tint;\n' +
    'in vec2 p; in float unit; out vec4 color;\n' +
    'void main() {\n' +
    '  float c = cos(turn), s = sin(turn), end = 19.0 / 4.2;\n' +
    '  vec2 q = vec2(c * p.x + s * p.y, c * p.y - s * p.x) / unit;\n' +
    '  float a = atan(q.y, q.x);\n' +
    '  if (a < 0.0) a += 6.2831853;\n' +
    '  float d = a <= end ? abs(length(q) - 4.2) : min(distance(q, vec2(4.2, 0.0)), distance(q, 4.2 * vec2(cos(end), sin(end))));\n' +
    // Keep the ring at least ~1.3 device pixels thick when zoomed far out so it does not break up.
    '  float halfW = max(0.75 * unit, 0.65);\n' +
    '  color = tint * clamp(0.5 - (d * unit - halfW), 0.0, 1.0);\n' +
    '}';
  // How many numbers a quad has, and which of the program's inputs take how many.
  var STRIDE = 31;
  var INPUTS = [
    [1, 4],
    [2, 2],
    [3, 4],
    [4, 4],
    [5, 3],
    [6, 4],
    [7, 2],
    [8, 4],
    [9, 4],
  ];

  function program(/** @type {WebGL2RenderingContext} */ gl, /** @type {string} */ vs, /** @type {string} */ fs) {
    var p = gl.createProgram();
    /** @type {[number, string][]} */ ([
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ]).forEach(function (x) {
      var s = /** @type {WebGLShader} */ (gl.createShader(x[0]));
      gl.shaderSource(s, x[1]);
      gl.compileShader(s);
      gl.attachShader(p, s);
    });
    gl.linkProgram(p);
    // A program that did not link leaves the one before it in use, which
    // would paint the wrong thing: none of this is used then.
    return gl.getProgramParameter(/** @type {WebGLProgram} */ (p), gl.LINK_STATUS) || gl.isContextLost() ? p : null;
  }

  // The programs with the places of their settings; false when one did not link.
  function programs(/** @type {GlSurface} */ s) {
    var gl = s.gl;
    s.prog = program(gl, VS, FS);
    s.punch = program(gl, VS2, FS2);
    s.spin = program(gl, VS3, FS3);
    if (!s.prog || !s.punch || !s.spin) return false;
    s.uSpin = {};
    ['view', 'world', 'turn', 'tint'].forEach(function (u) {
      s.uSpin[u] = gl.getUniformLocation(/** @type {WebGLProgram} */ (s.spin), u);
    });
    s.uView = gl.getUniformLocation(s.prog, 'view');
    gl.useProgram(s.prog);
    gl.uniform1iv(
      gl.getUniformLocation(s.prog, 'tex'),
      Array.from({ length: UNITS }, function (_, n) {
        return n;
      }),
    );
    s.uView2 = gl.getUniformLocation(s.punch, 'view');
    s.uRect = gl.getUniformLocation(s.punch, 'rect');
    s.uRadius = gl.getUniformLocation(s.punch, 'radius');
    return true;
  }

  // An array that starts with the corners of a quad.
  function cornered(/** @type {WebGL2RenderingContext} */ gl, /** @type {WebGLBuffer} */ quad) {
    var vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    return vao;
  }

  /**
   * Gives a new canvas, or one whose context came back, all it draws with.
   * @param {GlSurface} s
   * @returns {boolean} false when a program did not link: then none of it is used
   */
  function setup(s) {
    if (!programs(s)) return false;
    var gl = s.gl;
    s.spots = null;
    // Which texture each unit holds; none is told again while it stays.
    s.units = Array.from({ length: UNITS }, function () {
      return null;
    });
    s.next = 0;
    var quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
    s.vao = cornered(gl, quad);
    s.inst = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, s.inst);
    var from = 0;
    INPUTS.forEach(function (a) {
      gl.enableVertexAttribArray(a[0]);
      gl.vertexAttribPointer(a[0], a[1], gl.FLOAT, false, STRIDE * 4, from * 4);
      gl.vertexAttribDivisor(a[0], 1);
      from += a[1];
    });
    s.spinVao = cornered(gl, quad);
    s.spotBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, s.spotBuffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enable(gl.BLEND);
    s.data = new Float32Array(STRIDE * 64);
    return true;
  }

  P.UNITS = UNITS;
  P.STRIDE = STRIDE;
  P.setup = setup;
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
