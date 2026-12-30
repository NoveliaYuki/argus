/*
 * The theme pack (docs/THEMES.md; part of Mascots, see mascots.js): the one
 * in use, the style rules made of the motion it declares, and the looks its
 * items make.
 */
(function (root) {
  'use strict';
  var P = (root.MascotParts = root.MascotParts || /** @type {MascotParts} */ ({}));
  var STATE_FACES = P.STATE_FACES,
    fixed = P.fixed,
    has = P.has,
    num = P.num;

  var NAME = /^[a-z][a-z0-9-]{0,39}$/;
  // What a pack says of an item, as far as it is read here; every number and word of it is checked where used.

  /** The look that wears nothing, which every pack has. */
  var NONE = /** @type {MascotItem} */ ({ name: 'none', label: 'No item', kind: 'none', parts: [], body: 'round' });

  /** The pack in use, as one object: a new pack changes what it holds. */
  var pack = {
    theme: /** @type {MascotPack | null} */ (null),
    items: /** @type {Record<string, MascotItem>} */ ({ none: NONE }),
    order: ['none'],
    aliases: /** @type {Record<string, string>} */ ({}),
    draw: /** @type {Record<string, string>} */ ({}),
    // Where the program serves the pack: beside this script.
    base: /** @type {string | null} */ (null),
  };

  (function () {
    var me = /** @type {HTMLScriptElement | null} */ (root.document && root.document.currentScript);
    if (me && me.src && typeof URL === 'function') {
      try {
        pack.base = new URL('/theme/', me.src).href;
      } catch {
        pack.base = null;
      }
    }
  })();

  /**
   * The pack's items under their plain names, in the order the pack has them,
   * then "none".
   */
  function takeItems(/** @type {Record<string, MascotItem>} */ items) {
    pack.items = { none: NONE };
    pack.order = [];
    Object.keys(items).forEach(function (n) {
      var it = items[n];
      if (!NAME.test(n) || n === 'none' || !it || typeof it !== 'object') return;
      pack.items[n] = Object.assign({}, it, {
        name: n,
        label: it.label || n,
        body: it.body === 'flat' ? 'flat' : 'round',
        parts: Array.isArray(it.parts) && !it.disabled ? it.parts : [],
      });
      // An item whose picture file is bad is not drawn.
      if (it.disabled) pack.items[n].roam = null;
      pack.order.push(n);
    });
    pack.order.push('none');
  }

  /** The pack's other names for its items; one for no item is left out. */
  function takeAliases(/** @type {Record<string, string>} */ aliases) {
    pack.aliases = {};
    Object.keys(aliases).forEach(function (a) {
      if (NAME.test(a) && has(pack.items, aliases[a])) pack.aliases[a] = aliases[a];
    });
  }

  /** Tells the page that another pack is in use (the mascotstheme event). */
  function announceTheme(/** @type {MascotPack} */ b) {
    var doc = root.document;
    if (doc && typeof CustomEvent === 'function')
      doc.dispatchEvent(new CustomEvent('mascotstheme', { detail: { id: b.id || '', name: b.name || '' } }));
  }

  function removeSheet(/** @type {HTMLElement | null} */ link) {
    if (link) /** @type {Node} */ (link.parentNode).removeChild(link);
  }

  // Points the pack's link at `href`, making the link when there is none.
  function linkSheet(/** @type {Document} */ doc, /** @type {HTMLElement | null} */ link, /** @type {string} */ href) {
    if (link && link.getAttribute('href') === href) return;
    if (!link) {
      var made = doc.createElement('link');
      made.id = 'mascots-theme-css';
      made.rel = 'stylesheet';
      doc.head.appendChild(made);
      link = made;
    }
    link.setAttribute('href', href);
  }

  /** The pack's own stylesheet: one link, swapped for a new version. */
  function themeSheet(/** @type {MascotPack} */ b) {
    var doc = root.document;
    if (!doc || !doc.head || !pack.base) return;
    var link = doc.getElementById('mascots-theme-css'),
      id = String(b.id || '');
    if (!b.stylesheet) return removeSheet(link);
    // The first response holds the sheet inline (a <style> of this pack's
    // id); a new version of the pack replaces it by a link.
    if (link && link.tagName === 'STYLE') {
      if (link.getAttribute('data-v') === id) return;
      removeSheet(link);
      link = null;
    }
    linkSheet(doc, link, pack.base + 'theme.css?v=' + encodeURIComponent(id));
  }

  // The motion a pack declares as data becomes style rules of the engine's
  // own (made here from numbers and names only, in a style sheet of its
  // own): each companion's and independent item's float, each spinning
  // part's turning point and pace, each orbit's pace, the per-state
  // custom properties and drawings.
  var ruleSheet = /** @type {CSSStyleSheet | null} */ (null);

  var EASING =
    /^(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|cubic-bezier\(\s*-?[\d.]+\s*(,\s*-?[\d.]+\s*){3}\)|steps\(\s*\d+\s*(,\s*(start|end|jump-start|jump-end|jump-none|jump-both)\s*)?\))$/;

  /** A pack's easing when it is a CSS timing function, else `def`. */
  function easingOf(/** @type {unknown} */ e, /** @type {string} */ def) {
    return typeof e === 'string' && EASING.test(e) ? e : def;
  }

  function secs(/** @type {unknown} */ v) {
    return fixed(num(v, 0) * 1000) / 1000 + 's';
  }

  function stateSelectors(/** @type {string} */ s, /** @type {string} */ inner) {
    if (s === 'hover') return ['.mascot.m-hover ' + inner];
    return (has(STATE_FACES, s) ? STATE_FACES[/** @type {keyof typeof STATE_FACES} */ (s)] : []).map(function (f) {
      return '.mascot[data-face="' + f + '"] ' + inner;
    });
  }
  // A companion's or an independent item's float along its declared path.
  function floatRules(/** @type {string[]} */ rules, /** @type {string} */ n, /** @type {MascotItem} */ it) {
    var fl = it.float;
    if (!fl || (it.kind !== 'companion' && it.kind !== 'independent') || !(num(fl.period, 0) > 0)) return;
    var p = num(fl.period, 1),
      d = num(fl.delay, 0),
      frames = ['0%, 100% { transform: translate(0px, 0px); }'];
    (Array.isArray(fl.path) ? fl.path : []).forEach(function (q) {
      var at = Math.max(0, Math.min(1, num(q.at, 0)));
      frames.push(fixed(at * 1000) / 10 + '% { transform: translate(' + num(q.x, 0) + 'px, ' + num(q.y, 0) + 'px); }');
    });
    rules.push('@keyframes m-float-' + n + ' { ' + frames.join(' ') + ' }');
    rules.push(
      '.mascot .m-free-bob-' +
        n +
        ', .mascot .m-apart-float-' +
        n +
        ' { animation: m-float-' +
        n +
        ' ' +
        secs(p) +
        ' ' +
        easingOf(fl.easing, 'ease-in-out') +
        ' infinite; animation-delay: calc(var(--m-phase) * -' +
        secs(p) +
        (d < 0 ? ' - ' + secs(-d) : ' + ' + secs(d)) +
        '); }',
    );
  }

  // A spinning part's turning point and pace.
  function spinRule(/** @type {string[]} */ rules, /** @type {string} */ n, /** @type {MascotItem} */ it) {
    if (!it.spin || !Array.isArray(it.spin.origin)) return;
    rules.push(
      '.mascot [data-item="' +
        n +
        '"] [data-spin] { transform-origin: ' +
        num(it.spin.origin[0], 0) +
        'px ' +
        num(it.spin.origin[1], 0) +
        'px; animation-duration: calc(' +
        secs(Math.max(0.2, num(it.spin.period, 6))) +
        ' / var(--m-spin-' +
        n +
        ', 1)); --m-spin-steps: ' +
        // Battery saver: about 5 steps a second at the item's own pace.
        Math.ceil(Math.max(0.2, num(it.spin.period, 6)) * 5) +
        '; }',
    );
  }

  // Part `j`'s orbit pace, and which of its drawings shows in each state.
  function partRules(/** @type {string[]} */ rules, /** @type {string} */ sel, /** @type {MascotPart} */ part, /** @type {number} */ j) {
    if (part.orbit) {
      var t = num(part.orbit.turn, 40);
      rules.push(
        '.mascot ' +
          sel +
          ' .m-orbit, .mascot ' +
          sel +
          ' .m-odot-spin { ' +
          (t > 0 ? 'animation-duration: ' + secs(t) + ';' : 'animation: none;') +
          ' }',
      );
    }
    if (!part.states || typeof part.states !== 'object') return;
    Object.keys(part.states).forEach(function (s) {
      if (!/^[a-z]+$/.test(s)) return;
      stateSelectors(s, sel + ' .m-var-base-' + j).forEach(function (x) {
        rules.push(x + ' { display: none; }');
      });
      stateSelectors(s, sel + ' .m-var-' + j + '-' + s).forEach(function (x) {
        rules.push(x + ' { display: inline; }');
      });
    });
  }

  // The custom properties the item sets in each state.
  function varRules(/** @type {string[]} */ rules, /** @type {string} */ sel, /** @type {MascotItem} */ it) {
    var states = it.states && typeof it.states === 'object' ? it.states : {};
    ['working', 'calm', 'waiting', 'sleeping', 'happy', 'click', 'hover'].forEach(function (s) {
      var vars = states[s] && states[s].vars;
      if (!vars || typeof vars !== 'object') return;
      var decl = Object.keys(/** @type {Record<string, unknown>} */ (vars))
        .filter(function (k) {
          return /^--t-[a-z0-9-]{1,40}$/.test(k);
        })
        .map(function (k) {
          return k + ': ' + num(/** @type {Record<string, unknown>} */ (vars)[k], 0) + ';';
        })
        .join(' ');
      if (decl)
        stateSelectors(s, sel).forEach(function (x) {
          rules.push(x + ' { ' + decl + ' }');
        });
    });
  }

  // Puts the rules in the engine's own style sheet; a page that takes none has
  // the slimes without the pack's motion.
  function adoptRules(/** @type {string[]} */ rules) {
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

  /**
   * Makes the style rules of the motion the pack's items declare and puts them
   * in the engine's style sheet, in the order they take in the cascade.
   */
  function themeRules() {
    var rules = /** @type {string[]} */ ([]);
    Object.keys(pack.items).forEach(function (n) {
      var it = pack.items[n],
        sel = '[data-item="' + n + '"]';
      if (n === 'none') return;
      floatRules(rules, n, it);
      spinRule(rules, n, it);
      it.parts.forEach(function (part, j) {
        partRules(rules, sel, part, j);
      });
      varRules(rules, sel, it);
    });
    adoptRules(rules);
  }

  /**
   * A look is one item, or several worn together joined by "+" (a
   * project's emblem and a role marker). Unknown parts and repeats are
   * left out; at most three.
   */
  function resolveItem(/** @type {unknown} */ name) {
    var out = /** @type {string[]} */ ([]);
    String(name || 'none')
      .toLowerCase()
      .split('+')
      .forEach(function (part) {
        part = part.trim();
        if (has(pack.aliases, part)) part = pack.aliases[part];
        if (has(pack.items, part) && part !== 'none' && out.indexOf(part) < 0) out.push(part);
      });
    return out.length ? out.slice(0, 3).join('+') : 'none';
  }

  /** The items a look is made of. */
  function partsOf(/** @type {string} */ look) {
    return look.split('+');
  }
  /**
   * The item record of a look: a single item's own, or one made up for a
   * combination (its parts' labels joined; the first part's body).
   * @returns {MascotItem}
   */
  function itemOf(/** @type {string} */ look) {
    if (pack.items[look]) return pack.items[look];
    var parts = partsOf(look).map(function (n) {
      return pack.items[n] || NONE;
    });
    return {
      name: look,
      label: parts
        .map(function (it) {
          return it.label;
        })
        .join(' and '),
      kind: 'combination',
      body: parts[0].body,
      parts: [],
    };
  }
  /** Whether a look includes an item. */
  function wears(/** @type {string} */ look, /** @type {string} */ name) {
    return partsOf(look).indexOf(name) >= 0;
  }

  /** Every item of the pack in use, in its order, "none" last. */
  function items() {
    return pack.order.map(function (n) {
      var it = pack.items[n];
      return { name: it.name, label: it.label, kind: it.kind };
    });
  }

  /** The pack in use: its name and the logo's item (null before one arrived). */
  function themeInfo() {
    if (!pack.theme) return null;
    return {
      id: pack.theme.id || '',
      name: pack.theme.name || '',
      about: pack.theme.about || '',
      builtin: pack.theme.builtin || '',
      logo: pack.theme.logo && pack.items[/** @type {string} */ (pack.theme.logo.item)] ? /** @type {string} */ (pack.theme.logo.item) : '',
      items: pack.order.length - 1,
    };
  }

  /** The pack's logo item, 'none' without one. */
  function logoItem() {
    return pack.theme && pack.theme.logo && pack.items[/** @type {string} */ (pack.theme.logo.item)]
      ? /** @type {string} */ (pack.theme.logo.item)
      : 'none';
  }

  Object.assign(P, {
    NONE: NONE,
    announceTheme: announceTheme,
    easingOf: easingOf,
    itemOf: itemOf,
    items: items,
    logoItem: logoItem,
    pack: pack,
    partsOf: partsOf,
    resolveItem: resolveItem,
    takeAliases: takeAliases,
    takeItems: takeItems,
    themeInfo: themeInfo,
    themeRules: themeRules,
    themeSheet: themeSheet,
    wears: wears,
  });
})(/** @type {Window & typeof globalThis} */ (typeof window !== 'undefined' ? window : this));
