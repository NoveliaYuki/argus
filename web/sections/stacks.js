// "Add from repository": the right panel of the Containers
// section. Paste a repository link; the program clones it, finds the
// compose files, shows one form (variables, services, ports, project name)
// and runs "docker compose up -d --build" with the output streamed in the
// panel. Added repositories are listed with Update, Stop, Start and
// Remove. The panel exists only when the configuration enables it
// (containers.stacks.enabled): GET /api/stacks says so, and the button
// stays hidden otherwise.
//
// Requests that change anything go through app.action() (the per-run
// token); the output of an operation is a Server-Sent-Events stream,
// GET /api/stacks/ops/<id>/stream, with "output" and "done" events.
// Secrets typed here are sent once, written by the program to the
// stack's own .env and never come back.

import { el, asRecord, parseRecord } from '../app/util.js';
import { readResult } from '../app/store.js';
import { createResizer } from '../app/resize.js';
import { GH_ICONS, ghIcon, button, flash } from '../app/gh.js';
import { showForm } from './stacks-form.js';
import { projectOf } from './containers-model.js';
import { drawList, syncList } from './stacks-list.js';

if (!document.querySelector('link[data-section="stacks"]')) {
  document.head.append(el('link', { rel: 'stylesheet', href: 'sections/stacks.css', 'data-section': 'stacks' }));
}

Object.assign(GH_ICONS, {
  stkRepo: '<path d="M3.5 2.2h8.2a1 1 0 0 1 1 1v8.6a1 1 0 0 1-1 1H4.5a1 1 0 0 0-1 1"/><path d="M3.5 13.8V3.2M8 5.2v4M6 7.2h4"/>',
});

const MAX_OUT = 600;
let seq = 0;

// What GET /api/stacks and /api/stacks/<name>/detect answer (internal/stacks).
/** @typedef {{ name: string, url?: string, project?: string, projectKey?: string, ran?: boolean, op?: string, compose?: string, services?: string[], profiles?: string[] }} Stack */
/** @typedef {{ key: string, index: number, host: number, container: number, proto?: string, editable?: boolean, busy?: boolean }} Port */
/** @typedef {{ key: string, name: string, build?: boolean, image?: string, profiles?: string[], ports?: Port[] }} Service */
/** @typedef {{ key: string, name: string, default?: string, secret?: boolean, required?: boolean, hasDefault?: boolean }} Variable */
/** @typedef {{ key: string, path: string, best?: boolean, project: string, projectKey: string, services: Service[], profiles: string[], profileKeys?: string[], vars: Variable[] }} Compose */
/** @typedef {{ compose?: string, project: string, services?: string[], profiles?: string[] }} Saved the saved stack's choice, by keys */
/** @typedef {{ name: string, folder: string, ref?: string, composes: Compose[], dockerfile?: { ports: number[] }, stack?: Stack, saved?: Saved }} Detected */
/** @typedef {{ any: boolean, running: boolean, stopped: boolean } | null} Seen */
/** @typedef {{ enabled: boolean, stacks: Stack[], hosts?: string[], dir?: string }} Info */
/**
 * An operation to follow: on success `after` runs at once (auto) or when the
 * owner presses Done, and `back` is where Back leads.
 * @typedef {{ op: string, title: string, name: string, after: (ok: boolean) => void, back: () => void, auto?: boolean }} Job
 */
/**
 * What createStacks is given: `mount` is the element the panel lies over (the
 * section's root, positioned). containersOf(projectOf(stack)) says whether any of the
 * project's containers runs and whether any is stopped, or null when the list of
 * containers does not know.
 * @typedef {{ app: AppContext, mount: HTMLElement, onChange?: () => void, containersOf?: (project: string) => Seen }} Parts
 */
/**
 * What the panel's parts share: its elements, what was read, and the steps a
 * part goes on to.
 * @typedef {Parts & {
 *   id: string, trigger: HTMLButtonElement, info: Info, drawnMarks: string,
 *   panel: HTMLElement | null, list: HTMLElement | null, stage: HTMLElement | null, opener: HTMLElement | null,
 *   es: EventSource | null, watching: string, runningOp: string, fit?: () => void,
 *   setStage: (...nodes: Node[]) => void, refresh: () => Promise<void>, watch: (job: Job) => void,
 *   showLink: (note?: Node | null, url?: string, ref?: string) => void,
 *   loadDetect: (name: string, note?: string) => Promise<void>, listed: () => void,
 * }} Panel
 */

