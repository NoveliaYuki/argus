/*
 * Standing slimes painted on one canvas (global `MascotGL`).
 * This file keeps track of the slimes: which of them the canvas may have, and
 * when it draws. Loaded before it, in this order: gl-sample.js, gl-parts.js and
 * gl-read.js read a slime; gl-paint.js paints its parts into a texture;
 * gl-shaders.js, gl-compose.js and gl-draw.js draw a frame; gl-canvas.js has the
 * canvases; gl-take.js reads and paints one slime after another.
 *
 * Painting a slime's drawing again for every step of its movements costs far
 * more than the movement is worth. A slime handed to tend() keeps its drawing
 * in the page (for the pointer, clicks and assistive tools) but not painted and
 * not moving, while a WebGL2 canvas over its place shows it: every part that
 * moves is painted once into a texture and put together again each frame.
 *
 * A slime is read on a hidden copy of its drawing, a few milliseconds a frame,
 * so the drawing itself runs on untouched until the canvas is ready. Slimes
 * with the same drawing and state share one reading and one texture.
 *
 * Nothing here knows what a slime wears. What moves, how and when is read from
 * the page itself: each CSS animation of the drawing is sampled once over its
 * period (the browser's own keyframes, timing functions and computed values),
 * and each element that moves becomes a node of a small tree of matrices and
 * opacities. What a matrix cannot express (a paint that changes, a moving part
 * under a clip) is painted as a row of pictures.
 *
 * Whenever something is about to happen to a slime (the pointer, a click, a
 * drink, another face) its drawing takes over again, its movements set to the
 * very moment the canvas showed, and the canvas takes it back once it is quiet.
 *
 * At rest the canvas draws only as often as its picture changes by something
 * one could see (gl-compose.js, lasts): a slime that breathes some ten times a
 * second. A pointer, a key, the wheel, a slime changing hands or anything the
 * page moves brings a frame of the screen again at once.
 *
 * Without WebGL2, under reduced motion, or switched off (tune({on: false}), or
 * MascotGLOff set before this file loads) the drawing stays in charge and runs
 * as it would on its own.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  if (!doc) return;
  var P = /** @type {MascotGLParts} */ (root.MascotGLParts);
  var reduce = /** @type {{ matches: boolean, addEventListener?: MediaQueryList['addEventListener'] }} */ (
    root.matchMedia ? root.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false }
  );

  // on: paint on the canvas at all. time: for comparisons, hold every
  // movement at this moment (ms) instead of the clock.
  // turns: the diagram's spinners too (spin()). rest: at rest only the frames
  // that show a change (else every frame, for comparisons).
  var set = { on: !root.MascotGLOff, time: /** @type {number | null} */ (null), limit: 0, turns: true, rest: true };
  // After something happened to a slime, how long it stays the drawing's (ms).
  var QUIET = 450,
    QUIET_FACE = 900;
  var BUSY = ['m-over', 'm-hover', 'm-joy', 'm-drinking', 'm-sip', 'm-assist'];
  var actors = /** @type {Map<HTMLElement, GlActor>} */ (new Map());
  var stats = {
    frames: 0,
    passes: 0,
    bakes: 0,
    holdMs: 0,
    holdMax: 0,
    repaints: 0,
    repaintMs: 0,
    instances: 0,
    uploads: 0,
    draws: 0,
    binds: 0,
    punched: 0,
    turns: 0,
    lost: 0,
    failed: 0,
    combined: 0,
    combinedOff: 0,
    missed: /** @type {Record<string, number>} */ ({}),
  };
  P.set = set;
  P.stats = stats;
  P.actors = actors;
  // The spinners of a diagram, by its element: { spots, node, view(), still() }.
  // Without a canvas of it (reduced motion, no WebGL2, a lost context) the page
  // shows its own; data-spun on the diagram says that they are painted here.
  var spins = (P.spins = new Map());
  P.repaint = 0; // counts the changes of the page's colours
  P.changed = true; // a slime changed hands: the next frame is drawn, however few are due

  var propsOf = P.propsOf,
    surfaces = P.surfaces,
    away = P.away,
    draw = P.draw;

  function busy(/** @type {GlActor} */ a) {
    var el = a.el,
      p;
    if (
      BUSY.some(function (c) {
        return el.classList.contains(c);
      })
    )
      return true;
    if (el.hasAttribute('data-outfit-playing') || a.held) return true;
    p = propsOf(el);
    return !!(p && (p.hasAttribute('data-prop-playing') || p.classList.contains('mo-drinking')));
  }
  // The drawing stays in charge of these: standing still anyway, or shown as
  // a prepared picture. (Eyes that turn towards the pointer bring it back
  // for as long as they move: the engine tells. A picture put into one on the
  // canvas is told by its observer.)
  function never(/** @type {GlActor} */ a) {
    var el = a.el;
    return el.classList.contains('m-paused') || (a.state !== 'gl' && !!el.querySelector('svg.m-pic'));
  }

  // Sets the slime's movements to the moments the canvas had them at. One the
  // canvas held still goes on from where it was held, not from where the clock
  // would have carried it meanwhile.
  function resume(/** @type {GlActor} */ a) {
    var saved = a.saved;
    if (!saved) return;
    P.cssAnimations(P.rootsOf(a.el)).forEach(function (x) {
      var k = saved.get(x.effect.target),
        d = k && k[x.animationName];
      if (!d) return;
      if (d.paused || x.playState === 'paused') x.currentTime = d.time;
      else x.startTime = d.start;
    });
  }
  /**
   * Covers a slime's drawing with the canvas, or uncovers it (the style rules are below).
   * @param {GlActor} a
   * @param {boolean} on
   */
  function hide(a, on) {
    a.el.classList.toggle('m-gl', on);
    if (!on) {
      shelved.delete(a);
      a.el.classList.remove('m-gl-rest');
    }
  }
  // Many cards in the diagram, as the page counts them (crowd): a drawing that
  // waits for the canvas then holds still, for each that moves is painted anew
  // every frame, and so many at once stall the page for as long as the canvas
  // takes to have them. Whatever happens to one lets it move.
  var many = false;
  /** Whether it is a card's slime in a diagram of so many that it is not left to move. */
  function crowded(/** @type {GlActor} */ a) {
    return many && !!a.el.closest('.ag-box');
  }
  /**
   * The page says whether its diagram is a crowd.
   * @param {boolean} on
   */
  function crowd(on) {
    if (many === on) return;
    many = on;
    if (!on) actors.forEach(unhold);
    stir();
    run();
  }
  // Whether the canvas of its place has lost its context: then none is coming.
  function lostAt(/** @type {GlActor} */ a) {
    var s = a.surface || surfaces.get(/** @type {Element} */ (a.el.closest('.ag-cv') || a.el.parentElement));
    return !!s && s.lost;
  }
  // The one place that says who is held: one that waits for a canvas that will have it.
  function hold(/** @type {GlActor} */ a) {
    // (A class list written without a change still tells the observers.)
    if (!crowded(a) || a.state === 'gl' || a.failed || lostAt(a)) unhold(a);
    else if (!a.el.classList.contains('m-gl-wait')) a.el.classList.add('m-gl-wait');
  }
  /**
   * Lets a drawing that was held still move again.
   * @param {GlActor} a
   */
  function unhold(a) {
    if (a.el.classList.contains('m-gl-wait')) a.el.classList.remove('m-gl-wait');
  }
  // Held wherever it stands, in view or not: one brought into view stands still
  // from its first frame there. One something happens to, or just did, moves.
  function holdStill(/** @type {GlActor} */ a, /** @type {number} */ now) {
    if (now >= a.quiet && !never(a) && !busy(a)) hold(a);
  }
  // The last look found nothing to wait for or to prepare: until something is
  // heard of (stir) the slimes are looked at less often.
  var calm = false;
  /** Says that something is to be waited for or prepared. */
  function stir() {
    calm = false;
  }
  /**
   * Hands a slime back to its drawing.
   * @param {GlActor} a
   */
  function give(a) {
    unhold(a);
    P.changed = true;
    stir();
    boost();
    // Saving, the canvas lets go of it at the next frame, not the next tick.
    if (saving()) run();
    // Out of sight the canvas keeps the old picture of it until the way back.
    if (a.surface && away(a.surface)) a.surface.old = true;
    a.token++;
    a.key = null;
    if (a.state === 'gl') {
      hide(a, false);
      resume(a);
      a.hooks.give();
    }
    a.state = 'svg';
  }
  /** @param {GlActor} a @param {number} [ms] */
  function wake(a, ms) {
    give(a);
    a.quiet = Math.max(a.quiet, performance.now() + (ms || QUIET));
    run();
  }

  // How large a drawing stands on the screen, in its units; it is still from the last change on.
  function sized(/** @type {GlActor} */ a, /** @type {DOMRect} */ r, /** @type {number} */ now) {
    var res = (r.width * (root.devicePixelRatio || 1)) / 120;
    if (a.res_now !== res) {
      a.res_now = res;
      a.still = now;
    }
    return res;
  }

  var lastAt = 0;
  var checked = 0;
  // A look at every slime: how many may be painted so far, since when slimes were
  // served in it, whether some are left for the next frame, and those with nothing to do.
  var round = {
    painted: 0,
    began: 0,
    more: false,
    standing: /** @type {GlActor[]} */ ([]),
    zoomed: /** @type {GlActor[]} */ ([]),
  };
  // How long a zoom has to rest before anything is painted at its size (ms).
  var REST = 200;

  // Whether its place is in sight, its canvas made when it is the first there.
  function placed(/** @type {GlActor} */ a, /** @type {HTMLElement} */ el) {
    if (!el.isConnected) return false;
    if (!a.surface) a.surface = P.surfaceFor(el);
    if (!a.surface) return false;
    if (!away(a.surface)) return true;
    shelve(a);
    return false;
  }
  // Whether it has a drawing to be judged by.
  function laidOut(/** @type {GlActor} */ a, /** @type {HTMLElement} */ el) {
    a.out = !!el.closest('.sl-off');
    if (a.state === 'gl') return true;
    // Brought into view before its turn to be laid out again. One that was in
    // view when the page was left waits for its turn (bring).
    if (!a.out && a.beside) unshelve(a);
    if (shelved.has(a)) return false;
    // The page holds still what is out of its view: read now, it would be
    // taken as standing still and stay so once it is back in view.
    return a.state !== 'svg' || !a.out;
  }
  // Whether nothing is happening to it; a slime something happens to is handed back.
  function atRest(/** @type {GlActor} */ a, /** @type {HTMLElement} */ el, /** @type {number} */ now) {
    var p = propsOf(el);
    if (p && a.props !== p) {
      watchProps(a, p);
      wake(a);
    }
    if (never(a) || busy(a)) {
      unhold(a);
      if (a.state !== 'svg') give(a);
      a.quiet = Math.max(a.quiet, now + QUIET);
      return false;
    }
    return !(/** @type {GlSurface} */ (a.surface).lost);
  }
  // It waits for its turn, or for the zoom to rest.
  function waits(/** @type {GlActor} */ a, /** @type {number} */ now) {
    return now - a.still <= REST || a.painting || (a.state !== 'gl' && !a.failed) || P.stale(a);
  }
  // Several that share a reading may be taken on in one frame, and one always.
  // The time for them counts from the first: before it the look has measured
  // slimes and may have laid the page out, which alone can take longer.
  function serveInTurn(/** @type {GlActor} */ a, /** @type {number} */ res) {
    var at = performance.now();
    if (round.began && at - round.began > P.SLICE) round.more = true;
    else if (P.serve(a, res)) round.more = true;
    round.began = round.began || at;
  }
  // Outside a zoom under way, one reading or painting at a time: each holds the
  // page for some milliseconds, and all at once after a zoom would drop frames.
  function prepare(/** @type {GlActor} */ a, /** @type {number} */ res, /** @type {number} */ now) {
    if (a.painting) return;
    if (a.state === 'gl') keepUp(a, res, now);
    else if (a.state === 'svg' && !a.failed && res > 0.05) serveInTurn(a, res);
  }
  // One on the canvas: painted at its size once that rests, and among many also
  // on the way of a zoom that would show it soft.
  function keepUp(/** @type {GlActor} */ a, /** @type {number} */ res, /** @type {number} */ now) {
    // Among many, one still in the colours the page has left is painted first.
    if (P.stale(a)) serveInTurn(a, res);
    else if (now - a.still > REST) {
      a.aheadFailed = false;
      if (P.exact(res, a.res)) round.standing.push(a);
      else serveInTurn(a, res);
    } else if (crowded(a)) round.zoomed.push(a);
  }
  // The pace of a zoom: how much the diagram grows in the time from one look to
  // the next (LOOK). It is measured over whole intervals of at least that time,
  // and kept by the looks that follow at once, for a picture that landed. A zoom
  // goes on while the diagram grew over each of the last two intervals and in the
  // last STEP_GAP. More than PACE_MOST from the start of an interval to a look is
  // a jump, not a zoom.
  var PACE_MOST = 1.5,
    STEP_GAP = 40, // ms: a wheel may step only every other frame
    zoomPace = { grown: 1, grew: false, room: 1, at: 0 },
    steppedAt = 0; // when the diagram last grew
  // How much larger the slimes will be at the next look: 1 unless a zoom goes on.
  function paceAhead() {
    var since = checked - zoomPace.at,
      grown = zoomPace.room / room;
    if (since >= LOOK) {
      var grew = grown > 1 && grown <= PACE_MOST;
      zoomPace = { grown: grew && zoomPace.grew ? Math.pow(grown, LOOK / since) : 1, grew: grew, room: room, at: checked };
    }
    if (checked - steppedAt > STEP_GAP || grown > PACE_MOST) return 1;
    return Math.min(zoomPace.grown, Math.max(1, room));
  }
  // Those a zoom is on its way past: the ones in the window get their pictures
  // first, then those just outside, as far as painting has room (P.sharpen).
  // Looks are some frames apart, so while the zoom goes on each asks for the size
  // the slimes will have at the next one: a picture that would not hold that is
  // painted now, not once it has been shown soft.
  function sharpenZoomed() {
    var grown = paceAhead();
    round.zoomed
      .sort(function (a, b) {
        return Number(a.beyond) - Number(b.beyond);
      })
      .forEach(function (a) {
        P.sharpen(a, a.res_now, a.res_now * grown, room);
      });
    round.zoomed.length = 0;
  }
  function outside(/** @type {DOMRect} */ r) {
    return r.bottom <= 0 || r.top >= root.innerHeight || r.right <= 0 || r.left >= root.innerWidth;
  }
  /** Asks for the next look with the next frame. */
  function soon() {
    checked = 0;
    stir();
  }
  function lookAt(/** @type {GlActor} */ a, /** @type {HTMLElement} */ el) {
    var now = checked;
    holdStill(a, now);
    if (!placed(a, el) || !laidOut(a, el) || !atRest(a, el, now)) return;
    var r = el.getBoundingClientRect();
    if (!seen(r)) return;
    var res = sized(a, r, now);
    a.beyond = outside(r);
    if (waits(a, now)) stir();
    if (set.limit && round.painted >= set.limit) {
      unhold(a);
      if (a.state !== 'svg') give(a);
      return;
    }
    round.painted++;
    if (now >= a.quiet) prepare(a, res, now);
  }
  // Which drawings the canvas may take, and which pictures are out of date
  // (another zoom, once it has settled).
  function look(/** @type {number} */ now) {
    checked = now;
    calm = true;
    // A look that goes on with what the last one left has them measured already.
    if (!round.more)
      surfaces.forEach(function (s) {
        s.moved = true;
      });
    round.painted = round.began = round.standing.length = 0;
    round.more = false;
    actors.forEach(lookAt);
    sharpenZoomed();
    P.waiting = round.more;
    if (!round.more) round.standing.forEach(P.ahead);
    round.standing.length = 0;
    // The next one with the next frame.
    if (round.more) {
      checked = 0;
      stir();
    }
  }

  // In the window or close to it.
  function seen(/** @type {DOMRect} */ r) {
    return (
      r.width > 0 && r.bottom > -r.height && r.top < root.innerHeight + r.height && r.right > -r.width && r.left < root.innerWidth + r.width
    );
  }

  // Out of sight every drawing is shelved, also one the canvas has not taken yet,
  // so that nothing moves there and the way back styles and lays out the diagram
  // without them: they are most of it. In sight they come back a few each frame
  // (SHELF), those nothing covers first and of these those in view, as does one
  // the pointer or a pan comes to.
  var shelved = /** @type {Set<GlActor>} */ (new Set()),
    SHELF = 4,
    shelfWait = 0;
  function leave(/** @type {GlActor} */ a) {
    a.beside = a.out;
    a.el.classList.add('m-gl-rest');
    shelved.add(a);
  }
  function shelve(/** @type {GlActor} */ a) {
    if (!(/** @type {GlSurface} */ (a.surface).diagram) || shelved.has(a)) return;
    // What is being read of it is not to be taken: a drawing left out has no movements to go on with.
    if (a.state !== 'gl') give(a);
    leave(a);
  }
  function unshelve(/** @type {GlActor} */ a) {
    if (shelved.delete(a)) a.el.classList.remove('m-gl-rest');
  }
  // A drawing left out has no shapes to find the pointer on, and neither the
  // engine nor the slime's own listeners hear of what reaches out of its box:
  // those within a width of the pointer come back.
  function near(/** @type {GlActor} */ a, /** @type {number} */ x, /** @type {number} */ y) {
    var r = a.el.getBoundingClientRect(),
      m = r.width;
    return m > 0 && x >= r.left - m && x <= r.right + m && y >= r.top - m && y <= r.bottom + m;
  }
  function reach(/** @type {number} */ x, /** @type {number} */ y) {
    shelved.forEach(function (a) {
      if (near(a, x, y)) unshelve(a);
    });
  }
  // (On the window: before anything on the page looks for what is under the pointer.)
  ['pointermove', 'pointerdown'].forEach(function (type) {
    window.addEventListener(
      type,
      function (e) {
        if (shelved.size) reach(/** @type {PointerEvent} */ (e).clientX, /** @type {PointerEvent} */ (e).clientY);
      },
      true,
    );
  });
  function bring() {
    // Not before the frame that shows the new colours.
    if (shelfWait && shelfWait--) return true;
    var n = 0;
    [0, 1, 2].forEach(function (turn) {
      if (n >= SHELF) return;
      for (var a of shelved) {
        if ((a.state === 'gl' ? 2 : a.beside ? 1 : 0) !== turn || away(/** @type {GlSurface} */ (a.surface))) continue;
        unshelve(a);
        if (++n >= SHELF) break;
      }
    });
    return n > 0;
  }
  // Every frame costs by the slime. Beyond MANY in view they are small and are
  // drawn every other frame, so that standing still costs little more than some forty do.
  var MANY = 40,
    SLOWEST = 34;
  var shown = 0,
    drawnAt = 0;

  // Battery saver (data-power on the root element, app/power.js): a few frames
  // a second still look alive, and no frame of the screen is asked for between.
  var SAVER_EVERY = 100;
  function saving() {
    return doc.documentElement.getAttribute('data-power') === 'saver';
  }

  var raf = 0,
    timer = 0;
  // After something happened, every frame of the screen is drawn for so long
  // (ms): the logo's lean takes 700.
  var HELD = 800;
  // Until when, and how long the last picture drawn does at rest.
  var fullUntil = 0,
    holds = 0;
  // A moment held for comparisons is drawn in every frame too: whoever compares
  // reads the canvas in a frame of its own choosing.
  function atFull() {
    return !set.rest || set.time != null || performance.now() < fullUntil;
  }
  /** Draws the next frame of the screen, not waiting for the next one due. */
  function poke() {
    if (!timer) return;
    clearTimeout(timer);
    timer = 0;
    run();
  }
  /**
   * Draws every frame of the screen from now on, for a while.
   * @param {number} [ms]
   */
  function boost(ms) {
    fullUntil = Math.max(fullUntil, performance.now() + (ms || HELD));
    holds = 0;
    poke();
  }
  ['pointermove', 'pointerdown', 'pointerup', 'wheel', 'keydown'].forEach(function (type) {
    window.addEventListener(
      type,
      function () {
        boost();
      },
      { capture: true, passive: true },
    );
  });
  // The time between two frames drawn.
  function pace() {
    if (saving()) return SAVER_EVERY;
    var most = shown > MANY ? Math.min(SLOWEST, shown / 2) : 12;
    return atFull() ? most : Math.max(most, holds);
  }
  // Something is still being prepared or brought back.
  function unfinished(/** @type {boolean} */ bringing) {
    return !checked || P.reading() || recolour.size > 0 || bringing;
  }
  function woken() {
    timer = 0;
    run();
  }
  var LOOK = 100,
    LOOK_CALM = 500;
  // One frame of every canvas in sight, in one step; whether anything shows.
  function drawAll(/** @type {number} */ clock, /** @type {number} */ dt) {
    var drew = false,
      lasting = Infinity;
    shown = 0;
    P.peeks = !atFull() && !saving();
    surfaces.forEach(function (s) {
      if (away(s) || !draw(s, clock, dt)) return;
      drew = true;
      shown += s.shown;
      lasting = Math.min(lasting, s.lasts);
    });
    P.peeks = false;
    holds = drew ? lasting : 0;
    if (drew) stats.frames++;
    return drew;
  }
  // What else moves along with the canvas: it is asked in the frames drawn here and nowhere
  // else, so that the page presents no frame of its own for it.
  var framers = /** @type {Set<(now: number) => void>} */ (new Set());
  /**
   * Calls `fn` in every frame this draws, with the time. Returns the call that stops it.
   * @param {(now: number) => void} fn
   */
  function frames(fn) {
    framers.add(fn);
    return function () {
      framers.delete(fn);
    };
  }
  function tick() {
    raf = 0;
    clearTimeout(timer);
    timer = 0;
    if (doc.hidden) return; // it goes on once the page is shown
    var now = performance.now();
    var clock = /** @type {number} */ (doc.timeline.currentTime);
    handBack();
    var bringing = shelved.size > 0 && bring();
    if (now - checked > (calm ? LOOK_CALM : LOOK)) look(now);
    var every = pace();
    // Half a frame of the screen early is on time.
    var due = P.changed || now - drawnAt >= every - 8;
    var drew = !due && shown > 0;
    if (due) {
      var dt = lastAt ? (clock - lastAt) / 1000 : 0;
      lastAt = clock;
      drawnAt = now;
      P.changed = false;
      drew = drawAll(clock, dt) || drew;
      framers.forEach(function (fn) {
        fn(now);
      });
    }
    P.work();
    next(drew, bringing);
  }
  // Asks for the next frame. With nothing painted it only looks again now and then.
  function next(/** @type {boolean} */ drew, /** @type {boolean} */ bringing) {
    if (raf) return; // asked for meanwhile
    // Between two frames further apart than the screen's no frame is asked for.
    // Wake a full frame early so timer coalescing still catches the target vsync.
    var wait = pace() - (performance.now() - drawnAt);
    if (unfinished(bringing) || (drew && !saving() && wait <= 24)) raf = root.requestAnimationFrame(tick);
    else if (actors.size && !timer) timer = setTimeout(woken, drew ? Math.max(0, wait - 16) : 120);
  }
  /** Asks for the next frame, when there is anything to look after. */
  function run() {
    if (!set.on || doc.hidden || raf || !actors.size) return;
    raf = root.requestAnimationFrame(tick);
  }

  var movedQueued = false;
  // How far the diagram can still be zoomed in, as a factor.
  var room = 1;
  /**
   * The diagram was moved: the canvas follows in the same frame.
   * @param {number} [left] how far it can still be zoomed in, as a factor
   */
  function moved(left) {
    if (left && left < room) steppedAt = performance.now();
    if (left) room = left;
    stir();
    boost();
    surfaces.forEach(function (s) {
      s.moved = true;
    });
    // Back in sight after slimes were handed back there: drawn at once, or
    // their old pictures would show over their drawings for a frame.
    surfaces.forEach(function (s) {
      if (!s.old || away(s)) return;
      s.old = false;
      draw(s, /** @type {number} */ (doc.timeline.currentTime), 0);
    });
    // Also from the slow look of a place that was out of sight.
    if (movedQueued) return;
    if (!raf) {
      run();
      // Saving, that frame may not be due yet: the move is drawn now.
      if (!saving()) return;
    }
    movedQueued = true;
    Promise.resolve().then(function () {
      movedQueued = false;
      drawnAt = performance.now();
      var clock = /** @type {number} */ (doc.timeline.currentTime);
      surfaces.forEach(function (s) {
        if (s.diagram && !away(s)) draw(s, clock, 0);
      });
    });
  }

  // The canvas's own marks, and where the eyes of a drawing look.
  var OWN = ['m-gl', 'm-gl-rest', 'm-gl-wait'],
    LOOKS = 'm-away';
  // The classes of an element but for those, in one order.
  function strip(/** @type {string | null} */ s, /** @type {string[]} */ but) {
    return String(s || '')
      .split(/\s+/)
      .filter(function (c) {
        return c && but.indexOf(c) < 0;
      })
      .sort()
      .join(' ');
  }
  // Whether a change of class is something that happened to the slime. Where
  // its eyes look is told a new drawing too, of which nothing is read yet: it
  // is read as it then is.
  function happened(/** @type {GlActor} */ a, /** @type {MutationRecord} */ r) {
    var fresh = a.state === 'svg' && !a.painting,
      but = fresh ? OWN.concat(LOOKS) : OWN,
      now = /** @type {Element} */ (r.target).getAttribute('class');
    if (strip(r.oldValue, but) !== strip(now, but)) return true;
    if (fresh && strip(r.oldValue, OWN) !== strip(now, OWN)) a.key = null;
    return false;
  }
  function watch(/** @type {GlActor} */ a) {
    var el = a.el;
    // Before the engine asks what of the drawing is under the pointer.
    el.addEventListener(
      'pointerenter',
      function () {
        unshelve(a);
      },
      true,
    );
    a.observer = new MutationObserver(function (records) {
      var wakeFor = 0;
      records.forEach(function (r) {
        if (r.type === 'childList') {
          wakeFor = Math.max(wakeFor, QUIET);
          return;
        }
        var name = r.attributeName;
        if (name === 'class') {
          if (!happened(a, r)) return;
          wakeFor = Math.max(wakeFor, QUIET);
        } else if (r.oldValue !== /** @type {Element} */ (r.target).getAttribute(/** @type {string} */ (name))) {
          wakeFor = Math.max(wakeFor, QUIET_FACE);
        }
      });
      if (wakeFor) {
        a.failed = '';
        wake(a, wakeFor);
      }
    });
    var opts = {
      childList: true,
      subtree: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ['class', 'data-face', 'data-mood', 'data-mood-face', 'data-item', 'data-outfit', 'data-outfit-playing'],
    };
    a.observer.observe(el, opts);
    var p = propsOf(el);
    if (p) watchProps(a, p);
  }
  // A prop under the pointer or in focus lifts: its drawing shows meanwhile.
  function watchProps(/** @type {GlActor} */ a, /** @type {Element} */ p) {
    if (a.props === p) return;
    a.props = p;
    a.observer.observe(p, { attributes: true, attributeOldValue: true, attributeFilter: ['class', 'data-prop-playing'] });
    p.querySelectorAll('button').forEach(function (b) {
      var hold = function () {
        a.held = true;
        wake(a);
      };
      var drop = function () {
        a.held = false;
        wake(a);
      };
      b.addEventListener('pointerenter', hold);
      b.addEventListener('focus', hold);
      b.addEventListener('pointerleave', drop);
      b.addEventListener('blur', drop);
      b.addEventListener(
        'click',
        function () {
          wake(a, 900);
        },
        true,
      );
    });
  }

  // Whether the canvas may have slimes at all now.
  function takes() {
    return set.on && P.supported && !reduce.matches && !!root.Mascots && !!root.Mascots.paint;
  }
  /** Whether the page that makes a slime keeps it off the document and shows it again. */
  function asksBack(/** @type {{ returns?: boolean } | undefined} */ how) {
    return !!(how && how.returns);
  }
  /**
   * Takes a live slime (an element of Mascots.create) on.
   * @param {HTMLElement} el
   * @param {{ returns?: boolean }} [how] returns: a page may keep the node off the document and
   *   show it again: it is painted anew then, as it was, not drawn
   */
  function tend(el, how) {
    if (!el || actors.has(el)) return;
    if (!takes()) {
      // Switched off or under reduced motion: remembered, to be taken up later.
      if (!set.on || reduce.matches) resting.set(el, resting.get(el) || asksBack(how));
      return;
    }
    var a = /** @type {GlActor} */ ({
      el: el,
      gone: 0,
      state: 'svg',
      token: 0,
      quiet: performance.now() + 300,
      surface: null,
      R: null,
      T: null,
      key: null,
      held: false,
      failed: '',
      tooLarge: Infinity,
      after: 0,
      aheadFailed: false,
      res: 0,
      res_now: 0,
      still: 0,
      out: false,
      beside: false,
      beyond: false,
      returns: asksBack(how),
    });
    a.hooks = /** @type {MascotPainted} */ (
      /** @type {Mascots} */ (root.Mascots).paint(el, {
        wake: function () {
          wake(a);
        },
      })
    );
    if (!a.hooks) return;
    actors.set(el, a);
    // Among many it goes to the canvas at once, before its drawing was ever
    // painted: one still in a transition is put off by the reading (moving).
    if (crowded(a)) a.quiet = checked = 0;
    hold(a);
    stir();
    watch(a);
    if (!sweeper) sweeper = setInterval(collect, 2000);
    run();
  }

  /**
   * Lets go of a slime: its drawing is on its own again.
   * @param {HTMLElement} el
   */
  function forget(el) {
    unpark(el);
    var a = actors.get(el);
    if (!a) {
      resting.delete(el);
      return;
    }
    a.observer.disconnect();
    recolour.delete(a);
    unshelve(a);
    give(a);
    P.stopReading(a);
    /** @type {Mascots} */ (root.Mascots).paint(el, null);
    actors.delete(el);
    // Its picture goes now: with nobody left no further frame would clear it.
    // Once for all that are let go together.
    if (a.surface) emptied.add(a.surface);
    if (a.surface && emptied.size === 1)
      Promise.resolve().then(function () {
        emptied.forEach(P.tidy);
        emptied.clear();
      });
  }
  var emptied = /** @type {Set<GlSurface>} */ (new Set());

  var recolour = /** @type {Set<GlActor>} */ (new Set()),
    recolourWait = 0;
  // The picture of a slime in the colours of `theme`, when it is ready: at its
  // size, or out of sight at any.
  function turnedTo(/** @type {GlActor} */ a, /** @type {string | null} */ theme) {
    var twin = /** @type {GlReading} */ (a.R).twin,
      s = /** @type {GlSurface} */ (a.surface);
    if (!twin || twin.theme !== theme) return null;
    return P.textureOf(twin, s, a.res) || (away(s) ? P.anyOf(twin, s) : null);
  }
  /**
   * The page takes the colours of `theme` in this frame, and every slime in
   * view with it: one whose pictures in them are ready (P.ahead) takes those,
   * its covered drawing left out of the page's styling, which it would be most
   * of; one without them is handed back to its drawing, which changes with the
   * page. Those out of view follow, a few each frame. One of a place out of
   * sight takes them too, and stays shelved for the way back. Among many none
   * is handed back: one without them shows its last picture until it is painted
   * anew, for so many drawings at once are what the canvas is there to spare.
   * @param {string | null} theme
   */
  function turn(theme) {
    var changes = /** @type {GlActor[]} */ ([]);
    actors.forEach(function (a) {
      if (a.state === 'gl' && a.R && a.R.theme !== theme) changes.push(a);
    });
    if (!changes.length) return;
    // Looked at before anything is changed, so that the page is laid out once.
    var inView = changes.map(function (a) {
      return !away(/** @type {GlSurface} */ (a.surface)) && seen(a.el.getBoundingClientRect());
    });
    changes.forEach(function (a, i) {
      var surface = /** @type {GlSurface} */ (a.surface),
        T = turnedTo(a, theme);
      if (T) {
        recolour.delete(a);
        a.key = P.keyIn(a, theme);
        P.take(a, /** @type {GlReading} */ (/** @type {GlReading} */ (a.R).twin), T);
        leave(a);
        // Out of sight the canvas holds the old picture until the way back.
        if (away(surface)) surface.old = true;
      } else if (crowded(a)) {
        leave(a);
        stir();
      } else if (inView[i] || away(surface)) wake(a);
      else {
        recolour.add(a);
        recolourWait = 2;
      }
    });
    shelfWait = 2;
    var clock = /** @type {number} */ (doc.timeline.currentTime);
    surfaces.forEach(function (s) {
      if (!away(s)) draw(s, clock, 0);
    });
    run();
  }
  // One that waits among many goes on waiting, held still: only what is under
  // way for it was for the colours the page has left.
  function again(/** @type {GlActor} */ a) {
    a.token++;
    a.key = null;
    a.state = 'svg';
  }
  // Told of the page's colours once they are there; a page that changes them may call turn() just before.
  function all() {
    P.repaint++;
    P.changed = true;
    stir();
    boost();
    actors.forEach(function (a) {
      a.failed = '';
      a.tooLarge = Infinity;
      a.aheadFailed = false;
      if (a.state === 'gl') return;
      if (crowded(a)) again(a);
      else wake(a);
    });
    turn(P.themeNow());
    // The spinners take the new colour in the frame that has it.
    surfaces.forEach(function (s) {
      if (s.diagram && !away(s) && /** @type {HTMLElement} */ (s.host).hasAttribute('data-spun'))
        draw(s, /** @type {number} */ (doc.timeline.currentTime), 0);
    });
    run();
  }
  function handBack() {
    if (!recolour.size || (recolourWait && recolourWait--)) return;
    var began = performance.now();
    for (var a of recolour) {
      recolour.delete(a);
      wake(a);
      if (performance.now() - began > P.SLICE) break;
    }
  }

  /**
   * Changes the settings; returns them.
   * @param {Partial<GlSettings>} [to]
   */
  function tune(to) {
    var was = set.on;
    Object.keys(to || {}).forEach(function (k) {
      if (k in set) /** @type {Record<string, unknown>} */ (set)[k] = /** @type {Record<string, unknown>} */ (to)[k];
    });
    if (was && !set.on) {
      var entries = Array.from(actors.entries());
      entries.forEach(function (entry) {
        forget(entry[0]);
      });
      P.readings.forEach(function (R) {
        R.textures.forEach(P.letGo);
      });
      P.readings.clear();
      P.removeAll();
      entries.forEach(function (entry) {
        resting.set(entry[0], entry[1].returns);
      });
    } else if (set.on && !reduce.matches && resting.size) {
      var back = Array.from(resting.entries());
      resting.clear();
      back.forEach(function (entry) {
        if (entry[0].isConnected) tend(entry[0], entry[1] ? { returns: true } : undefined);
      });
    }
    stir();
    boost(1);
    P.changed = true;
    run();
    return { on: set.on, time: set.time, limit: set.limit, turns: set.turns, rest: set.rest };
  }
  var resting = /** @type {Map<HTMLElement, boolean>} */ (new Map());

  /** What the canvas has and has done, in numbers. */
  function counts() {
    var gl = 0,
      bytes = 0,
      failed = /** @type {string[]} */ ([]),
      parts = 0;
    P.readings.forEach(function (R) {
      R.textures.forEach(function (T) {
        bytes += T.bytes;
      });
    });
    actors.forEach(function (a, el) {
      if (!el.isConnected) return;
      if (a.state === 'gl') {
        gl++;
        parts += /** @type {GlReading} */ (a.R).parts.length;
      }
      if (a.failed) failed.push(a.failed);
    });
    return {
      supported: P.supported,
      slimes: actors.size,
      painted: gl,
      parts: parts,
      textureMB: +(bytes / 1048576).toFixed(1),
      readings: P.readings.size,
      frames: stats.frames,
      every: pace(),
      passes: stats.passes,
      bakes: stats.bakes,
      shelved: shelved.size,
      holdMs: Math.round(stats.holdMs),
      holdMax: +stats.holdMax.toFixed(1),
      repaints: stats.repaints,
      repaintMs: Math.round(stats.repaintMs),
      instances: stats.instances,
      uploads: stats.uploads,
      draws: stats.draws,
      binds: stats.binds,
      punched: stats.punched,
      turns: stats.turns,
      lost: stats.lost,
      failed: failed,
      combined: stats.combined,
      combinedOff: +stats.combinedOff.toFixed(2),
      missed: Object.assign({}, stats.missed),
    };
  }

  // A slime a page keeps off the document (an empty state shown again later) is let go
  // with the rest, which gives its drawing its own movements back. It is looked for until
  // it is on the page again and taken up anew, in the frame it comes in. Only those that
  // asked for it (tend's `returns`), and only so many.
  var parked = /** @type {WeakRef<HTMLElement>[]} */ ([]),
    returning = /** @type {MutationObserver | null} */ (null);
  function park(/** @type {HTMLElement} */ el) {
    if (typeof WeakRef !== 'function' || typeof MutationObserver !== 'function' || parked.length >= 32) return;
    parked.push(new WeakRef(el));
    if (!returning) {
      returning = new MutationObserver(comesBack);
      returning.observe(doc.documentElement, { childList: true, subtree: true });
    }
  }
  function unpark(/** @type {HTMLElement} */ el) {
    if (!parked.length) return;
    parked = parked.filter(function (ref) {
      var one = ref.deref();
      return !!one && one !== el;
    });
    if (!parked.length && returning) {
      returning.disconnect();
      returning = null;
    }
  }
  function comesBack() {
    parked = parked.filter(function (ref) {
      var el = ref.deref();
      if (!el) return false;
      if (!el.isConnected) return true;
      tend(el, { returns: true });
      return false;
    });
    if (!parked.length && returning) {
      returning.disconnect();
      returning = null;
    }
  }

  // Slimes taken off the page are let go. It runs only while there is
  // something to look after.
  var sweeper = 0;
  function collect() {
    actors.forEach(function (a, el) {
      if (el.isConnected) {
        a.gone = 0;
        return;
      }
      if (++a.gone > 1) {
        forget(el);
        if (a.returns) park(el);
      }
    });
    P.prune();
    P.sweep();
    if (!actors.size && !P.readings.size) {
      clearInterval(sweeper);
      sweeper = 0;
    }
  }

  /**
   * Lets go of everything at once, for a page that will show no slime: every
   * slime, every canvas with its context and textures, every reading, and
   * what runs for them. A slime tended later starts from nothing.
   */
  function release() {
    Array.from(actors.keys()).forEach(forget);
    resting.clear();
    parked = [];
    if (returning) {
      returning.disconnect();
      returning = null;
    }
    P.stopReading();
    P.releaseAll();
    P.readings.clear();
    P.sampleCache.clear();
    emptied.clear();
    recolour.clear();
    shelved.clear();
    clearInterval(sweeper);
    clearTimeout(timer);
    if (raf) root.cancelAnimationFrame(raf);
    sweeper = timer = raf = 0;
    lastAt = checked = shown = holds = fullUntil = 0;
  }

  doc.addEventListener('visibilitychange', function () {
    lastAt = 0;
    boost();
    run();
  });
  new MutationObserver(function () {
    P.changed = true;
    run();
  }).observe(doc.documentElement, { attributes: true, attributeFilter: ['data-power'] });
  // The page's colours are part of the pictures.
  new MutationObserver(all).observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (root.matchMedia) {
    var scheme = root.matchMedia('(prefers-color-scheme: light)');
    if (scheme.addEventListener) scheme.addEventListener('change', all);
  }
  if (reduce.addEventListener)
    reduce.addEventListener('change', function () {
      tune({ on: !reduce.matches });
    });

  /** @type {CSSStyleSheet | null} */
  var sheet;
  try {
    sheet = new root.CSSStyleSheet();
    sheet.replaceSync(
      '.mascot.m-gl > svg, .mascot.m-gl + .mo-props > svg { opacity: 0 !important; }' +
        '.mascot.m-gl, .mascot.m-gl *, .mascot.m-gl + .mo-props > svg * { animation: none !important; }' +
        '.mascot.m-gl-wait, .mascot.m-gl-wait *, .mascot.m-gl-wait + .mo-props > svg * { animation-play-state: paused !important; }' +
        '.mascot.m-gl-rest > svg { display: none !important; }' +
        '.m-gl-canvas { position: absolute; left: 0; top: 0; width: 100%; height: 100%; pointer-events: none; }',
    );
    doc.adoptedStyleSheets = doc.adoptedStyleSheets.concat([sheet]);
  } catch {
    P.supported = false;
  }

  /**
   * Takes the spinners of a diagram on; new places are a new `spots`.
   * @param {HTMLElement} host
   * @param {GlSpinners} t
   */
  function spin(host, t) {
    if (spins.get(host) !== t) spins.set(host, t);
    var s = surfaces.get(host);
    if (s) s.moved = true;
    P.changed = true;
    poke();
    run();
  }

  /**
   * A slime comes into the view: its drawing is there for it.
   * @param {Element} el
   */
  function comes(el) {
    var a = actors.get(/** @type {HTMLElement} */ (el));
    if (!a || a.state === 'gl') return;
    stir();
    holdStill(a, performance.now());
    if (a.beside) unshelve(a);
  }

  // The rows of pictures a slime on the canvas was taken into, each with its movement.
  function stripsOf(/** @type {GlActor} */ a, /** @type {GlReading} */ R) {
    return R.parts
      .filter(function (p) {
        return p.frames;
      })
      .map(function (p) {
        var clock = a.clocks[/** @type {GlTrack<string>} */ (p.track).c];
        return [clock.name, /** @type {string[]} */ (p.frames).length, clock.period];
      });
  }
  function clocksNow(/** @type {GlActor} */ a) {
    return a.clocks.map(function (c) {
      return [c.name, c.paused, c.start];
    });
  }
  // The pixels a unit of its box that the picture of one on the canvas holds.
  function holdsOf(/** @type {GlActor} */ a) {
    var T = a.state === 'gl' && a.T;
    return T ? T.res * T.fine : 0;
  }
  /**
   * For checks: how one slime is shown, and the pieces it was taken into.
   * @param {HTMLElement} el
   */
  function shownAs(el) {
    var a = actors.get(el);
    if (!a) return null;
    var R = a.R,
      strips = R ? stripsOf(a, R) : [],
      live = a.state === 'gl' && !!R;
    return {
      state: a.state,
      failed: a.failed,
      stale: P.stale(a),
      ahead: !!(R && R.twin && P.textureOf(R.twin, /** @type {GlSurface} */ (a.surface), a.res)),
      nodes: R ? R.nodes.length : 0,
      parts: R ? R.parts.length : 0,
      frames: strips.length,
      res: a.res,
      holds: holdsOf(a),
      strips: strips,
      pose: live ? P.poseOf(a) : null,
      clocks: live ? clocksNow(a) : null,
    };
  }
  /**
   * For checks: the spinners painted in a diagram, their places in its px and how far they are turned.
   * @param {HTMLElement} host
   */
  function spun(host) {
    var s = surfaces.get(host);
    return s && host.hasAttribute('data-spun') && s.spots ? { spots: Array.from(s.spots), angle: s.angle, tint: s.tint } : null;
  }

  P.hide = hide;
  P.unhold = unhold;
  P.crowded = crowded;
  P.stir = stir;
  P.soon = soon;
  P.give = give;
  P.run = run;
  P.poke = poke;
  P.boost = boost;
  P.forget = forget;

  root.MascotGL = {
    spin: spin,
    tend: tend,
    frames: frames,
    crowd: crowd,
    comes: comes,
    forget: forget,
    release: release,
    tune: tune,
    moved: moved,
    turn: turn,
    state: counts,
    spun: spun,
    of: shownAs,
  };
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
