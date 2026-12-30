// Step 2 of "Add from repository" (web/sections/stacks.js): what was found in
// the repository as one form, the review of what will run, and the run itself.
// Secrets typed here are sent once, written by the program to the stack's own
// .env and never come back.

import { el, asRecord } from '../app/util.js';
import { listbox } from '../app/listbox.js';
import { ghIcon, button, flash, blankslate } from '../app/gh.js';

/** @typedef {import('./stacks.js').Panel} Panel */
/** @typedef {import('./stacks.js').Port} Port */
/** @typedef {import('./stacks.js').Service} Service */
/** @typedef {import('./stacks.js').Variable} Variable */
/** @typedef {import('./stacks.js').Compose} Compose */
/** @typedef {import('./stacks.js').Detected} Detected */
/** @typedef {{ d: Detected, composeIdx: number, project: string, projectTold?: string, projectKey?: string, services: Set<string>, profiles: Set<string>, vars: Record<string, string>, ports: Record<string, number>, dockerPort: number, lastCompose?: string, dockerfile?: boolean }} Form */
/** @typedef {{ p: Panel, form: Form, review: HTMLElement | null }} Options one repository's form, what it says now and the block that says what will run */
// What the form holds of services, profiles, variables and ports goes by the
// keys of the answer: two of them may read alike.

const SECRET = /KEY|TOKEN|SECRET|PASSWORD|PASS/i;
const PROJECT = /^[a-z0-9][a-z0-9_-]{0,59}$/;

/**
 * Shows the options of what was found, starting with the compose file saved for the stack.
 * @param {Panel} p
 * @param {Detected} d
 * @param {string} [note]
 */
export function showForm(p, d, note) {
  /** @type {Form} */
  const form = { d, composeIdx: 0, project: '', services: new Set(), profiles: new Set(), vars: {}, ports: {}, dockerPort: 0 };
  const saved = d.saved;
  if (saved && saved.compose) {
    const i = d.composes.findIndex((c) => c.key === saved.compose);
    if (i >= 0) form.composeIdx = i;
  }
  drawForm({ p, form, review: null }, note);
}

/** @param {Options} o */
function chooseCompose(o) {
  return o.form.d.composes[o.form.composeIdx];
}

/**
 * Starts the form's state from the compose file chosen, and from what was saved
 * for the stack where that was this file.
 * @param {Form} form
 * @param {Compose} cf
 */
function resetFor(form, cf) {
  const saved = form.d.saved;
  const same = !!saved && saved.compose === cf.key;
  const stacks = (form.d.stack && form.d.stack.project) || '';
  if ((same && stacks) || !cf.project) setProject(form, stacks, saved && saved.project);
  else setProject(form, cf.project, cf.projectKey);
  chooseStarted(form, cf, same ? saved : {});
  writtenValues(form, cf);
}

/**
 * Puts a project name the answer told into the form, with its key.
 *
 * @param {Form} form
 * @param {string} told
 * @param {string} [key]
 */
function setProject(form, told, key) {
  form.project = form.projectTold = told;
  form.projectKey = key;
}

/**
 * Whether the project is a redacted name nobody typed over: its key stands for
 * it then. A typed name goes as text.
 *
 * @param {Form} form
 */
const asTold = (form) => !!form.projectKey && !!form.project && form.project === form.projectTold && !PROJECT.test(form.project);

/**
 * What a variable's field holds before anybody types: a secret stays empty.
 *
 * @param {Variable} v
 */
const written = (v) => (v.secret ? '' : v.default || '');

/**
 * The variables and ports as the compose file has them.
 * @param {Form} form
 * @param {Compose} cf
 */
function writtenValues(form, cf) {
  form.vars = {};
  for (const v of cf.vars) form.vars[v.key] = written(v);
  form.ports = {};
  for (const s of cf.services) for (const port of s.ports || []) form.ports[s.key + '|' + port.index] = port.host;
}

/**
 * The services and profiles ticked at first: what was saved and is still there.
 * @param {Form} form
 * @param {Compose} cf
 * @param {{ services?: string[], profiles?: string[] }} saved
 */
