// The Agents section, the landing page of agent-monitor v3: one canvas with a
// box for each agent that is running now and the connections between them,
// then a full-screen document for whatever is clicked.
//
//   #/agents                        the canvas (Professional) or the slime view (Slimes), as the look in Preferences says
//   #/agents/task/T-12              the task's document
//   #/agents/job/J-31               a worker: its task's document with the worker beside it
//   #/agents/coordinator/North      the coordinator's document
//   #/agents/orchestrator           the Orchestrator's document
//   #/agents/report/J-31/<name>     a report that the job (or task) names
//
// The canvas stays mounted (only hidden) while a document is open, so Esc or
// Back returns to the very same position. The old addresses of the cockpit
// tabs (#/pipeline, #/now, #/foryou, #/tasks, #/workers, #/reviews, #/vault,
// #/bots) lead here.

import {
  registerSection,
  registerAlias,
  showNeeds,
  setSkin,
  sadSlime,
  onRefresh,
  connectionDown,
  lostState,
  answerOf,
  saysLost,
} from '../app/shell.js';
import { store, on } from '../app/store.js';
import { el, now, holdRunning, unescaped } from '../app/util.js';
import { foldKey } from '../app/fold.js';
import { look, setLook, onLookChange } from '../app/look.js';
import { onPipe, pipe, reading, refresh } from './data.js';
import { onWork, workStore, refresh as refreshWork } from './work-store.js';
import { waiting } from './waiting.js';
import { createCanvas } from './canvas.js';
import { createDocs } from './docs.js';
import { createDrawer } from './agents-drawer.js';
import { deriveAgents } from './agents-model.js';
import { agentsRailIcon } from './common.js';
import { topName } from './docs-parts.js';
import { onceShown } from './shown.js';
import { putAway as outOfReach, putBack as inReach } from './reach.js';

/** The page: its elements, what it shows and what it is waiting for.
 *  @typedef {ReturnType<typeof newPage>} Page */

const newPage = (/** @type {SectionContext} */ ctx) => ({
  ctx,
  app: ctx.app,
  shown: false,
  mode: look(), // the page's look (Preferences > Appearance): "professional" or "slimes"
  derived: /** @type {ReturnType<typeof deriveAgents> | null} */ (null),
  count: ctx.header.extra, // in the bar: how many agents
  stage: el('div.ag-stage'),
  canvasHost: el('div.ag-canvas'),
  docHost: el('div.ag-doc', { hidden: true }),
  stateCard: el('div.ag-sc', { role: 'status', hidden: true }),
  drawer: /** @type {ReturnType<typeof createDrawer>} */ ({}),
  canvas: /** @type {ReturnType<typeof createCanvas>} */ ({}),
  docs: /** @type {ReturnType<typeof createDocs>} */ ({}),
  drawerId: '', // the card the panel was opened from
  opened: '', // the card a page was opened from by the keyboard, which gets the focus back
  route: { doc: /** @type {{ kind: string, id: string } | null} */ (null) },
  leaving: 0,
  left: 0,
  arriving: false, // until the diagram is on the screen again
  calledOff: /** @type {(() => void) | null} */ (null), // calls that off
  awayAt: 0,
  // Set while the diagram comes back: the reading that was under way at the
  // return and is still part of it, or true where there was none.
  back: /** @type {Promise<unknown> | true | null} */ (null),
  lastKey: '',
  cardKey: '',
  stopPipe: /** @type {(() => unknown) | null} */ (null),
  stopWork: /** @type {(() => unknown) | null} */ (null),
});

const nameOf = (r) => (r.kind === 'orchestrator' ? topName() : r.kind === 'report' ? r.id.split('/').pop() : r.id);

// Back names the page it goes to: the document behind this one, the System,
// Usage or Memory page it was opened from, else Agents.
const PAGES = { system: 'System', usage: 'Usage', memory: 'Memory' };

function behind(/** @type {Page} */ page) {
  const from = page.app.from();
  const m = /^#\/agents\/(.+)$/.exec(from);
  const r = m && parse(unescaped(m[1]));
  if (r) return { label: nameOf(r), address: from };
  const other = /^#\/(system|usage|memory)(\/|$)/.exec(from);
  return other ? { label: PAGES[other[1]], address: from } : { label: 'Agents', address: '#/agents' };
}

const goBack = (/** @type {Page} */ page) => page.app.back(behind(page).address);

