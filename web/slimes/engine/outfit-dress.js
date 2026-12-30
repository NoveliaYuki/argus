/*
 * A dressed mascot on the page (part of MascotOutfits, see outfits.js): the
 * worn parts in its drawing, the props' layer and buttons beside it, their
 * style rules and what the switches show.
 */
(function (root) {
  'use strict';
  var P = (root.OutfitParts = root.OutfitParts || /** @type {OutfitParts} */ ({}));
  var CLASS = P.CLASS,
    CX = P.CX,
    M = P.M,
    NAME = P.NAME,
    OUTFITS = P.OUTFITS,
    TRANSFORM = P.TRANSFORM,
    defOf = P.defOf,
    effectsOf = P.effectsOf,
    fixed = P.fixed,
    num = P.num,
    originOf = P.originOf,
    partsOf = P.partsOf,
    propDefs = P.propDefs,
    pt = P.pt,
    switchesOf = P.switchesOf;

  // The props' buttons: their place, when they show and how a prop shows
  // that it can be clicked, as style rules made from the pack's numbers.
  var ruleSheet = /** @type {CSSStyleSheet | null} */ (null);

  // A list of exactly `n` numbers of the pack, or null.
  function numbers(/** @type {unknown} */ list, /** @type {number} */ n) {
    return Array.isArray(list) && list.length === n
      ? list.map(function (/** @type {unknown} */ v) {
          return num(v, 0);
        })
      : null;
  }

  function boxRule(/** @type {string} */ sel, /** @type {number[]} */ h) {
    return (
      sel +
      ' { left: calc(' +
      h[0] +
      ' / 120 * 100%); top: calc(' +
      h[1] +
      ' / 120 * 100%); width: calc(' +
      h[2] +
      ' / 120 * 100%); height: calc(' +
      h[3] +
      ' / 120 * 100%); }'
    );
  }

  // An optional outline for the button's on state (points in box units,
  // within the hit rectangle), as the points of a clip-path in per cent of
  // that rectangle: an open umbrella is a canopy and a thin handle, not a
  // rectangle that would cover the head. Null when the pack gives none.
  function outlineOf(/** @type {OutfitPropDef} */ d, /** @type {number[]} */ hit) {
    var shape =
      Array.isArray(d.hitShape) && d.hitShape.length >= 3
        ? d.hitShape.map(function (/** @type {unknown} */ q) {
            return Array.isArray(q) ? [num(q[0], 0), num(q[1], 0)] : null;
          })
        : null;
    if (!shape || !shape.every(Boolean) || !(hit[2] > 0 && hit[3] > 0)) return null;
    return /** @type {number[][]} */ (shape)
      .map(function (q) {
        return fixed(((q[0] - hit[0]) / hit[2]) * 100) + '% ' + fixed(((q[1] - hit[1]) / hit[3]) * 100) + '%';
      })
      .join(', ');
  }

  // Where a prop's button lies and when it shows.
  function buttonRules(/** @type {string[]} */ rules, /** @type {string} */ n, /** @type {OutfitPropDef} */ d) {
    var hit = numbers(d.hit, 4);
    if (!hit) return;
    rules.push(boxRule('.mo-btn-' + n, hit));
    rules.push('.mo-props[data-outfit="' + d.outfit + '"]:not([data-outfit-playing]) .mo-btn-' + n + ' { display: block; }');
    // A switch may have its button elsewhere while it is off (an umbrella at
    // the slime's side, closed; over its head, open).
    var off = d.switch ? numbers(d.hitOff, 4) : null;
    if (off) rules.push(boxRule('.mo-props[data-switch-' + n + '="off"] .mo-btn-' + n, off));
    var outline = outlineOf(d, hit);
    if (outline === null) return;
    rules.push('.mo-btn-' + n + ' { clip-path: polygon(' + outline + '); }');
    if (off) rules.push('.mo-props[data-switch-' + n + '="off"] .mo-btn-' + n + ' { clip-path: none; }');
  }

  // How a prop shows, under the pointer, that it can be clicked.
  function hoverRules(/** @type {string[]} */ rules, /** @type {string} */ n, /** @type {OutfitPropDef} */ d) {
    if (!d.hover || !NAME.test(d.part || '')) return;
    if (typeof d.hover.transform !== 'string' || !TRANSFORM.test(d.hover.transform)) return;
    var o = pt(d.hover.origin, originOf(d.outfit + '.' + d.part)),
      target = '.mo-props .mo-' + d.outfit + '-' + d.part;
    rules.push(target + ' { transform-origin: ' + fixed(o[0]) + 'px ' + fixed(o[1]) + 'px; transition: transform .15s ease; }');
    // (Not while a drink is carried: it goes to the mouth from its place.)
    rules.push(
      '.mo-props:not(.mo-drinking):has(.mo-btn-' +
        n +
        ':hover, .mo-btn-' +
        n +
        ':focus-visible) .mo-' +
        d.outfit +
        '-' +
        d.part +
        ' { transform: ' +
        d.hover.transform +
        '; }',
    );
  }

  /** Makes the props' buttons' style rules from the pack's numbers. */
  function themeRules() {
    var rules = /** @type {string[]} */ ([]),
      p = propDefs();
    Object.keys(p).forEach(function (n) {
      buttonRules(rules, n, p[n]);
      hoverRules(rules, n, p[n]);
    });
    var doc = root.document;
    if (!doc) return;
    try {
      if (!ruleSheet) {
        ruleSheet = new root.CSSStyleSheet();
        doc.adoptedStyleSheets = doc.adoptedStyleSheets.concat([ruleSheet]);
      }
      ruleSheet.replaceSync(rules.join('\n'));
    } catch {
      ruleSheet = null;
    }
  }

  /** The record of every dressed mascot, by its element. */
  var state = /** @type {WeakMap<Element, OutfitDressed>} */ (new WeakMap());

  function svgOf(/** @type {HTMLElement} */ el) {
    return el.querySelector('svg');
  }

  function art(/** @type {OutfitDressed} */ st, /** @type {OutfitPartDef} */ q, /** @type {string} */ key) {
    return M && M.drawing ? M.drawing(q.drawing, st.p + '-' + key) : '';
  }

  // The groups of every outfit's parts of one layer, then the effects of it.
  function partsMarkup(/** @type {OutfitDressed} */ st, /** @type {'worn' | 'props'} */ layer) {
    var s = '';
    OUTFITS.forEach(function (o) {
      s += '<g class="mo-outfit mo-o-' + o + '">';
      partsOf(o, layer).forEach(function (q) {
        s +=
          '<g class="mo-part mo-' +
          o +
          '-' +
          q.name +
          '" data-part="' +
          o +
          '.' +
          q.name +
          '"><g class="mo-idle mo-idle-' +
          q.name +
          '">' +
          art(st, q, o + '-' + q.name) +
          '</g></g>';
      });
      s += '</g>';
    });
    effectsOf(layer).forEach(function (e) {
      s += '<g class="mo-part mo-fx" data-part="fx.' + e.name + '">' + art(st, e, 'fx-' + e.name) + '</g>';
    });
    return s;
  }

  /**
   * Draws the worn parts into the mascot's drawing (after the body and its
   * face, before what it wears) and wraps its jump group in a group of its
   * own that the transitions may move (a stretch, a shiver) without touching
   * the mascot's own motion.
   */
  function inject(/** @type {OutfitDressed} */ st) {
    var svg = svgOf(st.el);
    if (!svg) return;
    var bob = svg.querySelector('.m-bob'),
      jelly = svg.querySelector('.m-jelly'),
      jump = svg.querySelector('.m-jump');
    if (!bob || !jelly || !jump) return;
    var ns = 'http://www.w3.org/2000/svg';
    var g = /** @type {SVGGElement} */ (root.document.createElementNS(ns, 'g'));
    g.setAttribute('class', 'mo-worn');
    g.innerHTML = partsMarkup(st, 'worn');
    bob.insertBefore(g, jelly.nextSibling);
    var act = /** @type {SVGGElement} */ (root.document.createElementNS(ns, 'g'));
    act.setAttribute('class', 'mo-act mo-part');
    act.setAttribute('data-part', 'act');
    /** @type {Node} */ (jump.parentNode).insertBefore(act, jump);
    act.appendChild(jump);
    turningPoints(g);
    var ao = originOf('act');
    act.style.setProperty('transform-origin', ao[0] + 'px ' + ao[1] + 'px');
    st.worn = g;
    st.act = act;
    markWorn(st);
  }

  // Each moving part turns and scales about its own point of the box (its
  // origin; a prop's click moves parts about the points it names), set
  // once on the node, so the keyframes animate nothing but transform and
  // opacity.
  function turningPoints(/** @type {Element} */ container) {
    var set = function (/** @type {HTMLElement | SVGElement} */ n, /** @type {number[]} */ or) {
      n.style.setProperty('transform-origin', fixed(or[0]) + 'px ' + fixed(or[1]) + 'px');
    };
    Array.prototype.forEach.call(container.querySelectorAll('.mo-part[data-part]'), function (/** @type {SVGElement} */ n) {
      set(n, originOf(n.getAttribute('data-part')));
    });
    var p = propDefs();
    Object.keys(p).forEach(function (name) {
      var origins = /** @type {Record<string, unknown>} */ (p[name].origins && typeof p[name].origins === 'object' ? p[name].origins : {});
      Object.keys(origins).forEach(function (cls) {
        if (!CLASS.test(cls)) return;
        Array.prototype.forEach.call(
          container.querySelectorAll('.mo-o-' + p[name].outfit + ' .' + cls),
          function (/** @type {SVGElement} */ n) {
            set(n, pt(origins[cls], [CX, 66]));
          },
        );
      });
    });
  }

  /** The props' layer of a mascot: their drawings and buttons. */
  function propLayer(/** @type {OutfitDressed} */ st) {
    var doc = root.document;
    var layer = doc.createElement('div');
    layer.className = 'mo-props';
    var s = '<svg class="mo-props-svg" viewBox="0 0 120 120" aria-hidden="true" focusable="false">';
    layer.innerHTML = s + partsMarkup(st, 'props') + '</svg>';
    turningPoints(layer);
    var p = propDefs();
    Object.keys(p).forEach(function (name) {
      var b = doc.createElement('button');
      b.type = 'button';
      b.className = 'mo-btn mo-btn-' + name;
      b.setAttribute('data-prop', name);
      tip(st, b, String(p[name].tip || name));
      b.addEventListener('click', function (e) {
        // The prop's own click: never the slime's (it is a sibling, so
        // the event never reaches the mascot; nothing further up either).
        e.stopPropagation();
        P.poke(st.el, name);
      });
      layer.appendChild(b);
    });
    return layer;
  }

  // The pointer is told the thing's name alone ("Lamp", of "Lamp: click to
  // switch it off"); the whole text stays the label a screen reader reads.
  function tip(/** @type {OutfitDressed} */ st, /** @type {HTMLElement} */ b, /** @type {string} */ text) {
    var name = text.split(':')[0];
    b.setAttribute('aria-label', text);
    if (st.opts.tips === 'data') b.setAttribute('data-tip', name);
    else b.title = name;
  }

  /**
   * The worn parts of the outfit at rest are part of the slime for its hover
   * and click (mascot-pointer.js hit-tests .m-worn); the mascot's cached
   * shapes are dropped so the change counts at once.
   */
  function markWorn(/** @type {OutfitDressed} */ st) {
    if (!st.worn) return;
    var cur = st.current;
    st.worn.querySelectorAll('.mo-outfit').forEach(function (g) {
      g.classList.toggle('m-worn', !st.playing && g.classList.contains('mo-o-' + cur));
    });
    var size = st.el.style.getPropertyValue('--m-size');
    if (M && M.setSize) M.setSize(st.el, size || null);
  }

  /** Lays the props' layer over the mascot's box. */
  function place(/** @type {OutfitDressed} */ st) {
    var el = st.el,
      l = st.layer.style;
    l.setProperty('--mo-x', el.offsetLeft + 'px');
    l.setProperty('--mo-y', el.offsetTop + 'px');
    l.setProperty('--mo-w', el.offsetWidth + 'px');
    l.setProperty('--mo-h', el.offsetHeight + 'px');
  }

  /** Sets or removes an attribute on the mascot and its props' layer alike. */
  function setAttr(/** @type {OutfitDressed} */ st, /** @type {string} */ name, /** @type {string | null} */ value) {
    [st.el, st.layer].forEach(function (n) {
      if (value == null) n.removeAttribute(name);
      else n.setAttribute(name, value);
    });
  }

  /**
   * The node a step moves: a part of the worn drawing or of the props, or the
   * body.
   */
  function partNode(/** @type {OutfitDressed} */ st, /** @type {string} */ key) {
    if (key === 'act') return st.act;
    var sel = '[data-part="' + key + '"]';
    return (st.worn && st.worn.querySelector(sel)) || st.layer.querySelector(sel);
  }

  /** An animation of nothing that calls `done` after `ms` at `rate`. */
  function clock(/** @type {number} */ ms, /** @type {number} */ rate, /** @type {() => void} */ done) {
    var a = new root.Animation(new root.KeyframeEffect(null, null, { duration: Math.max(1, ms) }), root.document.timeline);
    a.onfinish = done;
    a.playbackRate = rate;
    a.play();
    return a;
  }

  /** A switch's state now. */
  function switchState(/** @type {OutfitDressed} */ st, /** @type {string} */ name) {
    return st.off[name] ? 'off' : 'on';
  }

  /** Whether a part that shows only in one state of a switch is hidden now. */
  function hiddenBySwitch(/** @type {OutfitDressed} */ st, /** @type {string} */ key) {
    var d = defOf(key);
    return !!(d && d.switch && (d.when === 'on' || d.when === 'off') && switchState(st, d.switch) !== d.when);
  }

  /**
   * Marks each switch of the outfits shown; `leaving` keeps the state of the
   * outfit a transition leaves.
   */
  function markSwitches(/** @type {OutfitDressed} */ st, /** @type {string[]} */ outfits, /** @type {string | null} */ leaving) {
    var p = propDefs();
    switchesOf().forEach(function (n) {
      var o = p[n].outfit;
      setAttr(
        st,
        'data-switch-' + n,
        outfits.indexOf(o) < 0 ? null : st.off[n] && o === leaving ? 'off' : st.off[n] && o === st.current ? 'off' : 'on',
      );
    });
  }

  /** Puts each switch's tooltip and pressed state on its button. */
  function switchTips(/** @type {OutfitDressed} */ st) {
    var p = propDefs();
    switchesOf().forEach(function (n) {
      var b = st.layer && st.layer.querySelector('.mo-btn-' + n);
      if (!b) return;
      tip(st, b, String(st.off[n] ? p[n].tipOff || p[n].tip || n : p[n].tip || n));
      b.setAttribute('aria-pressed', st.off[n] ? 'false' : 'true');
    });
  }

  /** Every part of one outfit drawn on the mascot and in its layer. */
  function allParts(/** @type {OutfitDressed} */ st, /** @type {string} */ outfit) {
    var out = /** @type {string[]} */ ([]);
    [st.worn, st.layer].forEach(function (c) {
      if (!c) return;
      c.querySelectorAll('.mo-o-' + outfit + ' > [data-part]').forEach(function (n) {
        out.push(/** @type {string} */ (n.getAttribute('data-part')));
      });
    });
    return out;
  }

  Object.assign(P, {
    allParts: allParts,
    clock: clock,
    hiddenBySwitch: hiddenBySwitch,
    inject: inject,
    markSwitches: markSwitches,
    markWorn: markWorn,
    partNode: partNode,
    place: place,
    propLayer: propLayer,
    setAttr: setAttr,
    state: state,
    switchState: switchState,
    switchTips: switchTips,
    themeRules: themeRules,
  });
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
