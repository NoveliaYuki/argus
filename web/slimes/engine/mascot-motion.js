/*
 * What moves a live slime by itself (part of Mascots, see mascots.js): the
 * cross-fade of its face, its turning parts, and companions on their springs,
 * which a painter (gl.js) may take over. Holds the slimes on the page.
 */
(function (root) {
  'use strict';
  var P = (root.MascotParts = root.MascotParts || /** @type {MascotParts} */ ({}));
  var BODY_R = P.BODY_R,
    CX = P.CX,
    FACE_STATE = P.FACE_STATE,
    FLOOR = P.FLOOR,
    MOOD_FACE = P.MOOD_FACE,
    fixed = P.fixed,
    itemOf = P.itemOf,
    num = P.num,
    pack = P.pack;

  /** Every live slime's record, by its element. */
  var state = /** @type {WeakMap<Element, MascotSlime>} */ (typeof WeakMap === 'function' ? new WeakMap() : null);

  /** The elements of the slimes on the page. */
  var live = /** @type {Set<HTMLElement>} */ (new Set());

  /** The page's wish for reduced motion, as it is now. */
  var reduce = /** @type {{ matches: boolean, addEventListener?: MediaQueryList['addEventListener'] }} */ (
    root.matchMedia ? root.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false }
  );

  /** Shows the face of the slime's reaction or mood on its element. */
  function applyFace(/** @type {HTMLElement} */ el) {
    var st = state.get(el);
    if (!st) return;
    var face = st.react || MOOD_FACE[/** @type {keyof typeof MOOD_FACE} */ (st.mood)];
    var before = el.getAttribute('data-face');
    if (before !== face || el.getAttribute('data-mood') !== st.mood) wake(st);
    el.setAttribute('data-face', face);
    // The mood's own face, which a reaction does not change (for items
    // that pose with the mood).
    el.setAttribute('data-mood-face', MOOD_FACE[/** @type {keyof typeof MOOD_FACE} */ (st.mood)]);
    el.setAttribute('data-mood', st.mood);
    if (st.label == null) el.setAttribute('aria-label', itemOf(st.item).label + ' mascot, ' + st.mood);
    if (before && before !== face) startFadeNow(el);
    if (before !== face) P.lookDirty();
    spinParts(el, st);
  }

  // A part that turns at the state's speed (an item's `spin`, its parts
  // marked data-spin): each turns at the speed its item gives the bot's
  // state (the mood, not a reaction's face), at least at its `hover` speed
  // while the pointer is over the slime or the item and in the click
  // reaction. The speed is a property of the slime's style, not state of
  // the running animation: the slime carries it as the custom property
  // --m-spin-<item> (the speed; 1 while the part stands still), and the
  // part's animation reads it, its duration being the item's period
  // divided by it (themeRules). So every animation the browser makes, in
  // whatever order and whenever (an element drawn for the first time, a
  // section shown again, the page's motion setting changed), turns at the
  // speed of the state from its first frame, in every view. The class
  // m-spin-rest pauses the animation (where it stopped) while every
  // turning part of the slime stands still.
  // Only a change of speed is script: it eases over the item's ramp (a
  // smoothstep) with the playback rate, which is relative to the new
  // duration (the old speed over the new one, then 1; 0 to rest), and the
  // animation keeps its angle when its duration changes, so the angle
  // never jumps. A part that is drawn anew (for the rest of that task), or
  // not yet in a page, or under reduced motion (where it has no
  // animation) takes its speed at once.
  function spinRate(/** @type {MascotItem} */ it, /** @type {MascotSlime} */ st) {
    var sp = /** @type {MascotSpin} */ (it.spin),
      stt = FACE_STATE[/** @type {keyof typeof FACE_STATE} */ (MOOD_FACE[/** @type {keyof typeof MOOD_FACE} */ (st.mood)])];
    if (stt === 'click') stt = 'happy';
    var rate = Math.max(0, num(sp.speeds && sp.speeds[stt], 0));
    return st.react ? Math.max(rate, num(sp.hover, 0)) : rate;
  }

  function spinDivisor(/** @type {number} */ speed) {
    return speed > 0 ? speed : 1;
  }

  function spinPhase(/** @type {Animation | null} */ a) {
    var t = a && !a.pending && a.effect && a.effect.getComputedTiming();
    return t && t.progress != null ? t.progress : null;
  }
  // What every turning part of the slime is to do now: its speed, its item's
  // name and period, and the ramp a change of speed takes.
  function spinsOf(/** @type {HTMLElement[]} */ nodes, /** @type {MascotSlime} */ st) {
    var ramp = 700,
      names = /** @type {(string | null)[]} */ ([]),
      periods = /** @type {number[]} */ ([]),
      speeds = nodes.map(function (n) {
        var host = n.closest('[data-item]'),
          name = host && host.getAttribute('data-item'),
          it = name && pack.items[name];
        if (!it || !it.spin) {
          names.push(null);
          periods.push(0);
          return 0;
        }
        ramp = Math.max(0, num(it.spin.ramp, 0.7)) * 1000;
        names.push(name);
        periods.push(Math.max(0.2, num(it.spin.period, 6)) * 1000);
        return spinRate(it, st);
      });
    return { speeds: speeds, names: names, periods: periods, ramp: ramp };
  }

  function animationOf(/** @type {HTMLElement} */ el, /** @type {HTMLElement} */ node) {
    var animates = /** @type {Partial<Element>} */ (node).getAnimations && el.isConnected && !reduce.matches;
    return animates ? node.getAnimations()[0] || null : null;
  }

  // Gives the slime the new divisors, and each animation its angle under the
  // new duration.
  function retime(
    /** @type {HTMLElement} */ el,
    /** @type {HTMLElement[]} */ nodes,
    /** @type {(Animation | null)[]} */ anims,
    /** @type {ReturnType<typeof spinsOf>} */ spins,
    /** @type {Record<string, number>} */ divs,
  ) {
    var to = spins.speeds.map(spinDivisor);
    var phases = anims.map(spinPhase);
    var changed = spins.names.map(function (name, i) {
      return !!name && divs[name] !== to[i];
    });
    spins.names.forEach(function (name, i) {
      if (!name) return;
      el.style.setProperty('--m-spin-' + name, String(to[i]));
      divs[name] = to[i];
    });
    if (!changed.some(Boolean) || !anims.some(Boolean)) return;
    // The new duration is in force once the style is up to date; each part
    // goes on from its angle.
    nodes[0].getAnimations();
    anims.forEach(function (a, i) {
      if (a && changed[i] && phases[i] != null) a.currentTime = (spins.periods[i] * /** @type {number} */ (phases[i])) / to[i];
    });
  }

  function setRates(/** @type {(Animation | null)[]} */ anims) {
    anims.forEach(function (a) {
      if (a) a.playbackRate = 1;
    });
  }

  // Eases each part from its speed to the new one over the ramp. It changes the
  // rate with updatePlaybackRate: an animation just resumed whose rate is set
  // directly every frame (or is exactly 0) keeps waiting to start until the
  // ramp ends and then jumps to full speed. So a part that speeds up from rest
  // starts at a rate just above 0 and is eased frame by frame.
  function easeRates(
    /** @type {HTMLElement} */ el,
    /** @type {MascotSlime} */ st,
    /** @type {{ anims: (Animation | null)[], froms: number[], speeds: number[], ramp: number, run: number }} */ spin,
  ) {
    var t0 = root.performance.now();
    var tos = spin.speeds.map(function (r) {
      return r ? 1 : 0;
    });
    var least = tos.map(function (r) {
      return r ? 0.001 : 0;
    });
    var still = tos.every(function (r) {
      return !r;
    });
    spin.anims.forEach(function (a, i) {
      if (a) a.playbackRate = Math.max(least[i], spin.froms[i]);
    });
    el.classList.remove('m-spin-rest');
    var step = function () {
      if (st.spinRun !== spin.run) return;
      var f = Math.min(1, (root.performance.now() - t0) / spin.ramp),
        k = f * f * (3 - 2 * f);
      spin.anims.forEach(function (a, i) {
        if (!a) return;
        var rate = Math.max(least[i], spin.froms[i] + (tos[i] - spin.froms[i]) * k);
        if (a.updatePlaybackRate) a.updatePlaybackRate(rate);
        else a.playbackRate = rate;
      });
      if (f < 1) root.requestAnimationFrame(step);
      else if (still) {
        // At rest: paused where they stopped, their rate back to 1 for the
        // next start.
        el.classList.add('m-spin-rest');
        setRates(spin.anims);
      }
    };
    root.requestAnimationFrame(step);
  }

  // What each part does now, in turns of its new duration.
  function ratesNow(
    /** @type {(Animation | null)[]} */ anims,
    /** @type {ReturnType<typeof spinsOf>} */ spins,
    /** @type {Record<string, number>} */ divs,
    /** @type {boolean} */ resting,
  ) {
    return anims.map(function (a, i) {
      var to = spinDivisor(spins.speeds[i]);
      return a && !resting ? (a.playbackRate * (divs[/** @type {string} */ (spins.names[i])] || to)) / to : 0;
    });
  }

  function spinParts(/** @type {HTMLElement} */ el, /** @type {MascotSlime} */ st) {
    var nodes = /** @type {HTMLElement[]} */ ([].slice.call(el.querySelectorAll('[data-spin]')));
    if (!nodes.length) return;
    var spins = spinsOf(nodes, st);
    var key = spins.speeds.join(',');
    if (st.spinKey === key) return;
    st.spinKey = key;
    var anims = nodes.map(function (n) {
      return animationOf(el, n);
    });
    // Read before the property changes: the angle and the speed of each part.
    var divs = st.spinDiv || (st.spinDiv = {});
    var froms = ratesNow(anims, spins, divs, el.classList.contains('m-spin-rest'));
    var run = (st.spinRun = (st.spinRun || 0) + 1);
    var direct = !anims.some(Boolean) || st.spinNow || !root.requestAnimationFrame || !root.performance || !spins.ramp;
    retime(el, nodes, anims, spins, divs);
    if (!direct) return easeRates(el, st, { anims: anims, froms: froms, speeds: spins.speeds, ramp: spins.ramp, run: run });
    el.classList.toggle('m-spin-rest', !spins.speeds.some(Boolean));
    setRates(anims);
  }

  // A companion (an item of the kind "companion") follows the
  // body like a pet, on a soft spring of its own: every frame its target
  // is where its anchor (the point of the body it floats by, data-anchor)
  // is carried by the body's motion now (the breathing or hover group
  // m-bob about the middle of the floor, the jump group m-jump about the
  // foot of the box, read from their computed transforms), and the
  // companion moves toward it as a damped spring of its item's frequency
  // and damping (below 1 it trails behind, overshoots a little and
  // settles), so no two companions need move alike. One loop of animation frames
  // serves every companion on the page; it reads every target first and
  // then moves every companion, so the page lays out once per frame. It
  // does not run under reduced motion (the companions stay at their place,
  // mascots.css), and a page that was not drawn for a while puts each
  // straight on its target.
  // An item's spring (its `spring`): its anchor, how fast and how damped
  // it follows; with `keepAbove` its lowest point at rest (`above`) keeps
  // at least `gap` units above the highest point of the head as the body
  // carries it (points along the top of the outline, every frame); where
  // the spring would take it lower it is held there (and loses its
  // downward speed), so the head pushes it up instead of rising into it.
  function springSpec(/** @type {string} */ name) {
    var sp = /** @type {NonNullable<MascotItem['spring']>} */ ((pack.items[name] || {}).spring || {}),
      k = sp.keepAbove;
    return {
      w: 2 * Math.PI * Math.max(0.05, num(sp.frequency, 2)),
      z: Math.max(0, num(sp.damping, 0.5)),
      above: k && k.lowest != null ? num(k.lowest, 0) : null,
      gap: k ? num(k.gap, 0) : 0,
    };
  }

  var HEAD_TOP = (function () {
    var cy = FLOOR - BODY_R,
      pts = /** @type {number[][]} */ ([]);
    for (var i = 0; i < 32; i++) {
      var a = (i * 2 * Math.PI) / 32;
      var y = cy - BODY_R * Math.cos(a);
      if (y < 46) pts.push([CX + BODY_R * Math.sin(a), y]);
    }
    return pts;
  })();

  /** The elements whose companions are on springs. */
  var springs = /** @type {Set<HTMLElement>} */ (new Set());

  var springFrame = 0,
    springLast = 0;

  function askStep() {
    if (!springFrame && root.requestAnimationFrame) springFrame = root.requestAnimationFrame(springStep);
  }
  // Followers that were moved by something else, or rested, go on from where they
  // stand: the time since the loop last ran is not theirs.
  function goOnSteps() {
    if (!springFrame) springLast = -1;
    askStep();
  }

  /** Puts the companions of a slime just drawn on their springs. */
  function springOf(/** @type {HTMLElement} */ el, /** @type {MascotSlime} */ st) {
    var parts = /** @type {Record<string, MascotSpringPart>} */ ({});
    el.querySelectorAll('.m-free').forEach(function (node) {
      var name = /** @type {string} */ (node.getAttribute('data-part'));
      if (!parts[name]) {
        var a = /** @type {string} */ (node.getAttribute('data-anchor')).split(',').map(Number),
          sp = springSpec(name);
        parts[name] = { nodes: [], ax: a[0], ay: a[1], w: sp.w, z: sp.z, above: sp.above, gap: sp.gap, x: 0, y: 0, vx: 0, vy: 0, past: [] };
      }
      parts[name].nodes.push(node);
    });
    var list = Object.keys(parts).map(function (k) {
      return parts[k];
    });
    if (!list.length) {
      springs.delete(el);
      st.spring = null;
      return;
    }
    st.spring = { parts: list, bob: el.querySelector('.m-bob'), jump: el.querySelector('.m-jump'), seen: false, rests: false, since: 0 };
    list.forEach(function (c) {
      c.of = /** @type {MascotSpring} */ (st.spring);
    });
    springs.add(el);
    askStep();
  }

  function needsFrames() {
    var needs = false;
    springs.forEach(function (el) {
      var st = state.get(el);
      if (!st || (!st.painted && !(st.spring && st.spring.rests))) needs = true;
    });
    return needs;
  }
  // An element's computed transform as [a, b, c, d, e, f], or null; and
  // where a point goes under it about the given origin.
  function matrixOf(/** @type {Element | null} */ node) {
    var t = root.getComputedStyle(/** @type {Element} */ (node)).transform;
    if (!t || t === 'none') return null;
    var n = /** @type {RegExpMatchArray} */ (t.slice(t.indexOf('(') + 1).match(/-?[\d.]+(?:e-?\d+)?/g)).map(Number);
    return n.length === 16 ? [n[0], n[1], n[4], n[5], n[12], n[13]] : n;
  }

  function carry(/** @type {number[] | null} */ m, /** @type {number} */ ox, /** @type {number} */ oy, /** @type {number[]} */ p) {
    if (!m) return p;
    var x = p[0] - ox,
      y = p[1] - oy;
    return [ox + m[0] * x + m[2] * y + m[4], oy + m[1] * x + m[3] * y + m[5]];
  }
  // Where each follower of a slime wants to be while its body is carried
  // by the breathing (bob) and the jump (jump): [spring, x, y, limit].
  function springTargets(
    /** @type {MascotSpring} */ s,
    /** @type {number[] | null} */ bob,
    /** @type {number[] | null} */ jump,
    /** @type {MascotMove[]} */ moves,
  ) {
    var body = function (/** @type {number[]} */ q) {
      return carry(jump, 60, 120, carry(bob, 58.8, 106, q));
    };
    s.parts.forEach(function (c) {
      var p = body([c.ax, c.ay]),
        limit = Infinity;
      if (c.above != null) {
        var top = Infinity;
        HEAD_TOP.forEach(function (q) {
          top = Math.min(top, body(q)[1]);
        });
        limit = top - c.gap - c.above;
      }
      moves.push([c, p[0] - c.ax, p[1] - c.ay, limit]);
    });
  }
  // One spring's step of `dt` seconds toward its target.
  function springMove(/** @type {MascotMove} */ m, /** @type {number} */ dt) {
    var c = m[0],
      tx = m[1],
      ty = m[2];
    if (!(dt > 0) || dt > 0.25) {
      c.x = tx;
      c.y = ty;
      c.vx = c.vy = 0;
    } else {
      for (var left = dt; left > 1e-6; left -= 1 / 120) {
        var h = Math.min(left, 1 / 120);
        c.vx += (c.w * c.w * (tx - c.x) - 2 * c.z * c.w * c.vx) * h;
        c.vy += (c.w * c.w * (ty - c.y) - 2 * c.z * c.w * c.vy) * h;
        c.x += c.vx * h;
        c.y += c.vy * h;
      }
    }
    if (c.y > m[3]) {
      c.y = m[3];
      c.vy = Math.min(c.vy, 0);
    }
    // Where it was in the last moments, for a click on what was seen there (paintedBefore).
    var now = nowMs();
    c.past.push([now, c.x, c.y]);
    while (c.past.length > 1 && c.past[1][0] <= now - PAST_MS) c.past.shift();
  }

  var PAST_MS = 500; // how far back a follower's places are kept

  /** Where a follower was at the time `at`: [time, x, y]. */
  function springBefore(/** @type {MascotSpringPart} */ c, /** @type {number} */ at) {
    var i = c.past.length - 1;
    while (i > 0 && c.past[i][0] > at) i--;
    return c.past[i] || [at, c.x, c.y];
  }

  /** A follower's place as a CSS transform. */
  function springPlace(/** @type {number} */ x, /** @type {number} */ y) {
    return 'translate(' + fixed(x) + 'px,' + fixed(y) + 'px)';
  }

  function springWrite(/** @type {MascotSpringPart} */ c) {
    var t = springPlace(c.x, c.y);
    if (t === c.last) return false;
    c.last = t;
    c.nodes.forEach(function (n) {
      n.style.setProperty('transform', t);
    });
    return true;
  }

  // A slime held still (it is over, out of the view, or on a page out of sight) has a
  // body that stands: once its followers have stood there for RESTS, nothing of it is
  // read or moved until it goes on. No clock looks for that: what holds it, or a jump
  // or a drink, tells by a class or `hidden`, and its followers go in the next frame.
  var RESTS = 400; // ms: longer than the body's way back into its pose after a jump

  var HOLDS = '.sl-off, [hidden], .m-gl-wait';

  function held(el) {
    var c = el.classList;
    return !c.contains('m-joy') && !c.contains('m-drinking') && (c.contains('m-paused') || !!el.closest(HOLDS));
  }

  var restWatch = /** @type {MutationObserver | null} */ (null);

  function rest(el, s) {
    if (!root.MutationObserver) return;
    if (!restWatch) restWatch = new root.MutationObserver(goOn);
    var by = el.closest(HOLDS),
      what = { attributes: true, attributeFilter: ['class', 'hidden'] };
    s.rests = true;
    restWatch.observe(el, what);
    if (by && by !== el) restWatch.observe(by, what);
  }

  function goOn() {
    var some = false,
      goes = false;
    springs.forEach(function (el) {
      var st = state.get(el),
        s = st && st.spring;
      if (!s || !s.rests) return;
      if (held(el)) {
        some = true;
        rest(el, s);
        return;
      } // by something else now
      s.rests = false;
      goes = true;
    });
    if (!some) /** @type {MutationObserver} */ (restWatch).disconnect();
    if (goes) goOnSteps();
  }

  function springStep(now) {
    springFrame = 0;
    var dt = springLast < 0 ? 1 / 60 : springLast ? (now - springLast) / 1000 : 0;
    springLast = now;
    var moves = [],
      stand = [];
    springs.forEach(function (el) {
      var st = state.get(el),
        s = st && st.spring;
      if (!s || !el.isConnected) {
        // Removed from the page after it was shown: forget it.
        if (!s || s.seen) springs.delete(el);
        return;
      }
      s.seen = true;
      if (reduce.matches || /** @type {MascotSlime} */ (st).painted || s.rests) return;
      if (held(el)) stand.push([el, s]);
      else s.since = now;
      springTargets(s, matrixOf(s.bob), matrixOf(s.jump), moves);
    });
    moves.forEach(function (m) {
      springMove(m, dt);
      if (springWrite(m[0]) || Math.abs(m[0].vx) + Math.abs(m[0].vy) > 0.01) m[0].of.since = now;
    });
    stand.forEach(function (x) {
      if (now - x[1].since > RESTS) rest(x[0], x[1]);
    });
    if (needsFrames()) askStep();
    else if (!springs.size) springLast = 0;
  }

  /**
   * Something else may show a slime for a while, its drawing left in the
   * page unpainted and still. It is told (hooks.wake()) before the engine
   * changes anything about the slime, so that the drawing is back first.
   */
  function wake(st) {
    if (st && st.painter) st.painter.wake();
  }

  /** Lets a painter show a slime for a while; null for an element that is none. */
  function paint(el, hooks) {
    var st = /** @type {MascotSlime} */ (state && state.get(el));
    if (!st) return null;
    st.painter = hooks || null;
    return {
      // The painter shows the slime: its followers are the painter's to
      // step, with the body's matrices as it composes them.
      take: function () {
        st.painted = true;
        if (st.spring) st.spring.rests = false;
      },
      follow: function (bob, dt) {
        if (!st.spring) return [];
        var moves = [];
        springTargets(st.spring, bob, null, moves);
        moves.forEach(function (m) {
          springMove(m, dt);
        });
        return st.spring.parts;
      },
      // The drawing shows again: its followers where the painter had them.
      give: function () {
        if (!st.painted) return;
        st.painted = false;
        if (st.spring) st.spring.parts.forEach(springWrite);
        if (springs.has(el)) goOnSteps();
      },
    };
  }

  // A change of face starts its cross-fade at once: right
  // after the change (one style pass for every mascot changed in the same
  // task) the new opacity transitions of the faces and of the "z" letters
  // get the animation timeline's current time (the last frame's) as their
  // start time, so the first frame drawn after the change already shows
  // the fade under way. Left to itself the browser starts a new transition
  // only with the frame after the first one drawn, or later still when
  // other animations start in that frame too, and the old face would stay
  // unchanged until then. After a long task the timeline (and the frame
  // that was waiting) can be far behind the clock; the start is then one
  // frame before now, so no part of the fade is skipped.
  var FRAME_MS = 1000 / 60;

  var fadeQueue = [];

  /** Runs `fn` as a microtask. */
  var later =
    typeof queueMicrotask === 'function'
      ? queueMicrotask
      : function (fn) {
          Promise.resolve().then(fn);
        };

  /** Queues a slime whose face changed, to start its cross-fade at once. */
  function startFadeNow(el) {
    if (fadeQueue.indexOf(el) >= 0) return;
    fadeQueue.push(el);
    if (fadeQueue.length === 1) later(startFades);
  }

  function startFades() {
    var list = fadeQueue;
    fadeQueue = [];
    list.forEach(function (el) {
      var doc = el.ownerDocument,
        tl = doc && doc.timeline,
        view = doc && doc.defaultView;
      if (!el.isConnected || !tl || typeof el.getAnimations !== 'function') return;
      var now = tl.currentTime;
      if (now == null) return;
      if (view && view.performance) now = Math.max(now, view.performance.now() - FRAME_MS);
      el.getAnimations({ subtree: true }).forEach(function (a) {
        // Only transitions still waiting for their start (a CSSTransition
        // names its property; other animations have none).
        if (a.transitionProperty !== 'opacity' || a.startTime != null || a.playState !== 'running') return;
        var target = a.effect && a.effect.target;
        if (target && target.matches && target.matches('.m-face, .m-zzz')) a.startTime = now;
      });
    });
  }

  /** The time the frame loops measure in. */
  function nowMs() {
    return root.performance ? root.performance.now() : Date.now();
  }

  Object.assign(P, {
    applyFace: applyFace,
    later: later,
    live: live,
    nowMs: nowMs,
    paint: paint,
    reduce: reduce,
    springBefore: springBefore,
    springOf: springOf,
    springPlace: springPlace,
    springs: springs,
    startFadeNow: startFadeNow,
    state: state,
    wake: wake,
  });
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
