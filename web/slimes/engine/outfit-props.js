/*
 * A prop's own click and its drink (part of MascotOutfits, see
 * outfits.js).
 */
(function (root) {
  'use strict';
  var P = (root.OutfitParts = root.OutfitParts || /** @type {OutfitParts} */ ({}));
  var CLASS = P.CLASS,
    M = P.M,
    clock = P.clock,
    drinkOf = P.drinkOf,
    easing = P.easing,
    keyframes = P.keyframes,
    num = P.num,
    propDefs = P.propDefs,
    reduce = P.reduce,
    setAttr = P.setAttr,
    state = P.state,
    switchState = P.switchState,
    switchTips = P.switchTips;

  /**
   * Ends a prop's click at once (smooth: a drink cut
   * short by a click on the slime goes back to its place over 200 ms).
   * @param {OutfitDressed} st
   * @param {boolean} [smooth]
   */
  function stopProp(st, smooth) {
    var prop = st.prop;
    if (!prop) return;
    st.prop = null;
    if (prop.drink) prop.drink.stop(!!smooth);
    prop.anims.forEach(function (a) {
      a.cancel();
    });
    if (prop.end) prop.end.cancel();
    if (prop.cls) st.layer.classList.remove(prop.cls);
    st.layer.removeAttribute('data-prop-playing');
  }

  /**
   * A prop's own steps (its click's little animation), `offset` ms later, at
   * `rate`.
   */
  function propSteps(
    /** @type {OutfitDressed} */ st,
    /** @type {OutfitPropDef} */ def,
    /** @type {number} */ offset,
    /** @type {number} */ rate,
  ) {
    var out = /** @type {Animation[]} */ ([]);
    (Array.isArray(def.steps) ? /** @type {OutfitPropStep[]} */ (def.steps) : []).forEach(function (s) {
      if (!s || !CLASS.test(s.target || '')) return;
      var node =
        st.layer.querySelector('.mo-o-' + def.outfit + ' .' + s.target) ||
        (st.worn && st.worn.querySelector('.mo-o-' + def.outfit + ' .' + s.target));
      if (!node) return;
      var a = node.animate(keyframes(s.keyframes), {
        duration: Math.max(1, num(s.ms, 1)),
        delay: offset + Math.max(0, num(s.at, 0)),
        fill: 'both',
        easing: easing(s.easing, 'ease-in-out'),
      });
      a.playbackRate = rate;
      out.push(a);
    });
    return out;
  }

  // The mascot's part of a drink (lean, face, swallows), or null.
  function sip(
    /** @type {OutfitDressed} */ st,
    /** @type {NonNullable<ReturnType<typeof drinkOf>>} */ dr,
    /** @type {number} */ offset,
    /** @type {number} */ rate,
    /** @type {boolean} */ still,
  ) {
    // Toward the drink: it leans to the side the drink comes from.
    var side = dr.touch[0] >= M.mouth(st.el, 0)[0] ? 1 : -1;
    // (Under reduced motion it touches at once.)
    return M.drink(st.el, {
      at: offset + (still ? 0 : dr.at),
      reach: dr.reach,
      hold: dr.hold,
      back: dr.back,
      lean: side * dr.lean,
      easing: dr.easing,
      swallows: dr.swallows.map(function (x) {
        return offset + x;
      }),
      rate: rate,
      still: still,
    });
  }

  // The carried element's pose at share `k` of its way to the mouth, lifted
  // by `lift`, about its own turning point O (its transform-origin):
  // translate(m - O) rotate(turn) translate(O - t) puts the drawing's point t
  // on the mouth m.
  function carried(/** @type {Element} */ node, /** @type {number[]} */ m, /** @type {number[]} */ t, /** @type {number} */ turn) {
    var o = (root.getComputedStyle(node).transformOrigin || '0px 0px').split(' ').map(parseFloat);
    if (!(isFinite(o[0]) && isFinite(o[1]))) o = [0, 0];
    return function (/** @type {number} */ k, /** @type {number} */ lift) {
      return (
        'translate(' +
        ((m[0] - o[0]) * k).toFixed(3) +
        'px, ' +
        ((m[1] - o[1]) * k - lift).toFixed(3) +
        'px) rotate(' +
        (k * turn).toFixed(3) +
        'deg) translate(' +
        ((o[0] - t[0]) * k).toFixed(3) +
        'px, ' +
        ((o[1] - t[1]) * k).toFixed(3) +
        'px)'
      );
    };
  }

  // The carried element's way: from its place to the mouth, held there while
  // it touches, and back.
  function carryFrames(
    /** @type {(k: number, lift: number) => string} */ pose,
    /** @type {MascotDrinking} */ md,
    /** @type {NonNullable<ReturnType<typeof drinkOf>>} */ dr,
  ) {
    var f = function (/** @type {number} */ ms) {
      return Math.max(0, Math.min(1, ms / md.end));
    };
    var frames = /** @type {Keyframe[]} */ ([{ offset: 0, transform: pose(0, 0) }]);
    var way = function (/** @type {number} */ a, /** @type {number} */ b, /** @type {boolean} */ there) {
      if (dr.lift) {
        frames.push({ offset: f(a), transform: pose(there ? 0 : 1, 0), easing: 'ease-in' });
        frames.push({ offset: f((a + b) / 2), transform: pose(0.5, dr.lift), easing: 'ease-out' });
      } else {
        frames.push({ offset: f(a), transform: pose(there ? 0 : 1, 0), easing: dr.easing });
      }
      frames.push({ offset: f(b), transform: pose(there ? 1 : 0, 0) });
    };
    way(md.at, md.touch, true);
    way(md.leave, md.end, false);
    frames.push({ offset: 1, transform: pose(0, 0) });
    return frames;
  }

  // Gives a running drink its stop, seek and setRate, which reach the
  // mascot's part and the carried element alike.
  function driveDrink(/** @type {OutfitDressed} */ st, /** @type {OutfitDrink} */ d, /** @type {boolean} */ still) {
    var md = d.md,
      node = d.node;
    d.stop = function (/** @type {boolean} */ smooth) {
      var from = smooth && !still ? root.getComputedStyle(node).transform : null;
      M.stopDrink(st.el, smooth);
      d.anims.forEach(function (x) {
        x.cancel();
      });
      node.style.removeProperty('transform');
      if (from && from !== 'none') node.animate([{ transform: from }, { transform: 'none' }], { duration: 200, easing: 'ease-out' });
      st.layer.classList.remove('mo-drinking');
    };
    d.seek = function (/** @type {number} */ ms, /** @type {boolean | undefined} */ pause) {
      md.seek(ms, pause);
      d.anims.forEach(function (x) {
        x.currentTime = ms;
        if (pause) x.pause();
      });
    };
    d.setRate = function (/** @type {number} */ r) {
      md.setRate(r);
      d.anims.forEach(function (x) {
        x.updatePlaybackRate(r);
      });
    };
  }

  /** Brings a prop's drink to the mouth; null when it has none. */
  function startDrink(
    /** @type {OutfitDressed} */ st,
    /** @type {OutfitPropDef} */ def,
    /** @type {number} */ offset,
    /** @type {number} */ rate,
    /** @type {boolean} */ still,
  ) {
    var dr = drinkOf(def);
    var node = /** @type {SVGElement | null} */ (dr && st.layer.querySelector('.mo-o-' + def.outfit + ' .' + dr.carry));
    if (!dr || !node || !M || !M.drink) return null;
    var md = sip(st, dr, offset, rate, still);
    if (!md) return null;
    st.layer.classList.add('mo-drinking');
    var pose = carried(node, md.mouth, dr.touch, dr.turn);
    var d = /** @type {OutfitDrink} */ (
      /** @type {Partial<OutfitDrink>} */ ({
        md: md,
        anims: md.anims.slice(),
        node: node,
        touch: md.touch,
        leave: md.leave,
        end: md.end,
        mouth: md.mouth,
        pose: pose(1, 0),
      })
    );
    if (still) {
      // Reduced motion: it touches the mouth at once, for its hold.
      node.style.setProperty('transform', d.pose);
    } else {
      var a = node.animate(carryFrames(pose, md, dr), { duration: md.end, fill: 'both' });
      a.playbackRate = rate;
      d.anims.push(a);
    }
    driveDrink(st, d, still);
    return d;
  }

  // What a click on a prop plays: its drink, then its steps, or under reduced
  // motion its still class.
  function react(/** @type {OutfitDressed} */ st, /** @type {OutfitPropDef} */ def, /** @type {OutfitPoked} */ prop) {
    var still = reduce.matches;
    var rate = st.rate > 0 ? st.rate : 1;
    var dr = drinkOf(def);
    if (dr) prop.drink = startDrink(st, def, 0, rate, still);
    if (!still) {
      prop.anims = propSteps(st, def, 0, rate);
    } else if (CLASS.test(def.still || '')) {
      prop.cls = /** @type {string} */ (def.still);
      st.layer.classList.add(prop.cls);
    }
    // Under reduced motion a still moment (a drink: at the mouth for its
    // hold), else the click's own length.
    var hold = prop.drink && dr ? dr.hold : 700;
    prop.end = clock(still ? hold : Math.max(1, num(def.ms, 1000)), rate, function () {
      if (st.prop === prop) stopProp(st);
    });
  }

  /**
   * A prop's click: its own little animation (and a switch turns off or on).
   * Only the prop of the outfit at rest reacts. Returns whether something
   * happened.
   */
  function poke(/** @type {Element} */ el, /** @type {string} */ name) {
    var st = state.get(el);
    var def = propDefs()[name];
    if (!st || !def || st.playing || st.current !== def.outfit) return false;
    stopProp(st);
    var prop = /** @type {OutfitPoked} */ ({ name: name, anims: [], end: null, cls: '', drink: null });
    st.prop = prop;
    if (def.switch) {
      st.off[name] = !st.off[name];
      setAttr(st, 'data-switch-' + name, switchState(st, name));
      switchTips(st);
    }
    st.layer.setAttribute('data-prop-playing', name);
    react(st, def, prop);
    var detail = /** @type {{ prop: string, state?: string }} */ ({ prop: name });
    if (def.switch) detail.state = switchState(st, name);
    st.el.dispatchEvent(new CustomEvent('outfitprop', { bubbles: true, detail: detail }));
    return true;
  }

  /**
   * Moves a running prop's click to `ms` of its own time (for checks and a
   * frame-by-frame look): its steps, its drink and the drinking face; it
   * keeps playing unless `pause` is set.
   * @param {Element} el
   * @param {number} ms
   * @param {boolean} [pause]
   */
  function seekProp(el, ms, pause) {
    var st = state.get(el);
    if (!st || !st.prop) return false;
    var p = st.prop,
      dur = /** @type {number} */ (p.end ? /** @type {AnimationEffect} */ (p.end.effect).getTiming().duration : 0);
    p.anims.forEach(function (a) {
      a.currentTime = ms;
      if (pause) a.pause();
    });
    if (p.drink) p.drink.seek(ms, pause);
    if (p.end) {
      p.end.currentTime = Math.min(ms, Math.max(0, dur - 1));
      if (pause) p.end.pause();
      else if (ms >= dur) stopProp(st);
    }
    return true;
  }

  Object.assign(P, {
    poke: poke,
    propSteps: propSteps,
    seekProp: seekProp,
    startDrink: startDrink,
    stopProp: stopProp,
  });
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
