// The system's back on a phone, for test/browser/mobile-back.mjs: each thing
// that app/back.js closes is opened on a finger's screen, closed by back and
// left for another page; the rail, a menu, a dialog and Memory's sheets close
// first on back; "Add from repository" keeps one history entry however it is
// closed; and a note opened from the memory map or table knows the address
// behind it.

import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * A git that only "clones" an invented repository with two compose files and
 * a docker that does nothing: the environment and the stacks configuration
 * for "Add from repository".
 * @param {import('./harness.mjs').Harness} h
 * @returns {{ env: Record<string, string>, config: { enabled: boolean, dir: string } }}
 */
export function fakeStacks(h) {
  const bin = h.tempDir('ambk-');
  const git = `#!/bin/sh
if [ "$1" = clone ]; then
  for a in "$@"; do dest="$a"; done
  mkdir -p "$dest"
  printf 'services:\\n  api:\\n    image: invented/api\\n' > "$dest/compose.yaml"
  printf 'services:\\n  devbox:\\n    image: invented/dev\\n' > "$dest/docker-compose.dev.yml"
fi
`;
  for (const [name, text] of [
    ['git', git],
    ['docker', '#!/bin/sh\nexit 0\n'],
  ]) {
    writeFileSync(path.join(bin, name), text);
    chmodSync(path.join(bin, name), 0o755);
  }
  const dir = path.join(bin, 'stacks');
  mkdirSync(dir);
  return { env: { PATH: bin + path.delimiter + process.env.PATH }, config: { enabled: true, dir } };
}

const q = JSON.stringify;

/**
 * What the checks share: the page driver of phone-page.mjs and the looks at the
 * page and moves through it that are made of it.
 * @param {Record<string, any>} drive
 * @returns {Record<string, any>}
 */
function context(drive) {
  const { h, E, open, press, rest, till, hash } = drive;
  const length = () => E('history.length');
  const entry = () => E('JSON.stringify(history.state)');
  const shown = (sel) => E(`[...document.querySelectorAll(${q(sel)})].some((n) => n.getClientRects().length > 0)`);
  const extra = () => E('!!(history.state && (history.state.layer || history.state.sheet))');
  const onTop = (sel) =>
    E(
      `(() => { const n = document.querySelector(${q(sel)}); if (!n || !n.getClientRects().length) return false; const r = n.getBoundingClientRect(); return n.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })()`,
    );
  const setLook = (v) => E(`import('/app/look.js').then((m) => m.setLook(${q(v)}))`);
  const step = async (to) => {
    await E(`location.hash = ${q(to)}`);
    await rest();
  };
  // A fresh page, then from Usage to each address in turn.
  const walk = async (base, hashes) => {
    await open('#/usage', base);
    for (const to of hashes) await step(to);
  };
  const tap = async (sel) => {
    if (!(await h.until(`!!document.querySelector(${q(sel)})`, 8000))) throw new Error('nothing to tap at ' + sel);
    await press(sel);
  };
  const navigate = async (to) => {
    await E(`import('/app/shell.js').then((m) => m.app.navigate(${q(to)}))`);
    await rest();
  };
  // Another page as a finger gets there, where the rail can be reached.
  const leave = async (upright, to) => {
    if (upright && (await onTop('#rail-toggle'))) await press('#rail-toggle');
    if (await onTop(`.rail-link[href="${to}"]`)) await press(`.rail-link[href="${to}"]`);
    else await navigate(to.slice(2));
    await till(async () => (await hash()) === to);
  };
  // Waits for what a step should have led to; the check that follows says what
  // it led to instead.
  const gone = (sel) => till(async () => !(await shown(sel)) && !(await extra()));
  const arrived = (to) => till(async () => (await hash()) === to);
  return { ...drive, length, entry, shown, extra, onTop, setLook, step, walk, tap, navigate, leave, gone, arrived };
}

