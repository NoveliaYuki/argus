// What of the slimes is left in a page: their elements (also ones off the
// page that something still holds), WebGL contexts, and the timers and frame
// callbacks of their code that fire while the pointer moves.
//
// CENSUS_SCRIPT goes in with Page.addScriptToEvaluateOnNewDocument, before the
// page's own scripts; census(h) then counts.

import { sleep } from './harness.mjs';

export const CENSUS_SCRIPT = `(() => {
  const c = window.__census = { fired: 0, by: {}, intervals: new Map(), contexts: [] };
  const owner = () => (/\\/(slimes\\/engine\\/[\\w-]+|v3\\/slime-skin)\\.js/.exec(new Error().stack) || [])[1];
  const counted = (fn) => {
    const who = typeof fn === 'function' && owner();
    if (!who) return fn;
    return function (...a) { c.fired++; c.by[who] = (c.by[who] || 0) + 1; return fn.apply(this, a); };
  };
  for (const name of ['setTimeout', 'requestAnimationFrame']) {
    const real = window[name];
    window[name] = function (fn, ...rest) { return real.call(window, counted(fn), ...rest); };
  }
  const every = window.setInterval, stop = window.clearInterval;
  window.setInterval = function (fn, ...rest) {
    const who = owner();
    const id = every.call(window, counted(fn), ...rest);
    if (who) c.intervals.set(id, who);
    return id;
  };
  window.clearInterval = function (id) { c.intervals.delete(id); return stop.call(window, id); };
  const context = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const got = context.call(this, type, ...rest);
    if (got && type === 'webgl2' && !c.contexts.includes(got)) c.contexts.push(got);
    return got;
  };
})();`;

// Elements with the class "mascot" that are alive, on the page or not.
async function mascotsAlive(h) {
  // One collection can leave a just removed element for the next one; what is
  // really held stays through both.
  await h.page('HeapProfiler.collectGarbage');
  await h.page('HeapProfiler.collectGarbage');
  const proto = await h.page('Runtime.evaluate', { expression: 'Element.prototype' });
  const all = await h.page('Runtime.queryObjects', { prototypeObjectId: proto.result.objectId });
  const got = await h.page('Runtime.callFunctionOn', {
    objectId: all.objects.objectId,
    returnByValue: true,
    // (The heap holds the element interfaces too, which have no class list of their own.)
    functionDeclaration:
      'function () { return this.filter((n) => { try { return n.classList.contains("mascot"); } catch { return false; } }).length; }',
  });
  await h.page('Runtime.releaseObject', { objectId: all.objects.objectId });
  await h.page('Runtime.releaseObject', { objectId: proto.result.objectId });
  if (got.exceptionDetails || typeof got.result.value !== 'number') throw new Error('counting mascots: ' + JSON.stringify(got));
  return got.result.value;
}

/**
 * Counts what the slimes keep busy over `ms`, with the pointer moving and the
 * window changing size meanwhile (what a listener would answer). `width` and `height` are the
 * window's, `ms` how long it counts.
 * @returns {Promise<any>} the counts
 */
export async function census(h, width, height, ms = 2500) {
  await h.evaluate(`window.__census.fired = 0; window.__census.by = {}; 1`);
  const end = Date.now() + ms;
  let i = 0;
  while (Date.now() < end) {
    await h.move(200 + ((i * 137) % (width - 300)), 200 + ((i * 71) % (height - 300)), 2);
    if (i === 2) await h.viewport(width - 40, height);
    if (i === 4) await h.viewport(width, height);
    i++;
    await sleep(150);
  }
  const got = await h.evaluate(`(() => {
    // (A page that started in Professional has no engine, and so nothing of it.)
    const c = window.__census, gl = window.MascotGL ? window.MascotGL.state() : { slimes: 0, readings: 0, textureMB: 0 };
    return {
      nodes: document.querySelectorAll('.mascot, .m-roam, .m-heart, .m-gl-canvas, svg.m-pic, .sl-pic, .sl-body, .mo-props, .logo').length,
      contexts: c.contexts.filter((g) => !g.isContextLost()).length,
      made: c.contexts.length,
      fired: c.fired, by: c.by,
      intervals: [...c.intervals.values()],
      animations: document.getAnimations().filter((a) => a.effect && a.effect.target && a.effect.target.closest('.mascot, .m-roam')).length,
      held: gl.slimes, readings: gl.readings, textureMB: gl.textureMB
    };
  })()`);
  got.alive = await mascotsAlive(h);
  return got;
}

/**
 * Says whether there is nothing of a slime at all.
 * @param {any} c counts as census() gives them
 * @returns {boolean}
 */
export const bare = (c) =>
  c.nodes === 0 &&
  c.alive === 0 &&
  c.contexts === 0 &&
  c.fired === 0 &&
  c.intervals.length === 0 &&
  c.animations === 0 &&
  c.held === 0 &&
  c.readings === 0 &&
  c.textureMB === 0;