/**
 * The panel and its button, `trigger`, which stays hidden until the server says
 * the panel is enabled.
 * @param {Parts} parts
 */
export function createStacks(parts) {
  const trigger = /** @type {HTMLButtonElement} */ (
    button({ icon: 'stkRepo', text: 'Add from repository', small: true, tip: 'Add from repository' })
  );
  const p = panelState(parts, trigger);
  trigger.classList.add('stk-trigger');
  trigger.hidden = true;
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.addEventListener('click', () => (isOpen(p) ? close(p) : open(p)));
  // Leaving the page: the output stream goes at once; a page restored from
  // the cache follows the operation again (it went on at the server).
  window.addEventListener('pagehide', () => closeStream(p));
  window.addEventListener('pageshow', (e) => {
    if (e.persisted && p.runningOp && p.watching && isOpen(p)) loadDetect(p, p.watching);
  });
  return {
    trigger,
    get enabled() {
      return !!p.info.enabled;
    },
    get isOpen() {
      return isOpen(p);
    },
    projects: () => new Set((p.info.stacks || []).map(projectOf).filter(Boolean)),
    open: () => open(p),
    close: () => close(p),
    refresh: () => refresh(p),
    sync: () => {
      if (isOpen(p)) syncList(p);
    },
  };
}

/**
 * @param {Parts} parts
 * @param {HTMLButtonElement} trigger
 * @returns {Panel}
 */
function panelState(parts, trigger) {
  /** @type {Panel} */
  const p = {
    ...parts,
    id: 'stk-' + ++seq,
    trigger,
    info: { enabled: false, stacks: [], hosts: ['github.com'], dir: '' },
    drawnMarks: '',
    panel: null,
    list: null,
    stage: null,
    opener: null,
    es: null,
    watching: '', // the stack whose operation the open stream follows
    runningOp: '',
    setStage: (...nodes) => setStage(p, ...nodes),
    refresh: () => refresh(p),
    watch: (job) => watch(p, job),
    showLink: (note, url, ref) => showLink(p, note, url, ref),
    loadDetect: (name, note) => loadDetect(p, name, note),
    listed: () => listed(p),
  };
  return p;
}

/** @param {Panel} p */
const isOpen = (p) => !!p.panel && !p.panel.hidden;

/**
 * Reads the added repositories anew; what was listed before stays when that fails.
 * @param {Panel} p
 */
async function refresh(p) {
  try {
    p.info = asRecord(await p.app.fetchJSON('/api/stacks'));
    readResult('containers/stacks', '');
  } catch (err) {
    readResult('containers/stacks', err && err.message);
    p.info = p.info || { enabled: false, stacks: [] };
  }
  p.trigger.hidden = !p.info.enabled;
  if (!p.info.enabled && isOpen(p)) close(p);
  if (p.panel) drawList(p);
  if (p.onChange) p.onChange();
}

/**
 * Makes the panel, on its first opening.
 * @param {Panel} p
 */
function build(p) {
  p.list = el('section.stk-list', { 'aria-label': 'Added repositories', hidden: true });
  p.stage = el('div.stk-stage');
  const bodyEl = el('div.stk-body', null, p.list, p.stage);
  const panel = el(
    'aside.stk-panel',
    // Its name, and the one way to close it, the Back button, are the bar's.
    { id: p.id + '-panel', role: 'dialog', 'aria-modal': 'false', 'aria-label': 'Add from repository', tabindex: '-1', hidden: true },
    bodyEl,
  );
  p.panel = panel;
  panel.append(edge(p, panel));
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented && !(/** @type {Element} */ (e.target).closest('.gh-menu-pop:not([hidden])'))) {
      e.stopPropagation();
      e.preventDefault();
      close(p);
    }
  });
  p.mount.append(panel);
  p.fit = takeRoom(p, panel);
}

// The least the rows keep beside the panel: a narrow row's fixed columns, gaps
// and padding (212px) and 160px for the name. With less, the panel lies over them.
// An open panel that lies over them goes back beside them only with LIST_STEP more:
// a scroll bar that takes room may be there in one of the two layouts only, and its
// width must not turn the choice back. Opened anew, it asks LIST_LEAST alone.
const LIST_LEAST = 372,
  LIST_STEP = 24;