// Invented notes that share one cell of the map, so that it stands as one
// crowd mark whose list a tap opens.
const crowd = `(() => { const m = document.querySelector('.mem-c3')._mem3; const notes = Array.from({ length: 60 }, (_, i) => ({ id: 'invented-pile-' + i, title: 'Invented note ' + i, kind: 'lesson', namespace: 'common/policy', owner: 'unknown', date: '2026-01-01', confidence: 'unsourced', status: 'active', excerpt: '' })); m.setData(notes, []); return true; })()`;

/**
 * The looks at the Memory page and its two side panels.
 * @param {Record<string, any>} base
 * @returns {Record<string, any>}
 */
function withMemory(base) {
  const { h, E, shown, tap } = base;
  // A mark a finger reaches: one of the crowd, or one that stands alone.
  const markAt = (crowded) =>
    E(
      `(() => { const m = document.querySelector('.mem-c3')._mem3; const all = m.marks(); for (const x of all) { if (!!x.crowd !== ${crowded}) continue; if (!${crowded} && all.some((y) => y !== x && Math.hypot(y.x - x.x, y.y - x.y) < 2.5 * x.r)) continue; const r = m.nodeScreenRect(x.id); const top = r && document.elementFromPoint(r.x, r.y); if (top && top.classList.contains('mem-c3-canvas')) return [r.x, r.y]; } return null; })()`,
    );
  const mapReady = () =>
    h.until(
      `!!document.querySelector('.mem-c3') && document.querySelector('.mem-c3')._mem3.probe().notes > 0 && document.querySelector('.mem-c3')._mem3.probe().idle`,
      15000,
    );
  const hideReader = async () => {
    if (await shown('.mem-sidebar-btn[title="Hide the reader"]')) await tap('.mem-sidebar-btn[title="Hide the reader"]');
  };
  const showReader = async () => {
    if (await shown('.mem-side > .mem-strip')) await tap('.mem-side > .mem-strip');
  };
  return { ...base, markAt, mapReady, hideReader, showReader };
}

// One line of back.js's list.
// way: the addresses walked from Usage. openIt: the finger's way to open it.
// look: the appearance that has it. An overlay may move the address as it
// opens (the peek opens a note): back closes it there, then goes on. under:
// what it lies on, which the first back leaves open.
async function row(c, tag, upright, line) {
  const { h, srv, setLook, walk } = c;
  const { name, base = srv.base, way, look } = line;
  const label = `${tag}: ${name}`;
  try {
    if (look) await setLook(look);
    await walk(base, way);
    await walkedRow(c, tag, upright, label, { depth: 1, ...line });
  } catch (err) {
    h.check(`${label}`, false, err.message);
  } finally {
    if (look) await setLook('slimes');
  }
}

async function walkedRow(c, tag, upright, label, line) {
  const { h, shown, extra, hash, till, back, arrived, step, entry, targets } = c;
  const { name, sel, way, openIt } = line;
  const page = way[way.length - 1];
  const before = way.length > 1 ? way[way.length - 2] : '#/usage';
  await openIt();
  await till(async () => (await shown(sel)) && (await extra()));
  const here = await hash();
  const behind = here === page ? before : page;
  if (!h.check(`${label} opens and holds one entry`, (await shown(sel)) && (await extra()), await entry())) return;
  await targets(`with ${name} open, ${tag}`);
  await closedByBack(c, label, line, here);
  await back();
  await arrived(behind);
  h.check(`${label}: a second back leaves the page once`, (await hash()) === behind, (await hash()) + ', wanted ' + behind);
  // The same page again, without loading it anew: on from the one behind.
  if ((await hash()) !== page) await step(page);
  await openIt();
  await till(async () => (await shown(sel)) && (await extra()));
  await leftAndBack(c, upright, label, line, { page, here, behind });
}

