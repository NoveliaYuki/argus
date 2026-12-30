/*
 * The logo's outfits: what the logo slime wears for the night
 * and the weather, the transitions between them, and the props beside it
 * that react to their own click. Every drawing and every number of them
 * comes from the theme pack's `logo` (docs/THEMES.md); these scripts only
 * put them in place and play them:
 *
 *   night  : 21:00 to 08:00, whatever the weather
 *   rain   : rain, drizzle, snow or a storm
 *   cloudy : cloudy, overcast or fog
 *   sunny  : clear
 *
 * Classic scripts that need mascots.js (window.Mascots) and outfits.css: the
 * outfit-*.js files and then this one, in the order of app/theme-boot.js,
 * sharing their names on `OutfitParts`. This one puts a mascot in and out of
 * its outfits and defines window.MascotOutfits. Nothing happens until
 * attach() is called on a mascot: then the worn parts are drawn inside the
 * mascot's own drawing (they breathe, hop, jump and lean with the body) and
 * the props in a layer beside it (a sibling element, so a click on a prop
 * never reaches the slime and a click on the slime never reaches a prop).
 * Motion is transform and opacity only (Web Animations and CSS); no inline
 * style attributes, so it runs under a strict Content-Security-Policy. A
 * new pack (Mascots' "mascotstheme" event) dresses every attached mascot
 * anew, in the outfit it wore.
 */
