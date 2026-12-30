/* Picture-based parts of theme packs (docs/THEMES.md "Items made of
 * pictures"). A part given as `pictures` is drawn from sprite sheets: one
 * nested <svg> clips one frame out of the sheet of the clip that plays, and
 * this script moves the sheet. Nothing here comes from the pack but numbers
 * and file names the program already checked.
 *
 * Clips play on the slime's states: asleep (the `sleep` loop) and the pointer
 * on the slime or a working bot (it wakes: `wake`, then `idle` or `fly`; then
 * back to rest: `land`). The clips are joined
 * by poses: a loop holds a pose, a clip that plays once leads from one pose
 * to another, so the picture never jumps: a clip starts only from the pose
 * its entry frame shows (a loop is left at one of its exit frames).
 *
 * It plays only while the page is visible and the picture is on screen, and
 * under reduced motion it shows the first frame of `sleep` and nothing else.
 */
(function (root) {
  'use strict';
  var doc = root.document;
  if (!doc) return;

  /** @typedef {{ sheet: string, frames: number, cols: number, reverse?: boolean, loop?: boolean, pose?: string, from?: string, to?: string, exit?: number[], fps?: number, breathe?: boolean }} Clip */
  /** @typedef {{ frame: number[], size: number[], at: number[], anchor?: number[], fps?: number, clips: Record<string, Clip> }} PictureSet the pictures of one part, as the pack has them */
  /** @typedef {{ el: HTMLElement, node: SVGSVGElement, set: PictureSet, breath: Element | null, visible: boolean, images: Record<string, Element>, name: string, pos: number, idx: number, shown: string, pose?: string }} Running a picture on the page */
  /** @typedef {{ pose: string | undefined, loop: string }} Want */

  var ids = /** @type {WeakMap<PictureSet, number>} */ (new WeakMap()),
    byId = /** @type {Map<number, PictureSet>} */ (new Map()),
    nextId = 0;
  var live = /** @type {Set<Running>} */ (new Set());
  var reduceQuery = root.matchMedia
    ? root.matchMedia('(prefers-reduced-motion: reduce)')
    : { matches: false, addEventListener: function () {} };
  var frameReq = 0,
    last = 0;
  var observer =
    typeof root.IntersectionObserver === 'function'
      ? new root.IntersectionObserver(function (entries) {
          entries.forEach(function (e) {
            live.forEach(function (r) {
              if (r.node === e.target) r.visible = e.isIntersecting;
            });
          });
          ensure();
        })
      : null;

  function num(/** @type {unknown} */ v, /** @type {number} */ d) {
    v = Number(v);
    return isFinite(/** @type {number} */ (v)) ? /** @type {number} */ (v) : d;
  }
  function fx(/** @type {number} */ v) {
    return String(Math.round(v * 1000) / 1000);
  }
  /** @returns {Partial<Mascots>} */
  function Mascots() {
    return root.Mascots || {};
  }

  // The cell of a frame in its sheet.
  function cellOf(/** @type {PictureSet} */ set, /** @type {Clip} */ clip, /** @type {number} */ i) {
    var f = clip.reverse ? clip.frames - 1 - i : i,
      cols = clip.cols > 0 ? clip.cols : clip.frames;
    return { x: (f % cols) * set.frame[0], y: Math.floor(f / cols) * set.frame[1] };
  }
  function sheetSize(/** @type {PictureSet} */ set, /** @type {Clip} */ clip) {
    var cols = clip.cols > 0 ? clip.cols : clip.frames;
    return { w: cols * set.frame[0], h: Math.ceil(clip.frames / cols) * set.frame[1] };
  }
  function url(/** @type {string} */ sheet) {
    var m = Mascots(),
      base = m.themeBase ? m.themeBase() : '',
      t = m.themeData ? m.themeData() : null;
    return (base || '') + 'pics/' + encodeURI(sheet) + '?v=' + encodeURIComponent(String((t && t.id) || ''));
  }
  function restClip(/** @type {PictureSet} */ set) {
    return set.clips.sleep || set.clips[Object.keys(set.clips)[0]];
  }

  // The set's own number, by which a drawn picture finds it again.
  function idOf(/** @type {PictureSet} */ set) {
    var id = ids.get(set);
    if (!id) {
      id = ++nextId;
      ids.set(set, id);
      byId.set(id, set);
    }
    return id;
  }

  // One image per sheet of the set, the rest clip's first frame showing.
  function sheetImages(/** @type {PictureSet} */ set) {
    var rest = restClip(set),
      seen = /** @type {Record<string, boolean>} */ ({}),
      imgs = '';
    Object.keys(set.clips)
      .sort()
      .forEach(function (n) {
        var c = set.clips[n];
        if (!c || seen[c.sheet]) return;
        seen[c.sheet] = true;
        var sz = sheetSize(set, c),
          shown = c.sheet === rest.sheet,
          cell = shown ? cellOf(set, rest, 0) : { x: 0, y: 0 };
        imgs +=
          '<image class="m-pic-sheet" data-sheet="' +
          String(c.sheet).replace(/[^A-Za-z0-9._@/-]/g, '') +
          '" href="' +
          url(c.sheet).replace(/"/g, '') +
          '" x="' +
          -cell.x +
          '" y="' +
          -cell.y +
          '" width="' +
          sz.w +
          '" height="' +
          sz.h +
          '" preserveAspectRatio="none"' +
          (shown ? '' : ' visibility="hidden"') +
          '/>';
      });
    return imgs;
  }

  // Whether `v` is a finite number above `least`.
  function above(/** @type {unknown} */ v, /** @type {number} */ least) {
    return typeof v === 'number' && isFinite(v) && v > least;
  }
  function pairAbove(/** @type {unknown} */ list, /** @type {number} */ least) {
    return Array.isArray(list) && above(list[0], least) && above(list[1], least);
  }

  // Whether every clip has frames, and there is one.
  function playable(/** @type {PictureSet['clips']} */ clips) {
    var names = Object.keys(clips || {});
    return (
      names.length > 0 &&
      names.every(function (n) {
        var c = clips[n];
        return !!c && above(c.frames, 0) && (c.cols == null || above(c.cols, -1));
      })
    );
  }

  // Whether a part has pictures with every number a drawing needs.
  function drawable(/** @type {PictureSet} */ set) {
    return (
      pairAbove(set.frame, 0) &&
      pairAbove(set.size, 0) &&
      pairAbove(set.at, -Infinity) &&
      (set.anchor == null || pairAbove(set.anchor, -Infinity)) &&
      playable(set.clips)
    );
  }

  /**
   * The markup of a part's pictures, to be placed where its drawing would be:
   * the sleep clip's first frame showing, every sheet loading.
   * @param {{ pictures?: PictureSet }} part
   */
  function markup(part) {
    var set = part && part.pictures;
    if (!set || !drawable(set)) return '';
    var id = idOf(set);
    var an = Array.isArray(set.anchor) ? set.anchor : [0.5, 0.5];
    var w = num(set.size[0], 1),
      h = num(set.size[1], 1);
    var x = num(set.at[0], 0) - num(an[0], 0.5) * w,
      y = num(set.at[1], 0) - num(an[1], 0.5) * h;
    // (a clip with `breathe` swells its still frame a hair about the picture's bottom middle: the
    // group m-pic-breathe, turned on by its class m-pic-on)
    return (
      '<g class="m-pic-breathe" style="transform-origin:' +
      fx(x + w / 2) +
      'px ' +
      fx(y + h) +
      'px"><svg class="m-pic" data-pic="' +
      id +
      '" data-hit="no" x="' +
      fx(x) +
      '" y="' +
      fx(y) +
      '" width="' +
      fx(w) +
      '" height="' +
      fx(h) +
      '" viewBox="0 0 ' +
      num(set.frame[0], 1) +
      ' ' +
      num(set.frame[1], 1) +
      '" overflow="hidden">' +
      sheetImages(set) +
      '</svg></g>'
    );
  }

  // The shortest chain of once-clips from one pose to another: its first
  // clip's name, or null.
  function firstStep(/** @type {PictureSet} */ set, /** @type {string | undefined} */ from, /** @type {string | undefined} */ to) {
    var seen = /** @type {Record<string, boolean>} */ ({}),
      queue = [{ pose: from, first: /** @type {string | null} */ (null) }];
    seen[/** @type {string} */ (from)] = true;
    while (queue.length) {
      var q = /** @type {{ pose: string | undefined, first: string | null }} */ (queue.shift());
      if (q.pose === to) return q.first;
      Object.keys(set.clips)
        .sort()
        .forEach(function (n) {
          var c = set.clips[n];
          if (c.loop || c.from !== q.pose || seen[/** @type {string} */ (c.to)]) return;
          seen[/** @type {string} */ (c.to)] = true;
          queue.push({ pose: c.to, first: q.first || n });
        });
    }
    return null;
  }

  /** Takes up the pictures an element draws now, in place of those it had. */
  function attach(/** @type {HTMLElement} */ el) {
    live.forEach(function (r) {
      if (r.el === el) untrack(r);
    });
    var nodes = el.querySelectorAll ? el.querySelectorAll('svg.m-pic') : /** @type {SVGSVGElement[]} */ ([]);
    for (var i = 0; i < nodes.length; i++) {
      var node = /** @type {SVGSVGElement} */ (nodes[i]),
        set = byId.get(Number(node.getAttribute('data-pic')));
      if (!set) continue;
      var rest = restClip(set),
        r = /** @type {Running} */ ({
          el: el,
          node: node,
          set: set,
          breath: node.parentNode,
          visible: true,
          images: {},
          name: set.clips.sleep ? 'sleep' : Object.keys(set.clips).sort()[0],
          pos: 0,
          idx: 0,
          shown: '',
        });
      var imgs = node.querySelectorAll('image');
      for (var j = 0; j < imgs.length; j++) r.images[/** @type {string} */ (imgs[j].getAttribute('data-sheet'))] = imgs[j];
      r.pose = rest.loop ? rest.pose : rest.to;
      live.add(r);
      if (observer) observer.observe(node);
    }
    ensure();
  }

  function untrack(/** @type {Running} */ r) {
    live.delete(r);
    if (observer) observer.unobserve(r.node);
  }

  /** Lets go of an element's pictures (it is destroyed). */
  function detach(/** @type {Element} */ el) {
    live.forEach(function (r) {
      if (r.el === el) untrack(r);
    });
    if (!live.size && frameReq) {
      root.cancelAnimationFrame(frameReq);
      frameReq = last = 0;
    }
  }

  function show(/** @type {Running} */ r, /** @type {string} */ name, /** @type {number} */ idx) {
    var c = r.set.clips[name],
      key = name + ':' + idx;
    if (r.shown === key) return;
    r.shown = key;
    if (r.breath) r.breath.classList.toggle('m-pic-on', !!c.breathe);
    var cell = cellOf(r.set, c, idx),
      img = r.images[c.sheet];
    Object.keys(r.images).forEach(function (s) {
      r.images[s].setAttribute('visibility', s === c.sheet ? 'visible' : 'hidden');
    });
    if (img) {
      img.setAttribute('x', String(-cell.x));
      img.setAttribute('y', String(-cell.y));
    }
  }

  // The set's `peek` loop: a pose of its own, reached by once-clips, that the
  // pointer alone wakes it to (it lifts its head and looks, and the item then
  // never spreads its wings, working or not).
  function peekOf(/** @type {PictureSet} */ set) {
    var c = set.clips.peek;
    return c && c.loop ? c : null;
  }

  // The loop an awake picture plays.
  function idleOf(/** @type {PictureSet} */ set) {
    return set.clips.idle && set.clips.idle.loop ? 'idle' : 'fly';
  }

  // The pose and loop the slime's state asks for now. The pointer wakes it,
  // and so does a working bot, unless the set has a `peek` loop.
  /** @returns {Want} */
  function wantOf(/** @type {Running} */ r) {
    var set = r.set,
      el = r.el;
    var sleep = set.clips.sleep,
      fly = set.clips.fly;
    if (!sleep || !fly) return { pose: r.pose, loop: r.name };
    var idle = idleOf(set);
    var hovered = el.classList.contains('m-over');
    var peek = peekOf(set);
    var working = !peek && el.getAttribute('data-mood') === 'working';
    if (hovered && !working && peek) return { pose: peek.pose, loop: 'peek' };
    var awake = hovered || working;
    return awake ? { pose: fly.pose, loop: idle } : { pose: sleep.pose, loop: 'sleep' };
  }

  // The once-clip that is another's reverse: the same sheet played the other way, leading back.
  function reverseOf(/** @type {PictureSet} */ set, /** @type {Clip} */ c) {
    var out = /** @type {string | null} */ (null);
    Object.keys(set.clips)
      .sort()
      .forEach(function (n) {
        var d = set.clips[n];
        if (
          !out &&
          !d.loop &&
          d !== c &&
          d.sheet === c.sheet &&
          !!d.reverse !== !!c.reverse &&
          d.from === c.to &&
          d.to === c.from &&
          d.frames === c.frames
        )
          out = n;
      });
    return out;
  }

  // Starts the clip that goes on from a pose toward what is wanted.
  function begin(/** @type {Running} */ r, /** @type {Want} */ want) {
    var set = r.set;
    var name = r.pose === want.pose ? want.loop : firstStep(set, r.pose, want.pose);
    if (!name || !set.clips[name]) name = want.loop;
    r.name = name;
    r.pos = 0;
    r.idx = 0;
  }

  var FIRST_FRAME = [0],
    NO_EXIT = /** @type {number[]} */ ([]);

  // The frames a loop may be left at; a clip that plays once has none.
  function exitsOf(/** @type {Clip} */ c) {
    if (!c.loop) return NO_EXIT;
    return c.exit && c.exit.length ? c.exit : FIRST_FRAME;
  }

  // Whether a loop is no longer what is wanted.
  function leaving(/** @type {Running} */ r, /** @type {Clip} */ c, /** @type {Want} */ want) {
    return c.loop && (want.pose !== c.pose || want.loop !== r.name);
  }

  // Goes on from the pose a clip leads to, toward what is wanted; returns the
  // clip that now plays.
  function follow(/** @type {Running} */ r, /** @type {string | undefined} */ pose, /** @type {Want} */ want) {
    r.pose = pose;
    begin(r, want);
    return r.set.clips[r.name];
  }

  // A clip that plays once and is turned back before its end (the pointer
  // leaves while it wakes, or comes back while it settles) is played backwards
  // from where it is, by the clip that is its reverse (the same sheet the other
  // way), so nothing restarts or jumps. Returns the clip that now plays.
  function turnBack(/** @type {Running} */ r, /** @type {Clip} */ c, /** @type {Want} */ want) {
    if (c.loop || want.pose !== c.from || want.pose === c.to) return c;
    var name = reverseOf(r.set, c);
    if (!name) return c;
    var n = c.frames,
      was = Math.min(r.idx, n - 1),
      back = r.set.clips[name];
    r.name = name;
    r.idx = Math.max(0, Math.min(n - 1, n - 1 - was));
    r.pos = r.idx + (r.pos - Math.floor(r.pos));
    r.pose = back.from;
    return back;
  }

  // Moves frame by frame to where the clip's time is, going on to the next clip
  // at the end of one that plays once or at a loop's exit. Returns the clip
  // that now plays.
  function advance(/** @type {Running} */ r, /** @type {Clip} */ c, /** @type {Want} */ want, /** @type {number[]} */ exits) {
    var to = Math.floor(r.pos),
      n = c.frames;
    while (r.idx < to) {
      r.idx++;
      // A clip that played once is over: its pose is where it led.
      if (!c.loop && r.idx >= n) return follow(r, c.to, want);
      if (leaving(r, c, want) && exits.indexOf(r.idx % n) >= 0) return follow(r, c.pose, want);
    }
    return c;
  }

  function step(/** @type {Running} */ r, /** @type {number} */ dt) {
    var set = r.set,
      c = set.clips[r.name];
    if (!c) return;
    var want = wantOf(r);
    c = turnBack(r, c, want);
    // (The exits of the clip playing now hold for this frame, also past a change of clip.)
    var exits = exitsOf(c);
    if (leaving(r, c, want) && exits.indexOf(r.idx % c.frames) >= 0) c = follow(r, c.pose, want);
    // (The format allows 1 to 60 frames a second, docs/THEMES.md: more would hold the page in the loop below.)
    r.pos += dt * Math.min(60, num(c.fps, num(set.fps, 12)));
    c = advance(r, c, want, exits);
    var n = c.frames;
    if (c.loop && r.pos >= n) {
      r.pos %= n;
      r.idx = Math.floor(r.pos);
    }
    show(r, r.name, Math.min(r.idx, n - 1));
  }

  function staticFrame(/** @type {Running} */ r) {
    var rest = restClip(r.set),
      name = r.set.clips.sleep ? 'sleep' : Object.keys(r.set.clips).sort()[0];
    r.name = name;
    r.pos = 0;
    r.idx = 0;
    r.pose = rest.loop ? rest.pose : rest.to;
    show(r, name, 0);
  }

  function tick(/** @type {number} */ now) {
    frameReq = 0;
    var dt = last ? Math.min(saving() ? 0.25 : 0.1, (now - last) / 1000) : 0;
    last = now;
    var visible = 0;
    live.forEach(function (r) {
      if (!r.node.isConnected) {
        untrack(r);
        return;
      }
      if (reduceQuery.matches) {
        staticFrame(r);
        return;
      }
      if (!r.visible) return;
      visible++;
      step(r, dt);
    });
    if (visible && !doc.hidden) next();
    else last = 0;
  }

  // Battery saver (data-power on the root element, app/power.js): the clips play
  // at their own speed, drawn about eight times a second.
  var resting = 0;
  function saving() {
    return doc.documentElement.getAttribute('data-power') === 'saver';
  }
  function next() {
    if (!saving()) {
      frameReq = root.requestAnimationFrame(tick);
      return;
    }
    resting = setTimeout(function () {
      resting = 0;
      frameReq = root.requestAnimationFrame(tick);
    }, 110);
  }

  function ensure() {
    if (!frameReq && !resting && live.size && !doc.hidden && root.requestAnimationFrame) frameReq = root.requestAnimationFrame(tick);
  }
  doc.addEventListener('visibilitychange', function () {
    last = 0;
    ensure();
  });
  if (reduceQuery.addEventListener)
    reduceQuery.addEventListener('change', function () {
      last = 0;
      ensure();
    });

  root.MascotPictures = {
    markup: markup,
    attach: attach,
    detach: detach,
    /** For checks: what each picture of an element plays now. */
    state: function (/** @type {Element} */ el) {
      var out = /** @type {ReturnType<MascotPictures['state']>} */ ([]);
      live.forEach(function (r) {
        if (r.el === el)
          out.push({
            clip: r.name,
            frame: Math.min(r.idx, r.set.clips[r.name].frames - 1),
            pose: r.pose,
            visible: r.visible,
            shown: r.shown,
          });
      });
      return out;
    },
    /** Whether anything is playing (the loop runs). */
    running: function () {
      return !!(frameReq || resting);
    },
  };
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
