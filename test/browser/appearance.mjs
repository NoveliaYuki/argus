#!/usr/bin/env node
// Headless browser checks of the page's appearance: dark and
// light for the whole page, chosen in Preferences.
//
//   node test/browser/appearance.mjs [--out DIR] [--chrome PATH]
//
// The program runs the demo source with an invented team (a coordinator,
// two projects, one of them pale yellow, and a bot beside the top bot) in a
// configuration file the check writes and changes, and with
// AGENT_MONITOR_CONTAINERS_ROOT pointing at an empty folder of its own (no
// runtime of the real computer is looked at). It proves, with real mouse
// and keyboard input where a person would use them:
// - no flash at load: the theme is on the root element before
//   <body> exists, set once, and the very first frame already has its
//   colours, whatever it comes from: the configuration's ui.theme (dark,
//   light, system), the browser's remembered choice, or the operating
//   system (prefers-color-scheme, emulated);
// - "Sync with system" follows the operating system live, while the page
//   is open;
// - the configuration's default applies to an open page on a reload of the
//   file (no restart, no new page) and to the next page, and a browser's
//   own choice wins over it;
// - the Preferences panel from the gear at the foot of the rail, by
//   mouse and by keyboard: a modal dialog named Preferences, its first
//   group Appearance with the cards Light, Dark and Sync with system as a
//   radio group, the choice applied at once and remembered, Escape (which
//   closes only the panel), the close button and a click beside it, the
//   focus back on the gear; on a phone in the same place;
// - no section has a Dark/Light toggle of its own; the PR previews follow;
// - a change of theme cross-fades (a view transition, opacity only), and
//   not under reduced motion;
// - the contrast audit in both themes over the screen states: the
//   "Data delayed" chip and its popover, the live text gone amber, the
//   connection lost, the Preferences panel, the phone's open rail, the
//   containers' empty state and the PR previews' list and draft (the
//   containers list itself and the PR tabs are audited in their own checks,
//   which also run in light).
// Needs Node 22+ and Chrome; no packages.

import { mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { Harness, sleep, setAppearance } from './lib/harness.mjs';

const TEAM = (theme) => ({
  version: 1,
  source: { kind: 'demo', seed: 7 },
  ui: theme ? { theme } : undefined,
  theme: { builtin: 'example' },
  teams: [{ key: 'desk', label: 'Desk', color: '#c4a7e7' }],
  projects: [
    { key: 'lumen', label: 'Lumen', color: '#fff59d', about: 'A pale yellow project (the light variant must darken it)' },
    { key: 'tide', label: 'Tide', color: '#4fd1c5', about: 'A teal project' },
  ],
  bots: [
    { id: 'helm', name: 'Helm', role: 'coordinator', team: 'desk' },
    { id: 'scribe', name: 'Scribe', parent: 'helm', role: 'archivist', team: 'desk' },
    { id: 'lumen-builder', name: 'Lumen-Builder', parent: 'helm', role: 'builder', project: 'lumen' },
    { id: 'lumen-reviewer', name: 'Lumen-Reviewer', parent: 'helm', role: 'reviewer', project: 'lumen' },
    { id: 'tide-builder', name: 'Tide-Builder', parent: 'helm', role: 'builder', project: 'tide' },
    { id: 'tide-reviewer', name: 'Tide-Reviewer', parent: 'helm', role: 'reviewer', project: 'tide' },
  ],
});

const BG = { dark: 'rgb(34, 39, 46)', light: 'rgb(246, 248, 250)' };

// Installed before the page's own scripts: every change of data-theme,
// whether <body> existed then, and the theme and colours of the first frame.
const FLASH_PROBE = `(() => {
  const f = window.__amFlash = { sets: [], first: null };
  new MutationObserver((ms) => { for (const m of ms) if (m.type === 'attributes' && m.target === document.documentElement) f.sets.push({ v: document.documentElement.getAttribute('data-theme'), body: !!document.body }); })
    .observe(document, { subtree: true, attributes: true, attributeFilter: ['data-theme'] });
  requestAnimationFrame(() => { f.first = { theme: document.documentElement.getAttribute('data-theme'), bg: getComputedStyle(document.documentElement).backgroundColor, body: !!document.body }; });
})();`;

// The audits here are of the top bar, its popovers and the other pages; the Agents canvas has its own look (finished boxes are faded on purpose).
const CANVAS = ['.ag-stage'];

async function noFlashAtLoad(ctx) {
  const { h, E, srv, writeTeam, clearChoice, emulate } = ctx;
  const flash = async (label, want) => {
    await h.load(srv.base);
    const f = await E(`window.__amFlash`);
    const html = await E(
      `({ ui: document.documentElement.getAttribute('data-ui-theme'), from: document.documentElement.getAttribute('data-theme-from'), choice: document.documentElement.getAttribute('data-theme-choice'), meta: document.querySelector('meta[name="color-scheme"]').content, scheme: getComputedStyle(document.documentElement).colorScheme })`,
    );
    h.check(
      `no flash at load (${label}): the theme is set once, before <body> exists, and the first frame is already ${want}`,
      f.sets.length === 1 &&
        f.sets[0].v === want &&
        !f.sets[0].body &&
        f.first &&
        f.first.theme === want &&
        f.first.bg === BG[want] &&
        html.meta === want &&
        html.scheme === want,
      JSON.stringify({ f, html }),
    );
    return html;
  };
  // Empty storage: the configuration's dark.
  await h.load(srv.base);
  await clearChoice();
  let html = await flash('configuration dark, no choice in the browser', 'dark');
  h.check(
    "the page carries the configuration's ui.theme on its root element",
    html.ui === 'dark' && html.from === 'config' && html.choice === 'dark',
    JSON.stringify(html),
  );
  // The configuration says light: the next page starts light.
  writeTeam('light');
  html = await flash('configuration light, no choice in the browser', 'light');
  h.check(
    'a changed ui.theme reaches the next page without a restart',
    html.ui === 'light' && html.from === 'config',
    JSON.stringify(html),
  );
  // The configuration says system, the computer is light, then dark.
  writeTeam('system');
  await emulate('light');
  await flash('configuration system, the computer light', 'light');
  await emulate('dark');
  await flash('configuration system, the computer dark', 'dark');
  // The browser's choice wins over the configuration.
  await E(`localStorage.setItem('agent-monitor.theme', '"light"')`);
  html = await flash('the browser chose Light, the configuration system and the computer dark', 'light');
  h.check("the browser's remembered choice wins", html.from === 'browser' && html.choice === 'light', JSON.stringify(html));
  await E(`localStorage.setItem('agent-monitor.theme', '"system"')`);
  await emulate('light');
  await flash('the browser chose Sync with system, the computer light', 'light');
}

async function syncWithSystem(ctx) {
  const { h, E, emulate } = ctx;
  await E(`window.__amSamePage = true`);
  await emulate('dark');
  h.check(
    'Sync with system: the computer turning dark turns the open page dark',
    await h.until(`document.documentElement.dataset.theme === 'dark'`, 3000),
  );
  await emulate('light');
  h.check(
    'Sync with system: and light again, on the same page',
    (await h.until(`document.documentElement.dataset.theme === 'light'`, 3000)) && (await E(`window.__amSamePage === true`)),
  );
  await emulate('dark');
  await h.until(`document.documentElement.dataset.theme === 'dark'`, 3000);
}

async function theConfigurationOnAnOpenPage(ctx) {
  const { h, E, srv, writeTeam, theme, clearChoice } = ctx;
  writeTeam('dark');
  await clearChoice();
  await h.load(srv.base);
  await E(`window.__amSamePage = true`);
  writeTeam('light');
  h.check(
    'a reloaded ui.theme applies to the open page (no choice in the browser), without a restart or a new page',
    (await h.until(`document.documentElement.dataset.theme === 'light' && window.__amSamePage === true`, 15000, 200)) &&
      srv.child.exitCode === null,
  );
  await E(setAppearance('dark'));
  writeTeam('system');
  await sleep(3500);
  h.check(
    'a browser that chose keeps its choice when the configuration changes',
    (await theme()) === 'dark' && (await E(`document.documentElement.dataset.themeFrom`)) === 'browser',
  );
  writeTeam('dark');
  await sleep(2500);
}

async function theGear(ctx) {
  const { h, E, srv, clearChoice } = ctx;
  await clearChoice();
  await h.load(srv.base);
  const gear =
    await E(`(() => { const g = document.getElementById('prefs-button'); const r = g.getBoundingClientRect(), rail = document.getElementById('rail').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, bottomGap: rail.bottom - r.bottom, inRail: g.closest('#rail') !== null, tip: g.dataset.tip, label: g.getAttribute('aria-label'), popup: g.getAttribute('aria-haspopup'),
      last: [...document.querySelectorAll('#rail .rail-link')].pop() === g, sectionHeads: [...document.querySelectorAll('.section-head')].some((s) => s.contains(g)) }; })()`);
  h.check(
    'a gear at the bottom of the left rail, named and with the tooltip "Settings"',
    gear.inRail &&
      gear.last &&
      gear.bottomGap >= 0 &&
      gear.bottomGap < 24 &&
      gear.tip === 'Settings' &&
      gear.label === 'Settings' &&
      gear.popup === 'dialog' &&
      !gear.sectionHeads,
    JSON.stringify(gear),
  );
  await h.move(gear.x, gear.y);
  h.check(
    'hovering the gear shows its tooltip',
    await h.until(`(() => { const t = document.querySelector('.tooltip.show'); return !!t && t.textContent === 'Settings'; })()`, 2000),
  );
  return gear;
}

async function theDialogItOpens(ctx, gear) {
  const { h, E } = ctx;
  await h.click(gear.x, gear.y);
  const dlg = await E(`(() => { const d = document.getElementById('preferences'); if (!d) return null;
    const title = document.getElementById(d.getAttribute('aria-labelledby'));
    const group = d.querySelector('.prefs-group');
    const radios = [...d.querySelectorAll('input[type="radio"]')];
    return { open: d.open, modal: d.matches(':modal'), title: title && title.textContent, first: group && group.querySelector('h3').textContent,
      radiogroup: !!d.querySelector('[role="radiogroup"][aria-labelledby]'), names: radios.map((r) => r.labels[0] && r.labels[0].querySelector('.theme-name').textContent),
      previews: [...d.querySelectorAll('.theme-card')].map((c) => c.querySelectorAll('.pv-page').length), focus: document.activeElement && document.activeElement.value,
      checked: (radios.find((r) => r.checked) || {}).value, expanded: document.getElementById('prefs-button').getAttribute('aria-expanded'),
      sentences: [...d.querySelectorAll('p:not(.power-err, .look-err[hidden]), dl, kbd, .theme-hint, .prefs-text, .prefs-default')].length, groups: [...d.querySelectorAll('.prefs-group > h3')].map((h) => h.textContent).join() }; })()`);
  h.check(
    'a click on the gear opens Preferences: a modal dialog named "Settings", its first group Appearance with the cards Light, Dark and Sync with system, each with a preview',
    dlg &&
      dlg.open &&
      dlg.modal &&
      dlg.title === 'Settings' &&
      dlg.first === 'Appearance' &&
      dlg.radiogroup &&
      dlg.names.join() === 'Light,Dark,Sync with system' &&
      dlg.previews.join() === '1,1,2' &&
      dlg.expanded === 'true',
    JSON.stringify(dlg),
  );
  return dlg;
}

async function theWordsOfTheDialog(ctx, dlg) {
  const { h, E } = ctx;
  h.check(
    'Preferences shows labels and values only: no sentence, no key list, no Keyboard shortcuts group',
    dlg && dlg.sentences === 0 && !/Keyboard shortcuts/.test(dlg.groups),
    JSON.stringify(dlg),
  );
  h.check(
    "the focus is on the choice in effect (the configuration's Dark)",
    dlg && dlg.focus === 'dark' && dlg.checked === 'dark',
    JSON.stringify(dlg),
  );
  const heads =
    await E(`[...document.querySelectorAll('#prefs-appearance, #prefs-look-title')].map((t) => { const s = getComputedStyle(t), n = t.nextElementSibling;
    return [s.fontSize, s.fontWeight, s.textTransform, s.letterSpacing, s.color, Math.round(n.getBoundingClientRect().top - t.getBoundingClientRect().bottom)].join(' '); })`);
  h.check(
    'the headings "Appearance" and "Look" have one style and the same distance to what follows',
    heads.length === 2 && heads[0] === heads[1],
    JSON.stringify(heads),
  );
  await h.audit('Preferences open, dark', CANVAS);
  await h.shot('prefs-dark-1470');
}

async function theThemeCards(ctx) {
  const { h, E, theme } = ctx;
  // The panel's places: its box, the room between the theme cards and "Look",
  // the room above and under each card's name, and the button that resets.
  const places = () =>
    E(`(() => { const d = document.getElementById('preferences'), r = (n) => n.getBoundingClientRect(), b = d.querySelector('.prefs-reset');
    const box = r(d), foot = d.querySelector('.theme-foot'), name = foot.querySelector('.theme-name');
    return { box: [box.x, box.y, box.width, box.height].join(), gap: Math.round(r(document.getElementById('prefs-look-title')).top - r(d.querySelector('.theme-cards')).bottom),
      above: Math.round(r(name).top - r(foot).top), under: Math.round(r(foot).bottom - r(name).bottom), reset: b.hidden ? '' : b.textContent }; })()`);
  const unchosen = await places();
  h.check(
    'the names under the theme cards have as much room under them as above',
    Math.abs(unchosen.above - unchosen.under) <= 1,
    JSON.stringify(unchosen),
  );
  h.check('no empty row stands between the theme cards and "Look"', unchosen.gap === 18 && unchosen.reset === '', JSON.stringify(unchosen));
  const cardAt = (c) =>
    E(
      `(() => { const r = document.querySelector('.theme-card[data-choice="${c}"] .theme-pic').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
  let [lx, ly] = await cardAt('light');
  await h.click(lx, ly);
  h.check(
    'a click on the Light card turns the whole page light at once and remembers it',
    await h.until(
      `document.documentElement.dataset.theme === 'light' && localStorage.getItem('agent-monitor.theme') === '"light"' && getComputedStyle(document.querySelector('.topbar')).backgroundColor === 'rgb(246, 248, 250)'`,
      3000,
    ),
  );
  await sleep(400);
  await h.audit('Preferences open, light', CANVAS);
  await h.shot('prefs-light-1470');
  const picked = await places();
  h.check(
    'the first choice moves nothing in the panel, and offers "Default"',
    picked.box === unchosen.box && picked.gap === unchosen.gap && picked.reset === 'Default',
    JSON.stringify({ unchosen, picked }),
  );
  // A click beside the panel (on its backdrop) closes it.
  await h.click(300, 860);
  h.check(
    'a click beside the panel closes it and the focus goes back to the gear',
    await h.until(
      `!document.getElementById('preferences').open && document.activeElement && document.activeElement.id === 'prefs-button'`,
      2000,
    ),
  );
  await h.page('Page.reload');
  await h.until(`!!window.__amReady`, 10000);
  h.check('the choice is remembered after a reload', (await theme()) === 'light' && (await E(`window.__amFlash.sets.length`)) === 1);
  // The selected item of the rail stands out from the rail, about as far in both themes.
  const railStep = () =>
    E(`(() => { const lum = (el) => { const [r, g, b] = getComputedStyle(el).backgroundColor.match(/[\\d.]+/g).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05; };
    const a = lum(document.querySelector('.rail-link[aria-current="page"]')), b = lum(document.querySelector('.rail')); return Math.round(100 * Math.max(a, b) / Math.min(a, b)) / 100; })()`);
  const lightStep = await railStep();
  h.check('the selected rail item can be seen on the light page', lightStep >= 1.25, String(lightStep));
  Object.assign(ctx, { railStep });
}

/** Enter on the gear opens the panel, where the arrow keys choose the theme. */
async function theArrowKeysChoose({ h, E, emulate }) {
  await E(`document.getElementById('prefs-button').focus()`);
  await h.key('Enter');
  h.check(
    'Enter on the gear opens the panel with the focus on the choice in effect',
    await h.until(
      `document.getElementById('preferences').open && document.activeElement && document.activeElement.value === 'light'`,
      2000,
    ),
  );
  await h.key('ArrowRight');
  h.check(
    'the arrow keys choose: Dark',
    await h.until(
      `document.documentElement.dataset.theme === 'dark' && localStorage.getItem('agent-monitor.theme') === '"dark"' && document.activeElement.value === 'dark'`,
      3000,
    ),
  );
  await h.key('ArrowRight');
  h.check(
    'the arrow keys choose: Sync with system (the computer is dark)',
    await h.until(
      `document.documentElement.dataset.theme === 'dark' && localStorage.getItem('agent-monitor.theme') === '"system"' && document.activeElement.value === 'system'`,
      3000,
    ),
  );
  await emulate('light');
  h.check(
    'chosen in the panel, Sync with system follows the computer at once',
    await h.until(`document.documentElement.dataset.theme === 'light'`, 3000),
  );
  await emulate('dark');
  // The cross-fade is over (the page takes no pointer input during it).
  await h.until(
    `document.documentElement.dataset.theme === 'dark' && !document.getAnimations().some((a) => a.effect && a.effect.pseudoElement)`,
    3000,
  );
}

async function thePanelByKeyboard(ctx) {
  const { h, E, railStep } = ctx;
  await theArrowKeysChoose(ctx);
  await h.key('Tab');
  const tabbed = await E(
    `(() => { const a = document.activeElement; return { inside: document.getElementById('preferences').contains(a), cls: a && a.className }; })()`,
  );
  h.check('Tab stays inside the open panel', tabbed.inside, JSON.stringify(tabbed));
  await h.key('Escape');
  const after = await E(
    `({ open: document.getElementById('preferences').open, focus: document.activeElement && document.activeElement.id })`,
  );
  h.check(
    'Escape closes the panel and the focus goes back to the gear',
    !after.open && after.focus === 'prefs-button',
    JSON.stringify(after),
  );
  const gearTip = `(() => { const t = document.getElementById('tooltip'); return !!t && !t.hidden ? t.textContent : ''; })()`;
  await sleep(500);
  h.check('the focus handed back brings no tooltip over the page', (await E(gearTip)) === '', await E(gearTip));
  await h.key('ArrowUp');
  const darkStep = await railStep();
  h.check('the selected rail item can be seen on the dark page', darkStep >= 1.25, String(darkStep));
  h.check(
    'an arrow key that walks the rail still shows the tooltip',
    await h.until(`(${gearTip}) !== '' && document.activeElement.matches('.rail-link:not(#prefs-button)')`, 2000),
    await E(gearTip),
  );
}

async function theWaysToClose(ctx) {
  const { h, E } = ctx;
  // An Escape that a popover or a tooltip uses leaves the panel open.
  const panelOpen = () => E(`document.getElementById('preferences').open`);
  const pinned = () => E(`document.querySelector('.live-box').classList.contains('pinned')`);
  await E(`document.querySelector('.live').focus()`);
  await h.key('Enter');
  const wasPinned = await pinned();
  await E(`document.getElementById('prefs-button').click()`);
  await h.until(`document.getElementById('preferences').open`, 2000);
  await h.key('Escape');
  await sleep(300);
  h.check(
    'Escape with the freshness popover pinned behind the panel closes the popover alone',
    wasPinned && !(await pinned()) && (await panelOpen()),
    JSON.stringify([wasPinned, await pinned(), await panelOpen()]),
  );
  // the panel has no tooltip of its own: one is put on its close button
  await E(`document.querySelector('.prefs-close').setAttribute('data-tip', 'Close')`);
  await h.move(...(await h.center('.prefs-close')));
  const tipShown = `!!document.getElementById('tooltip') && !document.getElementById('tooltip').hidden`;
  const tipped = await h.until(tipShown, 3000);
  await h.key('Escape');
  await sleep(300);
  h.check(
    'Escape with a tooltip shown in the panel hides the tooltip alone',
    tipped && !(await E(tipShown)) && (await panelOpen()),
    String(tipped),
  );
  await E(`document.querySelector('.prefs-close').removeAttribute('data-tip')`);
  await h.move(300, 860);
  await h.key('Escape');
  h.check('the next Escape closes the panel', await h.until(`!document.getElementById('preferences').open`, 2000));
  await E(`document.getElementById('prefs-button').click()`);
  await h.until(`document.getElementById('preferences').open`, 2000);
  const close = await h.center('.prefs-close');
  await h.click(close[0], close[1]);
  h.check(
    'the close button closes it',
    await h.until(`!document.getElementById('preferences').open`, 2000),
    JSON.stringify(
      await E(
        `(() => { const e = document.elementFromPoint(${close[0]}, ${close[1]}); return { at: [${close[0]}, ${close[1]}], hit: e && (e.className.baseVal !== undefined ? e.tagName : e.className), open: document.getElementById('preferences').open }; })()`,
      ),
    ),
  );
}

async function theConfigurationsDefault(ctx) {
  const { h, E } = ctx;
  // "Use the configuration's default" forgets the browser's choice.
  await E(`document.getElementById('prefs-button').click()`);
  await h.until(`document.getElementById('preferences').open`, 2000);
  const reset = await h.center('.prefs-reset');
  await h.click(reset[0], reset[1]);
  const after2 =
    await E(`({ stored: localStorage.getItem('agent-monitor.theme'), from: document.documentElement.dataset.themeFrom, theme: document.documentElement.dataset.theme,
    hidden: document.querySelector('.prefs-reset').hidden, focus: document.activeElement && document.activeElement.value })`);
  h.check(
    "\"Use the configuration's default\" forgets the browser's choice: the configuration's Dark applies again, the focus on it",
    after2.stored === '""' && after2.from === 'config' && after2.theme === 'dark' && after2.hidden && after2.focus === 'dark',
    JSON.stringify(after2),
  );
  await h.key('Escape');
}

async function theCrossFade(ctx) {
  const { h, E, emulate } = ctx;
  const fade = (to) =>
    E(`import('/app/appearance.js').then((m) => { m.setChoice(${JSON.stringify(to)});
    const anims = document.getAnimations().filter((a) => a.effect && a.effect.pseudoElement && a.effect.pseudoElement.startsWith('::view-transition'));
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => {
      const later = document.getAnimations().filter((a) => a.effect && a.effect.pseudoElement && a.effect.pseudoElement.startsWith('::view-transition'));
      // The old and the new picture fade (opacity; mix-blend-mode is a
      // constant); the group around them keeps its size and place.
      const pair = later.filter((a) => /^::view-transition-(old|new)/.test(a.effect.pseudoElement));
      const props = pair.flatMap((a) => a.effect.getKeyframes().flatMap((k) => Object.keys(k).filter((p) => !['offset', 'easing', 'composite', 'computedOffset', 'mixBlendMode'].includes(p))));
      const group = later.filter((a) => /^::view-transition-group/.test(a.effect.pseudoElement)).map((a) => { const k = a.effect.getKeyframes(); return k.length < 2 || ['transform', 'width', 'height'].every((p) => k[0][p] === k[k.length - 1][p]); });
      r({ theme: document.documentElement.dataset.theme, vt: later.length, pair: pair.length, props: [...new Set(props)], still: group.every(Boolean), ms: pair.map((a) => a.effect.getTiming().duration) });
    }))); })`);
  const f1 = await fade('light');
  h.check(
    'a change of theme cross-fades the page (a view transition of opacity, about a quarter of a second)',
    f1.theme === 'light' &&
      f1.pair >= 2 &&
      f1.props.length > 0 &&
      f1.props.every((p) => p === 'opacity') &&
      f1.still &&
      f1.ms.every((d) => d >= 150 && d <= 400),
    JSON.stringify(f1),
  );
  await h.until(
    `!document.getAnimations().some((a) => a.effect && a.effect.pseudoElement && a.effect.pseudoElement.startsWith('::view-transition'))`,
    5000,
  );
  await emulate('dark', 'reduce');
  // Only the animations of the view transition count: the page has others of
  // its own (a pulse after an event, say, or a slime's outfit finishing) that run
  // whenever an event arrives.
  const f2 = await fade('dark');
  h.check('under reduced motion the theme changes at once, with no cross-fade', f2.theme === 'dark' && f2.vt === 0, JSON.stringify(f2));
  await emulate('dark');
}

async function theSectionsFollow(ctx) {
  const { h, E } = ctx;
  const toggles = [];
  for (const s of ['agents', 'containers', 'pr-previews']) {
    await E(`location.hash = '#/${s}'`);
    await sleep(900);
    toggles.push(
      ...(await E(
        `[...document.querySelectorAll('button, [role="button"], [role="switch"], [role="radio"], input')].filter((b) => !b.closest('#preferences') && b.getClientRects().length && /^(dark|light)$/i.test((b.textContent || b.value || b.getAttribute('aria-label') || '').trim())).map((b) => '${s}: ' + b.outerHTML.slice(0, 80))`,
      )),
    );
  }
  h.check('no section has a Dark/Light toggle of its own', toggles.length === 0, toggles.join(' | '));
  for (const t of ['light', 'dark']) {
    await E(setAppearance(t));
    // The PR previews sit on the page's own surface, as
    // the other sections do: the first opaque background behind the section
    // is the page's --bg-main token in this theme.
    const pr = await E(
      `(() => { let n = document.getElementById('section-pr-previews'); while (n) { const c = getComputedStyle(n).backgroundColor; if (!/rgba\\(.*, 0\\)$|transparent/.test(c)) return c; n = n.parentElement; } return ''; })()`,
    );
    const want = await E(
      `(() => { const p = document.createElement('span'); p.style.color = 'var(--bg-main)'; document.body.append(p); const v = getComputedStyle(p).color; p.remove(); return v; })()`,
    );
    h.check(`the PR previews follow the page (${t}: the page's own surface, no palette of their own)`, pr === want, pr + ' vs ' + want);
  }
  await E(`location.hash = '#/agents'`);
}