function chooseStarted(form, cf, { services = [], profiles = [] }) {
  const there = services.filter((key) => cf.services.some((s) => s.key === key));
  form.services = new Set(there.length ? there : startedByDefault(cf));
  form.profiles = new Set(profiles.filter((key) => (cf.profileKeys || []).includes(key)));
}

/**
 * The services with no profile.
 *
 * @param {Compose} cf
 */
const startedByDefault = (cf) => cf.services.filter((s) => !(s.profiles || []).length).map((s) => s.key);

/**
 * The names of what is chosen, in the order it was chosen in.
 *
 * @param {Set<string>} chosen
 * @param {Compose} cf
 */
const serviceNames = (chosen, cf) => [...chosen].map((key) => cf.services.find((s) => s.key === key)?.name);

/**
 * @param {Set<string>} chosen
 * @param {Compose} cf
 */
const profileNames = (chosen, cf) => [...chosen].map((key) => cf.profiles[(cf.profileKeys || []).indexOf(key)]);

/**
 * @param {Options} o
 * @param {string} [note]
 */
function drawForm(o, note) {
  const d = o.form.d;
  const root = el('div.stk-form.stk-options');
  if (note) root.append(flash({ kind: 'info', text: note }));
  root.append(
    el(
      'div.stk-found',
      null,
      ghIcon('stkRepo'),
      el('span.gh-mono.gh-trunc', { text: d.name, title: d.folder }),
      el('span.stk-found-sub', { text: d.ref ? 'on ' + d.ref : 'cloned' }),
    ),
  );
  if (!d.composes.length && !d.dockerfile) drawNothing(o, root);
  else if (d.dockerfile) drawDockerfile(o, root);
  else drawCompose(o, root);
}

/**
 * @param {Options} o
 * @param {HTMLElement} root
 */
function drawNothing(o, root) {
  root.append(blankslate({ title: 'Nothing to run here' }));
  const back = button({ text: 'Back', small: true });
  back.addEventListener('click', () => o.p.showLink());
  root.append(el('div.stk-actions', null, back));
  o.p.setStage(root);
}

/**
 * The options of the chosen compose file, then what will run.
 * @param {Options} o
 * @param {HTMLElement} root
 */
function drawCompose(o, root) {
  const form = o.form;
  const cf = chooseCompose(o);
  if (!form.project || form.lastCompose !== cf.key) {
    resetFor(form, cf);
    form.lastCompose = cf.key;
  }
  root.append(composeField(o, cf));
  root.append(servicesBox(o, cf));
  if (cf.profiles.length) root.append(profilesBox(o, cf));
  const published = cf.services.flatMap((s) =>
    (s.ports || [])
      .filter((port) => port.host > 0 && port.container > 0)
      .map((port) => Object.assign({ svc: s.name, svcKey: s.key }, port)),
  );
  if (published.length) root.append(portsBox(o, published));
  if (cf.vars.length) root.append(varsBox(o, cf.vars));
  root.append(projectField(o));
  root.append(reviewBlock(o));
  o.p.setStage(root);
  renderReview(o);
}

/**
 * The compose file: a list to choose from where there are several.
 * @param {Options} o
 * @param {Compose} cf
 */
function composeField(o, cf) {
  const { p, form } = o;
  const composes = form.d.composes;
  if (composes.length <= 1) {
    return el('div.stk-field', null, el('span.stk-label', { text: 'Compose file' }), el('span.gh-mono.stk-static', { text: cf.path }));
  }
  const sel = /** @type {HTMLElement & { value: string, setOptions(list: { value: string, text: string }[]): void }} */ (
    listbox({ id: p.id + '-compose', label: 'Compose file', className: 'gh-input stk-compose' })
  );
  sel.setOptions(composes.map((c, i) => ({ value: String(i), text: c.path + (c.best ? '  (best guess)' : '') })));
  sel.value = String(form.composeIdx);
  sel.addEventListener('change', () => {
    form.composeIdx = Number(sel.value);
    form.project = '';
    drawForm(o);
    /** @type {HTMLElement | null | undefined} */ (p.panel?.querySelector('.stk-compose'))?.focus();
  });
  return el('label.stk-field', { for: p.id + '-compose' }, el('span.stk-label', { text: 'Compose file' }), sel);
}

