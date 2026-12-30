/*
 * A drink brought to the slime's mouth (part of Mascots, see
 * mascots.js).
 */
(function (root) {
  'use strict';
  var P = (root.MascotParts = root.MascotParts || /** @type {MascotParts} */ ({}));
  var FLAT_FLOOR = P.FLAT_FLOOR,
    FLOOR = P.FLOOR,
    MOUTH = P.MOUTH,
    easingOf = P.easingOf,
    itemOf = P.itemOf,
    lookDirty = P.lookDirty,
    num = P.num,
    reduce = P.reduce,
    startFadeNow = P.startFadeNow,
    state = P.state,
    wake = P.wake;

  // Something to drink is brought to the slime's mouth (a theme pack's
  // prop, outfits.js): the slime leans a few degrees toward it, its
  // breathing eases to rest, it shows the drinking face (eyes softly
  // closed, a small round pursed mouth) while the drink touches its mouth,
  // swallows now and then, and afterwards leans back and breathes on.
  //   - The lean is a shear of the body about the middle of its floor
  //     (`.m-drink`, around the jump group): the floor stays exactly where
  //     it is, the head goes toward the drink; never a hop, never the jump.
  //   - A swallow is a tiny pulse of the body: 240 ms, a little wider for a
  //     moment, about the body's middle line, so the mouth stays put.
  //   - The pointer's lean (the logo's) is set aside while it drinks.
  //   - mouth(el, lean) is where the pursed mouth's middle is under the
  //     lean, in the box's units, so a straw's tip or a rim can be brought
  //     exactly there.
  // Times are ms from the call: it sets off at `at`, touches at
  // at + reach, leaves at touch + hold, is back at leave + back. Under
  // reduced motion it touches at once for `hold` ms, with no lean and no
  // swallow. Everything runs on Web Animations (and clocks) at `rate`, so
  // a slowed playback, a seek and an interruption stay in step.
  var SWALLOW_MS = 240;

  var FACE_LEAD = 150;

  function bodyFloor(st) {
    return (st.shape || itemOf(st.item).body) === 'flat' ? FLAT_FLOOR : FLOOR;
  }

  function leanTan(deg) {
    return Math.tan((deg * Math.PI) / 180);
  }

  /** Where the pursed mouth's middle is under a lean of `deg` degrees. */
  function mouthAt(st, deg) {
    return [MOUTH[0] + (bodyFloor(st) - MOUTH[1]) * leanTan(deg), MOUTH[1]];
  }
  // The lean of `deg` degrees toward +x: x' = x + (floor - y) tan(deg).
  function leanPose(st, deg) {
    return 'translate(' + (bodyFloor(st) * leanTan(deg)).toFixed(4) + 'px, 0px) skewX(' + (-deg).toFixed(4) + 'deg)';
  }

  function cueAt(ms, rate, fn) {
    var a = new root.Animation(new root.KeyframeEffect(null, null, { duration: Math.max(0, ms) }), root.document.timeline);
    a.onfinish = fn;
    a.playbackRate = rate;
    a.play();
    /** @type {Animation & { at?: number }} */ (a).at = ms;
    return a;
  }

  function setSip(el, d, on) {
    var st = state.get(el);
    if (!st || st.drink !== d || d.sipping === on) return;
    d.sipping = on;
    el.classList.toggle('m-sip', on);
    startFadeNow(el);
    lookDirty();
  }

  // The times of a drink (ms from the call), its lean and its mouth.
  function drinkOf(st, o) {
    var still = !!(o.still || reduce.matches);
    var at = Math.max(0, num(o.at, 0));
    var reach = still ? 0 : Math.max(1, num(o.reach, 400));
    var hold = Math.max(1, num(o.hold, 900));
    var back = still ? 0 : Math.max(1, num(o.back, 400));
    var touch = at + reach,
      leave = touch + hold,
      end = leave + back;
    var deg = still ? 0 : Math.max(-10, Math.min(10, num(o.lean, 5)));
    return /** @type {MascotDrinkState} */ ({
      at: at,
      touch: touch,
      leave: leave,
      end: end,
      lean: deg,
      mouth: mouthAt(st, deg),
      still: still,
      faceOn: still ? at : Math.max(at, touch - FACE_LEAD),
      anims: /** @type {Animation[]} */ ([]),
      cues: /** @type {Animation[]} */ ([]),
      sipping: false,
    });
  }

  // The lean toward the drink and back, on the group about the jump.
  function leanToDrink(st, node, d, easing) {
    var ease = easingOf(easing, 'ease-in-out');
    var rest = leanPose(st, 0),
      pose = leanPose(st, d.lean);
    d.anims.push(
      node.animate(
        [
          { offset: 0, transform: rest },
          { offset: d.at / d.end, transform: rest, easing: ease },
          { offset: d.touch / d.end, transform: pose },
          { offset: d.leave / d.end, transform: pose, easing: ease },
          { offset: 1, transform: rest },
        ],
        { duration: d.end, fill: 'both' },
      ),
    );
  }

  // The times asked for a swallow that fit while the drink is at the mouth.
  function swallowTimes(asked, d) {
    return (Array.isArray(asked) ? asked : [])
      .map(function (x) {
        return num(x, -1);
      })
      .filter(function (x) {
        return x >= d.touch && x + SWALLOW_MS <= d.leave;
      })
      .sort(function (a, b) {
        return a - b;
      });
  }

  // From the breathing (the implicit first keyframe) to rest by the touch, the
  // swallows, and back into the breathing (the implicit last one) after it
  // leaves.
  function swallow(bob, d, asked) {
    var span = d.end - d.at,
      off = function (t) {
        return Math.max(0, Math.min(1, (t - d.at) / span));
      };
    var frames = [{ offset: off(d.touch), transform: 'none' }];
    swallowTimes(asked, d).forEach(function (x) {
      // (One at a time: a swallow before the last one ended is left out.)
      if (frames.length > 1 && off(x) < frames[frames.length - 1].offset) return;
      frames.push({ offset: off(x), transform: 'none', easing: 'ease-out' });
      frames.push({ offset: off(x + SWALLOW_MS * 0.4), transform: 'scale(1.045, 1)', easing: 'ease-in-out' });
      frames.push({ offset: off(x + SWALLOW_MS), transform: 'none' });
    });
    frames.push({ offset: off(d.leave), transform: 'none' });
    d.anims.push(bob.animate(frames, { duration: span, delay: d.at, fill: 'both' }));
  }

  // The body's part of a drink: the lean and the swallows.
  function moveToDrink(el, st, d, o) {
    var node = el.querySelector('.m-drink'),
      bob = el.querySelector('.m-bob');
    if (d.still) return;
    if (node && node.animate) leanToDrink(st, node, d, o.easing);
    if (bob && bob.animate) swallow(bob, d, o.swallows);
  }

  // The clocks that put the drinking face on and off and end the drink.
  function cueDrink(el, st, d, rate) {
    if (d.faceOn <= 0) setSip(el, d, true);
    else
      d.cues.push(
        cueAt(d.faceOn, rate, function () {
          setSip(el, d, true);
        }),
      );
    d.cues.push(
      cueAt(d.leave, rate, function () {
        setSip(el, d, false);
      }),
    );
    d.cues.push(
      cueAt(d.end, rate, function () {
        if (st.drink === d) stopDrink(el);
      }),
    );
  }

  // A running drink at `ms` of its own time (a seek of the scene it belongs
  // to): its animations and its face as they are then.
  function steer(el, st, d) {
    d.seek = function (ms, pause) {
      d.anims.concat(d.cues).forEach(function (a) {
        a.currentTime = ms;
        if (pause) a.pause();
      });
      if (st.drink === d) setSip(el, d, ms >= d.faceOn && ms < d.leave);
    };
    d.setRate = function (r) {
      d.anims.concat(d.cues).forEach(function (a) {
        a.updatePlaybackRate(r);
      });
    };
  }

  /** Plays the slime's part of a drink and returns its timeline. */
  function drink(el, o) {
    var st = /** @type {MascotSlime} */ (state && state.get(el));
    if (!st) return null;
    wake(st);
    stopDrink(el);
    o = o || {};
    var rate = num(o.rate, 1) > 0 ? num(o.rate, 1) : 1;
    var d = drinkOf(st, o);
    st.drink = d;
    // The pointer's lean goes to rest before the drink arrives.
    el.style.setProperty('--m-drink-ease', Math.round(Math.max(0, Math.min(200, d.touch))) + 'ms');
    el.classList.add('m-drinking');
    moveToDrink(el, st, d, o);
    d.anims.forEach(function (a) {
      a.playbackRate = rate;
    });
    cueDrink(el, st, d, rate);
    steer(el, st, d);
    return d;
  }

  // Eases the lean back from where it stands now; asked before the drink's
  // animations are cancelled, run after.
  function easeBackFrom(node) {
    var from = node && root.getComputedStyle ? root.getComputedStyle(node).transform : null;
    return function () {
      if (from && from !== 'none' && node.animate)
        node.animate([{ transform: from }, { transform: 'none' }], { duration: 200, easing: 'ease-out' });
    };
  }

  /**
   * Ends a drink at once (smooth: the lean eases back over 200 ms, for a
   * drink cut short by a click on the slime).
   */
  function stopDrink(el, smooth) {
    var st = /** @type {MascotSlime} */ (state && state.get(el));
    var d = st && st.drink;
    if (!d) return;
    var easeBack = easeBackFrom(smooth && !d.still ? el.querySelector('.m-drink') : null);
    st.drink = null;
    d.cues.forEach(function (a) {
      a.cancel();
    });
    d.anims.forEach(function (a) {
      a.cancel();
    });
    easeBack();
    el.classList.remove('m-drinking');
    if (d.sipping) {
      el.classList.remove('m-sip');
      startFadeNow(el);
      lookDirty();
    }
  }

  Object.assign(P, {
    drink: drink,
    mouthAt: mouthAt,
    stopDrink: stopDrink,
  });
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