async function theAuditedCanvas(ctx, w, hh, tag) {
  const { h, E } = ctx;
  await h.until(`document.querySelectorAll('.ag-box').length > 3`, 10000);
  await h.shot(`agents-${tag}`);
  // A hovered box.
  const c = await h.center('.ag-box[data-type="coordinator"]');
  await h.move(c[0], c[1]);
  await sleep(400);
  await h.move(w - 20, hh / 2);
  // The Slimes mode.
  await E(
    `(localStorage.setItem('agent-monitor.look', '"slimes"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  await sleep(500);
  await E(
    `(localStorage.setItem('agent-monitor.look', '"professional"'), window.dispatchEvent(new StorageEvent('storage', { key: 'agent-monitor.look' })))`,
  );
  await sleep(300);
}

async function theDelayedPopover(ctx, t, w, hh, tag) {
  const { h, E } = ctx;
  // "Delayed · 1": the one status button and its popover, and the notices.
  await E(`import('/app/store.js').then((m) => { m.holdForTest(true); const iso = (a) => new Date(Date.now() - a).toISOString(); const fresh = [{ id: 'mail', name: 'Mail', everySeconds: 15, checkedAt: iso(90000), changedAt: iso(90000) }];
        m.inject('state', Object.assign({}, m.store.state, { serverTime: iso(0), delayed: false, sources: [], live: Object.assign({}, m.store.state.live, { notified: true, polled: [], refreshSeconds: 15, fresh }), notices: [{ id: 'restart', level: 'info', text: 'Changes to port take effect after a restart.' }, { id: 'demo', level: 'info', text: 'Demo data' }] }));
        m.inject('heartbeat', { serverTime: iso(0), updatedAt: iso(1000), delayed: false, sources: fresh }); })`);
  await h.until(`document.querySelector('.live').textContent.trim() === 'Delayed · 1'`, 2000);
  if (await E(`getComputedStyle(document.getElementById('tb-more')).display !== 'none'`)) {
    await h.click(...(await h.center('#tb-more')));
    await sleep(150);
  }
  await h.click(...(await h.center('.live')));
  await sleep(300);
  await h.audit(`"Delayed" and its popover, ${w}x${hh}`, CANVAS);
  await h.shot(`delayed-${tag}`);
  const inMenu = await E(`document.getElementById('tb-controls').classList.contains('open')`);
  await h.key('Escape');
  if (inMenu)
    h.check(
      `Escape closes the pinned popover and keeps the open menu (${t}, ${w}x${hh})`,
      await E(
        `!document.querySelector('.live-box').classList.contains('pinned') && document.getElementById('tb-controls').classList.contains('open')`,
      ),
    );
  if (await E(`document.getElementById('tb-controls').classList.contains('open')`)) await h.click(...(await h.center('#tb-more')));
}

async function theLostConnection(ctx, w, hh, tag) {
  const { h, E } = ctx;
  // The live text turned amber (nothing read for a minute on the page's
  // clock), then the connection lost (red, the logo worried).
  await E(`window.__amShift = 65000`);
  await h.until(`document.querySelector('.live').dataset.mode === 'stale'`, 4000);
  await h.audit(`the live text gone amber, ${w}x${hh}`, CANVAS);
  await E(`import('/app/store.js').then((m) => m.dropForTest())`);
  await h.until(`document.querySelector('.live').dataset.mode === 'down'`, 4000);
  await h.audit(`the connection lost, ${w}x${hh}`, CANVAS);
  await h.shot(`disconnected-${tag}`);
  await E(`window.__amShift = 0`);
  await E(`import('/app/store.js').then((m) => m.holdForTest(false))`);
  await h.until(`document.querySelector('.live').dataset.mode !== 'down'`, 8000);
}

async function theAuditedPreferences(ctx, t, w, hh, tag) {
  const { h, E } = ctx;
  // The rail on a phone, and Preferences.
  if (w < 500) {
    await E(`document.getElementById('rail-toggle').click()`);
    await sleep(300);
    const g = await E(
      `(() => { const r = document.getElementById('prefs-button').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, bottom: innerHeight - r.bottom, visible: r.width > 0 && r.left >= 0 }; })()`,
    );
    h.check(
      `on a phone (${t}) the gear is in the same place: the foot of the opened rail`,
      g.visible && g.bottom >= 0 && g.bottom < 24,
      JSON.stringify(g),
    );
    await h.audit(`the open rail, ${w}x${hh}`, CANVAS);
    await h.click(g.x, g.y);
  } else {
    await E(`document.getElementById('prefs-button').click()`);
  }
  await h.until(`document.getElementById('preferences').open`, 2000);
  await sleep(300);
  const fits = await E(
    `(() => { const r = document.getElementById('preferences').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })()`,
  );
  h.check(`the Preferences panel fits the window (${t}, ${w}x${hh})`, fits);
  await h.audit(`Preferences, ${w}x${hh}`, CANVAS);
  await h.shot(`prefs-${tag}`);
  await h.key('Escape');
}

async function theOtherSections(ctx, w, hh, tag) {
  const { h, E } = ctx;
  // The other sections.
  await E(`location.hash = '#/containers'`);
  await sleep(900);
  await h.audit(`the containers' empty state, ${w}x${hh}`, CANVAS);
  await h.shot(`containers-${tag}`);
  await E(`location.hash = '#/pr-previews'`);
  await h.until(`document.querySelectorAll('.pr-row').length > 0`, 6000);
  await h.audit(`the PR previews' list, ${w}x${hh}`, CANVAS);
  await E(`document.querySelector('.pr-row a, .pr-row').click()`);
  await h.until(`!!document.querySelector('.markdown-body')`, 6000);
  await sleep(600);
  await h.audit(`a PR draft's description, ${w}x${hh}`, CANVAS);
  await h.shot(`pr-${tag}`);
  await E(`location.hash = '#/agents'`);
  await sleep(300);
}