// Back closes what lies over another entry, stepping back to the same extra entry.
async function closeUnder(c, label, sel, under, here) {
  const { h, E, back, till, shown, hash, extra, entry } = c;
  const key = await E('navigation.currentEntry.key');
  await back();
  await till(async () => !(await shown(sel)) && (await extra()));
  h.check(
    `${label}: back closes it alone`,
    !(await shown(sel)) && (await shown(under)) && (await hash()) === here,
    [await shown(sel), await shown(under), await hash()].join(' '),
  );
  h.check(
    `${label}: ... and steps forward to the extra entry it was on, not to a new one`,
    (await E('navigation.currentEntry.key')) === key,
    await entry(),
  );
}

// Back closes what was opened, twice over, and the page stays.
async function closedByBack(c, label, { sel, openIt, depth, under }, here) {
  const { h, back, shown, hash, gone, extra, entry, length } = c;
  if (under) await closeUnder(c, label, sel, under, here);
  for (let i = depth - (under ? 1 : 0); i > 0; i--) await back();
  await gone(sel);
  h.check(
    `${label}: back closes it and the page stays`,
    !(await shown(sel)) && (await hash()) === here && !(await extra()),
    [await shown(sel), await hash(), await entry()].join(' '),
  );
  const len = await length();
  await openIt();
  for (let i = depth; i > 0; i--) await back();
  await gone(sel);
  h.check(
    `${label}: opened and closed again, the history does not grow`,
    (await length()) === len && (await hash()) === here,
    len + ' ' + (await length()) + ' ' + (await hash()),
  );
  if (under) await askedOnTheWay(c, label, { sel, openIt, depth, under });
}

// Something is asked of back.js while it steps forward to the extra entry
// again: this listener runs after its own, on the person's back.
async function askedOnTheWay(c, label, { sel, openIt, depth, under }) {
  const { h, E, back, till, shown, extra, gone } = c;
  await openIt();
  await till(async () => (await shown(sel)) && (await extra()));
  await E(
    `import('/app/back.js').then((m) => { window.__ran = []; addEventListener('popstate', () => { m.whenClear(() => window.__ran.push(!!(history.state && history.state.layer))); }, { once: true }); })`,
  );
  await back();
  await till(() => E('window.__ran.length > 0'));
  h.check(
    `${label}: what is asked during the step forward runs once, with the extra entry out of the way`,
    (await E('window.__ran.join()')) === 'false',
    await E('window.__ran.join()'),
  );
  await till(extra);
  for (let i = depth - 1; i > 0; i--) await back();
  await gone(under);
}

// With it open another page is gone to, and the back button returns.
async function leftAndBack(c, upright, label, { sel, depth }, { page, here, behind }) {
  const { h, hash, leave, extra, entry, back, arrived, shown } = c;
  const to = page.startsWith('#/system') ? '#/usage' : '#/system';
  await leave(upright, to);
  h.check(`${label}: another page is reached`, (await hash()) === to && !(await extra()), (await hash()) + ' ' + (await entry()));
  await back();
  await arrived(here);
  h.check(`${label}: ... and one back returns, with no extra entry between`, (await hash()) === here, (await hash()) + ', wanted ' + here);
  // What the page kept open is closed first.
  for (let i = depth; i > 0 && (await shown(sel)); i--) await back();
  await back();
  await arrived(behind);
  h.check(`${label}: ... and the next back goes to the page before`, (await hash()) === behind, (await hash()) + ', wanted ' + behind);
}

/** The rows of back.js's list that lie over the Agents page and a pull request. */
async function agentRows(c) {
  const { h, E, press, tap } = c;
  const rows = [
    {
      name: 'the agent drawer',
      sel: '.ag-drawer:not([hidden])',
      look: 'professional',
      way: ['#/agents'],
      openIt: async () => {
        await h.until(`!!document.querySelector('.ag-box .ag-open')`, 8000);
        const p = await E(
          `(() => { for (const n of document.querySelectorAll('.ag-box .ag-open')) { const r = n.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; if (n.contains(document.elementFromPoint(x, y))) return [x, y]; } return null; })()`,
        );
        await press('.ag-box .ag-open', 0, p);
      },
    },
    {
      name: 'the full view',
      sel: '.v3-fs-fallback',
      way: ['#/agents'],
      openIt: async () => {
        // A phone without the browser's own full screen.
        await E(`Element.prototype.requestFullscreen = undefined`);
        await tap('.ag-btn[data-fullscreen]');
      },
    },
  ];
  // The list of files is a drawer on a narrow screen only (prtree.js).
  if (await E(`matchMedia('(max-width: 800px)').matches`))
    rows.push({
      name: 'the file drawer of a pull request',
      sel: '.is-drawer-open .pr-tree',
      way: ['#/pr-previews', '#/pr-previews/' + 'DRAFT', '#/pr-previews/' + 'DRAFT' + '/files'],
      openIt: () => tap('button[aria-label="File tree"]'),
    });
  return rows;
}