// What an address asks for, by its part after #/agents/ as text (no escapes in it).
function parse(sub) {
  sub = String(sub || '').replace(/^\/+|\/+$/g, '');
  if (!sub) return null;
  if (/^T-\d+$/.test(sub)) return { kind: 'task', id: sub };
  if (/^J-\d+$/.test(sub)) return { kind: 'job', id: sub };
  if (sub === 'orchestrator') return { kind: 'orchestrator', id: 'orchestrator' };
  let m = /^(?:coordinator|c)\/(.+)$/.exec(sub);
  if (m) return { kind: 'coordinator', id: m[1] };
  m = /^report\/([TJ]-\d+\/.+)$/.exec(sub);
  if (m) return { kind: 'report', id: m[1] };
  m = /^(task|job)\/([TJ]-\d+)$/.exec(sub);
  if (m) return { kind: m[1], id: m[2] };
  return null;
}

// Out of sight is out of reach too (reach.js), and its slimes stand still. The
// slimes' canvas sets their drawings aside; without one they are held by a rule.
function putAway(/** @type {Page} */ page, /** @type {HTMLElement} */ node) {
  const painter = window.MascotGL;
  page.canvas.root.classList.toggle('ag-held', !painter || !painter.state().slimes);
  outOfReach(node);
}

function putBack(/** @type {Page} */ page, /** @type {HTMLElement} */ node) {
  page.canvas.root.classList.remove('ag-held');
  inReach(node);
}

// Neither belongs in the frame that changes the page: a left page is put away
// once the next one is on the screen. Focus leaves at once.
function goAway(/** @type {Page} */ page) {
  callOff(page);
  if (page.ctx.root.contains(document.activeElement)) /** @type {HTMLElement} */ (document.activeElement).blur();
  page.leaving = requestAnimationFrame(() => {
    page.left = setTimeout(() => putAway(page, page.ctx.root));
  });
}

function stay(/** @type {Page} */ page) {
  cancelAnimationFrame(page.leaving);
  clearTimeout(page.left);
}

function callOff(/** @type {Page} */ page) {
  if (page.calledOff) page.calledOff();
  page.calledOff = null;
  page.arriving = false;
}

// And the diagram is put back, with the focus, once it is on the screen. What
// was read while the page was away is drawn before that (comeBack); what counts
// from the time of day, in the frame after.
function arrive(/** @type {Page} */ page) {
  callOff(page);
  page.arriving = true;
  page.calledOff = onceShown(page.ctx.root, () => {
    page.arriving = false;
    if (page.shown) putBack(page, page.ctx.root);
    putBack(page, page.canvasHost);
    // Left before this frame: the focus is not the diagram's to take.
    if (!page.shown) return;
    requestAnimationFrame(() => freshen(page));
    if (document.activeElement && document.activeElement !== document.body) return;
    if (page.opened && page.canvas.boxOf(page.opened)) page.canvas.focusBox(page.opened);
    else page.canvas.root.focus({ preventScroll: true });
    page.opened = '';
  });
}

function freshen(/** @type {Page} */ page) {
  if (!page.shown || page.route.doc) return;
  page.lastKey = '';
  redrawData(page);
  paintStrip(page);
  paintCard(page);
}

function layoutStage(/** @type {Page} */ page) {
  const doc = !!page.route.doc;
  page.docHost.hidden = !doc;
  page.count.hidden = doc;
  if (!doc) page.ctx.header.set({ title: 'Agents', kind: '', keepKind: false, back: null, controls: [] });
  page.canvasHost.hidden = doc;
  // Slimes and Professional are two skins of the same canvas: the view (pan and zoom) stays.
  page.canvas.setSkin(page.mode);
  page.ctx.root.dataset.view = page.mode;
  page.ctx.root.dataset.doc = page.route.doc ? page.route.doc.kind : '';
  setSkin(page.mode === 'slimes' && !doc ? 'slimes' : 'professional');
  // A page is not read in the diagram's full window.
  if (doc) page.canvas.leaveFullscreen();
  if (doc) {
    page.back = null; // a document is no diagram that comes back
    callOff(page);
    if (page.shown) putBack(page, page.ctx.root);
    // Last: taking the focus away lays the page out, so the page is as it will be;
    // and what putBack lets go, the slimes of the diagram, is held again.
    putAway(page, page.canvasHost);
  } else {
    requestAnimationFrame(() => comeBack(page));
    arrive(page);
  }
  paintCard(page);
}

