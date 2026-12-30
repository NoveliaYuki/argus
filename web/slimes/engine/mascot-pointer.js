/*
 * What the pointer does to a live slime (part of Mascots, see mascots.js):
 * the hover's hit test, whether a click is the slime's, and the eyes, pupils
 * and face that follow it.
 */
(function (root) {
  'use strict';
  var P = (root.MascotParts = root.MascotParts || /** @type {MascotParts} */ ({}));
  var MOOD_FACE = P.MOOD_FACE,
    live = P.live,
    nowMs = P.nowMs,
    reduce = P.reduce,
    springBefore = P.springBefore,
    springPlace = P.springPlace,
    state = P.state,
    wake = P.wake;

  // The body and every shape of the item are tested in their own drawing
  // coordinates (their transform attributes only, never the motion), so
  // the answer does not flicker while the slime breathes or jumps.

  // (What a drawing marks data-hit="no" (glows, invisible bounds, hidden
  // flashes) and the per-state drawings not shown are not part of the
  // slime's shape.
  // .m-worn: what outfit-dress.js draws on the logo, while it is worn.)
  var HIT_SEL = ['.m-jelly > path:first-child']
    .concat(
      ['.m-item', '.m-item-back', '.m-float', '.m-ground', '.m-apart:not(.m-roam)', '.m-free', '.m-worn'].map(function (c) {
        return c + ' *:not([data-hit="no"]):not(.m-var *)';
      }),
    )
    .join(', ');

  function attrMatrix(node, svg) {
    var m = new DOMMatrix();
    var chain = [];
    for (var n = node; n && n !== svg; n = n.parentNode) chain.unshift(n);
    chain.forEach(function (c) {
      var t = c.transform && c.transform.baseVal;
      var one = t && t.numberOfItems ? t.consolidate() : null;
      if (one) m = m.multiply(DOMMatrix.fromMatrix(one.matrix));
    });
    return m;
  }

  function hitShapes(svg) {
    var out = [];
    svg.querySelectorAll(HIT_SEL).forEach(function (node) {
      if (!(node instanceof SVGGeometryElement)) return;
      var b;
      try {
        b = node.getBBox();
      } catch {
        return;
      }
      var sw = parseFloat(/** @type {string} */ (node.getAttribute('stroke-width'))) || 0;
      out.push({
        node: node,
        inv: attrMatrix(node, svg).inverse(),
        x0: b.x - sw,
        y0: b.y - sw,
        x1: b.x + b.width + sw,
        y1: b.y + b.height + sw,
      });
    });
    return out;
  }

  // The one point the shape tests are asked with. Some web views take only an
  // SVGPoint there and throw on a DOMPoint: found out at the first shape.
  var point = /** @type {DOMPoint | null} */ (null);

  function pointAt(shape, x, y) {
    if (!point) {
      point = new shape.ownerDocument.defaultView.DOMPoint();
      try {
        shape.isPointInFill(point);
      } catch {
        point = shape.ownerSVGElement.createSVGPoint();
      }
    }
    /** @type {DOMPoint} */ (point).x = x;
    /** @type {DOMPoint} */ (point).y = y;
    return /** @type {DOMPoint} */ (point);
  }

  // The points tried about the pointer: itself, and a ring `t` units away.
  function probesOf(t) {
    if (!t) return [[0, 0]];
    var d = t * 0.7;
    return [
      [0, 0],
      [t, 0],
      [-t, 0],
      [0, t],
      [0, -t],
      [d, d],
      [-d, d],
      [d, -d],
      [-d, -d],
    ];
  }

  // Parts reach out of the box (a companion beside the head, something
  // standing beside the slime): only points far from everything drawn are
  // left out at once.
  function farOff(vx, vy, t) {
    return vx < -60 - t || vy < -40 - t || vx > 180 + t || vy > 140 + t;
  }

  // Whether one of the points about (vx, vy), in box units, is on the shape.
  function onShape(s, vx, vy, probes) {
    for (var j = 0; j < probes.length; j++) {
      var i2 = s.inv,
        hx = vx + probes[j][0],
        hy = vy + probes[j][1];
      var px = i2.a * hx + i2.c * hy + i2.e,
        py = i2.b * hx + i2.d * hy + i2.f;
      if (px < s.x0 || px > s.x1 || py < s.y0 || py > s.y1) continue;
      var p = pointAt(s.node, px, py);
      if (s.node.isPointInFill(p) || s.node.isPointInStroke(p)) return true;
    }
    return false;
  }

  function onShapes(shapes, vx, vy, probes) {
    for (var i = 0; i < shapes.length; i++) {
      if (onShape(shapes[i], vx, vy, probes)) return true;
    }
    return false;
  }

  /** Whether a point of the window is over the slime's resting shape. */
  function hitTest(el, x, y, tolerance) {
    var st = state && state.get(el);
    var svg = el && el.querySelector('svg');
    if (!st || !svg) return false;
    var r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    var k = 120 / r.width;
    var vx = (x - r.left) * k,
      vy = (y - r.top) * (120 / r.height);
    var t = (tolerance == null ? 2 : Math.max(0, tolerance)) * k;
    if (farOff(vx, vy, t)) return false;
    if (!st.hit) st.hit = hitShapes(svg);
    return onShapes(st.hit, vx, vy, probesOf(t));
  }

  // A click is the slime's when something of it is painted under the
  // pointer at that moment, wherever its movement has it: a thin ring, a
  // moon on its way round, a glow, the shadow. Anything else is left to
  // the page. The resting test above is for starting a hover.

  /**
   * Whether the pointer at (x, y) hovers the slime: it is over its resting
   * shape. A slime already hovered keeps it also where something of it is
   * painted under the pointer, now or a moment ago, without near misses. The
   * hop carries a small part off the resting shape, and a hover dropped then
   * would take the part back from under the pointer that followed it, and the
   * click there with it.
   */
  function hovers(el, x, y, tolerance) {
    if (hitTest(el, x, y, tolerance)) return true;
    var st = state && state.get(el);
    if (!st || !st.hovered || !st.interactive || !under(el, st, x, y)) return false;
    lookAgain(el, st);
    return true;
  }

  // Whether something of the slime is painted there, or was a moment ago. A
  // move pays for this, so the shapes and the movements are asked for once,
  // and only the shapes a moment can have brought there are looked at: those
  // within a quarter of the slime's width.
  function under(el, st, x, y) {
    try {
      // A painter hands the drawing back first, its movements where they showed.
      wake(st);
      var far = el.getBoundingClientRect().width / 4;
      var list = Array.prototype.filter.call(el.querySelectorAll(SHAPES), function (n) {
        var r = n.getBoundingClientRect();
        return (r.width || r.height) && x >= r.left - far && x <= r.right + far && y >= r.top - far && y <= r.bottom + far;
      });
      // The point itself first: on the ink, no ring about it is needed.
      if (paintedAt(el, x, y, SPOT, list) || paintedAt(el, x, y, REACH, list)) return true;
      var anims = runningIn(el);
      if (hoppedOff(el, st, x, y, list, anims) || paintedBefore(el, st, x, y, REACH, list, anims)) return true;
      noteRaised(el, st);
      return false;
    } catch (err) {
      console.error(err);
      return inPicture(el, x, y);
    }
  }

  // A part held onto off the resting shape may go on from under a resting
  // pointer, and no event tells: looked at again, only while such a hover lasts.
  var LOOK_AGAIN_MS = 100;
  function lookAgain(el, st) {
    if (st.again) return;
    st.again = setTimeout(function () {
      st.again = 0;
      if (!st.hovered || !el.isConnected) return;
      // While the click's jump runs it owns the pose: judged when it is over.
      if (st.timer) lookAgain(el, st);
      else if (mouseX != null && !hovers(el, mouseX, mouseY)) P.setOver(el, false);
    }, LOOK_AGAIN_MS);
  }

  /**
   * What tells one move of the pointer from the next: the slime hears it and
   * then the page does.
   */
  function moveOf(e) {
    return e.timeStamp + ' ' + e.clientX + ' ' + e.clientY;
  }

  var SHAPES = 'svg path, svg circle, svg ellipse, svg rect, svg polygon, svg polyline, svg line, svg image, svg use';
  // Two pixels about the pointer, half a pixel apart: a thin dotted ring is
  // a ring to the person, not the dashes and gaps it is made of.
  function reachOfPointer(px, step) {
    var out = [];
    for (var ry = -px; ry <= px; ry += step) for (var rx = -px; rx <= px; rx += step) if (rx * rx + ry * ry <= px * px) out.push([rx, ry]);
    return out;
  }

  var REACH = reachOfPointer(2, 0.5),
    SPOT = [[0, 0]];
  // A page that gives the slime its near misses too (claims, near): a few
  // pixels about the pointer, and where its movements had it just before,
  // since the person aimed at what they saw.
  var NEAR_REACH = reachOfPointer(4, 1),
    BEFORE_MS = [100, 200, 300, 400, 500];
  // A finger covers what it aims at: its near miss is a wider one.
  var FINGER_REACH = reachOfPointer(10, 2);

  function inked(paint, opacity) {
    return paint !== 'none' && paint !== 'transparent' && paint !== 'rgba(0, 0, 0, 0)' && Number(opacity) > 0;
  }
  // Whether the point is within `edge` px of a shape that is drawn itself.
  function nearShape(n, x, y, edge) {
    var r = n.getBoundingClientRect();
    if (x < r.left - edge || x > r.right + edge || y < r.top - edge || y > r.bottom + edge) return false;
    return !n.closest('defs, clipPath, mask, pattern, marker, symbol');
  }

  // Where a shape of the slime that shows is on the screen; null when it does
  // not show.
  function shownMatrix(view, el, n, style) {
    var seen = style.visibility === 'visible' ? 1 : 0;
    for (var up = n; seen >= 0.05 && up && up !== el; up = up.parentNode) {
      var s = view.getComputedStyle(up);
      seen *= s.display === 'none' ? 0 : Number(s.opacity);
    }
    var m = seen >= 0.05 && n.getScreenCTM && n.getScreenCTM();
    // A part squeezed to nothing has no way back to its own coordinates.
    return m && m.a * m.d - m.b * m.c ? m : null;
  }

  // The box a picture or an image paints in: a picture's sheet holds every
  // frame side by side, and only the window of its own svg is painted.
  function paintedBox(n) {
    return n.ownerSVGElement.matches('.m-pic') ? n.ownerSVGElement.viewBox.baseVal : n.getBBox();
  }

  function inBox(box, px, py) {
    return px >= box.x && px <= box.x + box.width && py >= box.y && py <= box.y + box.height;
  }

  // Whether a point of the shape's own coordinates is on its painted fill or stroke.
  function onInk(n, px, py, fill, stroke) {
    return (fill && n.isPointInFill(pointAt(n, px, py))) || (stroke && n.isPointInStroke(pointAt(n, px, py)));
  }

  // Whether one of the points `reach` about (x, y) is on what the shape paints;
  // `inv` takes the window's points to the shape's own.
  function paintsAt(view, n, style, inv, x, y, reach) {
    var shape = n instanceof view.SVGGeometryElement;
    var fill = shape && inked(style.fill, style.fillOpacity),
      stroke = shape && inked(style.stroke, style.strokeOpacity);
    var box = shape ? null : paintedBox(n);
    for (var j = 0; j < reach.length; j++) {
      var sx = x + reach[j][0],
        sy = y + reach[j][1];
      var px = inv.a * sx + inv.c * sy + inv.e,
        py = inv.b * sx + inv.d * sy + inv.f;
      if (box ? inBox(box, px, py) : onInk(n, px, py, fill, stroke)) return true;
    }
    return false;
  }

  // (`shapes`: those to look at, where the caller has them already.)
  function paintedAt(el, x, y, reach, shapes) {
    reach = reach || REACH;
    var view = el.ownerDocument.defaultView,
      list = shapes || el.querySelectorAll(SHAPES);
    var edge = reach === FINGER_REACH ? 12 : 6;
    for (var i = 0; i < list.length; i++) {
      var n = list[i];
      if (!nearShape(n, x, y, edge)) continue;
      var style = view.getComputedStyle(n);
      var m = shownMatrix(view, el, n, style);
      if (m && paintsAt(view, n, style, m.inverse(), x, y, reach)) return true;
    }
    return false;
  }

  // The spot a hop has just carried it off counts while the hop lasts, since
  // the person aimed at it: looked at with the hop's movements (the pointer's
  // on the bob, a click's jump) wound back to their start for that moment.
  function hoppedOff(el, st, x, y, shapes, anims) {
    var bob = !anims && el.querySelector('.m-bob');
    var hops = (anims || (bob && bob.getAnimations ? bob.getAnimations() : [])).filter(function (a) {
      return a.animationName === 'm-hop';
    });
    if (st.timer) hops = hops.concat(st.anims);
    hops = hops.filter(function (a) {
      return a.playState === 'running';
    });
    if (!hops.length) return false;
    var was = hops.map(function (a) {
      return a.currentTime;
    });
    hops.forEach(function (a) {
      a.currentTime = 0;
    });
    try {
      return paintedAt(el, x, y, REACH, shapes);
    } finally {
      hops.forEach(function (a, i) {
        a.currentTime = was[i];
      });
    }
  }

  function runningIn(el) {
    return el.getAnimations
      ? el.getAnimations({ subtree: true }).filter(function (a) {
          return a.playState === 'running';
        })
      : [];
  }

  function paintedBefore(el, st, x, y, reach, shapes, running) {
    var anims = running || runningIn(el);
    var was = anims.map(function (a) {
      return a.currentTime;
    });
    // What follows the body on a spring is moved by no animation.
    var parts = st.spring && !reduce.matches ? st.spring.parts : [],
      now = nowMs();
    var put = function (c, t) {
      c.nodes.forEach(function (n) {
        n.style.setProperty('transform', t);
      });
    };
    try {
      return (
        anims.length + parts.length > 0 &&
        BEFORE_MS.some(function (ms) {
          anims.forEach(function (a, i) {
            a.currentTime = was[i] - ms;
          });
          parts.forEach(function (c) {
            var p = springBefore(c, now - ms);
            put(c, springPlace(p[1], p[2]));
          });
          return paintedAt(el, x, y, reach, shapes);
        })
      );
    } finally {
      anims.forEach(function (a, i) {
        a.currentTime = was[i];
      });
      parts.forEach(function (c) {
        put(c, c.last || springPlace(c.x, c.y));
      });
    }
  }

  // The hover ends, and the hop with it, so no press can wind it back: where the
  // hop has the slime now is kept for the press that follows at once.
  function noteRaised(el, st) {
    var bob = el.querySelector('.m-bob');
    var pose = bob ? el.ownerDocument.defaultView.getComputedStyle(bob).transform : 'none';
    st.raised = pose === 'none' ? null : { at: nowMs(), pose: pose };
  }

  // Whether the point is by the slime as it stood when its hover ended, if that
  // was a moment ago.
  function paintedRaised(el, st, x, y, reach) {
    var was = st.raised;
    var bob = was && nowMs() - was.at <= BEFORE_MS[BEFORE_MS.length - 1] && el.querySelector('.m-bob');
    if (!bob || !bob.animate) return false;
    var held = bob.animate([{ transform: was.pose }, { transform: was.pose }], 1000);
    try {
      return paintedAt(el, x, y, reach);
    } finally {
      held.cancel();
    }
  }

  // A near miss: close by, or where its movements had it a moment ago.
  function nearMiss(el, st, x, y, near) {
    var reach = near === 'finger' ? FINGER_REACH : NEAR_REACH;
    return paintedAt(el, x, y, reach) || paintedBefore(el, st, x, y, reach) || paintedRaised(el, st, x, y, reach);
  }

  function inPicture(el, x, y) {
    var r = (el.querySelector('svg') || el).getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  /**
   * Whether a click at that point of the window would be the slime's: something
   * of it is painted there, or, with `near`, close by or a moment ago; a near
   * of 'finger' reaches farther.
   */
  function claims(el, x, y, near) {
    var st = state && state.get(el);
    if (!st || !st.interactive) return false;
    try {
      // A painter hands the drawing back first, its movements where they showed.
      wake(st);
      if (paintedAt(el, x, y) || hoppedOff(el, st, x, y)) return true;
      return !!near && nearMiss(el, st, x, y, near);
    } catch (err) {
      // A test that fails must not hand a click on a slime to what is under
      // it: all of its picture is the slime's then.
      console.error(err);
      return inPicture(el, x, y);
    }
  }

  var listening = false,
    frame = 0,
    px = 0,
    py = 0,
    hasPointer = false,
    // Where the mouse (or a pen) is, for its hover, null when it is off the
    // page: a finger moves the eyes and leaves this.
    mouseX = /** @type {number | null} */ (null),
    mouseY = 0;

  /** Listens, once for the page, to what moves every slime's eyes. */
  function ensureListener(doc) {
    if (listening || !doc || !doc.addEventListener) return;
    listening = true;
    doc.addEventListener(
      'pointermove',
      function (e) {
        px = e.clientX;
        py = e.clientY;
        hasPointer = true;
        if (!live.size) return; // nothing to look or to hover
        lookDirty();
        if (e.pointerType !== 'touch') {
          mouseX = px;
          mouseY = py;
          unhover(px, py, moveOf(e));
        }
        schedule();
      },
      { passive: true },
    );
    var away = function (/** @type {Event & { pointerType?: string }} */ e) {
      hasPointer = false;
      // A finger that lifts leaves the mouse where it is, and its hover.
      var finger = e.pointerType === 'touch';
      if (!finger) mouseX = null;
      if (!live.size) return;
      lookDirty();
      if (!finger) unhover(null, null);
      schedule();
    };
    doc.addEventListener('pointerleave', away);
    if (doc.documentElement) doc.documentElement.addEventListener('pointerleave', away);
    var win = doc.defaultView;
    if (win) {
      win.addEventListener('blur', away);
      // A page that scrolls or changes size under a resting pointer moves
      // every slime: one capture listener (a scrolling box inside the page
      // does not bubble its scroll) and one resize listener for all.
      var shifted = function () {
        if (live.size) lookDirty();
      };
      win.addEventListener('scroll', shifted, { passive: true, capture: true });
      win.addEventListener('resize', shifted, { passive: true });
    }
    if (reduce.addEventListener) reduce.addEventListener('change', lookDirty);
  }

  // A hovered slime whose part moved away from under the pointer keeps its
  // hover (its own pointerleave), and then gets no event of its own when
  // the pointer goes on to somewhere else on the page: every move of the
  // pointer anywhere checks the hovered ones again (the pointer at x, y;
  // none when it left the page or the window lost the focus), but not one
  // that has judged this very `move` itself.
  function unhover(x, y, move) {
    live.forEach(function (el) {
      var st = state.get(el);
      if (st && st.hovered && (x == null || (st.judged !== move && !hovers(el, x, y)))) P.setOver(el, false);
    });
  }

  function schedule() {
    if (!frame) frame = (root.requestAnimationFrame || setTimeout)(updateEyes);
  }

  function offView(r, vw, vh) {
    return r.width === 0 || r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw;
  }

  // What a leaning mascot is to lean by, as [el, x, y, degrees]; null out of view.
  function leanOf(el, st, active, vw, vh) {
    var lx = 0,
      ly = 0,
      lr = 0;
    if (active) {
      var r = el.getBoundingClientRect();
      if (offView(r, vw, vh)) return null;
      var cx = r.left + r.width * 0.5,
        cy = r.top + r.height * 0.67;
      var dx = px - cx,
        dy = py - cy;
      var d = Math.sqrt(dx * dx + dy * dy) || 1;
      // Leaning: a few units toward the pointer and a tilt of at most
      // 4 degrees, only while awake.
      if (MOOD_FACE[st.mood] !== 'sleep') {
        var kl = Math.min(1, d / (r.width * 3));
        lx = (dx / d) * kl * 5;
        ly = Math.max(-2, Math.min(2, (dy / d) * kl * 2));
        lr = (dx / d) * kl * 4;
      }
    }
    return [el, lx, ly, lr];
  }

  // The logo's lean (the whole body, a CSS transition eases it).
  function updateEyes() {
    frame = 0;
    var vw = root.innerWidth || 0,
      vh = root.innerHeight || 0;
    var active = hasPointer && !reduce.matches;
    var writes = [];
    // Read every position first, then write, to avoid layout thrashing.
    live.forEach(function (el) {
      if (!el.isConnected) {
        live.delete(el);
        return;
      }
      var st = /** @type {MascotSlime} */ (state.get(el));
      if (!st.lean) return;
      var lean = leanOf(el, st, active, vw, vh);
      if (lean) writes.push(lean);
    });
    writes.forEach(function (w) {
      var s = w[0].style;
      s.setProperty('--m-lean-x', w[1].toFixed(2) + 'px');
      s.setProperty('--m-lean-y', w[2].toFixed(2) + 'px');
      s.setProperty('--m-lean-r', w[3].toFixed(2) + 'deg');
    });
  }

  // The eyes' follow: quick, smooth, the same for every slime.
  // One frame loop (never running while nothing moves) eases, for every
  // slime that is awake, the eyes (the --m-lx / --m-ly of the eye groups),
  // the pupils of an item that follows the pointer (--m-ex / --m-ey) and,
  // a little and slower, the whole face (one transform on .m-faces)
  // toward the pointer. Every slime answers at once to where the pointer
  // is now, answers a little less the farther the pointer is (never under
  // three quarters of the full travel), and is critically damped (no
  // overshoot): nine tenths of the way in under 125 ms. A slime whose
  // target did not change and has settled costs nothing; a pointer at rest
  // is still looked at, until it leaves the page.
  var EYE_X = 3.4,
    EYE_Y_TRAVEL = 2.5,
    FACE_SHIFT = 2.6,
    FACE_TILT = 1.8;

  var EYE_W = 34,
    LEAN_W = 14,
    FAR_FALL = 0.25,
    LOOK_TAIL = 150;

  var lkRaf = 0,
    lkLast = 0,
    lkSeq = 1,
    lkTouchAt = 0;

  /**
   * Something that moves a target changed (the pointer, the page, a slime
   * drawn again, its mood): every slime works out where to look again.
   */
  function lookDirty() {
    lkSeq++;
    lkTouchAt = nowMs();
    wakeLook();
  }

  function wakeLook() {
    if (!lkRaf) {
      lkLast = nowMs();
      lkRaf = (root.requestAnimationFrame || setTimeout)(lookTick);
    }
  }

  // Whether the face on show draws open eyes (the bright, calm and sad
  // faces); a drink's sip closes them.
  function eyesOpen(st) {
    var f = st.react || MOOD_FACE[st.mood];
    return (f === 'bright' || f === 'calm' || f === 'sad') && !(st.drink && st.drink.sipping);
  }

  function faceShift(c) {
    return 'translate(' + c[2].toFixed(2) + 'px,' + c[3].toFixed(2) + 'px) rotate(' + c[4].toFixed(2) + 'deg)';
  }

  // Whether the face stands anywhere but at rest.
  function leans(q) {
    return !!(q.tilt && (q.c[2] || q.c[3] || q.c[4]));
  }

  /** Writes the face's shift and tilt toward the pointer. */
  function leanFace(el, st) {
    var f = st.lkFacesEl;
    if (!f || !f.isConnected) f = st.lkFacesEl = el.querySelector('.m-faces');
    if (!f) return;
    var c = st.lk.c;
    var str = st.lk.tilt ? faceShift(c) : '';
    if (str === st.lkFaceStr) return;
    // A painter shows the face where it read it: the drawing comes back
    // while it leans (not for the first writing of a face that stands).
    var away = leans(st.lk);
    if (away || st.lkFaceAway) wake(st);
    st.lkFaceAway = away;
    st.lkFaceStr = str;
    f.style.transform = str;
  }

  // Channels: 0, 1 the eyes, 2, 3, 4 the face's shift and tilt, 5, 6 the
  // pupils of an item that follows the pointer. Each slime's springs are a
  // little faster or slower than its neighbour's.
  function newLook(st) {
    var n = parseInt(String(st.prefix).replace(/\D/g, ''), 10) || 0;
    return {
      c: [0, 0, 0, 0, 0, 0, 0],
      v: [0, 0, 0, 0, 0, 0, 0],
      t: [0, 0, 0, 0, 0, 0, 0],
      seen: 0,
      rest: true,
      we: EYE_W + (((n * 53) % 5) - 2),
      wl: LEAN_W + (((n * 31) % 5) - 2) * 0.5,
      tilt: false,
    };
  }

  // The eyes and the face's lean: from a little below the middle of the
  // slime's box `r`.
  function aimFace(st, r, tgt, still) {
    var dx = px - (r.left + r.width * 0.5),
      dy = py - (r.top + r.height * 0.67);
    var d = Math.sqrt(dx * dx + dy * dy) || 1;
    var g = Math.min(1, d / (r.width * 1.2)) * (1 - FAR_FALL * Math.min(1, d / (r.width * 10)));
    var ux = (dx / d) * g,
      uy = (dy / d) * g;
    // Eyes that are shut or not drawn (the sleeping, happy and drinking
    // faces) do not follow.
    if (eyesOpen(st)) {
      tgt[0] = ux * EYE_X;
      tgt[1] = uy * EYE_Y_TRAVEL;
    }
    if (!still) {
      tgt[2] = ux * FACE_SHIFT;
      tgt[3] = uy * FACE_SHIFT * 0.6;
      tgt[4] = ux * FACE_TILT;
    }
  }

  // An item that follows the pointer: from its own middle toward the pointer
  // anywhere on the page (at most its `range`), all the way once the pointer
  // is `reach` times its size away.
  function aimPupils(st, tgt) {
    var b = st.eyeBall.getBoundingClientRect();
    if (!b.width) return;
    var bx = px - (b.left + b.width / 2),
      by = py - (b.top + b.height / 2);
    var bd = Math.sqrt(bx * bx + by * by) || 1;
    var bk =
      Math.min(1, bd / (b.width * /** @type {NonNullable<MascotSlime['look']>} */ (st.look).reach)) *
      /** @type {NonNullable<MascotSlime['look']>} */ (st.look).range;
    tgt[5] = (bx / bd) * bk;
    tgt[6] = (by / bd) * bk;
  }

  // Works out where a slime is to look, into its targets.
  function aimLook(el, st, follows, still, vw, vh) {
    var tgt = st.lk.t;
    tgt.fill(0);
    if (!follows) return;
    var r = el.getBoundingClientRect();
    if (offView(r, vw, vh)) return;
    if (MOOD_FACE[st.mood] !== 'sleep') aimFace(st, r, tgt, still);
    if (st.eyeBall) aimPupils(st, tgt);
  }

  // Moves every channel `dt` seconds toward its target, critically damped;
  // returns whether one is still on its way.
  function easeLook(q, dt, still) {
    var c = q.c,
      v = q.v,
      t2 = q.t,
      moving = false;
    for (var j = 0; j < 7; j++) {
      if (still) {
        c[j] = t2[j];
        v[j] = 0;
        continue;
      }
      var w = j >= 2 && j <= 4 ? q.wl : q.we;
      var ex = Math.exp(-w * dt);
      var off = c[j] - t2[j],
        b2 = v[j] + w * off;
      c[j] = t2[j] + (off + b2 * dt) * ex;
      v[j] = (v[j] - w * b2 * dt) * ex;
      if (Math.abs(c[j] - t2[j]) < 0.01 && Math.abs(v[j]) < 0.02) {
        c[j] = t2[j];
        v[j] = 0;
      } else moving = true;
    }
    return moving;
  }

  function showPupils(el, st, on) {
    var c = st.lk.c,
      sx = c[5].toFixed(2),
      sy = c[6].toFixed(2);
    if (st.lkEx !== sx || st.lkEy !== sy) {
      if (st.lkEx != null || c[5] || c[6]) wake(st);
      st.lkEx = sx;
      st.lkEy = sy;
      el.style.setProperty('--m-ex', sx);
      el.style.setProperty('--m-ey', sy);
    }
    // m-away: the pupils look ahead because the pointer is not on the page.
    el.classList.toggle('m-away', !!st.eyeBall && !(on && st.follow));
  }

  function showLook(el, st, on, still) {
    var c = st.lk.c;
    if (st.lookX != null || c[0] || c[1]) setLook(el, st, c[0].toFixed(2) + 'px', c[1].toFixed(2) + 'px');
    if (st.eyeBall || st.lkEx != null) showPupils(el, st, on);
    if (!still || st.lkFaceStr) {
      st.lk.tilt = !still;
      leanFace(el, st);
    }
  }

  function lookTick() {
    lkRaf = 0;
    var now = nowMs(),
      dt = Math.max(0.001, Math.min(0.05, (now - lkLast) / 1000));
    lkLast = now;
    var still = reduce.matches;
    var on = hasPointer;
    var vw = root.innerWidth || 0,
      vh = root.innerHeight || 0;
    var work = [],
      again = now - lkTouchAt < LOOK_TAIL;
    live.forEach(function (el) {
      var st = state.get(el);
      if (!st || !el.isConnected) return;
      var lk = st.lk || (st.lk = newLook(st));
      if (lk.seen !== lkSeq) {
        lk.seen = lkSeq;
        aimLook(el, st, on && st.follow, still, vw, vh);
        lk.rest = false;
      }
      if (!lk.rest) work.push(st, el);
    });
    for (var i = 0; i < work.length; i += 2) {
      var st2 = work[i];
      var moving = easeLook(st2.lk, dt, still);
      showLook(work[i + 1], st2, on, still);
      if (moving) again = true;
      else st2.lk.rest = true;
    }
    if (again) lkRaf = (root.requestAnimationFrame || setTimeout)(lookTick);
  }

  /**
   * Where the eyes look is written on the eye groups themselves (.m-look),
   * never on the mascot's root: a custom property set on the root is
   * inherited by every element of the drawing, so each pointer move would
   * restyle all of every mascot's drawing (thousands of elements on a page of
   * many slimes) for two small groups of eyes.
   */
  function setLook(el, st, x, y) {
    if (!st || (st.lookX === x && st.lookY === y && !st.lookStale)) return;
    if (st.lookX !== x || st.lookY !== y) wake(st);
    st.lookX = x;
    st.lookY = y;
    st.lookStale = false;
    var looks = el.getElementsByClassName('m-look');
    for (var i = 0; i < looks.length; i++) {
      looks[i].style.setProperty('--m-lx', x);
      looks[i].style.setProperty('--m-ly', y);
    }
  }

  Object.assign(P, {
    claims: claims,
    ensureListener: ensureListener,
    hitTest: hitTest,
    hovers: hovers,
    moveOf: moveOf,
    leanFace: leanFace,
    lookDirty: lookDirty,
    setLook: setLook,
  });
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