/**
 * A checkbox that keeps `key` in or out of `chosen`.
 * @param {Options} o
 * @param {string} boxId
 * @param {Set<string>} chosen
 * @param {string} key
 */
function choice(o, boxId, chosen, key) {
  const cb = /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox', id: boxId, checked: chosen.has(key) }));
  cb.addEventListener('change', () => {
    if (cb.checked) chosen.add(key);
    else chosen.delete(key);
    renderReview(o);
  });
  return cb;
}

/**
 * What the service's line says beside its name.
 *
 * @param {Service} s
 */
function serviceMeta(s) {
  const profiles = s.profiles || [];
  return [s.build ? 'builds' : s.image || '', profiles.length ? 'profile ' + profiles.join(', ') : ''].filter(Boolean).join(' · ');
}

/**
 * @param {Options} o
 * @param {Compose} cf
 */
function servicesBox(o, cf) {
  const box = el('fieldset.stk-group', null, el('legend.stk-label', { text: 'Services to start' }));
  for (const s of cf.services) {
    const boxId = o.p.id + '-svc-' + s.key;
    box.append(
      el(
        'label.stk-check',
        { for: boxId },
        choice(o, boxId, o.form.services, s.key),
        el('span.stk-check-name', { text: s.name }),
        el('span.stk-check-meta', { text: serviceMeta(s) }),
      ),
    );
  }
  return box;
}

/**
 * @param {Options} o
 * @param {Compose} cf
 */
function profilesBox(o, cf) {
  const box = el('fieldset.stk-group', null, el('legend.stk-label', { text: 'Profiles' }));
  cf.profiles.forEach((name, i) => {
    const key = (cf.profileKeys || [])[i];
    const boxId = o.p.id + '-prof-' + key;
    box.append(el('label.stk-check', { for: boxId }, choice(o, boxId, o.form.profiles, key), el('span.stk-check-name', { text: name })));
  });
  return box;
}

/**
 * @param {Options} o
 * @param {(Port & { svc: string, svcKey: string })[]} published
 */
function portsBox(o, published) {
  const box = el('fieldset.stk-group.stk-ports', null, el('legend.stk-label', { text: 'Ports on this computer' }));
  for (const port of published) box.append(portRow(o, port));
  return box;
}

/**
 * What the empty field of a variable says.
 *
 * @param {Variable} v
 * @param {boolean} secret
 * @returns {string}
 */
function placeholderOf(v, secret) {
  if (secret && v.hasDefault) return "the example file's value";
  if (v.required) return 'required';
  return secret ? 'empty' : '';
}

/**
 * @param {Options} o
 * @param {Variable} v
 */
function varField(o, v) {
  const fieldId = o.p.id + '-var-' + v.key;
  const secret = v.secret || SECRET.test(v.name);
  const inp = /** @type {HTMLInputElement} */ (
    el('input.gh-input', {
      type: secret ? 'password' : 'text',
      id: fieldId,
      name: v.name,
      autocomplete: secret ? 'new-password' : 'off',
      spellcheck: 'false',
      value: o.form.vars[v.key] || '',
      placeholder: placeholderOf(v, secret),
    })
  );
  inp.dataset.secret = secret ? '1' : '';
  inp.addEventListener('input', () => {
    o.form.vars[v.key] = inp.value;
    renderReview(o);
  });
  return el('label.stk-field.stk-var', { for: fieldId }, el('span.stk-label.gh-mono', { text: v.name }), inp);
}

/**
 * @param {Options} o
 * @param {Variable[]} vars
 */
function varsBox(o, vars) {
  const box = el('fieldset.stk-group.stk-vars', null, el('legend.stk-label', { text: 'Variables' }));
  for (const v of vars) box.append(varField(o, v));
  return box;
}

/** @param {Options} o */
function projectField(o) {
  const fieldId = o.p.id + '-project';
  const proj = /** @type {HTMLInputElement} */ (
    el('input.gh-input.stk-project', {
      type: 'text',
      id: fieldId,
      value: o.form.project,
      autocomplete: 'off',
      spellcheck: 'false',
      maxlength: '60',
    })
  );
  proj.addEventListener('input', () => {
    o.form.project = proj.value;
    renderReview(o);
  });
  return el('label.stk-field', { for: fieldId }, el('span.stk-label', { text: 'Project name' }), proj);
}