// The diagram on the screen again is fitted once: to a team that was read while
// the page was away, which is then drawn first.
function comeBack(/** @type {Page} */ page) {
  if (page.back && page.shown && !page.route.doc) drawData(page, true);
  if (page.back === true) page.back = null; // the data was current
  page.canvas.redraw();
}

// Notes a return, after the listeners have asked for what went stale. The return
// ends with the first reading that is in after it: a push or Refresh asked for
// behind that one is a change like any other.
function cameBack(/** @type {Page} */ page) {
  const late = reading();
  page.back = late || true;
  late?.then(() => {
    if (page.back !== late) return;
    page.back = null;
    // In a hidden window the listener has drawn this reading already, unfitted.
    page.lastKey = '';
    drawData(page, true);
  });
}

// The view follows the page's look; there is no switch of its own here.
function setMode(/** @type {Page} */ page, m) {
  if (m === page.mode) return;
  page.mode = m;
  if (m === 'slimes') page.drawer.hide(); // the Slimes view opens documents directly: no panel stays over it
  layoutStage(page);
}

const readAll = () => Promise.all([refresh(), refreshWork()]);

// While the bar shows the connection down the diagram steps back and its clock stands
// at the last reading: from the same moment, and to the same moment. A
// reading that still comes in meanwhile (the stream alone is down) moves the
// clock on to it. Both feeds are read at once when the stream goes and on return.
function paintAway(/** @type {Page} */ page) {
  const at = connectionDown() ? Math.max(pipe.at, workStore.at, store.heardAt) || now() : 0;
  if (at === page.awayAt || (at && page.awayAt && at < page.awayAt)) return;
  const turned = !at !== !page.awayAt;
  page.awayAt = at;
  holdRunning(at);
  // How many run is not known while the server is away.
  page.count.toggleAttribute('data-away', !!at);
  page.canvas.setAway(at);
  page.drawer.setAway(at);
  if (turned) readAll();
}

function redrawData(/** @type {Page} */ page) {
  if (!pipe.data || (page.arriving && page.derived)) return; // on its way back: freshen() draws it
  drawData(page);
}

// anew: the team is fitted, not judged by the team that was left.
function drawData(/** @type {Page} */ page, anew = false) {
  // The same list as the rail counts.
  const asked = waiting()?.list;
  const key = pipe.at + '|' + (workStore.at || 0) + '|' + JSON.stringify(asked?.map((q) => [q.task, q.question]));
  if (key === page.lastKey) return;
  page.lastKey = key;
  page.derived = deriveAgents(pipe.data, workStore.data, page.awayAt || now(), asked);
  if (anew) page.canvas.fitNext();
  page.canvas.setData(page.derived);
  page.drawer.refresh(page.derived);
}

function paintStrip(/** @type {Page} */ page) {
  if (page.route.doc) return;
  const c = page.derived && page.derived.counts;
  if (!c) {
    page.count.textContent = pipe.loaded ? (pipe.error ? 'No data' : '') : 'Connecting…';
  } else {
    const word = c.running + ' running';
    if (page.count.textContent !== word) page.count.textContent = word;
  }
}

// Reads again; the card is then drawn anew, also when it says the same.
const readAgain = (/** @type {Page} */ page) =>
  refresh().then(() => {
    page.cardKey = '';
    paintCard(page);
  });

function retryButton(/** @type {Page} */ page) {
  const retry = /** @type {HTMLButtonElement} */ (el('button.dc-retry', { type: 'button', text: 'Retry' }));
  retry.addEventListener('click', () => {
    retry.disabled = true;
    retry.textContent = 'Reading…';
    readAgain(page);
  });
  return retry;
}

// The text as it was answered, and the button that shows it.
function rawParts(/** @type {string} */ text) {
  const raw = el('pre.dc-rawtext.ag-sc-raw', { hidden: true, text });
  const button = el('button.dc-raw', { type: 'button', 'aria-pressed': 'false', text: 'Raw', title: 'Raw text' });
  button.addEventListener('click', () => {
    const on = button.getAttribute('aria-pressed') !== 'true';
    button.setAttribute('aria-pressed', String(on));
    raw.hidden = !on;
  });
  return { raw, button };
}

// Nothing failed where nobody is running: there is nothing to try again.
const CARDS = {
  off: { tone: 'warn', title: 'Not connected', retry: true },
  empty: { tone: 'muted', title: 'No agents are running', retry: false },
};