// The Add panel with the invented repository looked through.
async function added(c) {
  const { h, E, shown, tap } = c;
  if (!(await shown('.stk-panel:not([hidden])'))) await tap('.stk-trigger');
  if (await shown('.stk-compose')) return;
  await h.until(`!!document.querySelector('.stk-url, .stk-compose')`, 8000);
  if (await shown('.stk-url')) {
    await E(`document.querySelector('.stk-url').value = 'https://github.com/invented/sample'`);
    await tap('.stk-form .stk-primary');
  }
  await h.until(`!!document.querySelector('.stk-compose')`, 15000);
}

/** The rows of the Containers page: its menu, the Add panel and what lies over that. */
function containerRows(c) {
  const { ctr, tap } = c;
  return [
    {
      name: 'a GitHub menu',
      sel: '.gh-menu-pop:not([hidden])',
      base: ctr.base,
      way: ['#/containers'],
      openIt: () => tap('.ctr-sort button'),
    },
    {
      name: 'the Add panel',
      sel: '.stk-panel:not([hidden])',
      base: ctr.base,
      way: ['#/containers'],
      openIt: () => tap('.stk-trigger'),
    },
    {
      name: 'a list box',
      sel: '.lb-pop',
      under: '.stk-panel:not([hidden])',
      base: ctr.base,
      way: ['#/containers'],
      depth: 2,
      openIt: async () => {
        await added(c);
        await tap('.stk-compose');
      },
    },
    {
      name: 'a dialog over the Add panel',
      sel: 'dialog[open]',
      under: '.stk-panel:not([hidden])',
      base: ctr.base,
      way: ['#/containers'],
      depth: 2,
      openIt: async () => {
        await added(c);
        await tap('.stk-act-remove');
      },
    },
  ];
}

/** The rows of the map's pile, the freshness popover and, held sideways, the peek. */
function memoryRows(c, upright) {
  const { E, tap, press, rest, markAt, mapReady, hideReader } = c;
  const rows = [
    {
      name: "the map's pile",
      sel: '.mem-pile:not([hidden])',
      way: ['#/memory'],
      openIt: async () => {
        await mapReady();
        await E(crowd);
        await mapReady();
        const p = await markAt(true);
        if (!p) throw new Error('no crowd mark on the map');
        await press('.mem-c3-canvas', 0, p);
      },
    },
    {
      name: 'the freshness popover',
      sel: '.live-box.pinned .fresh-pop',
      under: upright ? '#tb-controls.open' : '',
      way: ['#/system'],
      depth: upright ? 2 : 1,
      openIt: async () => {
        if (upright) await tap('#tb-more');
        await tap('.topbar .live');
      },
    },
  ];
  if (!upright) {
    rows.push({
      name: 'the memory peek',
      sel: '.mem-main.is-peek:not([data-sheet]) .mem-sidepanel',
      way: ['#/memory'],
      openIt: async () => {
        await mapReady();
        await hideReader();
        await rest();
        await mapReady();
        const p = await markAt(false);
        await press('.mem-c3-canvas', 0, p);
      },
    });
  }
  return rows;
}