/**
 * Keeps the open panel beside the list's rows, not over them: it starts under
 * the filter bar, which stays as it is, and the rows give it the width it would
 * lie over and take the layout of the rest (containers.css). Follows the panel
 * as it is dragged, and the list as the window and the log change it, a frame
 * later: what it sets resizes what it watches.
 * @param {Panel} p
 * @param {HTMLElement} panel
 * @returns {(() => void) | undefined} fits at once, as the panel opens or shuts
 */
function takeRoom(p, panel) {
  const box = /** @type {HTMLElement | null} */ (p.mount.querySelector('.ctr-box'));
  const rows = /** @type {HTMLElement | null} */ (p.mount.querySelector('.ctr-scroll'));
  if (!box || !rows) return;
  let liesOver = false; // the open panel, as last fitted
  const fit = () => {
    const base = p.mount.getBoundingClientRect();
    const list = box.getBoundingClientRect();
    // Not the panel's rectangle: it slides in, and its place is where it ends.
    const over = panel.hidden ? 0 : list.right - base.left - panel.offsetLeft;
    const least = liesOver ? LIST_LEAST + LIST_STEP : LIST_LEAST;
    const beside = over > 0 && box.clientWidth - over - (rows.offsetWidth - rows.clientWidth) >= least;
    liesOver = over > 0 && !beside;
    p.mount.classList.toggle('has-stk-room', beside);
    p.mount.style.setProperty('--stk-cover', beside ? over + 'px' : '0px');
    panel.style.top = beside ? rows.getBoundingClientRect().top - base.top + 'px' : '';
  };
  const watch = new ResizeObserver(() => requestAnimationFrame(fit));
  for (const node of [panel, p.mount, box]) watch.observe(node);
  return fit;
}

/**
 * The left edge, which widens and narrows the panel. At its widest it leaves
 * 380px of the section free (200px in a window under 900px), and it may always
 * have its usual width. The rows stand beside it, or, where they would have
 * under LIST_LEAST (and LIST_STEP more once it has lain over them, while it
 * stays open), it lies over them.
 * @param {Panel} p
 * @param {HTMLElement} panel
 */
function edge(p, panel) {
  const room = () => {
    const both = p.mount.getBoundingClientRect().width;
    return { room: both, rest: window.innerWidth < 900 ? 200 : 380, own: Math.min(440, both) };
  };
  return createResizer({
    main: p.mount,
    target: panel,
    panel,
    side: 'right',
    key: 'containers.stacksW',
    name: 'repositories',
    min: 300,
    max: 760,
    prop: '--stk-w',
    cls: 'has-w',
    handle: '.stk-resize',
    room,
    follow: true,
  }).root;
}

/** @param {Panel} p */
function open(p) {
  if (!p.info.enabled) return;
  if (!p.panel) build(p);
  const panel = /** @type {HTMLElement} */ (p.panel);
  const stage = /** @type {HTMLElement} */ (p.stage);
  // Not the page: a press on a button does not focus it in every web view.
  p.opener = /** @type {HTMLElement | null} */ (document.activeElement === document.body ? null : document.activeElement);
  panel.hidden = false;
  if (p.fit) p.fit();
  p.trigger.setAttribute('aria-expanded', 'true');
  const draw = () => {
    if (!stage.firstChild) showLink(p);
    drawList(p);
  };
  refresh(p).then(draw);
  draw();
  focusIn(panel);
}

/**
 * Puts the keyboard in the panel that opened: on the first field of the step
 * shown, else on its first button, else (while it only waits) on the panel.
 * @param {HTMLElement} panel
 */
function focusIn(panel) {
  const first = (/** @type {string} */ what) =>
    /** @type {HTMLElement[]} */ ([...panel.querySelectorAll(what)]).find((n) => !n.matches(':disabled') && n.getClientRects().length > 0);
  (first('input, button.stk-primary') || first('.stk-stage button') || panel).focus();
}

/** @param {Panel} p */
function close(p) {
  if (!p.panel || p.panel.hidden) return;
  p.panel.hidden = true;
  if (p.fit) p.fit();
  p.trigger.setAttribute('aria-expanded', 'false');
  // A running operation goes on at the server; the panel shows it again when opened.
  closeStream(p);
  const back = p.opener && p.opener.isConnected && !p.opener.closest('[hidden]') ? p.opener : p.trigger;
  back.focus();
}