// A compact card in the middle when there is nothing to draw (no agent
// system, no answer, nobody running). The words come from the monitor;
// nothing is made up. Data that is only out of date stays drawn, and the
// bar's status says so.
function showCard(/** @type {Page} */ page, /** @type {keyof typeof CARDS} */ key, /** @type {string} */ rawText) {
  const { stateCard } = page;
  if (page.cardKey === key && !stateCard.hidden) return;
  const { tone, title, retry } = CARDS[key];
  page.cardKey = key;
  stateCard.hidden = false;
  stateCard.dataset.tone = tone;
  const mark = el('span.ag-sc-mark.is-slime', null, sadSlime({ size: 56, seed: title }));
  const { raw, button } = rawText ? rawParts(rawText) : { raw: null, button: null };
  const said = retry ? [el('p'), el('div.ag-sc-actions', null, retryButton(page), button)] : [];
  stateCard.replaceChildren(mark, el('div.ag-sc-body', null, el('b', { text: title }), ...said, raw));
}

function showLost(/** @type {Page} */ page, /** @type {import('../app/shell.js').Failure | null} */ answer) {
  if (page.cardKey === 'lost' && !page.stateCard.hidden && saysLost(page.stateCard, answer)) return;
  page.cardKey = 'lost';
  page.stateCard.hidden = false;
  page.stateCard.dataset.tone = 'lost';
  page.stateCard.replaceChildren(lostState(() => readAgain(page), answer));
}

function hideCard(/** @type {Page} */ page) {
  page.cardKey = '';
  page.stateCard.hidden = true;
}

function paintCard(/** @type {Page} */ page) {
  if (page.route.doc || !pipe.loaded) {
    hideCard(page);
    return;
  }
  const off = pipe.status === 503 || pipe.source === 'off';
  if (pipe.error && !pipe.data) {
    if (off) showCard(page, 'off', pipe.error);
    else showLost(page, answerOf(pipe.cause, 'The agents could not be read'));
    return;
  }
  if (pipe.data && !(page.derived && page.derived.boxes.length)) showCard(page, 'empty', '');
  else hideCard(page);
}

function listen(/** @type {Page} */ page) {
  if (!page.stopPipe) {
    page.stopPipe = onPipe(() => {
      if (!page.shown) return;
      showNeeds(); // a reading that failed changes no card, but the number is old then
      paintAway(page);
      redrawData(page);
      paintStrip(page);
      paintCard(page);
      page.docs.pipelineChanged();
    });
  }
  if (!page.stopWork) {
    page.stopWork = onWork(() => {
      if (!page.shown) return;
      paintAway(page);
      redrawData(page);
      paintStrip(page);
      page.docs.pipelineChanged();
    });
  }
}

function unlisten(/** @type {Page} */ page) {
  if (page.stopPipe) {
    page.stopPipe();
    page.stopPipe = null;
  }
  if (page.stopWork) {
    page.stopWork();
    page.stopWork = null;
  }
}

// Escape leaves a document, except out of a field or a dialog, which have their own use for it.
function leavesDoc(/** @type {KeyboardEvent} */ e) {
  return (
    e.key === 'Escape' &&
    !e.defaultPrevented &&
    !(e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(/** @type {Element} */ (e.target).tagName)) &&
    !document.querySelector('dialog[open]')
  );
}

function onKey(/** @type {Page} */ page, /** @type {KeyboardEvent} */ e) {
  if (!page.shown) return;
  if (page.route.doc) {
    if (foldKey(e) === 'right') {
      e.preventDefault();
      page.docs.foldColumn();
    }
    if (!leavesDoc(e)) return;
    e.preventDefault();
    goBack(page);
    return;
  }
  if (e.key === 'Escape' && !e.defaultPrevented && page.drawer.isOpen()) {
    page.drawer.hide(true);
    e.preventDefault();
    return;
  }
  if (page.drawer.root.contains(/** @type {Node | null} */ (e.target))) return; // the panel's own keys are not the canvas's
  if (document.querySelector('dialog[open]')) return;
  page.canvas.onKey(e);
}

const drawerOf = (/** @type {Page} */ page) =>
  createDrawer({
    host: page.stage,
    onClose(b, byOwner, focused, byPointer) {
      page.canvas.closeBeside(byOwner);
      if (byOwner && focused) page.canvas.focusBox(b.id, true, byPointer);
    },
  });

const canvasOf = (/** @type {Page} */ page) =>
  createCanvas({
    host: page.canvasHost,
    onOpen: (id) => {
      const b = page.canvas.boxOf(id);
      if (!b) return;
      page.drawerId = id;
      page.drawer.open(b, page.derived);
      page.canvas.openBeside(id, page.drawer.root);
    },
  });