async function anAuditedScreen(ctx, t, w, hh) {
  const { h, srv } = ctx;
  await h.viewport(w, hh);
  await h.load(srv.base);
  await sleep(700);
  const tag = `${t}-${w}`;
  await theAuditedCanvas(ctx, w, hh, tag);
  await theDelayedPopover(ctx, t, w, hh, tag);
  await theLostConnection(ctx, w, hh, tag);
  await theAuditedPreferences(ctx, t, w, hh, tag);
  await theOtherSections(ctx, w, hh, tag);
}

async function theContrastAudit(ctx) {
  const { E } = ctx;
  for (const t of ['dark', 'light']) {
    await E(`localStorage.setItem('agent-monitor.theme', ${JSON.stringify(JSON.stringify(t))})`);
    for (const [w, hh] of [
      [1470, 900],
      [390, 844],
    ]) {
      await anAuditedScreen(ctx, t, w, hh);
    }
  }
}

Harness.main(async (h) => {
  const bin = h.build();
  const empty = path.join(h.work, 'no-runtimes');
  mkdirSync(empty, { recursive: true });
  const cfgFile = path.join(h.work, 'team.json');
  let stamp = Date.now() / 1000;
  const writeTeam = (theme) => {
    writeFileSync(cfgFile, JSON.stringify(TEAM(theme), null, 2));
    stamp += 5;
    utimesSync(cfgFile, stamp, stamp);
  };
  writeTeam('dark');
  const srv = await h.serve(bin, ['-config', cfgFile], 0, { AGENT_MONITOR_CONTAINERS_ROOT: empty });
  await h.browser();
  await h.page('Page.addScriptToEvaluateOnNewDocument', { source: FLASH_PROBE });
  await h.viewport(1470, 900);
  const E = (x) => h.evaluate(x);
  const theme = () => E(`document.documentElement.dataset.theme`);
  const clearChoice = () => E(`localStorage.removeItem('agent-monitor.theme')`);
  const emulate = (scheme, reduced = 'no-preference') =>
    h.page('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-color-scheme', value: scheme },
        { name: 'prefers-reduced-motion', value: reduced },
      ],
    });
  await emulate('dark');

  const ctx = { h, E, srv, writeTeam, theme, clearChoice, emulate };
  await noFlashAtLoad(ctx);

  await syncWithSystem(ctx);

  await theConfigurationOnAnOpenPage(ctx);

  const gear = await theGear(ctx);
  const dlg = await theDialogItOpens(ctx, gear);
  await theWordsOfTheDialog(ctx, dlg);
  await theThemeCards(ctx);

  await thePanelByKeyboard(ctx);
  await theWaysToClose(ctx);
  await h.key('Escape');
  await theConfigurationsDefault(ctx);

  await theCrossFade(ctx);

  await theSectionsFollow(ctx);

  await theContrastAudit(ctx);
  h.check('no console errors or CSP violations', h.problems.length === 0, h.problems.slice(0, 5).join(' | '));
});