async function overlays(c, tag, upright, words) {
  const { h, E, srv, ctr, tap, walk, showReader } = c;
  const rows = [
    ...(await agentRows(c)),
    ...containerRows(c),
    ...memoryRows(c, upright),
    {
      name: 'a confirm dialog',
      sel: 'dialog[open]',
      base: ctr.base,
      way: ['#/containers', '#/containers/' + 'a1'.repeat(6)],
      openIt: () => tap('.ctr-run-stop'),
    },
  ];

  await walk(srv.base, ['#/pr-previews']);
  await h.until(`!!document.querySelector('.pr-row-link')`, 8000);
  const draft = (await E(`document.querySelector('.pr-row-link').getAttribute('href')`)).split('/')[2];
  for (const r of rows.filter((x) => !words || x.name.includes(words))) {
    r.way = r.way.map((x) => x.replace('DRAFT', draft));
    await row(c, tag, upright, r);
  }
  // The reader hidden for the peek is shown again (the browser keeps it).
  if (!upright) {
    await walk(srv.base, ['#/memory']);
    await showReader();
  }
}

// The panel is opened and closed one way; `start` is the history's length without it.
async function closedOnce(c, what, close, redraw, start) {
  const { h, E, tap, rest, till, shown, extra, hash, length, entry } = c;
  const sel = '.stk-panel:not([hidden])';
  await tap('.stk-trigger');
  if (redraw) {
    await E(
      `(async () => { const c = document.querySelector('.section-containers').__containers; c.inject(c.view); await c.stacks.refresh(); })()`,
    );
    await rest();
  }
  await E(`window.__flips.length = 0`);
  await close();
  await till(async () => !(await shown(sel)) && !(await extra()));
  const flips = await E(`window.__flips.join()`);
  h.check(
    `${what} is closed once and leaves no entry`,
    !(await shown(sel)) && flips === 'closed' && !(await extra()) && (await hash()) === '#/containers' && (await length()) === start + 1,
    [flips, await hash(), start + 1, await length(), await entry()].join(' '),
  );
}

async function addPanel(c, tag) {
  const { h, E, ctr, walk, length, tap, shown, extra, entry, press, back, arrived, hash } = c;
  const sel = '.stk-panel:not([hidden])';
  await walk(ctr.base, ['#/containers']);
  await h.until(`document.querySelectorAll('.ctr-row').length === 6 && !document.querySelector('.stk-trigger').hidden`, 10000);
  const start = await length();
  // Every time the panel is shown or hidden.
  const watch = () =>
    E(
      `(() => { window.__flips = []; new MutationObserver((ms) => { for (const m of ms) if (m.target.classList.contains('stk-panel')) window.__flips.push(m.target.hidden ? 'closed' : 'opened'); }).observe(document.querySelector('.section.is-current'), { subtree: true, attributes: true, attributeFilter: ['hidden'] }); })()`,
    );
  await tap('.stk-trigger');
  h.check(
    `${tag}: the Add panel opens with one entry`,
    (await shown(sel)) && (await extra()) && (await length()) === start + 1,
    start + ' ' + (await length()) + ' ' + (await entry()),
  );
  await press('.section-head[data-page="containers"] .page-back');
  await watch();
  const ways = /** @type {[string, () => Promise<unknown>][]} */ ([
    ["the bar's back", () => press('.section-head[data-page="containers"] .page-back')],
    ["the system's back", () => back()],
  ]);
  for (const [how, close] of ways) {
    for (const redraw of [false, true]) {
      const what = `${tag}: the Add panel closed by ${how}${redraw ? ' after the list was drawn again' : ''}`;
      await closedOnce(c, what, close, redraw, start);
    }
  }
  await back();
  await arrived('#/usage');
  h.check(`${tag}: ... and then one back leaves Containers`, (await hash()) === '#/usage', await hash());
}

// Opens a note from the map or the table; false when the map has no mark to tap.
async function openNote(c, what, upright, view) {
  const { h, srv, walk, mapReady, hideReader, tap, markAt, press } = c;
  await walk(srv.base, ['#/memory']);
  await mapReady();
  if (!upright) await hideReader();
  await tap(`.mem-seg-btn:nth-child(${view === 'map' ? 1 : 2})`);
  if (view !== 'map') {
    await tap('.mem-table tbody tr');
    return true;
  }
  await mapReady();
  const p = await markAt(false);
  if (!p) {
    h.check(what + ': a mark to tap', false);
    return false;
  }
  await press('.mem-c3-canvas', 0, p);
  return true;
}