const docsOf = (/** @type {Page} */ page) =>
  createDocs({
    host: page.docHost,
    bar: ({ title, kind, controls }) =>
      page.ctx.header.set({
        title,
        kind,
        keepKind: /\b[TJ]-\d+\b/.test(kind),
        controls,
        count: '', // an id stays; a count is a quiet word
        back: { label: behind(page).label, go: () => goBack(page), className: 'dc-back' },
      }),
  });

function build(/** @type {Page} */ page) {
  const { ctx, count, stage } = page;
  ctx.root.classList.add('section-agents3');
  count.classList.add('ag-count');
  count.setAttribute('role', 'status');
  ctx.header.title.classList.add('ag-title');
  stage.append(page.canvasHost, page.docHost);
  ctx.body.append(el('div.ag-page', null, stage));
  page.drawer = drawerOf(page);
  page.canvas = canvasOf(page);
  page.docs = docsOf(page);
}

// The bar's Refresh reads the canvas and what is open on it again.
function watchRefresh(/** @type {Page} */ page) {
  onRefresh('agents/pipeline', refresh);
  onRefresh('agents/work', refreshWork);
  onRefresh('agents/document', () => page.docs.reread());
  onRefresh('agents/panel', () => page.drawer.reread());
}

// The card with the keyboard's focus, or the one whose panel has it.
function cardInFocus(/** @type {Page} */ page) {
  const at = document.activeElement;
  if (!at || !at.matches(':focus-visible')) return '';
  if (page.drawer.root.contains(at)) return page.drawerId;
  return /** @type {HTMLElement | null} */ (at.closest('.ag-box'))?.dataset.id || '';
}

// The document of an address, or without one the diagram, with its panel as it was.
function follows(/** @type {Page} */ page, /** @type {ReturnType<typeof parse>} */ r) {
  page.route.doc = r;
  if (r) {
    page.drawer.hide();
    page.docs.show(r.kind, r.id, page.app.returned());
  } else {
    page.docs.hide();
    page.drawer.resume();
  }
}

function show(/** @type {Page} */ page, /** @type {string} */ sub) {
  const returns = !page.shown && !!page.derived;
  page.shown = true;
  stay(page);
  // The landing page has its own address, so Back from a document lands on it.
  if (!sub && /^#?\/?$/.test(location.hash)) history.replaceState(history.state, '', '#/agents');
  const r = parse(sub);
  if (!r) arrive(page); // before the listeners, which are told at once of what was read last
  listen(page);
  if (returns) cameBack(page);
  holdRunning(page.awayAt);
  // Read before the diagram is put out of sight, which takes the focus from it.
  if (r && !page.route.doc && !page.arriving) page.opened = cardInFocus(page);
  follows(page, r);
  layoutStage(page);
  paintAway(page);
  if (r) {
    page.docs.focusPage();
    page.lastKey = '';
  }
  redrawData(page);
  paintStrip(page);
}

function hide(/** @type {Page} */ page) {
  page.shown = false;
  page.back = null;
  page.canvas.leaveFullscreen();
  unlisten(page);
  holdRunning(0); // the other sections' times are not the diagram's
  page.docs.hide();
  page.drawer.pause();
  goAway(page);
}

registerSection({
  id: 'agents',
  title: 'Agents',
  icon: agentsRailIcon,
  order: 0,
  create(ctx) {
    const page = newPage(ctx);
    build(page);
    watchRefresh(page);
    onLookChange((m) => setMode(page, m));
    on('connection', () => {
      if (page.shown) paintAway(page);
    });
    page.stage.append(page.stateCard);
    document.addEventListener('keydown', (e) => onKey(page, e));
    layoutStage(page);
    page.app.onTick(() => {
      if (!page.shown) return;
      paintAway(page);
      page.canvas.tick();
    });

    return {
      show: (sub) => show(page, sub),
      hide: () => hide(page),
      // For the checks.
      canvas: page.canvas,
      mode: () => page.mode,
      setMode: (m) => setLook(m),
      derived: () => page.derived,
      refresh,
    };
  },
});

// The cockpit tabs of v2 and their addresses lead to the Agents page (Vault
// is in System, reached from there). #/pipeline/task/T-1 becomes
// #/agents/task/T-1 (the shell keeps the rest of the address).
for (const old of ['pipeline', 'now', 'foryou', 'tasks', 'workers', 'reviews', 'vault', 'bots']) registerAlias(old, 'agents');
