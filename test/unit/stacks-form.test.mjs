// The form of "Add from repository" sends back what the answer told it by key:
// the project, the compose file, its services, profiles, variables and ports.
// On a stand-in page that holds the elements, their listeners and what they
// say, on invented text. Run with: node --test test/unit

import test from 'node:test';
import assert from 'node:assert/strict';

/** An element or a text of the stand-in page. */
class Part {
  constructor(tag = '') {
    this.tag = tag;
    this.className = '';
    /** @type {Part[]} */
    this.children = [];
    this.attrs = /** @type {Record<string, string>} */ ({});
    this.heard = /** @type {Record<string, () => void>} */ ({});
    this.dataset = {};
    this.style = {};
    this.said = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.isConnected = true;
    const names = () => this.className.split(' ').filter(Boolean);
    this.classList = {
      add: (/** @type {string[]} */ ...more) => (this.className = [...names(), ...more].join(' ')),
      contains: (/** @type {string} */ name) => names().includes(name),
      toggle: () => {},
    };
  }
  setAttribute(/** @type {string} */ name, /** @type {string} */ value) {
    this.attrs[name] = value;
    if (name === 'value') this.value = value;
    if (name === 'checked') this.checked = true;
    if (name === 'id') this.id = value;
  }
  getAttribute(/** @type {string} */ name) {
    return this.attrs[name] ?? null;
  }
  addEventListener(/** @type {string} */ name, /** @type {() => void} */ fn) {
    this.heard[name] = fn;
  }
  append(/** @type {Part[]} */ ...parts) {
    this.children.push(...parts);
  }
  replaceChildren(/** @type {Part[]} */ ...parts) {
    this.children = parts;
  }
  set textContent(text) {
    this.said = text;
    this.children = [];
  }
  get textContent() {
    return this.said + this.children.map((c) => c.textContent).join('');
  }
  set innerHTML(_) {
    this.children = [new Part('svg')];
  }
  get firstChild() {
    return this.children[0];
  }
  /** @returns {Part[]} this and everything in it */
  all() {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
  querySelector(/** @type {string} */ selector) {
    return this.all().find((c) => c.classList.contains(selector.slice(1))) || null;
  }
}

// What the page's start-up asks for beside the elements: takes any call.
function anything() {
  const kept = /** @type {Record<PropertyKey, any>} */ ({});
  return /** @type {any} */ (
    new Proxy(function () {}, {
      get(_, key) {
        if (key in kept) return kept[key];
        if (key === 'then') return undefined;
        if (key === Symbol.toPrimitive) return () => '';
        if (key === Symbol.iterator) return function* () {};
        return (kept[key] = anything());
      },
      set(_, key, value) {
        kept[key] = value;
        return true;
      },
      apply: () => anything(),
    })
  );
}

const page = anything();
page.createElement = (/** @type {string} */ tag) => new Part(tag);
page.createTextNode = (/** @type {string} */ text) => Object.assign(new Part(), { said: text });
Object.assign(globalThis, {
  Node: Part,
  document: page,
  window: anything(),
  localStorage: anything(),
  getComputedStyle: () => anything(),
  matchMedia: () => anything(),
  location: anything(),
  MutationObserver: class {
    observe() {}
    disconnect() {}
  },
});

const { showForm } = await import('../../web/sections/stacks-form.js');
const { createStacks } = await import('../../web/sections/stacks.js');

const TOLD = '[redacted]';

/** A compose file of an answer: two services that read alike, each with a port. */
const composeFile = (over = {}) => ({
  key: 'file-a',
  path: TOLD + '/compose.yaml',
  project: TOLD,
  projectKey: 'project-a',
  services: [
    { key: 'svc-1', name: TOLD, ports: [{ key: 'port-1', index: 0, host: 8081, container: 80, editable: true }] },
    { key: 'svc-2', name: TOLD, profiles: [TOLD], ports: [{ key: 'port-2', index: 0, host: 8082, container: 80, editable: true }] },
  ],
  profiles: [TOLD, 'debug'],
  profileKeys: ['prof-1', 'prof-2'],
  vars: [
    { key: 'var-1', name: TOLD, default: 'fast' },
    { key: 'var-2', name: TOLD, default: 'slow' },
    { key: 'var-3', name: 'API_TOKEN', secret: true },
  ],
  ...over,
});

/**
 * Shows the form of an answer, and gives what a test does with it: the element
 * of an id, typing, ticking, and what Build & start sends (null while it is off).
 *
 * @param {Record<string, unknown>} d
 */
function shown(d) {
  /** @type {Part} */
  let stage = new Part();
  /** @type {any} */
  let body = null;
  const p = {
    id: 'p',
    panel: null,
    setStage: (/** @type {Part} */ root) => (stage = root),
    showLink: () => {},
    watch: () => {},
    app: {
      action: async (/** @type {string} */ _, /** @type {any} */ o) => {
        body = o.body;
        return { op: 'op-1' };
      },
    },
  };
  showForm(/** @type {any} */ (p), /** @type {any} */ ({ name: 'acme-shop', folder: TOLD, ...d }));
  const byId = (/** @type {string} */ id) => {
    const found = stage.all().find((c) => c.id === id);
    assert.ok(found, 'no element ' + id);
    return found;
  };
  return {
    byId,
    said: () => stage.textContent,
    type(/** @type {string} */ id, /** @type {string} */ value) {
      const field = byId(id);
      field.value = value;
      field.heard.input();
    },
    tick(/** @type {string} */ id, /** @type {boolean} */ on) {
      const box = byId(id);
      box.checked = on;
      box.heard.change();
    },
    async sends() {
      const go = /** @type {Part} */ (stage.querySelector('.stk-go'));
      if (go.disabled) return null;
      body = null;
      go.heard.click();
      await new Promise((r) => setImmediate(r));
      return body;
    },
  };
}

test('a redacted project goes by its key until somebody types a name', async () => {
  const form = shown({ composes: [composeFile()] });
  let body = await form.sends();
  assert.deepEqual([body.project, body.projectKey], ['', 'project-a']);
  form.type('p-project', 'mine');
  body = await form.sends();
  assert.equal(body.project, 'mine');
  assert.ok(!('projectKey' in body));
});

test('a project name left empty sends no key and is not run', async () => {
  // A saved stack with no name: the answer keys the empty name too.
  const cf = composeFile({ project: '', projectKey: 'project-empty' });
  const form = shown({ composes: [cf], stack: { project: '' }, saved: { compose: 'file-a', project: 'project-empty' } });
  assert.equal(await form.sends(), null);
  assert.match(form.said(), /The project name may have/);
  form.type('p-project', 'mine');
  const body = await form.sends();
  assert.equal(body.project, 'mine');
  assert.ok(!('projectKey' in body));
  // A told name that is cleared is no longer what was told.
  const cleared = shown({ composes: [composeFile()] });
  cleared.type('p-project', '');
  assert.equal(await cleared.sends(), null);
});

test('the run names everything by the keys of the answer', async () => {
  const form = shown({ composes: [composeFile()] });
  form.tick('p-svc-svc-2', true);
  form.tick('p-prof-prof-2', true);
  form.type('p-var-var-2', 'mine');
  form.type('p-port-svc-2-0', '9090');
  assert.deepEqual(await form.sends(), {
    project: '',
    projectKey: 'project-a',
    keyed: true,
    compose: 'file-a',
    services: [],
    profiles: ['prof-2'],
    vars: { 'var-1': 'fast', 'var-2': 'mine', 'var-3': '' },
    unchanged: ['var-1', 'var-3'],
    ports: [{ service: 'svc-2', port: 'port-2', host: 9090 }],
  });
});

test('the saved choice is restored by its keys, between things that read alike', async () => {
  const other = composeFile({ key: 'file-b', projectKey: 'project-b' });
  const form = shown({
    composes: [composeFile(), other],
    stack: { project: TOLD },
    saved: { compose: 'file-b', project: 'project-saved', services: ['svc-2', 'svc-gone'], profiles: ['prof-1'] },
  });
  assert.equal(form.byId('p-svc-svc-1').checked, false);
  assert.equal(form.byId('p-svc-svc-2').checked, true);
  assert.equal(form.byId('p-prof-prof-1').checked, true);
  assert.equal(form.byId('p-prof-prof-2').checked, false);
  const body = await form.sends();
  assert.deepEqual([body.compose, body.projectKey, body.services, body.profiles], ['file-b', 'project-saved', ['svc-2'], ['prof-1']]);
});

test('projects whose names read alike stay apart by their keys', async () => {
  const stacks = [
    { name: 'a', project: TOLD, projectKey: 'project-a' },
    { name: 'b', project: TOLD, projectKey: 'project-b' },
    { name: 'c', project: 'shop' },
  ];
  const panel = createStacks(/** @type {any} */ ({ app: { fetchJSON: async () => ({ enabled: true, stacks }) }, mount: new Part() }));
  await panel.refresh();
  assert.deepEqual([...panel.projects()], ['project-a', 'project-b', 'shop']);
});

test('a port published without a host port does not hold the build back', async () => {
  const cf = composeFile();
  cf.services[0].ports.push({ key: 'port-bare', index: 1, host: 0, container: 80, editable: true });
  const form = shown({ composes: [cf] });
  assert.doesNotMatch(form.said(), /A port must be/);
  assert.deepEqual((await form.sends())?.ports, []);
  // A port somebody changed is checked as ever, and sent alone.
  form.type('p-port-svc-1-0', '70000');
  assert.equal(await form.sends(), null);
  form.type('p-port-svc-1-0', '');
  assert.equal(await form.sends(), null);
  form.type('p-port-svc-1-0', '9091');
  assert.deepEqual((await form.sends())?.ports, [{ service: 'svc-1', port: 'port-1', host: 9091 }]);
});
