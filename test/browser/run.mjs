#!/usr/bin/env node
// Runs the headless browser checks one after the other, in the order of
// `checks` below: first every check on the default (dark) page, then the
// structural ones again on the light page. A check that fails
// does not stop the run; the table at the end says which did, with the
// number of assertions that passed and failed in each.
//
//   node test/browser/run.mjs [--area NAME[,NAME...]] [--theme dark|light]
//                             [--out DIR] [--chrome PATH] [--timeout SECONDS] [--list]
//                             [--script FILE]
//
//   --area    only the checks of that area: its name, or every name that
//             starts with it and a dash (containers: containers,
//             containers-many and containers-stacks); several areas separated by commas
//   --theme   only that appearance (the default runs dark, then light)
//   --out     screenshots of every check go to DIR/<check>[.light]
//   --timeout SECONDS  a check running longer is stopped with its whole
//             process group (SIGTERM, SIGKILL after 5 s) and fails; default 900.
//             The time counts from the moment the check holds its heavy-run
//             slot (its `SLOT held` line), not from its start
//   --slot-wait SECONDS  the most a check may wait for its heavy-run slot,
//             then it is stopped and fails; default 7200 (lib/cap.mjs)
//   --chrome  the Chrome or Chromium executable to use
//   --script  run that one file as the only check, whatever the list says
//             (cleanup.mjs uses it to stop a runner in every way)
//   --list    print the checks and what each proves, run nothing
//
// Every check also runs on its own: node test/browser/<name>.mjs [--theme light].
// Needs Node 22+, Chrome and git; see test/browser/README.md.

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminateGroup } from './lib/harness.mjs';
import { AreaCap } from './lib/cap.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// name: the file without .mjs; light: also run on the light page; about: one line.
export const checks = [
  {
    name: 'agents3',
    light: true,
    about:
      'the v3 Agents page (the landing page) on invented data: a box for each running agent and its connections, a stable layout, pan / zoom / fit, the highlight, the needs-you badge, the strip, the full-screen documents with Esc back to the same place, the Answer box, the old addresses, the safe Markdown renderer',
  },
  {
    name: 'agents-drawer-width',
    light: true,
    about:
      'the Agents details drawer made wider and narrower by its left edge (mouse, keyboard, double click): the diagram behind keeps its place, the limits, the kept width, a scrolled drawer, one layout a frame, no handle on a phone',
  },
  {
    name: 'page-columns-width',
    light: true,
    about:
      'the right column of a task, worker or coordinator document and the sidebar of a PR preview made wider and narrower by their left edges: the limits, nothing cut at the smallest, the kept width, a document read again, no handle where the column goes under the text',
  },
  {
    name: 'docs-panel',
    light: true,
    about:
      'the opened documents of the Agents page: a coordinator opened after a worker marks no worker as open; the reports a job or a task names open from their names and from the list of the task, with the way back and Raw; a document that does not exist says so once; the details column folds to a strip and opens again by button, strip and key, kept over a restart',
  },
  {
    name: 'docs-panel-tables',
    light: true,
    about:
      'the tables of a written report: every cell wraps and no word is broken, the card is wider than its text where the table needs it, a table that still does not fit scrolls in its own box, also in the column beside a worker’s text',
  },
  {
    name: 'docs-leave',
    light: true,
    about:
      'a job or task page that waits for its answer (what the page knows at once, one line of waiting, whole when the answer is in) and a page that is left: its unfinished reads are ended, the next page asks within 200 ms, its first read and the first reads of its list of reports and of a worker panel are marked as clicked',
  },
  {
    name: 'agents-view',
    light: true,
    about:
      'how the Agents diagram makes room and fits: the opened card stands whole beside the panel and the diagram goes back on close, the hover box goes on opening, the panel has no empty section, Fit up to 150 % in Professional, names of one size for each kind of card, lines straight into their arrows',
  },
  {
    name: 'agents-hands',
    light: true,
    about:
      'two fingers, the wheel and a pinch on the Agents diagram, in both looks: the view moves by exactly the deltas, Command and Control zoom, a pinch is taken once, what runs on of a scroll stays what it was, a panel scrolls by itself, a moved view is kept, the hover goes and comes back, a slime still jumps',
  },
  {
    name: 'agents-backlink',
    light: true,
    about:
      'the back button of every Agents detail page (coordinator, Orchestrator, worker, task, missing): a round arrow on the page left of the content, its name and tooltip, the hover ground, a keyboard focus ring, click, Enter, Space, Escape and the mouse back button go back, it adds no history entry and forward returns, in both looks',
  },
  {
    name: 'oldsurfaces',
    light: true,
    about:
      'the old board, cards, Activity and Tests panels, bot counters and roster of bots are not reachable anywhere; the Slimes mode draws exactly the agents of the work feed; the box of a slime opens the same document and worker details as a Professional box; the slime library is served and the old tree is not',
  },
  {
    name: 'library',
    light: true,
    about:
      'the slimes library page: every design and animation of the engine drawn live from web/slimes/, hover, click and reduced motion; not linked from the app',
  },
  {
    name: 'opened',
    light: true,
    about:
      'what opens from the diagram and the PR previews: card tips, running time, a job’s result and view, each fact once, an opened draft, the drafts folder sentence',
  },
  {
    name: 'agents-sharp',
    light: true,
    about:
      'the zoomed diagram in both looks: after every kind of zoom, a view restored at start and another window size it is drawn anew at its zoom, on whole pixels, with no layer inside and each spinner in its place, and nothing jumps',
  },
  {
    name: 'agents-visual',
    light: true,
    about:
      'the visual Agents canvas: glyphs, state rings, model chips, progress bars, a coordinator’s projects, task bar and avatars, constant card detail across zoom levels, the key and flag chips with their hover sentences, the document error card with Retry and Raw, the cards of a missing, silent or empty feed, the top bar on a document page',
  },
  {
    name: 'slimes',
    light: true,
    about:
      'the Slimes mode of the Agents page (the same canvas drawn as slimes: same agents, layout and connections, moods, soft curves, hover facts, a slime jumps at a click and its box opens the document, the toggle keeps pan and zoom, light under reduced motion) and the slim top bar on every page of the left bar',
  },
  {
    name: 'slimes-coordinators',
    about:
      'what the coordinators wear on the Slimes canvas: with the default theme four wear four items and a fifth goes round, the names alone decide (a new page, the lanes reversed), fewer lanes keep the looks; a pack with one rule, or with rules naming different words, dresses them alike',
  },
  {
    name: 'clicks',
    light: true,
    about:
      'every special click of web/slimes/README.md with a real pointer while the canvas paints the slime: the body and what it wears jump and open nothing, the card opens the details, each prop of the logo does its own thing, also on Enter, the lamp and candle change the light; far out, in both looks, a slime jumps and the name and the card open the details; and taps of a finger at two phone sizes, on a web view whose shape tests take only an SVGPoint',
  },
  {
    name: 'v3-usage-system',
    light: true,
    about:
      'the v3 Usage and System pages: hover shows exact numbers, tables match the charts, no budget, a failing agent system, an overdue cadence, both themes at three window sizes',
  },
  {
    name: 'v3-usage-system-links',
    light: true,
    about:
      'what Usage and System name opens and stands in its place: the ids of the top tasks and jobs are links, the notification log has no empty column and links every well-formed id, a cause keeps its words, the vault’s tables share their columns, no pass is said once',
  },
  {
    name: 'v3-usage-system-reports',
    light: true,
    about:
      'past weeks on Usage, failures by cause and the daily check on System: the week control and the address, every state of the report answers, both looks, phone sizes',
  },
  {
    name: 'usage-system-true',
    light: true,
    about: 'what Usage and System say is true and quiet: crafted answers shaped as the live ones are, over invented data',
  },
  {
    name: 'expenses',
    light: true,
    about:
      'the read-only Expenses tab on demo data: dual-axis stacked bars + cumulative SVG curve, USD/EUR toggle, By Org/By Kind switch, org/kind/agent/search filters, sorting, resizable read-only detail drawer with locked FX rate and Markdown reason/how, dark and light themes',
  },
  {
    name: 'memory',
    light: true,
    about:
      'the v3 Memory page on invented notes and a fake asys: the map (marks, axis names, the newest notes), facets that filter it, search highlights, the reader with the whole note, quote, chain and links, focus mode and keyboard walking, pan and zoom, the sortable table, #/memory/<id>, hostile Markdown, live and not-connected states, three window sizes, no foreign request',
  },
  {
    name: 'memory-crowds',
    light: true,
    about:
      "the crowded places of the Memory map on invented notes: a crowd mark shows the three authors with most notes and grows no wider; a long list of a crowd says above its lines how many notes it holds, the keys walk the lines under it; the pointer is told title and author, or number and authors, on the map's plate and in no second box, the keys in the tip",
  },
  {
    name: 'memory-told',
    light: true,
    about:
      'what the Memory map tells under a resting pointer while the map moves, on 200 invented notes: no frame reads layout while a note is told, by the wheel, the keys and Fit, and it prints the draw time of those frames; the plate and the unseen words go or go on as a turn, a filter, a reload, an emptied map, a new size, the buttons, the list or the reader take the mark from under the pointer, and the tip of the keys stays',
  },
  {
    name: 'memory-inforce',
    light: true,
    about:
      'how the Memory page shows the notes no longer in force: all there on opening, superseded and expired ones in their own rows of the map and fainter in the table and lists, the text still 4.5:1; the Status filter narrowing to what is ticked; the ticks in the address and kept over a reload, a new start, another page, back, forward and a phone’s sheet; an older address or setting hiding nothing; the note that replaced one a click away, when one expired; the search finding all of them; a task’s offer showing all its notes with the kept Status left as it was; the wording of a full search answer; a note replaced while the page is open moves to its new row, nothing else jumping; a status nobody knows in force everywhere',
  },
  {
    name: 'memory-look',
    light: true,
    about:
      "the Memory map on 160 invented notes at 1440x900 and 1100x720, as first shown, turned, with a note open and with a crowded place: every column and row name by its own strip, the open note's date as in its chain, the title beside it whole, a click on the crowded place lists its notes; with --out, pictures of each",
  },
  {
    name: 'memory3d',
    light: true,
    about:
      "the Memory map: one mark per note, all of one size, an author's shape and colour token on the canvas; the axis names on their points and strips in turned views and at two sizes; a full cell as one crowd mark whose list, newest first, opens the chosen note; hover, click, select and links; turn, resize, Fit; the table's centre stays; idle at rest",
  },
  {
    name: 'memory3d-names',
    light: true,
    about:
      "the names of the Memory map's two axes at every turn, thirteen tilts and six zooms, at three window sizes: each is there and plain while its row ends in the map, beside that end and nearest to it, over no other name, date or button; far out fewer, each at its own row, from under the floor too some on each side; none stands half faded while the map rests, it comes to that by itself and then nothing is drawn, for who wants no motion too; a slow turn moves no name without its row and makes none blink; every date is level with the outermost left corner of its own floor and nearest to it, on no line of the box, the newest there, not closer than the fit, wherever a corner of its floor is in the map and the others but for one in fifty, at one corner that is kept until another is clearly further out, and none is cut away in one step: they fade where another corner becomes the outermost one; a map taken away leaves nothing behind on the page",
  },
  {
    name: 'memory3d-centre',
    light: true,
    about:
      'where the Memory map stands, on 1 to 365 days of invented notes, few and many a day, in three window sizes with the panels open and closed and on a phone: at every turn and tilt of the distance of Fit in the middle of the whole height of the map, whole, with room to spare on a wide map; a turn moves its centre in small steps; a zoom in from Fit takes its place and size one way in small steps to where they stay; with the reader over the map, in the room it leaves, which the map follows as it comes, goes and is dragged',
  },
  {
    name: 'memory3d-near',
    light: true,
    about:
      "the dates of the Memory map zoomed in to the greatest, from 24 directions, at five tilts, three window sizes, panels open and closed: one column down the left side that reads from the newest to the oldest in every view, as many as have room, the newest among them unless that costs more than half of the others, each on its own floor's line, over no other date, name or button; the order holds and none jumps while the map turns or comes closer",
  },
  {
    name: 'memory3d-dates',
    light: true,
    about:
      'the floors of the Memory map and their names: no floor says a date its notes do not have, "Earlier" and "Later" hold what the date axis does not, at most 120 floors, mistaken dates cost no time, midnight, and the date presets count back from today',
  },
  {
    name: 'memory-resize',
    light: true,
    about:
      "the Memory page's two side panels can be made narrower and wider: a drag handle on each (mouse and keyboard, with a smallest and a largest width that always leave the map its room), a double click or Enter for the usual width, the widths kept over a reload, no handle on a collapsed panel, no effect on the docked panels and no handle on them on a window narrower than 900 px",
  },
  {
    name: 'memory-reader-width',
    light: true,
    about:
      "the reader lying over the Memory table or map, on 200 invented notes: the docked reader's drag handle on its edge (mouse, keyboard, double click), one kept width for both, the table fitting beside it live with its title about half of a little one and no flicker of its columns, the map unmoved, the note's text held in place, the drag's frames; no handle on a phone's sheet",
  },
  {
    name: 'memory-theme',
    about:
      'the colours of the Memory map after a change of the theme or the look made while another page or the table is shown, also in a web view that answers for hidden elements with the colours from before',
  },
  {
    name: 'memory-shelves',
    light: true,
    about:
      "the Memory map's shelves on 180 invented notes: the four values of confidence and one nothing knows, in the map, filters, table and reader; its dates and names at every turn, tilt and zoom",
  },
  {
    name: 'memory-turn',
    light: true,
    about:
      'what turning and hovering the Memory map with 1000 invented notes costs: the frame and handler times, one draw for each change, no rebuild, nothing drawn while nothing changes',
  },
  {
    name: 'gutters',
    light: true,
    about:
      'the same room left and right on every page of cards and lists, a draft whose side column ends with its tabs, tabs that keep their places, first cards at one distance from the top, and the empty states of Containers and PR previews in one place, alike and without a frame',
  },
  { name: 'containers', light: true, about: 'the Containers section against an invented container runtime' },
  { name: 'containers-many', light: true, about: 'the Containers section with a long list' },
  {
    name: 'containers-stacks',
    light: true,
    about: 'Add from repository (fake git and docker); "?" opens nothing and Settings has no key list',
  },
  {
    name: 'containers-panel-width',
    light: true,
    about:
      'the Add from repository panel made wider and narrower by its left edge (mouse, keyboard, double click): nothing opens or scrolls, the limits, nothing cut at its smallest, the kept width, no handle where it fills the window, beside the rows or over them alike however opened, the rows’ one-line width beside a scroll bar',
  },
  { name: 'prpreviews', light: true, about: 'the PR previews section with invented drafts' },
  {
    name: 'prchips',
    light: true,
    about:
      "the PR previews' project chips: one chip per repository of a project that holds several, a single-repository project keeps its chip",
  },
  {
    name: 'prsteady',
    light: true,
    about:
      'the PR previews while they are read: what the bar and the rows say, a draft that changes under the reader, a server that goes away and comes back, narrow lines, the copy button, long files',
  },
  {
    name: 'prhead',
    light: true,
    about:
      'what the PR previews say of a draft is whole and true: the head of a file at every width, kind of change and width of the tree, a copied path, the ages of the list',
  },
  {
    name: 'prtree-width',
    light: true,
    about:
      'the file tree of a draft made wider and narrower by its right edge (mouse, keyboard, double click): nothing opens or jumps, the limits, the kept width, a hidden tree, one layout a frame, no handle where the tree is a drawer',
  },
  { name: 'prrender', about: 'the GitHub rendering of PR descriptions, with hostile drafts' },
  {
    name: 'prsource',
    light: true,
    about: 'where the PR previews come from and how fresh: the clone line, the amber warnings, the refresh buttons, the status table rows',
  },
  { name: 'prcompare', about: 'the PR previews base and compare pickers against a real temporary repository' },
  {
    name: 'prworktrees',
    light: true,
    about: 'direct project, repository, worktree, and branch browsing with zero draft files',
  },
  {
    name: 'power',
    light: true,
    about:
      'the power choice in Settings: full power or battery saver, and Auto where a queue command keeps the mode; a refusal shown inline',
  },
  { name: 'fresh', light: true, about: 'how long ago the shown page was read, per-source liveness and the stalled state' },
  {
    name: 'unanswered',
    light: true,
    about:
      'a monitor that does not answer: every page says the same with Try again and no status code, what was read stays, and the bar says how old it is',
  },
  {
    name: 'live',
    about:
      "every change of the agent system's files reaches its page after a push, the median of five within 1 s (100 ms with --strict); open documents and notes follow; no request while quiet, its own rate while not in front; a restart and a burst",
  },
  {
    name: 'shell-reload',
    about:
      'a normal and a hard reload with 5 other visible tabs of the same origin is ready within 1000 ms (a page closes every stream when it is left); one tab holds the only /api/stream and passes it on to the others; when it closes (or stays hidden past 5 s) another tab takes the stream over and the status shows connected; without Web Locks or BroadcastChannel a tab keeps its own stream; no lock, channel or stream leak after many reloads',
  },
  {
    name: 'eyes',
    light: true,
    about:
      'every slime with open eyes outside the agents canvas turns its eyes to the pointer within about 150 ms, smoothly; canvas slimes and shut or undrawn eyes keep still; reduced motion faces the pointer without travel',
  },
  {
    name: 'bar',
    light: true,
    about:
      'the one bar on every page and opened page at two sizes: nothing overlaps, leaves it or is cut short, drag marks, the mascot inside it in every outfit, Back, Escape, Settings and Refresh',
  },
  { name: 'outfits', about: "the logo's outfits by weather and its drinks" },
  { name: 'edges', about: 'scroll bars that take room: the colours of pages and opened pages go through to the edge, dark and light' },
  { name: 'appearance', about: 'dark, light and system appearance' },
  {
    name: 'look',
    about:
      'the Professional | Slimes look: chosen in Settings, on the root element before first paint, followed by the Agents view; Professional draws no slime on any page, Slimes still does',
  },
  {
    name: 'mobile',
    about:
      "the installable phone app: the manifest, the install meta, icons, standalone mode with a notch, and the tailnet mode's refusals; and the diagram under fingers at two phone sizes: the first view, the pinch, the targets",
  },
  {
    name: 'mobile-pages',
    about:
      "the pages on a phone, touch at 412x839 and 863x360, dark and light: 44 px targets, the panel of an agent, Memory's sheets, long press, a container's view, Usage and System",
  },
  {
    name: 'mobile-back',
    about:
      'back on a phone, touch at 412x839 and 863x360, dark and light: what lies over the page closes first, the rail, sheets, panels, menus and dialogs, with no history entry left; a mouse desktop at 1440 walks as before',
  },
  {
    name: 'livereload',
    light: true,
    about:
      'the -web-dir live reload: a script edit reloads the open page within 2 s keeping route and scroll, a stylesheet edit is swapped without a reload, nothing of it without -web-dir',
  },
  {
    name: 'heavyslots',
    about:
      'the machine-wide limit of 6 heavy runs: seven in parallel never exceed six, a killed holder frees its slot, the limit file, the off switch, the priority reserve, the cap of the battery saver',
  },
  {
    name: 'runcap',
    about:
      "the runner's time cap counts from the moment an area holds its heavy-run slot: a long wait leaves the full cap, a stuck area is stopped after the cap of running, a wait that never ends is stopped at its own bound",
  },
  {
    name: 'cleanup',
    about:
      "no server, Chrome or temporary folder is left behind: normal end, failure, uncaught error, SIGTERM, SIGKILL, a killed parent, the runner's timeout and its own end",
  },
  {
    name: 'sweep',
    about:
      "a check killed with its watchdog leaves a Chrome and a folder; the next check's start removes exactly those and nothing that looks like them",
  },
];

