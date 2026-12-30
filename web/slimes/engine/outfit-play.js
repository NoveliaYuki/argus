/*
 * The change from one outfit to another (part of MascotOutfits, see
 * outfits.js): playing its scene, ending it, moving through it.
 */
(function (root) {
  'use strict';
  var P = (root.OutfitParts = root.OutfitParts || /** @type {OutfitParts} */ ({}));
  var M = P.M,
    MOODS = P.MOODS,
    allParts = P.allParts,
    clock = P.clock,
    fadeIn = P.fadeIn,
    fadeOut = P.fadeOut,
    hiddenBySwitch = P.hiddenBySwitch,
    isRate = P.isRate,
    markSwitches = P.markSwitches,
    markWorn = P.markWorn,
    normOutfit = P.normOutfit,
    partNode = P.partNode,
    propDefs = P.propDefs,
    propSteps = P.propSteps,
    reduce = P.reduce,
    sceneOf = P.sceneOf,
    setAttr = P.setAttr,
    startDrink = P.startDrink,
    startsOff = P.startsOff,
    state = P.state,
    step = P.step,
    stopProp = P.stopProp,
    switchTips = P.switchTips,
    switchesOf = P.switchesOf;

  // The record of a change from one outfit to another, as its scene and the
  // options ask for it.
  /** @returns {OutfitPlaying} */
  function playingOf(
    /** @type {string} */ from,
    /** @type {string} */ to,
    /** @type {string} */ name,
    /** @type {number} */ ms,
    /** @type {MascotWearing} */ o,
  ) {
    var still = !!(o.still || reduce.matches);
    return /** @type {OutfitPlaying} */ (
      /** @type {Partial<OutfitPlaying>} */ ({
        from: from,
        to: to,
        name: still ? 'Cross-fade' : name,
        // Reduced motion: one simple cross-fade of the two outfits.
        ms: still ? 420 : ms,
        rate: isRate(o.rate) ? /** @type {number} */ (o.rate) : 1,
        anims: [],
        moodDone: false,
        mood: o.mood || null,
        still: still,
      })
    );
  }

  // Says on the mascot and its props' layer which change runs.
  function markPlaying(/** @type {OutfitDressed} */ st, /** @type {string} */ from, /** @type {string} */ to) {
    setAttr(st, 'data-outfit', to);
    setAttr(st, 'data-outfit-prev', from);
    setAttr(st, 'data-outfit-playing', from + '>' + to);
    // A switch keeps its state while its outfit is left; it is in its
    // initial state in the outfit coming (as every switch of an outfit not
    // worn is).
    var p = propDefs();
    switchesOf().forEach(function (n) {
      if (p[n].outfit === from || p[n].outfit === to) setAttr(st, 'data-switch-' + n, st.off[n] ? 'off' : 'on');
    });
  }

  // Moves one part (or the body) by a step of the change that runs.
  function animateStep(
    /** @type {OutfitDressed} */ st,
    /** @type {OutfitPlaying} */ playing,
    /** @type {Record<string, boolean>} */ seen,
    /** @type {OutfitStep} */ s,
  ) {
    var node = s.t && partNode(st, s.t);
    if (!node || !s.f.length) return;
    seen[s.t] = true;
    var a = node.animate(s.f, { duration: s.dur, delay: s.at, fill: 'both', easing: s.ease });
    a.playbackRate = playing.rate;
    playing.anims.push(a);
  }

  // A last sip (or a first one): the prop's drink and its own steps, from the
  // scene's moment.
  function playSip(
    /** @type {OutfitDressed} */ st,
    /** @type {OutfitPlaying} */ playing,
    /** @type {{ prop: string, at: number } | null | undefined} */ sd,
  ) {
    var pd = sd ? propDefs()[sd.prop] : null;
    if (!sd || !pd || !pd.drink || (pd.outfit !== playing.from && pd.outfit !== playing.to)) return;
    playing.drink = startDrink(st, pd, sd.at, playing.rate, false);
    if (playing.drink) playing.anims = playing.anims.concat(playing.drink.anims);
    playing.anims = playing.anims.concat(propSteps(st, pd, sd.at, playing.rate));
  }

  // Every part of either outfit moves: whatever a scene leaves out (and
  // everything in a cross-fade) fades out or in plainly.
  function fadeRest(/** @type {OutfitDressed} */ st, /** @type {OutfitPlaying} */ playing, /** @type {Record<string, boolean>} */ seen) {
    fadeOutfit(st, playing, seen, playing.from, false);
    fadeOutfit(st, playing, seen, playing.to, true);
  }

  function fadeOutfit(
    /** @type {OutfitDressed} */ st,
    /** @type {OutfitPlaying} */ playing,
    /** @type {Record<string, boolean>} */ seen,
    /** @type {string} */ outfit,
    /** @type {boolean} */ coming,
  ) {
    if (outfit === 'none') return;
    allParts(st, outfit).forEach(function (key) {
      if (seen[key] || hiddenBySwitch(st, key)) return;
      var plain = coming ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }];
      var fade = playing.still
        ? step(key, plain, 0, 420, 'ease-in-out')
        : coming
          ? fadeIn(key, playing.ms - 380, 380)
          : fadeOut(key, 0, 320);
      animateStep(st, playing, seen, fade);
    });
  }

  // The new face, at the scene's moment (at once in a cross-fade).
  function cueFace(/** @type {OutfitDressed} */ st, /** @type {OutfitPlaying} */ playing, /** @type {number} */ face) {
    if (!playing.mood) return;
    if (playing.still && M) {
      setMood(st, playing.mood);
      playing.moodDone = true;
      return;
    }
    playing.cue = clock(playing.still ? 0 : face, playing.rate, function () {
      moodCue(st, playing);
    });
  }

  // Plays from the outfit it wears now to `to`; options: mood (the face
  // to change to, at the scene's moment), rate (0.25, 0.5, 1), still
  // (the reduced-motion cross-fade even without the system setting).
  function run(/** @type {OutfitDressed} */ st, /** @type {string} */ to, /** @type {MascotWearing} */ o) {
    finish(st);
    var from = st.current;
    if (from === to) {
      // The same outfit (the page asks every second): only a new face.
      setMood(st, o.mood);
      return null;
    }
    var scene = sceneOf(from, to);
    var playing = playingOf(from, to, scene.name, scene.ms, o);
    st.playing = playing;
    st.current = to;
    markPlaying(st, from, to);
    markWorn(st);
    stopProp(st);

    var seen = /** @type {Record<string, boolean>} */ ({});
    if (!playing.still) {
      // A part shown only in the other state of a switch stays as it is.
      scene.steps
        .filter(function (s) {
          return !hiddenBySwitch(st, s.t);
        })
        .forEach(function (s) {
          animateStep(st, playing, seen, s);
        });
      playSip(st, playing, scene.drink);
    }
    fadeRest(st, playing, seen);
    cueFace(st, playing, scene.face);
    playing.end = clock(playing.ms, playing.rate, function () {
      if (st.playing === playing) finish(st);
    });
    st.el.dispatchEvent(
      new CustomEvent('outfitstart', { bubbles: true, detail: { from: from, to: to, name: playing.name, ms: playing.ms } }),
    );
    return playing;
  }

  function moodCue(/** @type {OutfitDressed} */ st, /** @type {OutfitPlaying} */ playing) {
    if (playing.moodDone) return;
    playing.moodDone = true;
    setMood(st, playing.mood);
  }

  // Changes the mascot's mood (its face cross-fades) unless it already
  // has the one asked for.
  function setMood(/** @type {OutfitDressed} */ st, /** @type {MascotMood | null | undefined} */ mood) {
    if (!mood || !M) return;
    if (mood === st.moodAsked && M.getMood(st.el) === st.moodSet) return;
    M.setMood(st.el, mood);
    st.moodAsked = mood;
    st.moodSet = M.getMood(st.el);
  }

  /** Ends a running transition at once, in its final outfit and face. */
  function finish(/** @type {OutfitDressed} */ st) {
    var playing = st.playing;
    if (!playing) return;
    st.playing = null;
    if (playing.drink) playing.drink.stop(false);
    if (playing.cue) playing.cue.cancel();
    playing.end.cancel();
    moodCue(st, playing);
    playing.anims.forEach(function (a) {
      a.cancel();
    });
    var p = propDefs();
    switchesOf().forEach(function (n) {
      if (/** @type {OutfitPlaying} */ (playing).to !== p[n].outfit) st.off[n] = startsOff(n);
    });
    setAttr(st, 'data-outfit-prev', null);
    setAttr(st, 'data-outfit-playing', null);
    markSwitches(st, [playing.to], null);
    switchTips(st);
    markWorn(st);
    st.el.dispatchEvent(new CustomEvent('outfitchange', { bubbles: true, detail: { from: playing.from, to: playing.to } }));
  }

  /**
   * Shows an outfit at rest at once (no transition).
   * @param {OutfitDressed} st
   * @param {string} outfit
   * @param {MascotMood | null} [mood]
   */
  function show(st, outfit, mood) {
    finish(st);
    stopProp(st);
    var from = st.current;
    st.current = outfit;
    var p = propDefs();
    switchesOf().forEach(function (n) {
      if (outfit !== p[n].outfit) st.off[n] = startsOff(n);
    });
    setAttr(st, 'data-outfit', outfit);
    markSwitches(st, [outfit], null);
    switchTips(st);
    markWorn(st);
    setMood(st, mood);
    if (from !== outfit) st.el.dispatchEvent(new CustomEvent('outfitchange', { bubbles: true, detail: { from: from, to: outfit } }));
  }

  /**
   * Puts an outfit on, by its transition unless `animate` is false.
   * @param {Element} el
   * @param {string} outfit
   * @param {MascotWearing} [opts]
   */
  function wear(el, outfit, opts) {
    var st = state.get(el);
    if (!st) return null;
    opts = opts || {};
    outfit = normOutfit(outfit);
    if (opts.animate === false) {
      show(st, outfit, opts.mood);
      return null;
    }
    if (st.playing && st.playing.to === outfit) {
      // Already on its way there: only the face may have changed.
      if (opts.mood && opts.mood !== st.playing.mood) {
        st.playing.mood = opts.mood;
        if (st.playing.moodDone) setMood(st, opts.mood);
      }
      return st.playing;
    }
    return run(st, outfit, opts);
  }

  /**
   * Shows `from` at rest, then plays to `to` (for tools that show the outfits
   * outside the live page).
   * @param {Element} el
   * @param {string} from
   * @param {string} to
   * @param {MascotWearing & { fromMood?: MascotMood }} [opts]
   */
  function play(el, from, to, opts) {
    var st = state.get(el);
    if (!st) return null;
    opts = opts || {};
    show(st, normOutfit(from), opts.fromMood || MOODS[normOutfit(from)]);
    return run(st, normOutfit(to), { mood: opts.mood || MOODS[normOutfit(to)], rate: opts.rate, still: opts.still });
  }

  /**
   * Moves a running transition to `ms` of its own time (for checks and a
   * scrubber); it keeps playing unless `pause` is set.
   * @param {Element} el
   * @param {number} ms
   * @param {boolean} [pause]
   */
  function seek(el, ms, pause) {
    var st = state.get(el);
    if (!st || !st.playing) return false;
    var p = st.playing;
    p.anims.concat(p.cue ? [p.cue] : []).forEach(function (a) {
      a.currentTime = ms;
      if (pause) a.pause();
    });
    if (p.drink) p.drink.seek(ms, pause);
    if (p.cue && ms >= /** @type {number} */ (/** @type {AnimationEffect} */ (p.cue.effect).getTiming().duration)) moodCue(st, p);
    p.end.currentTime = Math.min(ms, p.ms - 1);
    if (pause) p.end.pause();
    else if (ms >= p.ms) finish(st);
    return true;
  }

  Object.assign(P, {
    finish: finish,
    play: play,
    seek: seek,
    show: show,
    wear: wear,
  });
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
