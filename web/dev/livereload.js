// Live reload for the -web-dir development mode. NOT part of the product:
// this folder is not in the embedded build (web/web.go), and the server adds
// this script to the page only when it runs with -web-dir.
//
// While the page is visible it asks GET /api/dev/version every 500 ms. When
// the version of the web folder changes it reloads the page, keeping the
// route (the hash, which a reload keeps) and the scroll position of the
// window and of every scrolled panel. When only stylesheets changed it
// swaps them in place, with no reload at all. The server it asks is the page's
// own; no other address is used.
(function () {
  'use strict';
  var me = document.currentScript;
  if (!me) return;
  var POLL_MS = 500;
  var KEY = 'am-dev-scroll';
  var known = { version: me.getAttribute('data-version') || '', code: me.getAttribute('data-code') || '' };
  var busy = false;
  var timer = 0;

  // Scroll position across a reload.
  /** @typedef {{ at: number, x: number, y: number, els: { p: string, t: number, l: number }[] }} Kept */
  /** @param {Element | null} el */
  function pathOf(el) {
    var parts = [];
    while (el && el !== document.body && el.parentElement) {
      if (el.id) {
        parts.unshift('#' + CSS.escape(el.id));
        break;
      }
      var i = Array.prototype.indexOf.call(el.parentElement.children, el) + 1;
      parts.unshift(el.tagName.toLowerCase() + ':nth-child(' + i + ')');
      el = el.parentElement;
    }
    return parts.join(' > ');
  }
  function saveScroll() {
    /** @type {Kept} */
    var s = { at: Date.now(), x: window.scrollX, y: window.scrollY, els: [] };
    var all = document.querySelectorAll('body *');
    for (var i = 0; i < all.length && s.els.length < 40; i++) {
      var e = all[i];
      if (e.scrollTop > 0 || e.scrollLeft > 0) s.els.push({ p: pathOf(e), t: e.scrollTop, l: e.scrollLeft });
    }
    try {
      sessionStorage.setItem(KEY, JSON.stringify(s));
    } catch {
      /* storage unavailable */
    }
  }
  function restoreScroll() {
    var s = /** @type {Kept | null} */ (null);
    try {
      s = JSON.parse(/** @type {string} */ (sessionStorage.getItem(KEY)));
      sessionStorage.removeItem(KEY);
    } catch {
      return;
    }
    if (!s || !Array.isArray(s.els) || Date.now() - s.at > 10000) return;
    // The page draws after its scripts ran: try again until what was
    // scrolled exists and is tall enough, for at most 4 s.
    var until = Date.now() + 4000;
    var pending = s.els.slice();
    var windowDone = !(s.x || s.y);
    (function step() {
      if (!windowDone) {
        var to = /** @type {Kept} */ (s);
        window.scrollTo(to.x, to.y);
        windowDone = Math.abs(window.scrollY - to.y) < 2 && Math.abs(window.scrollX - to.x) < 2;
      }
      pending = pending.filter(function (it) {
        /** @type {Element | null} */
        var el;
        try {
          el = document.querySelector(it.p);
        } catch {
          return false;
        }
        if (!el) return true;
        el.scrollTop = it.t;
        el.scrollLeft = it.l;
        return Math.abs(el.scrollTop - it.t) >= 2 || Math.abs(el.scrollLeft - it.l) >= 2;
      });
      if ((pending.length || !windowDone) && Date.now() < until) setTimeout(step, 100);
    })();
  }

  function swapStyles() {
    var stamp = String(Date.now());
    var links = document.querySelectorAll('link[rel="stylesheet"]');
    Array.prototype.forEach.call(links, function (l) {
      var u;
      try {
        u = new URL(l.href, location.href);
      } catch {
        return;
      }
      if (u.origin !== location.origin || u.pathname.indexOf('/theme/') === 0) return;
      u.searchParams.set('_lr', stamp);
      var next = /** @type {HTMLLinkElement} */ (l.cloneNode());
      next.href = u.href;
      next.addEventListener('load', function () {
        l.remove();
      });
      next.addEventListener('error', function () {
        next.remove();
      });
      l.after(next);
    });
  }
  function reload() {
    saveScroll();
    location.reload();
  }

  function poll() {
    if (busy || document.visibilityState !== 'visible') return;
    busy = true;
    fetch('/api/dev/version', { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (v) {
        busy = false;
        if (!v || !v.version) return;
        if (!known.version) {
          known = { version: v.version, code: v.code };
          return;
        }
        if (v.version === known.version) return;
        if (v.code === known.code) {
          known = { version: v.version, code: v.code };
          swapStyles();
        } else {
          clearInterval(timer);
          reload();
        }
      })
      .catch(function () {
        busy = false; /* the server is restarting: try again */
      });
  }

  restoreScroll();
  timer = setInterval(poll, POLL_MS);
  document.addEventListener('visibilitychange', poll);
})();