// Closes the reader by the back button, which keeps the note, or by Escape.
async function closeNote(c, what, way, over) {
  const { h, rest, back, gone, shown, hash } = c;
  if (way !== 'back') {
    await h.key('Escape');
    await rest();
    return;
  }
  await back();
  await gone(over);
  h.check(
    `${what}: one back closes the reader and keeps the note`,
    !(await shown(over)) && /^#\/memory\/./.test(await hash()),
    await hash(),
  );
  await back();
}

async function openedNote(c, what, upright, view, way) {
  const { h, E, till, shown, extra, hash, entry, back, arrived } = c;
  if (!(await openNote(c, what, upright, view))) return;
  const over = upright ? '.mem-main[data-sheet="reader"]' : '.mem-main.is-peek .mem-sidepanel';
  await till(async () => (await shown(over)) && (await extra()));
  const from = await E(`(history.state || {}).from`);
  h.check(
    `${what}: the reader lies over the page and the address behind is noted`,
    (await shown(over)) && (await extra()) && from === '#/memory' && /^#\/memory\/./.test(await hash()),
    [from, await hash(), await entry()].join(' '),
  );
  await closeNote(c, what, way, over);
  await till(async () => (await hash()) === '#/memory' && !(await shown(over)) && !(await extra()));
  h.check(
    `${what}: ... the next step is the map's own address`,
    (await hash()) === '#/memory' && !(await shown(over)) && !(await extra()),
    (await hash()) + ' ' + (await entry()),
  );
  await back();
  await arrived('#/usage');
  h.check(`${what}: ... and one more leaves Memory`, (await hash()) === '#/usage', await hash());
}

// A note opened with nothing open over the page.
async function notes(c, tag, upright) {
  const { E, h, srv, walk, navigate, hash, mapReady, shown, tap, showReader } = c;
  for (const view of ['map', 'table']) {
    for (const way of ['back', 'Escape']) await openedNote(c, `${tag}: a note opened from the ${view}, then ${way}`, upright, view, way);
  }
  // An address the browser writes another way (a space) is not moved to twice.
  await walk(srv.base, ['#/system']);
  await navigate('system/a b');
  await navigate('system/a b');
  const behind = await E('(history.state || {}).from');
  h.check(`${tag}: going again to the address shown keeps the one noted behind it`, behind === '#/system', behind + ' ' + (await hash()));

  await walk(srv.base, ['#/memory']);
  await mapReady();
  if (await shown('.mem-seg-btn[aria-pressed="false"]:nth-child(1)')) await tap('.mem-seg-btn:nth-child(1)');
  if (!upright) await showReader();
}

async function layers(c, tag, upright, w, hgt) {
  const { walk, srv } = c;
  await walk(srv.base, ['#/system']);
  const list = upright
    ? [
        ['the rail', '#rail-toggle', `document.body.classList.contains('rail-open')`, '#rail-backdrop'],
        ['the menu', '#tb-more', `document.getElementById('tb-controls').classList.contains('open')`, '#tb-more'],
      ]
    : [];
  list.push(['Preferences', '#prefs-button', `!!document.querySelector('dialog[open]')`, '.prefs-head button']);
  for (const layer of list) await layerClosedByBack(c, tag, upright, /** @type {[string, string, string]} */ (layer));
  await layerClosedByButton(c, tag, /** @type {[string, string, string, string]} */ (list[0]), w, hgt);
  if (upright) await railLink(c, tag);
}