/**
 * One published port: its field, and the warning when the port is taken.
 * @param {Options} o
 * @param {Port & { svc: string, svcKey: string }} port
 */
function portRow(o, port) {
  const key = port.svcKey + '|' + port.index;
  const inp = /** @type {HTMLInputElement} */ (
    el('input.gh-input.stk-port', {
      type: 'number',
      min: '1',
      max: '65535',
      id: o.p.id + '-port-' + key.replace('|', '-'),
      value: String(o.form.ports[key]),
      disabled: !port.editable,
      'aria-label': port.svc + ' port ' + port.container + ' published on this computer as',
    })
  );
  const warn = el('div.stk-warn', { role: 'status', 'aria-live': 'polite' });
  const row = el(
    'div.stk-portrow',
    null,
    el(
      'span.stk-portname',
      null,
      el('span.stk-check-name', { text: port.svc }),
      el('span.stk-check-meta', { text: 'container port ' + port.container + (port.proto ? '/' + port.proto : '') }),
    ),
    inp,
    warn,
  );
  const show = busyWarning(o, { row, warn, inp, key, editable: port.editable });
  show(port.busy, port.host);
  whenTyped(o, inp, key, show);
  return row;
}

/**
 * How one port's row says that its port is taken, with the offer of a free one.
 * @param {Options} o
 * @param {{ row: HTMLElement, warn: HTMLElement, inp: HTMLInputElement, key: string, editable?: boolean }} at
 * @returns {(busy?: boolean, n?: number) => void}
 */
function busyWarning(o, at) {
  /**
   * @param {boolean} [busy]
   * @param {number} [n]
   */
  const show = (busy, n) => {
    at.warn.textContent = '';
    at.row.classList.toggle('is-busy', !!busy);
    if (!busy) return;
    at.warn.append(ghIcon('alert'), el('span', { text: 'Port ' + n + ' is already in use on this computer.' }));
    if (!at.editable) return;
    const next = button({ text: 'Use a free one', small: true, kind: 'invisible' });
    next.addEventListener('click', async () => {
      const free = await freePort(o, /** @type {number} */ (n));
      if (!free) return;
      at.inp.value = String(free);
      o.form.ports[at.key] = free;
      show(false);
      renderReview(o);
    });
    at.warn.append(next);
  };
  return show;
}

/**
 * The first free port above n, of the next forty.
 *
 * @param {Options} o
 * @param {number} n
 * @returns {Promise<number | undefined>}
 */
async function freePort(o, n) {
  const cands = Array.from({ length: 40 }, (_, i) => n + 1 + i).filter((x) => x < 65536);
  try {
    const r = await o.p.app.fetchJSON('/api/stacks/ports?p=' + cands.join(','));
    return cands.find((x) => !r[String(x)]);
  } catch {
    return undefined; // the list stays as it is
  }
}

/**
 * Keeps the form's port as typed, and asks about it once the typing rests.
 * @param {Options} o
 * @param {HTMLInputElement} inp
 * @param {string} key the port's place in the form
 * @param {(busy?: boolean, n?: number) => void} show
 */
function whenTyped(o, inp, key, show) {
  let timer = 0;
  inp.addEventListener('input', () => {
    const n = Number(inp.value);
    o.form.ports[key] = n;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!(n >= 1 && n < 65536)) {
        show(false);
        return;
      }
      try {
        const r = await o.p.app.fetchJSON('/api/stacks/ports?p=' + n);
        if (Number(inp.value) === n) show(!!r[String(n)], n);
      } catch {
        /* ignore */
      }
      renderReview(o);
    }, 250);
    renderReview(o);
  });
}

/**
 * The port of a repository with a Dockerfile only, with its warning.
 * @param {Options} o
 */