const args = process.argv.slice(2);
const opt = (name, def = '') => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};

if (args.includes('--list')) {
  for (const c of checks) console.log(c.name.padEnd(16) + (c.light ? 'dark+light  ' : 'dark        ') + c.about);
  process.exit(0);
}

const areas = opt('area').split(',').filter(Boolean);
const only = opt('theme');
if (only && only !== 'dark' && only !== 'light') {
  console.error('run.mjs: --theme must be dark or light');
  process.exit(2);
}
const script = opt('script');
const picked = script
  ? [{ name: path.basename(script, '.mjs'), file: path.resolve(script), about: 'a script given with --script' }]
  : areas.length
    ? checks.filter((c) => areas.some((a) => c.name === a || c.name.startsWith(a + '-')))
    : checks;
if (areas.length && !picked.length) {
  console.error('run.mjs: no check in area ' + areas.join(',') + '; the checks are ' + checks.map((c) => c.name).join(', '));
  process.exit(2);
}

const jobs = [];
if (only !== 'light') for (const c of picked) jobs.push({ check: c, light: false });
if (only !== 'dark') for (const c of picked) if (c.light) jobs.push({ check: c, light: true });

const timeoutMs = Math.max(1, Number(opt('timeout', '900'))) * 1000;
const slotWaitMs = Math.max(1, Number(opt('slot-wait', '7200'))) * 1000;
const running = new Set();
let stopping = false;
// The runner's own end, however it comes: its running check (and so, through
// the check's own cleanup, everything the check started) is stopped too.
async function stopAll(code) {
  if (stopping) return;
  stopping = true;
  await Promise.all([...running].map((c) => terminateGroup(c.pid)));
  process.exit(code);
}
for (const [sig, num] of /** @type {[NodeJS.Signals, number][]} */ ([
  ['SIGINT', 2],
  ['SIGTERM', 15],
  ['SIGHUP', 1],
]))
  process.on(sig, () => stopAll(128 + num));