(function (root) {
  'use strict';
  var P = (root.OutfitParts = root.OutfitParts || /** @type {OutfitParts} */ ({}));
  var M = P.M,
    MOODS = P.MOODS,
    OUTFITS = P.OUTFITS,
    available = P.available,
    drinkOf = P.drinkOf,
    finish = P.finish,
    inject = P.inject,
    isRate = P.isRate,
    labels = P.labels,
    outfitFor = P.outfitFor,
    place = P.place,
    play = P.play,
    poke = P.poke,
    propDefs = P.propDefs,
    propLayer = P.propLayer,
    seek = P.seek,
    seekProp = P.seekProp,
    setAttr = P.setAttr,
    show = P.show,
    startsOff = P.startsOff,
    state = P.state,
    stopProp = P.stopProp,
    switchState = P.switchState,
    switchesOf = P.switchesOf,
    themeRules = P.themeRules,
    transitions = P.transitions,
    wear = P.wear;

  var dressed = /** @type {Set<HTMLElement>} */ (new Set());

  var uid = 0;

  /**
   * Dresses a mascot that is in the page; returns whether it is dressed.
   * @param {HTMLElement} el
   * @param {{ tips?: string }} [opts]
   */
  function attach(el, opts) {
    if (!el || state.has(el)) return !!el;
    var parent = el.parentNode;
    if (!parent) throw new Error('MascotOutfits.attach: put the mascot in the page first');
    var st = /** @type {OutfitDressed} */ (
      /** @type {Partial<OutfitDressed>} */ ({
        el: el,
        opts: opts || {},
        p: 'mo' + ++uid,
        current: 'none',
        playing: null,
        off: {},
        prop: null,
        rate: 1,
      })
    );
    switchesOf().forEach(function (n) {
      st.off[n] = startsOff(n);
    });
    state.set(el, st);
    dressed.add(el);
    themeRules();
    inject(st);
    st.layer = propLayer(st);
    parent.insertBefore(st.layer, el.nextSibling);
    setAttr(st, 'data-outfit', 'none');
    el.classList.add('mo-dressed');
    // A click on the slime while it drinks from a prop: the jump, and the
    // drink goes back to its place at once (smoothly).
    st.onJump = function () {
      if (st.prop && st.prop.drink) stopProp(st, true);
    };
    el.addEventListener('mascotclick', st.onJump);
    place(st);
    st.onResize = function () {
      place(st);
    };
    root.addEventListener('resize', st.onResize);
    // Placed again once the mascot is laid out (it may be attached before
    // it is in the page) and whenever its size or its container changes.
    if (root.ResizeObserver) {
      st.sizes = new root.ResizeObserver(st.onResize);
      st.sizes.observe(el);
      st.sizes.observe(/** @type {Element} */ (parent));
    }
    // A mascot drawn anew (another item or size) gets its parts back.
    if (root.MutationObserver) {
      st.observer = new root.MutationObserver(function () {
        if (!st.worn || !st.el.contains(st.worn)) {
          finish(st);
          inject(st);
        }
        place(st);
      });
      st.observer.observe(el, { childList: true });
    }
    return true;
  }

  // Stops watching the mascot's size, drawing and clicks.
  function unwatch(/** @type {OutfitDressed} */ st) {
    if (st.observer) st.observer.disconnect();
    if (st.sizes) st.sizes.disconnect();
    root.removeEventListener('resize', st.onResize);
    st.el.removeEventListener('mascotclick', st.onJump);
  }

  // Takes the outfit's drawings, props and attributes off the mascot.
  function takeOff(/** @type {OutfitDressed} */ st) {
    var el = st.el;
    if (st.act && st.act.parentNode) {
      var jump = st.act.firstChild;
      if (jump) st.act.parentNode.insertBefore(jump, st.act);
      st.act.parentNode.removeChild(st.act);
    }
    if (st.worn && st.worn.parentNode) st.worn.parentNode.removeChild(st.worn);
    if (st.layer.parentNode) st.layer.parentNode.removeChild(st.layer);
    el.classList.remove('mo-dressed');
    ['data-outfit', 'data-outfit-prev', 'data-outfit-playing'].forEach(function (a) {
      el.removeAttribute(a);
    });
    Array.prototype.slice.call(el.attributes).forEach(function (a) {
      if (/^data-switch-/.test(a.name)) el.removeAttribute(a.name);
    });
  }

  /** Takes the outfits off a mascot and stops everything of them. */
  function detach(/** @type {HTMLElement} */ el) {
    var st = state.get(el);
    if (!st) return;
    finish(st);
    stopProp(st);
    unwatch(st);
    takeOff(st);
    state.delete(el);
    dressed.delete(el);
    if (M && M.setSize) M.setSize(el, el.style.getPropertyValue('--m-size') || null);
  }

  // A new pack: every dressed mascot is dressed anew, in the outfit it
  // wore (at rest).
  if (root.document && root.document.addEventListener) {
    root.document.addEventListener('mascotstheme', function () {
      themeRules();
      Array.from(dressed).forEach(function (el) {
        var st = state.get(el);
        if (!st) return;
        var outfit = st.current,
          opts = st.opts,
          mood = M && M.getMood ? M.getMood(el) : null;
        detach(el);
        if (!el.parentNode) return;
        attach(el, opts);
        var next = state.get(el);
        if (next) show(next, outfit, mood);
      });
    });
  }

  /**
   * The speed of what plays now and of what is played next: transitions and
   * the props' clicks.
   */
  function setRate(/** @type {Element} */ el, /** @type {number} */ rate) {
    var st = state.get(el);
    if (!st || !isRate(rate)) return;
    st.rate = rate;
    if (st.playing) {
      st.playing.rate = rate;
      st.playing.anims.concat([st.playing.end], st.playing.cue ? [st.playing.cue] : []).forEach(function (a) {
        a.updatePlaybackRate(rate);
      });
      if (st.playing.drink) st.playing.drink.md.setRate(rate);
    }
    if (st.prop) {
      st.prop.anims.concat(st.prop.end ? [st.prop.end] : []).forEach(function (a) {
        a.updatePlaybackRate(rate);
      });
      if (st.prop.drink) st.prop.drink.setRate(rate);
    }
  }

  // A drink on its way, at the mouth or going back: whose (a prop's click or
  // a transition's), its times and where the mouth is.
  function drinkNow(/** @type {OutfitDressed} */ st) {
    var dk = (st.prop && st.prop.drink) || (st.playing && st.playing.drink);
    if (!dk) return null;
    return { touch: dk.touch, leave: dk.leave, end: dk.end, mouth: dk.mouth.slice(), sipping: !!(M && M.sipping && M.sipping(st.el)) };
  }

  /** What a mascot wears and plays now, or null for one that is not dressed. */
  function info(/** @type {Element} */ el) {
    var st = state.get(el);
    if (!st) return null;
    var switches = /** @type {Record<string, string>} */ ({}),
      p = propDefs();
    switchesOf().forEach(function (n) {
      if (/** @type {OutfitDressed} */ (st).current === p[n].outfit) switches[n] = switchState(/** @type {OutfitDressed} */ (st), n);
    });
    var playing = st.playing;
    return {
      outfit: st.current,
      playing: playing ? { from: playing.from, to: playing.to, name: playing.name, ms: playing.ms, still: playing.still } : null,
      switches: switches,
      prop: st.prop ? st.prop.name : null,
      drink: drinkNow(st),
    };
  }

  root.MascotOutfits = {
    outfits: OUTFITS.slice(),
    /** The label of every outfit and of "none", as the pack in use has them. */
    get labels() {
      return labels();
    },
    moods: Object.assign({}, MOODS),
    /** What can be clicked beside a dressed mascot, as the pack in use has it. */
    get props() {
      var p = propDefs();
      return Object.keys(p).map(function (n) {
        return {
          name: n,
          outfit: p[n].outfit,
          tip: String(p[n].tip || n),
          switch: !!p[n].switch,
          initial: /** @type {'on' | 'off'} */ (startsOff(n) ? 'off' : 'on'),
          drink: !!drinkOf(p[n]),
        };
      });
    },
    /** The outfits the pack in use has. */
    available: available,
    attach: attach,
    detach: detach,
    /** Whether a mascot is dressed. */
    attached: function (/** @type {Element} */ el) {
      return !!(el && state.has(el));
    },
    /** Puts an outfit on, by its transition unless `animate` is false. */
    wear: wear,
    /** Shows one outfit at rest, then plays the change to another. */
    play: play,
    /** Ends a mascot's running transition at once. */
    finish: function (/** @type {Element} */ el) {
      var st = state.get(el);
      if (st) finish(st);
    },
    /** Moves a running transition to a moment of its own time. */
    seek: seek,
    /** Moves a running prop's click to a moment of its own time. */
    seekProp: seekProp,
    setRate: setRate,
    /** Clicks a prop of the outfit at rest; returns whether something happened. */
    poke: poke,
    info: info,
    /** The outfit for the night, or by day for the weather. */
    outfitFor: outfitFor,
    /** The changes between the outfits, as the pack in use describes them. */
    transitions: transitions,
  };
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
