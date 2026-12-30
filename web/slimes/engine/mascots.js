/*
 * Slime mascots: SVG art and a tiny renderer for agent-monitor.
 *
 * Plain browser scripts with no dependencies. Load mascots.css, then the
 * mascot-*.js files and this one, in the order of app/theme-boot.js, and use
 * the global `Mascots` (see docs/MASCOTS.md in the repository).
 *
 * The body, the faces and every motion of the slime are this engine's; what a
 * slime wears or has around it comes from the theme pack the program serves
 * (docs/THEMES.md), as data and cleaned drawings, never code. The generated
 * markup contains no inline styles and no scripts, so it works under a strict
 * Content-Security-Policy. This file makes the live elements and is the
 * engine's public face; the files share their names on `MascotParts`.
 */
(function (root) {
  'use strict';
  var P = (root.MascotParts = root.MascotParts || /** @type {MascotParts} */ ({}));
  var COLOR = P.COLOR,
    MOODS = P.MOODS,
    MOOD_FACE = P.MOOD_FACE,
    MOUTH = P.MOUTH,
    NONE = P.NONE,
    announceTheme = P.announceTheme,
    applyFace = P.applyFace,
    celebrate = P.celebrate,
    claims = P.claims,
    crestOf = P.crestOf,
    drawingOf = P.drawingOf,
    drink = P.drink,
    ensureListener = P.ensureListener,
    forgetMeasures = P.forgetMeasures,
    has = P.has,
    hitTest = P.hitTest,
    hovers = P.hovers,
    moveOf = P.moveOf,
    items = P.items,
    later = P.later,
    leanFace = P.leanFace,
    live = P.live,
    logoItem = P.logoItem,
    lookDirty = P.lookDirty,
    markup = P.markup,
    mouthAt = P.mouthAt,
    normMood = P.normMood,
    num = P.num,
    pack = P.pack,
    paint = P.paint,
    partsOf = P.partsOf,
    press = P.press,
    reachOf = P.reachOf,
    resolveItem = P.resolveItem,
    setLook = P.setLook,
    settle = P.settle,
    sidesOf = P.sidesOf,
    springOf = P.springOf,
    springs = P.springs,
    state = P.state,
    stopDrink = P.stopDrink,
    stopJump = P.stopJump,
    takeAliases = P.takeAliases,
    takeItems = P.takeItems,
    themeInfo = P.themeInfo,
    themeRules = P.themeRules,
    themeSheet = P.themeSheet,
    wake = P.wake,
    wears = P.wears;

  // Every slime on the page, drawn anew with its look as the pack now has it.
  function redrawAll() {
    live.forEach(function (el) {
      var st = state.get(el);
      if (!st) return;
      st.item = resolveItem(st.asked);
      render(el);
    });
  }

  // Puts a pack's drawings, items and motion rules in place of the ones in
  // use. A pack that throws on the way leaves those as they were.
  function swapPack(/** @type {MascotPack} */ b) {
    var was = Object.assign({}, pack);
    try {
      pack.theme = b;
      pack.draw = b.drawings && typeof b.drawings === 'object' ? b.drawings : {};
      takeItems(/** @type {NonNullable<MascotPack['items']>} */ (b.items));
      takeAliases(b.aliases || {});
      forgetMeasures();
      themeRules();
      return true;
    } catch (err) {
      console.error(err);
      Object.assign(pack, was);
      forgetMeasures();
      return false;
    }
  }

  /**
   * Takes a pack (the bundle the program serves) into use: every slime on
   * the page is drawn anew with it. Returns whether it was taken.
   */
  function useTheme(/** @type {MascotPack} */ b) {
    if (!b || typeof b !== 'object' || !b.items || typeof b.items !== 'object' || !swapPack(b)) return false;
    themeSheet(b);
    redrawAll();
    announceTheme(b);
    return true;
  }

  /** Fetches a pack's bundle and takes it into use. */
  function loadTheme(/** @type {string} */ url) {
    if (!url || typeof root.fetch !== 'function') return Promise.resolve(false);
    return root
      .fetch(url, { credentials: 'same-origin', cache: 'no-cache' })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(
        function (b) {
          return b ? useTheme(b) : false;
        },
        function () {
          return false;
        },
      );
  }

  var uid = 0;

  function hash(/** @type {unknown} */ str) {
    var h = 2166136261;
    str = String(str);
    for (var i = 0; i < /** @type {string} */ (str).length; i++) {
      h ^= /** @type {string} */ (str).charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function cssSize(/** @type {number | string | null | undefined} */ size) {
    if (size == null) return null;
    if (typeof size !== 'number') return String(size);
    return isFinite(size) ? size + 'px' : null;
  }

  // A plain element name, never one that runs or loads what is put in it.
  var TAG = /^(?!(?:script|style|iframe|object|embed)$)[a-z][a-z0-9-]*$/i;

  function render(el) {
    var st = /** @type {MascotSlime} */ (state.get(el));
    wake(st);
    stopJump(st);
    if (/** @type {MascotSlime} */ (st).drink) stopDrink(el);
    el.innerHTML = markup(st.item, null, true, st.prefix, st.shape, { orbit: st.orbit, color: st.color });
    el.setAttribute('data-item', st.item);
    st.lookStale = true;
    if (st.lookX != null) setLook(el, st, st.lookX, st.lookY);
    st.lkFacesEl = null;
    st.lkFaceStr = null;
    if (st.lk) leanFace(el, st);
    springOf(el, st);
    // A new turning part takes the face's state at once (applyFace, spinParts),
    // also for a change of mood in the same task (an item set, then a
    // mood).
    st.spinKey = null;
    st.spinNow = true;
    later(function () {
      st.spinNow = false;
    });
    // An item that follows the pointer looks from its own place.
    st.eyeBall = el.querySelector('[data-follow]');
    st.look = { range: 5, reach: 1.6 };
    var fhost = st.eyeBall && st.eyeBall.closest('[data-item]'),
      fit = fhost && pack.items[/** @type {string} */ (fhost.getAttribute('data-item'))];
    if (fit && fit.follow) st.look = { range: Math.max(0, num(fit.follow.range, 5)), reach: Math.max(0.1, num(fit.follow.reach, 1.6)) };
    lookDirty();
    el.style.setProperty('--m-reach', String(reachOf(st.item, el.ownerDocument)));
    el.style.setProperty('--m-crest', String(crestOf(st.item, el.ownerDocument, st.shape)));
    var sides = sidesOf(st.item, el.ownerDocument);
    el.style.setProperty('--m-left', String(sides[0]));
    el.style.setProperty('--m-right', String(sides[1]));
    st.hit = null;
    applyFace(el);
    if (root.MascotPictures) root.MascotPictures.attach(el);
  }

  // The record of a new live slime, from what create() was asked.
  function slimeOf(opts) {
    return {
      item: resolveItem(opts.item),
      asked: opts.item,
      color: COLOR.test(opts.color || '') ? opts.color : null,
      mood: normMood(opts.mood),
      react: null,
      hovered: false,
      judged: '',
      again: 0,
      raised: null,
      timer: 0,
      anims: [],
      hit: null,
      label: opts.label == null ? null : String(opts.label),
      prefix: 'mascot' + ++uid,
      follow: opts.followPointer !== false,
      lean: opts.lean === true,
      jump: opts.jump === 'logo' ? 'logo' : 'leap',
      shape: opts.shape === 'flat' || opts.shape === 'round' ? opts.shape : null,
      onClick: typeof opts.onClick === 'function' ? opts.onClick : null,
      interactive: opts.interactive !== false,
      keepsFace: opts.keepsFace === true,
      orbit: orbitOf(opts.orbit),
    };
  }

  // The element's own label, size and place in the breathing.
  function dress(el, st, opts) {
    if (st.label != null) el.setAttribute('aria-label', st.label);
    var size = cssSize(opts.size);
    if (size) el.style.setProperty('--m-size', size);
    var h = hash(opts.seed != null ? opts.seed : st.prefix);
    el.style.setProperty('--m-phase', ((h % 1000) / 1000).toFixed(3));
  }

  // Reactions only over the drawn slime (body and item), never over the empty
  // parts of its box.
  function listen(el, settles) {
    el.classList.add('m-interactive');
    var judge = function (e, tolerance) {
      var st = state.get(el);
      // One test a move: its enter or leave may have judged it already.
      if (!st || st.judged === moveOf(e)) return;
      st.judged = moveOf(e);
      setOver(el, hovers(el, e.clientX, e.clientY, tolerance));
    };
    el.addEventListener('pointermove', function (e) {
      if (e.pointerType !== 'touch') judge(e);
    });
    // A part drawn outside the box that moves away from under a still
    // pointer (a companion trailing the hover hop, the floating eye)
    // gives a leave, and its return an enter, although the pointer did
    // not move: the hover holds while the pointer is still over the
    // drawing's resting shape (no tolerance) or something of it is painted
    // there (hovers), so it does not flicker.
    el.addEventListener('pointerleave', function (e) {
      // Only a mouse or a pen starts a hover, so a finger ends none.
      if (e.pointerType === 'touch') return;
      if (e.clientX != null) judge(e, 0);
      else setOver(el, false);
    });
    el.addEventListener('pointerenter', function (e) {
      if (e.pointerType !== 'touch') judge(e);
    });
    if (settles !== false) settle(el);
    else
      el.addEventListener('click', function (e) {
        press(el, e);
      });
  }

  /** Makes a slime's element (docs/MASCOTS.md has the options). */
  function create(opts) {
    opts = opts || {};
    if (!state) throw new Error('Mascots needs WeakMap support');
    var doc = opts.document || root.document;
    var el = doc.createElement(typeof opts.tag === 'string' && TAG.test(opts.tag) ? opts.tag : 'div');
    el.className = 'mascot' + (opts.className ? ' ' + opts.className : '');
    el.setAttribute('role', 'img');
    var st = slimeOf(opts);
    state.set(el, st);
    dress(el, st, opts);
    render(el);
    if (st.interactive) listen(el, opts.settles);
    if (st.lean) el.classList.add('m-leans');
    if (st.jump === 'logo') el.classList.add('m-logo-jump');
    live.add(el);
    ensureListener(doc);
    return el;
  }

  /**
   * The pointer is over the slime (or not): the happy face, the hover hop
   * and bounce, and the hand cursor for as long as it stays there.
   */
  function setOver(el, on) {
    var st = state.get(el);
    if (!st || st.hovered === on) return;
    wake(st);
    st.hovered = on;
    if (!on && st.again) {
      clearTimeout(st.again);
      st.again = 0;
    }
    el.classList.toggle('m-over', on);
    el.classList.toggle('m-hover', on);
    // The hover hop starts with the happy face (mascots.css); not while
    // the click jump runs (it owns the pose; the slime then bounces on
    // from rest).
    el.classList.toggle('m-hop', on && !st.timer);
    if (!st.timer) setReact(el, on ? 'happy' : null);
  }

  /** Shows a reaction's face, or the mood's again with null; none on a slime that keeps its own. */
  function setReact(el, face) {
    var st = state.get(el);
    if (!st || st.keepsFace) return;
    st.react = face;
    applyFace(el);
  }

  /** Changes the slime's mood; an unknown one is awake. */
  function setMood(el, mood) {
    var st = state && state.get(el);
    if (!st) return;
    var slept = MOOD_FACE[st.mood] === 'sleep';
    st.mood = normMood(mood);
    applyFace(el);
    if (slept !== (MOOD_FACE[st.mood] === 'sleep')) lookDirty();
  }

  /** Changes what the slime wears. */
  function setItem(el, item) {
    var st = state && state.get(el);
    if (!st) return;
    var next = resolveItem(item);
    st.asked = item;
    if (next === st.item) return;
    st.item = next;
    render(el);
  }

  // The orbit's dots: [{key, color}], one per project in its
  // colour (keys are short names; anything else is left out, colours that
  // are not "#rgb" or "#rrggbb" become grey). At most twelve.
  function orbitOf(list) {
    var out = [],
      seen = {};
    (Array.isArray(list) ? list : []).forEach(function (d) {
      var key = d ? String(d.key || '') : '';
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(key) || has(seen, key) || out.length >= 12) return;
      seen[key] = true;
      out.push({ key: key, color: COLOR.test(d.color || '') ? d.color : '#8b949e' });
    });
    return out;
  }

  /** Gives the orbit its dots, one per project. */
  function setOrbit(el, list) {
    var st = state && state.get(el);
    if (!st) return;
    var next = orbitOf(list);
    if (JSON.stringify(next) === JSON.stringify(st.orbit)) return;
    st.orbit = next;
    if (hasOrbit(st.item)) render(el);
  }
  function hasOrbit(look) {
    return partsOf(look).some(function (n) {
      return ((pack.items[n] || NONE).parts || []).some(function (q) {
        return !!q.orbit;
      });
    });
  }

  /** Sets the slime's size: a number of px or a CSS length. */
  function setSize(el, size) {
    var s = cssSize(size);
    if (s) el.style.setProperty('--m-size', s);
    var st = state && state.get(el);
    if (st) st.hit = null;
  }

  /** Stops everything of a slime that leaves the page. */
  function destroy(el) {
    var st = state && state.get(el);
    if (st && st.timer) clearTimeout(st.timer);
    if (st && st.again) clearTimeout(st.again);
    if (st && st.drink) stopDrink(el);
    stopJump(st);
    live.delete(el);
    springs.delete(el);
    if (root.MascotPictures) root.MascotPictures.detach(el);
  }

  /** The slime's mood, or null for an element that is none. */
  function getMood(el) {
    var st = state && state.get(el);
    return st ? st.mood : null;
  }

  /** Whether the pointer is over the slime right now (hover reaction). */
  function isOver(el) {
    var st = state && state.get(el);
    return !!(st && st.hovered);
  }

  /** A self-contained picture of a look in a mood, on its own body or on `shape`. */
  function svg(item, mood, shape) {
    return markup(resolveItem(item), MOOD_FACE[normMood(mood)], false, 'mascot-s' + ++uid, shape);
  }

  /** The same picture as a data: URL. */
  function dataURL(item, mood) {
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg(item, mood));
  }

  // The pack the program serves beside this script, fetched once at load
  // (a page opened from disk has none).
  // The pack the page came with (the first response carries it, so
  // that the first render draws every slime with its items); without it,
  // fetched.
  var boot = root.AgentMonitorBoot;

  /** Settled once the first pack was tried: true when one arrived. */
  var ready =
    boot && boot.theme && useTheme(boot.theme)
      ? Promise.resolve(true)
      : pack.base && root.location && root.location.protocol !== 'file:'
        ? loadTheme(pack.base + 'bundle.json')
        : Promise.resolve(false);

  root.Mascots = {
    create: create,
    setMood: setMood,
    getMood: getMood,
    setItem: setItem,
    setSize: setSize,
    /** Plays the reaction to a click: the jump, the happy face and the hearts. */
    celebrate: celebrate,
    /** Whether a point of the window is over a slime's resting shape. */
    hitTest: hitTest,
    /** Takes a click that did not come through the slime's element, if it is the slime's. */
    press: press,
    /** Whether a click at a point of the window would be the slime's. */
    claims: claims,
    isOver: isOver,
    destroy: destroy,
    /** For gl.js: paint(el, {wake}) lets a painter show a slime for a while. */
    paint: paint,
    svg: svg,
    dataURL: dataURL,
    /** The names of the pack's items, "none" last. */
    items: items,
    /** The mood names setMood knows. @type {string[]} */
    moods: MOODS.slice(),
    /** Other names of the pack's items, each with the item it stands for (a copy). */
    get aliases() {
      return Object.assign({}, pack.aliases);
    },
    /** The look a name stands for: up to three items joined by "+", unknown ones left out. */
    resolveItem: resolveItem,
    ready: ready,
    useTheme: useTheme,
    loadTheme: loadTheme,
    /** What the pack in use says of itself, or null before one arrived. */
    theme: themeInfo,
    /** The item the pack's logo wears, "none" without one. */
    logoItem: logoItem,
    /** The pack in use as it was given, or null before one arrived: for the logo's outfits (outfits.js). */
    themeData: function () {
      return pack.theme;
    },
    /** One of the pack's drawings for one slime: its ids and its project's colour are its own. */
    drawing: drawingOf,
    /** The address the pack's files are under. */
    themeBase: function () {
      return pack.base;
    },
    setOrbit: setOrbit,
    /**
     * Plays the slime's part of a drink: drink(el, {at, reach, hold,
     * back, lean, swallows, easing, rate, still}). Returns its timeline (touch,
     * leave, end, the mouth under the lean, seek, setRate).
     */
    drink: drink,
    /** Ends a drink at once, or with `smooth` by easing the lean back. */
    stopDrink: stopDrink,
    /** Whether the slime shows its drinking face. */
    sipping: function (el) {
      var st = el && state ? state.get(el) : null;
      return !!(st && st.drink && st.drink.sipping);
    },
    /** Where the mouth's middle is under a lean of `lean` degrees. */
    mouth: function (el, lean) {
      var st = el && state ? state.get(el) : null;
      return st ? mouthAt(st, num(lean, 0)) : MOUTH.slice();
    },
    /** Whether a mascot element (or a look) wears an item: wears(el, 'hat'). */
    wears: function (el, name) {
      var st = el && typeof el === 'object' && state ? state.get(el) : null;
      return wears(st ? st.item : resolveItem(el), name);
    },
  };

  Object.assign(P, {
    setOver: setOver,
    setReact: setReact,
  });
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