for (const ev of ['uncaughtException', 'unhandledRejection'])
  process.on(ev, (e) => {
    console.error('run.mjs: ' + ((e && e.stack) || e));
    stopAll(2);
  });
process.on('exit', () => {
  for (const c of running) {
    try {
      process.kill(-c.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
});

// The cap counts the time the check runs, from `SLOT held`; the wait for the slot has its own bound.
function capOf(name, pid, expired) {
  const cap = new AreaCap({
    cap: timeoutMs,
    waitLimit: slotWaitMs,
    onExpire: (phase, limit) => {
      expired();
      console.log(
        phase === 'slot'
          ? `\nFAIL  ${name} waited longer than ${limit / 1000} s for a heavy-run slot: stopping it and its process group`
          : `\nFAIL  ${name} ran longer than ${limit / 1000} s${cap.slotHeldAt != null ? ' after it held its heavy-run slot' : ''}: stopping it and its process group`,
      );
      terminateGroup(pid);
    },
  });
  return cap;
}

// Runs one check, passes its output through and resolves to its counts and how it ended.
function run(job) {
  const { check, light } = job;
  const argv = [check.file || path.join(here, check.name + '.mjs')];
  if (light) argv.push('--theme', 'light');
  if (opt('chrome')) argv.push('--chrome', opt('chrome'));
  if (opt('out')) argv.push('--out', path.join(opt('out'), check.name + (light ? '.light' : '')));
  console.log(`\n=== ${check.name}${light ? ' (light page)' : ''} ===`);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, argv, { stdio: ['ignore', 'pipe', 'inherit'], detached: process.platform !== 'win32' });
    running.add(child);
    let timedOut = false;
    const cap = capOf(check.name, child.pid, () => (timedOut = true));
    let last = '';
    let buf = '';
    let waited = 0;
    const t0 = Date.now();
    child.stdout.on('data', (d) => {
      process.stdout.write(d);
      buf += d.toString();
      const lines = buf.split('\n');
      buf = /** @type {string} */ (lines.pop());
      for (const l of lines) {
        cap.line(l);
        if (/^\d+ passed, \d+ failed/.test(l)) last = l;
        const w = /^heavy-slot: waited ([\d.]+) s/.exec(l);
        if (w) waited = Number(w[1]);
      }
    });
    child.on('close', (code, signal) => {
      cap.stop();
      running.delete(child);
      if (timedOut) {
        code = code || 124;
        last = '';
        buf = '';
      }
      if (/^\d+ passed, \d+ failed/.test(buf)) last = buf;
      const m = /^(\d+) passed, (\d+) failed/.exec(last);
      resolve({
        job,
        code,
        signal,
        waited,
        seconds: (Date.now() - t0) / 1000,
        passed: m ? Number(m[1]) : 0,
        failed: m ? Number(m[2]) : 0,
        ran: !!m,
      });
    });
  });
}

const results = [];
for (const job of jobs) results.push(await run(job));

console.log('\n=== summary ===');
let bad = 0;
let total = 0;
let waitedTotal = 0;
for (const r of results) {
  const label = r.job.check.name + (r.job.light ? ' (light)' : '');
  const ok = r.code === 0 && r.ran && r.failed === 0;
  if (!ok) bad++;
  total += r.passed + r.failed;
  console.log(
    (ok ? 'ok    ' : 'FAIL  ') +
      label.padEnd(26) +
      (r.ran ? `${r.passed} passed, ${r.failed} failed` : `did not finish (${r.signal ? 'signal ' + r.signal : 'exit ' + r.code})`) +
      (r.code && r.ran ? ` (exit ${r.code})` : '') +
      (r.waited ? `  [waited ${r.waited.toFixed(1)} s for a heavy-run slot]` : ''),
  );
  waitedTotal += r.waited;
}
if (waitedTotal) console.log(`\nwaited ${waitedTotal.toFixed(1)} s in all for a heavy-run slot (README, "Heavy-run slots")`);
console.log(`\n${results.length} runs, ${total} assertions, ${bad} run${bad === 1 ? '' : 's'} with failures`);
process.exit(bad ? 1 : 0);