/** @param {Panel} p */
function closeStream(p) {
  if (p.es) p.es.close();
  p.es = null;
}

/**
 * Puts the next step in the panel; the output followed so far is left.
 * @param {Panel} p
 * @param {...Node} nodes
 */
function setStage(p, ...nodes) {
  closeStream(p);
  const into = /** @type {HTMLElement} */ (p.stage);
  into.textContent = '';
  into.append(...nodes);
}

/**
 * @param {string} inputId
 * @param {string} cls
 * @param {string} type
 * @param {string} placeholder
 * @param {string} value
 */
const textField = (inputId, cls, type, placeholder, value) =>
  /** @type {HTMLInputElement} */ (
    el('input.gh-input.' + cls, { type, id: inputId, placeholder, autocomplete: 'off', spellcheck: 'false', value })
  );

/**
 * Step 1: the repository's link.
 * @param {Panel} p
 * @param {Node | null} [note]
 * @param {string} [urlValue]
 * @param {string} [refValue]
 */
function showLink(p, note, urlValue, refValue) {
  const url = textField(p.id + '-url', 'stk-url', 'url', 'https://github.com/owner/name', urlValue || '');
  const ref = textField(p.id + '-ref', 'stk-ref', 'text', 'main', refValue || '');
  const err = el('div.stk-err');
  const go = /** @type {HTMLButtonElement} */ (button({ icon: 'search', text: 'Find the compose file', kind: 'primary' }));
  go.classList.add('stk-primary');
  go.type = 'submit';
  const f = el(
    'form.stk-form',
    { novalidate: true },
    el('label.stk-field', { for: p.id + '-url' }, el('span.stk-label', { text: 'Repository link' }), url),
    el('label.stk-field', { for: p.id + '-ref' }, el('span.stk-label', { text: 'Branch or tag' }), ref),
    err,
    el('div.stk-actions', null, go),
  );
  if (note) f.prepend(note);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    addRepo(p, { url, ref, err, go });
  });
  setStage(p, f);
}

/**
 * Clones the repository of the link typed, or opens it where it was added before.
 * @param {Panel} p
 * @param {{ url: HTMLInputElement, ref: HTMLInputElement, err: HTMLElement, go: HTMLButtonElement }} form
 */
export async function addRepo(p, { url, ref, err, go }) {
  err.textContent = '';
  go.disabled = true;
  try {
    const r = asRecord(await p.app.action('/api/stacks/add', { body: { url: url.value.trim(), ref: ref.value.trim() } }));
    await refresh(p);
    if (r.exists) loadDetect(p, r.name, 'Already added');
    else
      watch(p, {
        op: r.op,
        title: 'Cloning',
        name: r.name,
        after: (ok) => {
          if (ok) loadDetect(p, r.name);
        },
        back: () => showLink(p, null, url.value, ref.value),
        auto: true,
      });
  } catch (x) {
    err.textContent = '';
    err.append(flash({ kind: 'error', text: x.message || 'That did not work.' }));
    go.disabled = false;
    url.focus();
  }
}

/** @typedef {{ out: HTMLElement, state: HTMLElement, cancel: HTMLButtonElement, result: HTMLElement }} RunView */

/**
 * Puts the stage of a running operation in the panel, with its Cancel button.
 *
 * @param {Panel} p
 * @param {Job} job
 * @returns {RunView}
 */
function runView(p, { op, title, name }) {
  const out = el('ol.stk-out', { 'aria-label': 'Output', tabindex: '0', 'aria-live': 'off' });
  const state = el('div.stk-state', { role: 'status' }, ghIcon('progress'), el('span', { text: title + '…' }));
  state.dataset.state = 'running';
  const cancel = /** @type {HTMLButtonElement} */ (button({ text: 'Cancel', small: true, kind: 'danger' }));
  cancel.classList.add('stk-cancel');
  const result = el('div.stk-result');
  cancel.addEventListener('click', async () => {
    cancel.disabled = true;
    try {
      await p.app.action('/api/stacks/ops/' + op + '/cancel');
    } catch {
      /* it ended meanwhile */
    }
  });
  setStage(
    p,
    el('div.stk-run', null, el('h3.stk-sub', { text: title + ' ' + name }), state, out, el('div.stk-actions', null, cancel), result),
  );
  return { out, state, cancel, result };
}

/**
 * Keeps the output's last lines, and follows them while the reader is at the end.
 * @param {HTMLElement} out
 * @returns {(data: string) => void} adds the lines of one "output" event
 */
