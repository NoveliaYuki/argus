// A mouse desktop walks the pages, for test/browser/mobile-back.mjs: after
// every step the growth of the history, the address, the address noted behind
// it and what lies over the page. The expected walk below was read off the
// pages before the phone's back was added, so a mouse stays as it was. (The
// back button has a tooltip: it shows where going forward brings the button
// back under the resting pointer.)

import { sleep } from './harness.mjs';

const q = JSON.stringify;

// The mouse's moves through the pages, each followed by a line of what it led to.
function mouse({ h, E, open }) {
  const seen = [];
  let start = 0;
  const note = async (what) => {
    const s = await E(`(() => {
      const on = (sel) => [...document.querySelectorAll(sel)].some((n) => n.getClientRects().length > 0 && !n.closest('[hidden]'));
      const plain = (a) => a.replace(/[0-9a-f]{12}/g, 'ID').replace(/memory\\/.+/, 'memory/NOTE');
      return [history.length, plain(location.hash), plain(String((history.state || {}).from || '-')),
        [on('#tooltip') && 'tip', on('.v3o-tip') && 'chart', on('.stk-panel') && 'panel', on('dialog[open]') && 'dialog'].filter(Boolean).join()];
    })()`);
    seen.push([what, s[0] - start, s[1], s[2], s[3]].join(' | '));
  };
  const at = async (sel) => {
    if (!(await h.until(`!!document.querySelector(${q(sel)}) && document.querySelector(${q(sel)}).getClientRects().length > 0`, 8000)))
      throw new Error('nothing to click at ' + sel);
    return E(
      `(() => { const n = document.querySelector(${q(sel)}); n.scrollIntoView({ block: 'nearest' }); const r = n.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
  };
  const click = async (what, sel) => {
    await h.click(...(await at(sel)));
    await sleep(700);
    await note(what);
  };
  const hover = async (what, sel) => {
    await h.move(...(await at(sel)));
    await sleep(700);
    await note(what);
  };
  const key = async (what) => {
    await h.key('Escape');
    await sleep(700);
    await note(what);
  };
  const go = async (what, way) => {
    await E(`history.${way}()`);
    await sleep(700);
    await note(what);
  };
  const begin = async (hash, base) => {
    await open(hash, base);
    start = await E('history.length');
    await note('open ' + hash);
  };
  return { h, E, seen, click, hover, key, go, begin };
}

// The walk through PR previews and Memory.
async function walkPages({ h, hover, key, click, go, begin }, srv) {
  await begin('#/usage', srv.base);
  await hover('a day of the chart', '#v3u-daily .v3u-hit');
  await hover('a tooltip of the bar', '#tb-refresh');
  await key('Escape');
  await click('rail: PR previews', '.rail-link[href="#/pr-previews"]');
  await click('a pull request', '.pr-row-link');
  await click('bar Back', '.section-head:not([hidden]) .page-back');
  await go('browser forward', 'forward');
  await key('Escape');
  await go('browser forward', 'forward');
  await go('browser back', 'back');
  await click('rail: Memory', '.rail-link[href="#/memory"]');
  await h.until(`!!document.querySelector('.mem-seg-btn')`, 8000);
  await click('the table', '.mem-seg-btn:nth-child(2)');
  await click('a note', '.mem-table tbody tr');
  await key('Escape');
  await go('browser back', 'back');
  await go('browser forward', 'forward');
  await click('the map', '.mem-seg-btn:nth-child(1)');
}

async function walkContainers({ key, click, go, begin }, ctr) {
  await begin('#/containers', ctr.base);
  await click('a container', '.ctr-name');
  await click('bar Back', '.section-head[data-page="containers"] .page-back');
  await go('browser forward', 'forward');
  await key('Escape');
  await click('Add from repository', '.stk-trigger');
  await click('bar Back', '.section-head[data-page="containers"] .page-back');
  await click('Add from repository', '.stk-trigger');
  await go('browser back', 'back');
  await go('browser forward', 'forward');
  await click('bar Back', '.section-head[data-page="containers"] .page-back');
  await key('Escape');
}

/**
 * Walks the pages with a mouse and the back button and records where each step
 * leads.
 * @param {Record<string, any>} drive the Harness, its evaluate, a page opener and
 *   the servers
 */
export async function mouseTrace({ h, E, open, srv, ctr }) {
  const m = mouse({ h, E, open });
  await walkPages(m, srv);
  await walkContainers(m, ctr);
  return m.seen;
}

// step | history entries more than on arrival | address | noted behind | over it
export const EXPECTED = [
  'open #/usage | 0 | #/usage | - | ',
  'a day of the chart | 0 | #/usage | - | chart',
  'a tooltip of the bar | 0 | #/usage | - | tip',
  'Escape | 0 | #/usage | - | ',
  'rail: PR previews | 1 | #/pr-previews | #/usage | ',
  'a pull request | 2 | #/pr-previews/built-in-sample | #/pr-previews | ',
  'bar Back | 2 | #/pr-previews | #/usage | ',
  'browser forward | 2 | #/pr-previews/built-in-sample | #/pr-previews | tip',
  'Escape | 2 | #/pr-previews | #/usage | ',
  'browser forward | 2 | #/pr-previews/built-in-sample | #/pr-previews | tip',
  'browser back | 2 | #/pr-previews | #/usage | ',
  'rail: Memory | 2 | #/memory | #/pr-previews | ',
  'the table | 2 | #/memory | #/pr-previews | ',
  'a note | 3 | #/memory/NOTE | #/memory | ',
  'Escape | 3 | #/memory | #/pr-previews | ',
  'browser back | 3 | #/pr-previews | #/usage | ',
  'browser forward | 3 | #/memory | #/pr-previews | ',
  'the map | 3 | #/memory | #/pr-previews | ',
  'open #/containers | 0 | #/containers | - | ',
  'a container | 1 | #/containers/ID | #/containers | ',
  'bar Back | 1 | #/containers | #/containers/ID | ',
  'browser forward | 1 | #/containers/ID | #/containers | tip',
  'Escape | 1 | #/containers | #/containers/ID | ',
  'Add from repository | 1 | #/containers | #/containers | panel',
  'bar Back | 1 | #/containers | #/containers/ID | ',
  'Add from repository | 1 | #/containers | #/containers | panel',
  'browser back | 1 | #/containers | #/containers/ID | tip',
  'browser forward | 1 | #/containers | #/containers | panel',
  'bar Back | 1 | #/containers | #/containers/ID | ',
  'Escape | 1 | #/containers | #/containers/ID | ',
];