function dockerPortField(o) {
  const { p, form } = o;
  const port = /** @type {HTMLInputElement} */ (
    el('input.gh-input.stk-port', {
      type: 'number',
      min: '1',
      max: '65535',
      id: p.id + '-dport',
      value: form.dockerPort ? String(form.dockerPort) : '',
      placeholder: 'none',
    })
  );
  const warn = el('div.stk-warn', { role: 'status', 'aria-live': 'polite' });
  let timer = 0;
  port.addEventListener('input', () => {
    form.dockerPort = Number(port.value) || 0;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      warn.textContent = '';
      if (!(form.dockerPort >= 1 && form.dockerPort < 65536)) return;
      try {
        const r = await p.app.fetchJSON('/api/stacks/ports?p=' + form.dockerPort);
        if (r[String(form.dockerPort)])
          warn.append(ghIcon('alert'), el('span', { text: 'Port ' + form.dockerPort + ' is already in use on this computer.' }));
      } catch {
        /* ignore */
      }
    }, 250);
    renderReview(o);
  });
  return el('label.stk-field', { for: p.id + '-dport' }, el('span.stk-label', { text: 'Port on this computer' }), port, warn);
}

/**
 * @param {Options} o
 * @param {HTMLElement} root
 */
function drawDockerfile(o, root) {
  const { form } = o;
  const d = form.d;
  const exposed = /** @type {NonNullable<Detected['dockerfile']>} */ (d.dockerfile).ports || [];
  form.dockerPort = exposed[0] || 0;
  if (d.stack && d.stack.project) setProject(form, d.stack.project, d.saved && d.saved.project);
  else setProject(form, d.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-'));
  form.dockerfile = true;
  root.append(
    el(
      'div.stk-field',
      null,
      el('span.stk-label', { text: 'What was found' }),
      el('span.stk-static', { text: 'Dockerfile only: one service' }),
    ),
  );
  root.append(dockerPortField(o));
  root.append(projectField(o));
  root.append(reviewBlock(o));
  queueMicrotask(() => renderReview(o));
  o.p.setStage(root);
}

/** @param {Options} o */
function reviewBlock(o) {
  o.review = el('section.stk-review', { 'aria-label': 'What will run' });
  return o.review;
}

/**
 * The ports the owner moved.
 *
 * @param {Form} form
 * @param {Compose} cf
 * @returns {{ service: string, port: string, host: number }[]}
 */
function changedPorts(form, cf) {
  const out = [];
  for (const s of cf.services)
    for (const port of s.ports || []) {
      const v = form.ports[s.key + '|' + port.index];
      if (port.editable && Number.isFinite(v) && v !== port.host) out.push({ service: s.key, port: port.key, host: v });
    }
  return out;
}

/**
 * The published ports of the chosen services, in one line.
 *
 * @param {Form} form
 * @param {Service[]} chosen
 * @returns {string}
 */
function portsLine(form, chosen) {
  const list = [];
  for (const s of chosen)
    for (const port of s.ports || []) {
      const v = form.ports[s.key + '|' + port.index];
      if (port.host > 0) list.push((Number.isFinite(v) ? v : port.host) + '→' + port.container + ' ' + s.name);
    }
  return list.join(', ') || 'none';
}

/**
 * The ports typed out of range. One left as written is not sent and not checked:
 * a port published without a host port has none.
 *
 * @param {Form} form
 * @param {Compose} cf
 * @returns {string[]}
 */
const portProblems = (form, cf) =>
  cf.services.flatMap((s) =>
    (s.ports || [])
      .map((port) => ({ written: port.host, v: form.ports[s.key + '|' + port.index] }))
      .filter(({ written, v }) => v !== written && !(v >= 1 && v < 65536))
      .map(() => 'A port must be between 1 and 65535 (' + s.name + ').'),
  );

/**
 * What keeps this compose file from being run.
 *
 * @param {Form} form
 * @param {Compose} cf
 * @returns {string[]}
 */
function composeProblems(form, cf) {
  const problems = portProblems(form, cf);
  for (const v of cf.vars)
    if (v.required && !v.hasDefault && !(form.vars[v.key] || '').length && !v.default) problems.push(v.name + ' needs a value.');
  if (!form.services.size) problems.push('Choose at least one service.');
  return problems;
}

/**
 * The lines of what a compose file will run.
 *
 * @param {Form} form
 * @param {Compose} cf
 * @returns {string[][]}
 */
function composeRows(form, cf) {
  const chosen = cf.services.filter((s) => form.services.has(s.key));
  const all = form.services.size === cf.services.length;
  const rows = [
    ['Folder', form.d.folder],
    ['Compose file', cf.path],
    ['Services', all ? 'all (' + cf.services.length + ')' : serviceNames(form.services, cf).join(', ') || 'none'],
    ['Build', chosen.some((s) => s.build) ? 'yes' : 'no, images are pulled'],
    ['Ports', portsLine(form, chosen)],
  ];
  if (form.profiles.size) rows.push(['Profiles', profileNames(form.profiles, cf).join(', ')]);
  return rows;
}

/**
 * The lines of what a Dockerfile alone will run.
 *
 * @param {Form} form
 */
const dockerRows = (form) => [
  ['Folder', form.d.folder],
  ['Build', 'yes, from the Dockerfile'],
  ['Ports', form.dockerPort ? form.dockerPort + ' on this computer' : 'none'],
];

/**
 * Says anew what will run and what is in the way.
 * @param {Options} o
 */
function renderReview(o) {
  const { form, review } = o;
  if (!review || !review.isConnected) return;
  review.textContent = '';
  const cf = form.dockerfile ? null : chooseCompose(o);
  const rows = cf ? composeRows(form, cf) : dockerRows(form);
  const problems = cf ? composeProblems(form, cf) : [];
  if (!PROJECT.test(form.project) && !asTold(form))
    problems.push('The project name may have lower case letters, digits, dashes and underscores.');
  rows.push(['Project', form.project || '–']);
  review.append(
    el('h3.stk-sub', { text: 'What will run' }),
    el(
      'dl.stk-sum',
      null,
      rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v, title: v })]),
    ),
    el('p.stk-caution', null, ghIcon('alert'), el('span', { text: "Building runs this repository's code on your machine." })),
    ...reviewActions(o, problems),
  );
}