function tail(out) {
  let stick = true;
  out.addEventListener('scroll', () => {
    stick = out.scrollTop + out.clientHeight >= out.scrollHeight - 24;
  });
  return (data) => {
    const d = parseRecord(data);
    if (!d) return;
    for (const l of d.lines || []) out.append(el('li', { text: l }));
    while (out.children.length > MAX_OUT) /** @type {ChildNode} */ (out.firstChild).remove();
    if (stick) out.scrollTop = out.scrollHeight;
  };
}

/**
 * Streams an operation's output into the panel and says how it ended.
 * @param {Panel} p
 * @param {Job} job
 */
export function watch(p, job) {
  p.runningOp = job.op;
  const view = runView(p, job);
  const src = new EventSource('/api/stacks/ops/' + encodeURIComponent(job.op) + '/stream');
  p.es = src;
  p.watching = job.name;
  const add = tail(view.out);
  src.addEventListener('output', (e) => {
    if (src === p.es) add(e.data);
  });
  src.addEventListener('done', (e) => {
    if (src !== p.es) return;
    // An end that cannot be read ends the run all the same: as failed.
    const d = parseRecord(e.data) || {};
    src.close();
    p.es = null;
    p.runningOp = '';
    sayEnd(view, d);
    goOn(p, job, view.result, d.ok);
  });
  src.onerror = () => {
    if (src !== p.es || src.readyState !== EventSource.CLOSED) return;
    view.state.textContent = '';
    view.state.append(ghIcon('alert'), el('span', { text: 'Output ended' }));
  };
}

/**
 * Says in the panel how an operation ended.
 *
 * @param {RunView} view
 * @param {{ ok?: boolean, canceled?: boolean, text?: string }} d what "done" carried
 */
function sayEnd({ state, cancel, result }, d) {
  cancel.hidden = true;
  state.dataset.state = d.ok ? 'ok' : 'failed';
  state.textContent = '';
  const word = d.ok ? 'Done' : d.canceled ? 'Cancelled' : 'Failed';
  state.append(ghIcon(d.ok ? 'checkCircle' : 'xCircle'), el('span', { text: word }));
  result.append(flash({ kind: d.ok ? 'success' : 'error', text: d.text || (d.ok ? 'Done.' : 'That did not work.') }));
}

/**
 * After an operation: the next step at once, or a button that leads there.
 * @param {Panel} p
 * @param {Job} job
 * @param {HTMLElement} result
 * @param {boolean} [ok]
 */
function goOn(p, { after, back, auto }, result, ok) {
  const next = el('div.stk-actions');
  if (ok && after && auto) {
    refresh(p).then(() => after(true));
  } else if (ok && after) {
    // The result stays in view until the owner moves on.
    const fin = button({ text: 'Done', kind: 'primary', small: true });
    fin.classList.add('stk-primary', 'stk-done');
    fin.addEventListener('click', () => after(true));
    next.append(fin);
    result.append(next);
    refresh(p);
    fin.focus();
  } else {
    const again = button({ text: 'Back', small: true });
    again.addEventListener('click', () => (back ? back() : showLink(p)));
    next.append(again);
    result.append(next);
    again.focus();
    refresh(p);
  }
}

/**
 * Step 2: looks through the repository, and shows its options or the operation
 * that runs on it.
 * @param {Panel} p
 * @param {string} name
 * @param {string} [note]
 */
export async function loadDetect(p, name, note) {
  setStage(p, el('p.stk-wait', { role: 'status', text: 'Looking through the repository…' }));
  /** @type {Detected} */
  let d;
  try {
    d = asRecord(await p.app.fetchJSON('/api/stacks/' + encodeURIComponent(name) + '/detect'));
  } catch (x) {
    showLink(p, flash({ kind: 'error', text: x.message || 'Cannot read the repository.' }));
    return;
  }
  if (d.stack && d.stack.op) {
    const again = () => loadDetect(p, name);
    watch(p, { op: d.stack.op, title: 'Working on', name, after: again, back: again, auto: true });
    return;
  }
  showForm(p, d, note);
}

/**
 * After a successful build: the panel shows the stacks and the new containers
 * appear in the list.
 * @param {Panel} p
 */
function listed(p) {
  showLink(p, flash({ kind: 'success', text: 'Started' }));
  drawList(p);
}
