/*
 * A click on a slime (part of Mascots, see mascots.js): the press, the jump
 * and happy face it starts, and the hearts.
 */
(function (root) {
  'use strict';
  var P = (root.MascotParts = root.MascotParts || /** @type {MascotParts} */ ({}));
  var BODY_H = P.BODY_H,
    BODY_W = P.BODY_W,
    CX = P.CX,
    FLOOR = P.FLOOR,
    HEART = P.HEART,
    JUMP_MS = P.JUMP_MS,
    LOGO_MS = P.LOGO_MS,
    OUTLINE_PTS = P.OUTLINE_PTS,
    SQUASH_FRAMES = P.SQUASH_FRAMES,
    TOP_Y = P.TOP_Y,
    assistCeiling = P.assistCeiling,
    assistFit = P.assistFit,
    assistOf = P.assistOf,
    assistStill = P.assistStill,
    claims = P.claims,
    fixed = P.fixed,
    itemRiseOf = P.itemRiseOf,
    jumpEdge = P.jumpEdge,
    jumpFrames = P.jumpFrames,
    liftPeak = P.liftPeak,
    logoFit = P.logoFit,
    logoJumpFrames = P.logoJumpFrames,
    logoShadowFrames = P.logoShadowFrames,
    outlinePoints = P.outlinePoints,
    posesOfJump = P.posesOfJump,
    reduce = P.reduce,
    shadowFrames = P.shadowFrames,
    state = P.state,
    topAt = P.topAt,
    topPath = P.topPath,
    twinkle = P.twinkle,
    wake = P.wake;

  /**
   * A press of the mouse that begins on the slime is its jump, whatever happens
   * until the button is up: no click follows when the drawing was made anew
   * meanwhile, or when the release falls into the fade of a change of theme.
   * It is one when the main button alone went down and came up on the slime, or
   * within 4 px of where it went down: not with Control held, with another button
   * or after a context menu (the rule of the page's own presses, onPress in
   * web/app/release.js; the engine imports nothing).
   * (`settles: false`: the page does this itself, as the diagram.)
   */
  function settle(el) {
    var doc = el.ownerDocument,
      down = /** @type {{ its: boolean, good: boolean } | null} */ (null);
    el.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      var mine = (down = { its: claims(el, e.clientX, e.clientY), good: !e.ctrlKey && !(e.buttons & ~1) });
      var stop = function () {
        doc.removeEventListener('mousedown', spoil, true);
        doc.removeEventListener('contextmenu', spoil, true);
        doc.removeEventListener('mouseup', up, true);
      };
      var spoil = function (o) {
        mine.good = false;
        if (o.type === 'mousedown' && o.button === 0) {
          // Its release never came: nothing is left of it.
          stop();
          if (down === mine) down = null;
        }
      };
      var up = function (u) {
        if (u.button !== 0) return;
        stop();
        if (down !== mine) return;
        mine.good = mine.good && (Math.hypot(u.clientX - e.clientX, u.clientY - e.clientY) < 4 || claims(el, u.clientX, u.clientY));
        // Its click comes with the release, if it comes.
        setTimeout(function () {
          if (down !== mine) return;
          down = null;
          if (mine.its && mine.good && el.isConnected && !el.closest('[hidden]')) press(el, u, false, true);
        });
      };
      doc.addEventListener('mousedown', spoil, true);
      doc.addEventListener('contextmenu', spoil, true);
      doc.addEventListener('mouseup', up, true);
    });
    el.addEventListener('click', function (e) {
      // A click from the keyboard has no press.
      var was = e.detail ? down : null;
      down = null;
      if (!was || was.good) press(el, e, false, !!was && was.its);
    });
  }

  /**
   * Takes a click on the slime, if it is one; says whether it was. The
   * element's own listener calls it, and so may a page for a click that
   * did not come through the element (a part drawn outside its box). `sure`:
   * the page asked claims() when the button went down, and the slime had it.
   */
  function press(el, e, near, sure) {
    var st = /** @type {MascotSlime} */ (state && state.get(el));
    if (sure ? !st || !st.interactive : !claims(el, e.clientX, e.clientY, near)) return false;
    celebrate(el);
    el.dispatchEvent(new CustomEvent('mascotclick', { bubbles: true, detail: { originalEvent: e } }));
    if (st.onClick) st.onClick(e);
    return true;
  }

  // Starts an animation on `node` from wherever it is now, so a second
  // click continues from the current pose instead of snapping back.
  function playFrom(st, node, frames, timing) {
    if (!node || !node.animate) return;
    var cs = root.getComputedStyle ? root.getComputedStyle(node) : null;
    frames = frames.map(function (f) {
      return Object.assign({}, f);
    });
    if (cs && st.anims.length) {
      if (cs.transform && cs.transform !== 'none') frames[0].transform = cs.transform;
      if (frames[0].opacity != null) frames[0].opacity = Number(cs.opacity);
      // Blend from there into the squash over the first tenth or so.
      frames = frames.filter(function (f, i) {
        return i === 0 || f.offset == null || f.offset >= 0.12;
      });
    }
    return node.animate(frames, timing);
  }

  /** Cancels the jump under way and puts its assisted pose down. */
  function stopJump(st) {
    if (!st) return;
    if (st.assistRaf) {
      if (root.cancelAnimationFrame) root.cancelAnimationFrame(st.assistRaf);
      st.assistRaf = 0;
    }
    if (st.assistEl) {
      st.assistEl.classList.remove('m-assist', 'm-assist-still');
      st.assistEl = null;
    }
    st.anims.forEach(function (a) {
      a.cancel();
    });
    st.anims = [];
  }

  // Hearts: four pop 110 ms apart, each living 1250 ms. They
  // are released from the body's CURRENT top (the highest point of the
  // body, above what the slime wears there) and travel with it as it
  // rises and falls and leans, floating up and a little sideways from
  // just above the head; they are the last thing drawn in the slime's
  // drawing (above its item, its companions and everything it carries),
  // never over the face (they stay above the body's top), about a quarter
  // of the body's width each, in full colour from the first moment of the
  // pop until two thirds of their life and fading only after that, and
  // kept inside what the page shows (never under the top bar, never beyond
  // a clipping ancestor's edge: their path is clamped to it). Each is one
  // animation, computed from the path of the
  // body's top. Never more than four at a time, each removed when done.
  var HEART_LIFE = 1250,
    HEART_APART = 110;

  var HEART_S = 1.5;

  var HEART_W = 10.4,
    HEART_HT = 7.8;
  // Per heart (a playful little burst, no two alike, each one on its own
  // from the moment it is released): where along the head's top it starts
  // (sideways from the apex), extra lift, size, drift sideways, how high
  // it floats, the sway of its path, the shape of its rise (the exponent
  // of its ease: a bigger one is quick at first and slows), the speed and
  // the phase of its wobble, and where its fade begins (share of its life).
  var HEART_SPOTS = [
    [-27, 0, 1, -12, 64, 5, 2.7, 1.3, 0.3, 0.7, 4],
    [8, 7, 1.12, 9, 88, 6, 1.7, 0.9, 1.9, 0.78, 14],
    [-5, 18, 0.88, -3, 72, 7, 2.3, 1.6, 3.4, 0.68, 32],
    [42, 2, 0.95, 16, 104, 4, 3.1, 1.1, 4.9, 0.74, 46],
  ];

  var HEART_GAP = 3;
  // The logo's: two small hearts left of the top of its head and two sparkles around
  // it, which hardly rise and are gone within about 700 ms (as on the
  // original's frames), so they stay near the top bar. Each pop: [x, y,
  // scale, delay ms, rise, sideways drift (units of the box), life ms,
  // heart or sparkle].
  var LOGO_POPS = /** @type {[number, number, number, number, number, number, number, string][]} */ ([
    [42.6, 16, 0.75, 0, 16, 0, 600, 'heart'],
    [96, 0, 0.8, 30, 3, 1, 600, 'spark'],
    [49, 7, 0.7, 110, 24, 3, 500, 'heart'],
    [20.5, -1, 0.75, 220, 4, -2, 480, 'spark'],
  ]);

  var SPARK = twinkle(0, 0, 4.6);

  function popLogo(el, still) {
    var box = el.querySelector('.m-hearts');
    if (!box) return;
    for (var i = 0; i < LOGO_POPS.length; i++) {
      while (box.childNodes.length >= 4) box.removeChild(box.firstChild);
      var spot = LOGO_POPS[i],
        s = spot[2];
      box.insertAdjacentHTML(
        'beforeend',
        '<g transform="translate(' +
          spot[0] +
          ' ' +
          spot[1] +
          ') scale(' +
          s +
          ')">' +
          (spot[7] === 'heart'
            ? '<path class="m-heart" d="' + HEART + '" fill="#ff7d9c" stroke="#c23d63" stroke-width=".5"/>'
            : '<path class="m-spark" d="' + SPARK + '" fill="#f6f0ff" stroke="#a48fc0" stroke-width=".5"/>') +
          '</g>',
      );
      var g = box.lastChild;
      var up = still ? 0 : spot[4] / s,
        dx = spot[5] / s;
      var a = g.firstChild.animate(
        [
          { opacity: 0, transform: 'translate(0px,0px) scale(.6)' },
          { offset: 0.12, opacity: 1, transform: 'translate(0px,' + fixed(-up * 0.12) + 'px) scale(1)' },
          { offset: 0.6, opacity: 0.85 },
          { opacity: 0, transform: 'translate(' + fixed(dx) + 'px,' + fixed(-up) + 'px) scale(.9)' },
        ],
        { duration: spot[6], delay: spot[3], easing: 'ease-out', fill: 'backwards' },
      );
      a.onfinish = a.oncancel = (function (node) {
        return function () {
          if (node.parentNode) node.parentNode.removeChild(node);
        };
      })(g);
    }
  }

  function clock() {
    return root.performance && root.performance.now ? root.performance.now() : Date.now();
  }
  // Where the body's top is now, mid-jump (box units), from the jump
  // group's own transform; null when no jump is running.
  function topNow(el, st) {
    var jump = el.querySelector('.m-jump');
    if (!jump || !st.anims.length || !root.getComputedStyle || !root.DOMMatrix) return null;
    var tr = root.getComputedStyle(jump).transform;
    if (!tr || tr === 'none') return null;
    var m = new root.DOMMatrix(tr),
      pts = OUTLINE_PTS.round || (OUTLINE_PTS.round = outlinePoints('round')),
      top = Infinity;
    for (var i = 0; i < pts.length; i++) top = Math.min(top, 120 + m.b * (pts[i][0] - 60) + m.d * (pts[i][1] - 120) + m.f);
    return [60 + m.a * (CX - 60) + m.c * (TOP_Y - 120) + m.e, top];
  }
  // Narrows the room to every ancestor that clips at its sides.
  function clippedSides(el, de, r, k, out) {
    for (var n = el.parentElement; n && n !== de; n = n.parentElement) {
      var cs = root.getComputedStyle(n);
      if (cs.overflowX !== 'visible') {
        var b = n.getBoundingClientRect();
        out.l = Math.max(out.l, (b.left - r.left) / k);
        out.r = Math.min(out.r, (b.right - r.left) / k);
      }
    }
  }
  // What stands beside the slime at the height of its hearts
  // (`data-jump-ceiling`) is an edge too.
  function neighbourSides(el, doc, r, k, out) {
    var mid = r.left + r.width / 2;
    [].forEach.call(doc.querySelectorAll('[data-jump-ceiling]'), function (/** @type {Element} */ n) {
      if (n.contains(el)) return;
      var b = n.getBoundingClientRect();
      if (!(b.height > 0 && b.bottom > r.top - 70 * k && b.top < r.top + r.height / 2) || (b.left < mid && b.right > mid)) return;
      if (b.left >= mid) out.r = Math.min(out.r, (b.left - r.left) / k);
      else out.l = Math.max(out.l, (b.right - r.left) / k);
    });
  }
  // How far the slime may draw in this page, in box units: left, right and
  // top (the top bar and every clipping ancestor count).
  function roomOf(el, pad) {
    var svg = el.querySelector('.m-svg'),
      doc = root.document,
      out = { l: -Infinity, r: Infinity, t: -Infinity };
    if (!svg || !svg.getBoundingClientRect || !doc || !root.getComputedStyle) return out;
    var r = svg.getBoundingClientRect(),
      k = r.width / 120;
    if (!k) return out;
    var de = doc.documentElement;
    out.l = (0 - r.left) / k;
    out.r = ((de.clientWidth || root.innerWidth) - r.left) / k;
    out.t = (0 - r.top) / k;
    clippedSides(el, de, r, k, out);
    var e = jumpEdge(el, pad);
    if (e != null) out.t = Math.max(out.t, e);
    neighbourSides(el, doc, r, k, out);
    out.k = k;
    return out;
  }

  var HEART_STEPS = 75;
  // The body's top over the clicked jump, blended from where it was at the
  // click (`from`, a jump then in the air).
  function headPath(path, ms, from) {
    var blend = 0.12 * ms,
      p0 = topAt(path, 0);
    return function (t) {
      var q = topAt(path, t);
      if (from && t < blend) {
        var w = 1 - t / blend;
        return [q[0] + w * (from[0] - p0[0]), q[1] + w * (from[1] - p0[1])];
      }
      return q;
    };
  }
  // With no room above the head at all (a jump under the top bar) a heart
  // floats beside the head instead, on the side that has room, and never over it.
  function noRoomAbove(burst, h) {
    var tight = false;
    for (var j = 0; j <= HEART_STEPS; j++) {
      var q = burst.top(h.delay + (j / HEART_STEPS) * HEART_LIFE);
      if (q[1] - burst.rise - HEART_GAP - h.halfH < h.limit) tight = true;
    }
    return tight;
  }

  function besideHead(burst, h) {
    // Beside the slime what is above its neighbours counts too.
    h.room = burst.wide || (burst.wide = roomOf(burst.el, 50));
    h.limit = h.room.t + h.halfH + 1;
    var fits = function (sd) {
      return sd < 0 ? CX - h.room.l >= h.reach + h.halfW : h.room.r - CX >= h.reach + h.halfW;
    };
    if (!fits(h.side) && fits(-h.side)) h.side = -h.side;
    h.dir = h.side;
  }
  // Where the page leaves no room on its side of the head, a floating heart
  // goes to the other.
  function toOtherSide(h) {
    var enough = (BODY_W / 2) * 1.4 + 10 + 2 * h.halfW + h.spot[10] + 4;
    if (h.dir < 0 && CX - h.room.l < enough && h.room.r - CX > CX - h.room.l) h.dir = 1;
    else if (h.dir > 0 && h.room.r - CX < enough && CX - h.room.l > h.room.r - CX) h.dir = -1;
  }
  // One heart of the burst before it flies: its size, the side of the head it
  // keeps, where it is released and what bounds it.
  function heartOf(burst, spot, delay) {
    var sc = HEART_S * spot[2] * burst.boost,
      halfW = (HEART_W * sc) / 2,
      halfH = (HEART_HT * sc) / 2,
      // A heart on the right (or left) of the head stays on that side.
      side = spot[0] < 0 ? -1 : 1;
    var h = {
      spot: spot,
      delay: delay,
      sc: sc,
      halfW: halfW,
      halfH: halfH,
      reach: (BODY_W / 2) * 1.4 + halfW + 3,
      side: side,
      dir: side,
      room: burst.room,
      limit: burst.room.t + halfH + 1,
      tight: false,
      start: /** @type {number[]} */ ([]),
    };
    h.tight = noRoomAbove(burst, h);
    if (h.tight) besideHead(burst, h);
    // Released at the head's height, but never lower than its rest: the squash
    // dips the head into the card, and a heart born there is left behind.
    h.start = burst.top(delay).slice();
    if (!burst.still) h.start[1] = Math.min(h.start[1], burst.p0[1]);
    if (!h.tight && !burst.still && h.room.k) toOtherSide(h);
    return h;
  }
  // Under reduced motion a heart keeps its place over the head, at `q`.
  function stillPlace(burst, h, q) {
    var spot = h.spot,
      boost = burst.boost;
    if (h.tight) return [q[0] + h.side * (h.reach + Math.abs(spot[0]) * 0.1 * boost), q[1] + (8 + spot[1] * 0.8) * boost];
    return [q[0] + spot[0] * boost, q[1] - burst.rise - HEART_GAP - 5 - h.halfH - spot[1] * boost];
  }
  // Where a floating heart is at `u` of its life: on its own from its release
  // at the head's top as it was then, so the slime's later sway, tilt and leap
  // do not carry it.
  function flightPlace(burst, h, u) {
    var spot = h.spot,
      boost = burst.boost,
      start = h.start;
    var ease = 1 - (1 - u) * (1 - u);
    var rise_ = 1 - Math.pow(1 - u, spot[6]);
    var wob = spot[5] * Math.sin(2 * Math.PI * spot[7] * u + spot[8]);
    // Beside the head, with no room above it.
    if (h.tight)
      return [
        start[0] + h.side * (h.reach + Math.abs(spot[0]) * 0.1 * boost) + (spot[3] * ease * 0.5 + wob * 0.5) * boost,
        start[1] + (8 + spot[1] * 0.8) * boost - spot[4] * 0.9 * rise_ * boost,
      ];
    var rx = start[0] + spot[0] * boost,
      ry = start[1] - burst.rise - HEART_GAP - h.halfH - spot[1] * boost;
    // Where the page's top edge is near, the float is shorter (never a heart stuck on the edge).
    var span = Math.max(0, Math.min(spot[4] * boost, ry - h.limit));
    return [rx + (spot[3] * ease + wob) * boost, ry - span * rise_];
  }
  // [x, y, head x, head y, head's width] at every step of a heart's life.
  function heartPath(burst, h) {
    var own = [];
    for (var j = 0; j <= HEART_STEPS; j++) {
      var u = j / HEART_STEPS;
      var q = burst.top(h.delay + u * HEART_LIFE);
      var at = burst.still ? stillPlace(burst, h, q) : flightPlace(burst, h, u);
      own.push([at[0], at[1], q[0], q[1], q[2] || 1]);
    }
    return own;
  }
  // Where the slime would pass through a heart (the body rises or swings into
  // it) the heart is brushed aside, on its own side, ahead of it and for good:
  // the push grows smoothly before the body arrives and never takes back.
  function brushAside(own, h, rise) {
    var need = own.map(function (o) {
      var hb = (BODY_W / 2) * o[4] + 10 + h.halfW,
        top = o[3] - rise - HEART_GAP - 14;
      if (!(o[1] + h.halfH * 1.2 > top && o[1] - h.halfH * 1.2 < o[3] + 1.6 * BODY_H)) return 0;
      return Math.max(0, Math.min(hb + 40, hb + h.spot[10] - h.dir * (o[0] - o[2])));
    });
    var R = 12,
      held = 0;
    for (var j = 0; j <= HEART_STEPS; j++) {
      var c = 0;
      for (var k = j; k <= Math.min(HEART_STEPS, j + R); k++) c = Math.max(c, need[k] * (1 - (k - j) / R));
      held = Math.max(held, c);
      own[j][0] += h.dir * held;
    }
  }
  // A heart pops a little over its size and shrinks as it goes.
  function popScale(u) {
    return u < 0.1 ? 0.55 + (0.57 * u) / 0.1 : u < 0.2 ? 1.12 - (0.12 * (u - 0.1)) / 0.1 : 1 - (0.08 * (u - 0.2)) / 0.8;
  }

  function heartFrames(own, h, still) {
    var frames = [],
      fade = h.spot[9];
    for (var j = 0; j <= HEART_STEPS; j++) {
      var u = j / HEART_STEPS;
      var x = Math.max(h.room.l + h.halfW + 1, Math.min(h.room.r - h.halfW - 1, own[j][0]));
      var y = Math.max(h.limit, own[j][1]);
      var pop = still ? 1 : popScale(u);
      frames.push({
        offset: u,
        opacity: u < 0.06 ? u / 0.06 : u < fade ? 1 : (1 - u) / (1 - fade),
        transform: 'translate(' + fixed(x) + 'px,' + fixed(y) + 'px) scale(' + fixed(h.sc * pop) + ')',
      });
    }
    return frames;
  }

  function releaseHeart(burst, spot, delay, late) {
    burst.box.insertAdjacentHTML(
      'beforeend',
      '<g><path class="m-heart" d="' + HEART + '" fill="#ff7d9c" stroke="#c23d63" stroke-width=".5"/></g>',
    );
    var g = burst.box.lastChild;
    var h = heartOf(burst, spot, delay);
    var own = heartPath(burst, h);
    if (!burst.still) brushAside(own, h, burst.rise);
    var frames = heartFrames(own, h, burst.still);
    var a = g.firstChild.animate(frames, { duration: HEART_LIFE, delay: delay - late, easing: 'linear', fill: 'backwards' });
    a.onfinish = a.oncancel = function () {
      if (g.parentNode) g.parentNode.removeChild(g);
    };
  }
  // The four hearts of a click. `path` is the body's top through the jump
  // ([[ms, x, y]] from the click, as topPath gives it, for a jump of `ms`);
  // `still` keeps them in place (reduced motion).
  function popHearts(el, st, path, ms, still, from, t0) {
    var box = el.querySelector('.m-hearts');
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    // The jump began `late` ms ago (the hearts are made on a later frame).
    var late = Math.max(0, Math.min(120, clock() - t0));
    var room = roomOf(el, 0),
      rise = itemRiseOf(st);
    var burst = {
      el: el,
      box: box,
      still: still,
      room: room,
      wide: /** @type {ReturnType<typeof roomOf> | null} */ (null),
      rise: rise,
      // Hearts of a small slime (a helper) are drawn larger, so that they read.
      boost: room.k ? Math.max(1, Math.min(2, 7.5 / (HEART_W * HEART_S * room.k))) : 1,
      p0: topAt(path, 0),
      top: headPath(path, ms, from),
    };
    HEART_SPOTS.forEach(function (spot, i) {
      releaseHeart(burst, spot, i * HEART_APART, late);
    });
  }

  // The reaction to a click on the slime, as the original does it: a deep
  // squash, a leap with a strong stretch that tilts to one side and swings
  // to the other, a landing squash, a little rocking and settling, about a
  // second in all, with the happy face and four hearts; then the mascot
  // returns to its mood's face. The jump owns the pose meanwhile: the
  // breathing (or the hover bounce) eases out at the start and holds still
  // (mascots.css), then eases back in; a hovered slime bounces on from
  // rest, without a second hover hop. A repeated click restarts it from
  // the current pose. Under reduced motion: a short squash in place, the
  // hearts and the happy face only.
  // Runs fn on the next frame (cancelled by the next click).
  function afterFrame(st, fn) {
    var go = function () {
      st.heartRaf = 0;
      fn();
    };
    if (root.requestAnimationFrame) st.heartRaf = root.requestAnimationFrame(go);
    else go();
  }
  // The breathing or bounce under way eases out from where it is.
  function bobNow(el, bob, still) {
    var eases = !!(
      bob &&
      /** @type {Partial<Element>} */ (bob).animate &&
      /** @type {Partial<Window>} */ (root).getComputedStyle &&
      !el.classList.contains('m-joy') &&
      !still
    );
    return eases ? root.getComputedStyle(bob).transform : 'none';
  }

  function jumpLength(still, logo, aj) {
    if (still) return 700;
    if (aj) return Math.round(aj.ms);
    return logo ? LOGO_MS : JUMP_MS;
  }

  // What this click's jump is, read from the slime as it is now.
  function clickOf(el, st, still, logo) {
    // The jump's start, and where the body's top is now (a jump in the air).
    var t0 = clock(),
      from = still ? null : topNow(el, st);
    if (st.heartRaf && root.cancelAnimationFrame) root.cancelAnimationFrame(st.heartRaf);
    st.heartRaf = 0;
    var aj = logo ? null : assistOf(st.item);
    var bob = el.querySelector('.m-bob');
    return {
      still: still,
      logo: logo,
      t0: t0,
      from: from,
      aj: aj,
      ms: jumpLength(still, logo, aj),
      jump: el.querySelector('.m-jump'),
      bob: bob,
      bobFrom: bobNow(el, bob, still),
    };
  }

  function easeBobOut(bob, bobFrom) {
    return bob.animate([{ transform: bobFrom }, { transform: 'none' }], { duration: 120, easing: 'ease-out' });
  }

  // The animations of a jump without a plan, and of the logo's own.
  function plainAnimations(el, st, c) {
    if (c.still) return [playFrom(st, c.jump, SQUASH_FRAMES, { duration: 320, easing: 'ease-out' })];
    var fit = c.logo ? logoFit(el) : 1;
    var started = [
      playFrom(st, c.jump, c.logo ? logoJumpFrames(fit) : jumpFrames(), { duration: c.ms }),
      playFrom(st, el.querySelector('.m-shadow'), c.logo ? logoShadowFrames(fit) : shadowFrames(), { duration: c.ms }),
    ];
    if (c.bobFrom && c.bobFrom !== 'none') started.push(easeBobOut(c.bob, c.bobFrom));
    return started;
  }

  // The hearts follow the body's top through this jump; they are made on the
  // next frame, when the page has laid out what the click opened (the room
  // above the slime).
  function heartsLater(el, st, c) {
    var path = c.still
      ? [
          [0, CX, TOP_Y],
          [700, CX, TOP_Y],
        ]
      : topPath(posesOfJump());
    afterFrame(st, function () {
      popHearts(el, st, path, c.still ? 700 : JUMP_MS, c.still, c.from, c.t0);
    });
  }

  function jumpNow(el, st, c) {
    var started = plainAnimations(el, st, c);
    stopJump(st);
    st.anims = started.filter(Boolean);
    if (c.logo) popLogo(el, c.still);
    else heartsLater(el, st, c);
  }

  // The assisted jump starts on the next frame: what the click changes on the
  // page above the slime happens after this handler and bounds the height of
  // the jump and of its hearts. (The plain jump starts at once, as always.)
  // Until then a jump still running goes on.
  function jumpNextFrame(el, st, c) {
    var go = function () {
      st.assistRaf = 0;
      launchAssist(el, st, c);
    };
    if (root.requestAnimationFrame) st.assistRaf = root.requestAnimationFrame(go);
    else go();
    el.classList.add(c.still ? 'm-assist-still' : 'm-assist');
    el.classList.remove(c.still ? 'm-assist' : 'm-assist-still');
    st.assistEl = el;
  }

  // The happy face until the jump of `c` is over.
  function rejoice(el, st, c) {
    el.classList.remove('m-hop');
    el.classList.add('m-joy');
    // A click while the jump runs: the face goes off and on again, so the
    // stylesheet's one-shot animations of the click start over with the jump.
    if (el.getAttribute('data-face') === 'joyful') {
      el.removeAttribute('data-face');
      el.getBoundingClientRect();
    }
    P.setReact(el, 'joyful');
    st.timer = setTimeout(function () {
      st.timer = 0;
      st.anims = [];
      el.classList.remove('m-joy', 'm-assist', 'm-assist-still');
      P.setReact(el, st.hovered ? 'happy' : null);
      // Into the breathing (or the bounce) from the plain pose.
      if (!c.still && c.bob && c.bob.animate) c.bob.animate([{ transform: 'none' }], { duration: 250, easing: 'ease-out' });
    }, c.ms);
  }

  /** The reaction to a click: the jump, the happy face and the hearts. */
  function celebrate(el) {
    var st = /** @type {MascotSlime} */ (state && state.get(el));
    if (!st) return;
    wake(st);
    if (st.timer) clearTimeout(st.timer);
    var still = !!reduce.matches;
    var logo = st.jump === 'logo';
    var c = clickOf(el, st, still, logo);
    if (st.assistRaf && root.cancelAnimationFrame) root.cancelAnimationFrame(st.assistRaf);
    st.assistRaf = 0;
    if (c.aj) jumpNextFrame(el, st, c);
    else jumpNow(el, st, c);
    rejoice(el, st, c);
  }

  // The assisted jump, started on the frame after the click
  // (celebrate): the plan fitted to the page as it is now, its animations
  // played from the pose the slime has, the hearts made to follow it, and
  // any jump that was running handed over to it.
  // One plain hop: as high as the item's lift, or as the page allows.
  function stillHop(el, st, c) {
    var ceil = assistCeiling(el),
      peak = liftPeak(c.aj);
    if (ceil != null) peak = Math.max(0.12, Math.min(peak, (FLOOR - BODY_H - ceil) / BODY_W));
    // The cluster of hearts stays above the head through the hop.
    var up = peak * BODY_W,
      hop = [];
    for (var i = 0; i <= 35; i++) {
      var u = i / 35,
        e = u * u * (3 - 2 * u);
      hop.push([u * 700, CX, TOP_Y - up * (1 - Math.abs(2 * e - 1))]);
    }
    popHearts(el, st, hop, 700, true, null, c.t0);
    var started = [playFrom(st, c.jump, assistStill(peak), { duration: 700, easing: 'ease-in-out' })];
    // The companions (which stay at their place under reduced motion) make
    // the same hop (their bob layer: mascots.css holds .m-free still), so a
    // ring above the head stays above it.
    [].forEach.call(el.querySelectorAll('.m-free-bob'), function (/** @type {Element} */ n) {
      if (/** @type {Partial<Element>} */ (n).animate)
        started.push(n.animate(assistStill(peak), { duration: 700, easing: 'ease-in-out', composite: 'add' }));
    });
    return started;
  }

  // The animations of the plan's four numbers, on the slime's element.
  function varAnimations(el, plan) {
    if (!el.animate) return [];
    return Object.keys(plan.vars).map(function (name) {
      return el.animate(
        plan.vars[name].map(function (f) {
          var o = { offset: f.offset };
          o[name] = f.value;
          return o;
        }),
        { duration: plan.ms, easing: 'linear' },
      );
    });
  }

  function plannedJump(el, st, c) {
    var plan = assistFit(c.aj, el).plan,
      bob = el.querySelector('.m-bob');
    popHearts(el, st, topPath(plan.poses), plan.ms, false, c.from, c.t0);
    var started = [
      playFrom(st, c.jump, jumpFrames(plan.poses, plan.ms), { duration: plan.ms }),
      playFrom(st, el.querySelector('.m-shadow'), shadowFrames(plan.poses, plan.ms), { duration: plan.ms }),
    ];
    if (bob && bob.animate && c.bobFrom && c.bobFrom !== 'none') started.push(easeBobOut(bob, c.bobFrom));
    return started.concat(varAnimations(el, plan));
  }

  function launchAssist(el, st, c) {
    c.jump = el.querySelector('.m-jump');
    var started = c.still ? stillHop(el, st, c) : plannedJump(el, st, c);
    st.anims.forEach(function (a) {
      a.cancel();
    });
    st.anims = started.filter(Boolean);
  }

  Object.assign(P, {
    celebrate: celebrate,
    press: press,
    settle: settle,
    stopJump: stopJump,
  });
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