/**
 * The problems, then Back and Build & start.
 *
 * @param {Options} o
 * @param {string[]} problems
 * @returns {HTMLElement[]}
 */
function reviewActions(o, problems) {
  const go = /** @type {HTMLButtonElement} */ (button({ icon: 'play', text: 'Build & start', kind: 'primary' }));
  go.classList.add('stk-primary', 'stk-go');
  go.disabled = problems.length > 0;
  const errs = el('div.stk-problems', { role: 'status' });
  for (const problem of problems) errs.append(el('p', { text: problem }));
  const back = button({ text: 'Back' });
  back.addEventListener('click', () => o.p.showLink());
  go.addEventListener('click', () => run(o));
  return [errs, el('div.stk-actions', null, back, go)];
}

/**
 * What the run request carries.
 *
 * @param {Options} o
 */
function runBody(o) {
  const { form } = o;
  const body = asTold(form) ? { project: '', projectKey: form.projectKey } : { project: form.project };
  if (form.dockerfile) return { ...body, dockerfile: true, port: form.dockerPort || 0 };
  const cf = chooseCompose(o);
  return {
    ...body,
    keyed: true,
    compose: cf.key,
    services: cf.services.length === form.services.size ? [] : [...form.services],
    profiles: [...form.profiles],
    vars: Object.fromEntries(cf.vars.map((v) => [v.key, form.vars[v.key] || ''])),
    // Which of them nobody changed: the server passes over one that has gone.
    unchanged: cf.vars.filter((v) => (form.vars[v.key] || '') === written(v)).map((v) => v.key),
    ports: changedPorts(form, cf),
  };
}

/**
 * Builds and starts what the form says, and follows the output.
 * @param {Options} o
 */
export async function run(o) {
  const { p, form } = o;
  const name = form.d.name;
  const body = runBody(o);
  try {
    const r = asRecord(await p.app.action('/api/stacks/' + encodeURIComponent(name) + '/run', { body }));
    // The secrets are in the request now; the form forgets them.
    for (const k of Object.keys(form.vars)) form.vars[k] = '';
    p.watch({ op: r.op, title: 'Building', name, after: () => p.listed(), back: () => p.loadDetect(name) });
  } catch (x) {
    const old = /** @type {HTMLElement} */ (o.review).querySelector('.stk-problems');
    if (old) {
      old.textContent = '';
      old.append(flash({ kind: 'error', text: x.message || 'That did not work.' }));
    }
  }
}