async function layerClosedByBack(c, tag, upright, [name, opener, isOpen]) {
  const { h, E, press, till, back, extra, hash } = c;
  // On a phone held upright Preferences is opened from the rail.
  const fromRail = name === 'Preferences' && upright;
  if (fromRail) await press('#rail-toggle');
  await press(opener);
  const opened = await till(() => E(isOpen));
  await back();
  if (fromRail) await back();
  await till(async () => !(await E(isOpen)) && !(await extra()));
  h.check(
    `${tag}: back closes ${name} and the page stays`,
    opened && !(await E(isOpen)) && (await hash()) === '#/system',
    opened + ' ' + (await hash()),
  );
}

// Closed by its own button, three times over: one back still changes the page.
async function layerClosedByButton(c, tag, [, opener, isOpen, closer], w, hgt) {
  const { h, E, press, till, extra, back, arrived, hash } = c;
  for (let i = 0; i < 3; i++) {
    await press(opener);
    await till(() => E(isOpen));
    const where = closer === '#rail-backdrop' ? [w - 20, hgt / 2] : null;
    await press(closer, 0, where);
    await till(async () => !(await E(isOpen)) && !(await extra()));
  }
  h.check(
    `${tag}: closed by its own button it leaves no entry: one back changes the page`,
    !(await E(isOpen)) && !(await E(`!!(history.state && history.state.layer)`)),
  );
  await back();
  await arrived('#/usage');
  h.check(`${tag}: ... and it is the page before`, (await hash()) === '#/usage', await hash());
}

async function railLink(c, tag) {
  const { h, E, step, press, arrived, hash, back } = c;
  await step('#/system');
  await press('#rail-toggle');
  await press('.rail-link[href="#/memory"]');
  await arrived('#/memory');
  h.check(
    `${tag}: a link of the open rail goes to its page`,
    (await hash()) === '#/memory' && !(await E(`document.body.classList.contains('rail-open')`)),
    await hash(),
  );
  await back();
  await arrived('#/system');
  h.check(`${tag}: and one back returns to where the rail was opened`, (await hash()) === '#/system', await hash());
}

// Memory's sheets, on a phone held upright.
async function sheets(c, tag) {
  const { h, srv, walk, mapReady, hash, tap, till, sheet, back } = c;
  await walk(srv.base, ['#/memory']);
  await mapReady();
  for (const [name, strip] of [
    ['filters', '.mem-left > .mem-strip'],
    ['reader', '.mem-side > .mem-strip'],
  ]) {
    const where = await hash();
    await tap(strip);
    const opened = await till(async () => (await sheet()) === name);
    await back();
    await till(async () => (await sheet()) === '');
    h.check(
      `${tag}: back closes the ${name} sheet and the page stays`,
      opened && (await sheet()) === '' && (await hash()) === where,
      opened + ' ' + (await sheet()) + ' ' + (await hash()),
    );
  }
  await tap('.mem-side > .mem-strip');
  await tap('.mem-recent-chip');
  const chosen = await till(async () => (await sheet()) === 'reader' && /^#\/memory\/./.test(await hash()));
  await back();
  await till(async () => (await sheet()) === '');
  h.check(
    `${tag}: back then closes the sheet and keeps the note`,
    chosen && (await sheet()) === '' && /^#\/memory\/./.test(await hash()),
    chosen + ' ' + (await sheet()) + ' ' + (await hash()),
  );
}

/**
 * Makes the checks of the back button on each kind of opened thing, for
 * mobile-back.mjs, over its page driver.
 * @param {Record<string, any>} drive the Harness, its evaluate, the servers and
 *   the finger's moves of phone-page.mjs
 */
export function backChecks(drive) {
  const c = withMemory(context(drive));
  return async (w, hgt, theme, words) => {
    const upright = w < hgt;
    const tag = `${w}x${hgt} ${theme}`;
    await c.device(w, hgt);
    if (upright && (!words || words === 'sheets')) await sheets(c, tag);
    if (!words || words === 'layers') await layers(c, tag, upright, w, hgt);
    if (!words || words === 'panel') await addPanel(c, tag);
    if (!words || words === 'notes') await notes(c, tag, upright);
    await overlays(c, tag, upright, words);
  };
}
