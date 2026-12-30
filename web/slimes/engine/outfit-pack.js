/*
 * What the theme pack says the logo wears (docs/THEMES.md; part of
 * MascotOutfits, see outfits.js): its outfits, effects and props, and the
 * scenes of the changes between them. Every name and number is checked here,
 * or where it is used.
 */
(function (root) {
  'use strict';
  var P = (root.OutfitParts = root.OutfitParts || /** @type {OutfitParts} */ ({}));

  /** The engine, as it was when the outfits loaded. */
  var M = /** @type {Mascots} */ (root.Mascots);

  /** Whether the system asks for less motion. */
  var reduce = root.matchMedia ? root.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  /** The names of the outfits. */
  var OUTFITS = ['night', 'rain', 'cloudy', 'sunny'];

  /** The face of each outfit's weather, for previews. */
  var MOODS = { none: 'calm', night: 'sleeping', rain: 'sad', cloudy: 'awake', sunny: 'happy' };

  /** The middle of the box, in its units. */
  var CX = 58.8;

  /** What a part or a prop of the pack may be called. */
  var NAME = /^[a-z][a-z0-9-]{0,39}$/;

  /** A class of a pack drawing that a step or an origin may name. */
  var CLASS = /^t-[a-z0-9-]{1,60}$/;

  /** A transform the pack may ask for. */
  var TRANSFORM =
    /^(?:\s*(?:translate|translateX|translateY|rotate|scale|scaleX|scaleY)\(\s*-?\d*\.?\d+(?:px|deg)?(?:\s*,\s*-?\d*\.?\d+(?:px|deg)?)?\s*\))+\s*$/;

  var EASING =
    /^(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|cubic-bezier\(\s*-?[\d.]+\s*(,\s*-?[\d.]+\s*){3}\)|steps\(\s*\d+\s*(,\s*(start|end|jump-start|jump-end|jump-none|jump-both)\s*)?\))$/;

  /** A number with at most two decimals, as text. */
  function fixed(/** @type {number} */ n) {
    return String(Math.round(n * 100) / 100);
  }

  /** Whether `rate` can be an animation's: a finite number above zero. */
  function isRate(/** @type {unknown} */ rate) {
    return Number(rate) > 0 && isFinite(Number(rate));
  }

  /** The number `v` is, or `def` when it is none. */
  function num(/** @type {unknown} */ v, /** @type {number} */ def) {
    v = Number(v);
    return isFinite(/** @type {number} */ (v)) ? /** @type {number} */ (v) : def;
  }

  /** The point `q` is, or `def` when it is none. */
  function pt(/** @type {unknown} */ q, /** @type {number[]} */ def) {
    return Array.isArray(q) && q.length === 2 ? [num(q[0], def[0]), num(q[1], def[1])] : def;
  }

  /** @returns {OutfitLogoPack} */
  function logo() {
    var t = M && M.themeData ? M.themeData() : null;
    return /** @type {OutfitLogoPack} */ (/** @type {unknown} */ (t && t.logo && typeof t.logo === 'object' ? t.logo : {}));
  }

  function outfitDef(/** @type {string} */ o) {
    var x = logo().outfits;
    return x && x[o] && typeof x[o] === 'object' ? x[o] : null;
  }

  /** An outfit's parts of one layer ('worn' or 'props'). */
  function partsOf(/** @type {string} */ o, /** @type {'worn' | 'props'} */ layer) {
    var x = outfitDef(o);
    return x && Array.isArray(x[layer])
      ? /** @type {OutfitPartDef[]} */ (x[layer]).filter(function (q) {
          return q && NAME.test(q.name || '');
        })
      : [];
  }

  function labelOf(/** @type {string} */ o) {
    if (o === 'none') return 'No outfit';
    var x = outfitDef(o);
    return x && x.label ? String(x.label) : o.charAt(0).toUpperCase() + o.slice(1);
  }

  /** Every outfit's label, and "none"'s. */
  function labels() {
    var out = /** @type {Record<string, string>} */ ({ none: labelOf('none') });
    OUTFITS.forEach(function (o) {
      out[o] = labelOf(o);
    });
    return out;
  }

  /** The pack's effects of one layer. */
  function effectsOf(/** @type {'worn' | 'props'} */ layer) {
    var list = Array.isArray(logo().effects) ? /** @type {OutfitPartDef[]} */ (logo().effects) : [];
    return list.filter(function (e) {
      return e && NAME.test(e.name || '') && (e.layer === 'props' ? 'props' : 'worn') === layer;
    });
  }

  /** The pack's props that belong to an outfit, by name. */
  function propDefs() {
    var p = logo().props,
      out = /** @type {Record<string, OutfitPropDef>} */ ({});
    if (!p || typeof p !== 'object') return out;
    Object.keys(p).forEach(function (n) {
      var d = /** @type {Record<string, OutfitPropDef>} */ (p)[n];
      if (NAME.test(n) && d && OUTFITS.indexOf(d.outfit) >= 0) out[n] = d;
    });
    return out;
  }

  /** The definition of a part ("night.cap"), an effect ("fx.spark") or null. */
  function defOf(/** @type {string | null} */ key) {
    var m = /^([a-z]+)\.(.+)$/.exec(key || '');
    if (!m) return null;
    if (m[1] === 'fx') {
      var all = effectsOf('worn').concat(effectsOf('props'));
      for (var i = 0; i < all.length; i++) if (all[i].name === m[2]) return all[i];
      return null;
    }
    var list = partsOf(m[1], 'worn').concat(partsOf(m[1], 'props'));
    for (var j = 0; j < list.length; j++) if (list[j].name === m[2]) return list[j];
    return null;
  }

  /** The point a part (or the body, "act") turns and scales about. */
  function originOf(/** @type {string | null} */ key) {
    if (key === 'act') return pt(logo().act, [CX, 101]);
    var d = defOf(key);
    return pt(d && d.origin, [CX, 66]);
  }

  /** The names of the props that turn on and off. */
  function switchesOf() {
    var p = propDefs();
    return Object.keys(p).filter(function (n) {
      return !!p[n].switch;
    });
  }

  /**
   * Whether a switch is off when its outfit comes (`initial`: "off", an
   * umbrella that comes closed; on otherwise, a lamp that comes lit).
   */
  function startsOff(/** @type {string} */ n) {
    var d = propDefs()[n];
    return !!(d && d.switch && d.initial === 'off');
  }

  // The transitions: each directed change is a scene of steps that move one
  // part (or the body, "act") from `at` ms for `dur` ms through keyframes of
  // transform and opacity; parts of the old outfit end hidden, parts of the
  // new one start hidden and end at rest. `face` is when the face changes
  // (the mascot's own 300 ms cross-fade).
  /** A pack's keyframes, keeping only a transform, an opacity and an offset. */
  function keyframes(/** @type {unknown} */ list) {
    return (Array.isArray(list) ? list : []).map(function (k) {
      var o = /** @type {Keyframe} */ ({});
      if (k && typeof k.transform === 'string' && TRANSFORM.test(k.transform)) o.transform = k.transform;
      if (k && k.opacity != null) o.opacity = Math.max(0, Math.min(1, num(k.opacity, 1)));
      if (k && k.offset != null) o.offset = Math.max(0, Math.min(1, num(k.offset, 0)));
      return o;
    });
  }

  /** A pack's easing when it is a CSS timing function, else `def`. */
  function easing(/** @type {unknown} */ e, /** @type {string} */ def) {
    return typeof e === 'string' && EASING.test(e) ? e : def;
  }

  /**
   * One part moving through keyframes from `at` ms for `dur` ms.
   * @param {string} t
   * @param {Keyframe[]} f
   * @param {number} at
   * @param {number} dur
   * @param {string} [ease]
   * @returns {OutfitStep}
   */
  function step(t, f, at, dur, ease) {
    return { t: t, f: f, at: at, dur: dur, ease: ease || 'ease-in-out' };
  }

  var REST = 'translate(0px, 0px) rotate(0deg) scale(1, 1)';

  /**
   * A step that fades a part out, toward the pose `to`.
   * @param {string} t
   * @param {number} at
   * @param {number} dur
   * @param {string} [to]
   */
  function fadeOut(t, at, dur, to) {
    return step(
      t,
      [
        { transform: REST, opacity: 1 },
        { transform: to || REST, opacity: 0 },
      ],
      at,
      dur,
      'ease-in',
    );
  }

  /**
   * A step that fades a part in, from the pose `from`.
   * @param {string} t
   * @param {number} at
   * @param {number} dur
   * @param {string} [from]
   */
  function fadeIn(t, at, dur, from) {
    return step(
      t,
      [
        { transform: from || REST, opacity: 0 },
        { transform: REST, opacity: 1 },
      ],
      at,
      dur,
      'ease-out',
    );
  }

  // A change the pack does not describe: the parts simply drop on or lift
  // off and the props fade.
  function plainScene(/** @type {string} */ from, /** @type {string} */ to) {
    var steps = /** @type {OutfitStep[]} */ ([]);
    var drop = function (/** @type {OutfitPartDef} */ q) {
      return 'translate(0px, ' + num(q.plainDrop, -12) + 'px)';
    };
    if (from !== 'none')
      partsOf(from, 'worn')
        .concat(partsOf(from, 'props'))
        .forEach(function (q, i) {
          steps.push(fadeOut(from + '.' + q.name, i * 60, 380, drop(q)));
        });
    if (to !== 'none')
      partsOf(to, 'worn')
        .concat(partsOf(to, 'props'))
        .forEach(function (q, i) {
          steps.push(fadeIn(to + '.' + q.name, 300 + i * 80, 420, drop(q)));
        });
    return { name: labelOf(from) + ' to ' + labelOf(to).toLowerCase(), ms: 900, face: 300, steps: steps };
  }

  /**
   * The pack's scene for a change, or the plain one.
   * @returns {{ name: string, ms: number, face: number, drink?: { prop: string, at: number } | null, steps: OutfitStep[] }}
   */
  function sceneOf(/** @type {string} */ from, /** @type {string} */ to) {
    var all = logo().transitions,
      sc = all && all[from + '>' + to];
    if (!sc || typeof sc !== 'object') return plainScene(from, to);
    var ms = Math.max(100, num(sc.ms, 900));
    var sd =
      sc.drink && typeof sc.drink === 'object' && NAME.test(sc.drink.prop || '')
        ? { prop: /** @type {string} */ (sc.drink.prop), at: Math.max(0, num(sc.drink.at, 0)) }
        : null;
    return {
      name: String(sc.name || labelOf(from) + ' to ' + labelOf(to).toLowerCase()),
      ms: ms,
      face: Math.max(0, num(sc.face, 0)),
      drink: sd,
      steps: (Array.isArray(sc.steps) ? sc.steps : [])
        .filter(function (s) {
          return s && (s.part === 'act' || /^[a-z]+\.[a-z][a-z0-9-]*$/.test(s.part || ''));
        })
        .map(function (s) {
          return step(
            /** @type {string} */ (s.part),
            keyframes(s.keyframes),
            Math.max(0, num(s.at, 0)),
            Math.max(1, num(s.ms, 1)),
            easing(s.easing, 'ease-in-out'),
          );
        }),
    };
  }

  // Drinks: a prop's `drink` brings the element `carry` of its
  // drawing to the logo's mouth, its point `touch` exactly on the mouth's
  // middle (turned `turn` degrees about that point), holds it there and takes
  // it back, while the mascot leans toward it, shows its drinking face and
  // swallows (Mascots.drink). The mouth is where Mascots.mouth says it is
  // under that lean; the carried element's keyframes are worked out from it,
  // so the straw's tip or the rim meets the mouth to the hundredth of a unit
  // at every size. Its ancestors in the props' layer stay still meanwhile
  // (the prop's hover lift is set aside: the layer carries mo-drinking).
  /** A prop's drink, its numbers checked, or null. */
  function drinkOf(/** @type {OutfitPropDef} */ def) {
    var d = def && def.drink && typeof def.drink === 'object' ? def.drink : null;
    if (!d || !CLASS.test(/** @type {string} */ (d.carry || '')) || !Array.isArray(d.touch) || d.touch.length !== 2) return null;
    return {
      carry: /** @type {string} */ (d.carry),
      touch: pt(d.touch, [CX, 66]),
      turn: num(d.turn, 0),
      at: Math.max(0, num(d.at, 0)),
      reach: Math.max(1, num(d.reach, 400)),
      hold: Math.max(1, num(d.hold, 900)),
      back: Math.max(1, num(d.back, 400)),
      lift: num(d.lift, 0),
      easing: easing(d.easing, 'ease-in-out'),
      lean: Math.max(0, Math.min(10, num(d.lean, 5))),
      swallows: Array.isArray(d.swallows)
        ? d.swallows.map(function (/** @type {unknown} */ x) {
            return num(x, -1);
          })
        : [],
    };
  }

  /** An outfit's name; one that is none is "none". */
  function normOutfit(/** @type {string} */ o) {
    return o === 'none' || OUTFITS.indexOf(o) >= 0 ? o : 'none';
  }

  /**
   * The outfit for the night and the weather:
   * the night outfit from 21:00 to 08:00 whatever the weather; by day
   * the weather's (rain, drizzle, snow or a storm: rain; cloudy, overcast or
   * fog: cloudy; clear: sunny); by day without a reading, none.
   * @param {boolean} night
   * @param {string | null} [condition]
   */
  function outfitFor(night, condition) {
    if (night) return 'night';
    var byDay = /** @type {Record<string, string>} */ ({
      clear: 'sunny',
      cloudy: 'cloudy',
      fog: 'cloudy',
      rain: 'rain',
      snow: 'rain',
      storm: 'rain',
    });
    var name = String(condition);
    return Object.prototype.hasOwnProperty.call(byDay, name) ? byDay[name] : 'none';
  }

  /**
   * The twelve changes between the outfits, as the pack describes them (or
   * the plain fade where it does not).
   */
  function transitions() {
    var out = /** @type {ReturnType<MascotOutfits['transitions']>} */ ([]);
    OUTFITS.forEach(function (a) {
      OUTFITS.forEach(function (b) {
        if (a === b) return;
        var s = sceneOf(a, b),
          all = logo().transitions;
        out.push({
          from: a,
          to: b,
          name: s.name,
          ms: s.ms,
          face: s.face,
          own: !!(all && all[a + '>' + b]),
          parts: s.steps.map(function (x) {
            return x.t;
          }),
        });
      });
    });
    return out;
  }

  /** The outfits the pack has (the others are simply not worn). */
  function available() {
    return OUTFITS.filter(function (o) {
      return !!outfitDef(o);
    });
  }

  Object.assign(P, {
    isRate: isRate,
    CLASS: CLASS,
    CX: CX,
    /** The slimes' engine (window.Mascots), or nothing without it. */
    M: M,
    MOODS: MOODS,
    NAME: NAME,
    OUTFITS: OUTFITS,
    TRANSFORM: TRANSFORM,
    available: available,
    defOf: defOf,
    drinkOf: drinkOf,
    easing: easing,
    effectsOf: effectsOf,
    fadeIn: fadeIn,
    fadeOut: fadeOut,
    fixed: fixed,
    keyframes: keyframes,
    labels: labels,
    normOutfit: normOutfit,
    num: num,
    originOf: originOf,
    outfitFor: outfitFor,
    partsOf: partsOf,
    propDefs: propDefs,
    pt: pt,
    reduce: reduce,
    sceneOf: sceneOf,
    startsOff: startsOff,
    step: step,
    switchesOf: switchesOf,
    transitions: transitions,
  });
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
