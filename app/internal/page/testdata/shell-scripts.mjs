// Runs the scripts of shell/ against a stand-in for the page and says what they
// asked the app for or did to the focus. Started by scripts_test.go:
//
//   node shell-scripts.mjs <page package folder>

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const dir = process.argv[2];

class Element {
  // Set by the cases below.
  /** @type {string | undefined} */ tag;
  /** @type {string | undefined} */ className;
  /** @type {(event: unknown) => unknown} */ dispatched;
  /** @type {(event: unknown) => unknown} */ onclick;
  constructor(attributes = {}, /** @type {Element | null} */ parent = null, drag = '') {
    this.attributes = attributes;
    this.parent = parent;
    this.drag = drag;
  }
  getAttribute(name) {
    return this.attributes[name] ?? null;
  }
  closest(tag) {
    for (let e = /** @type {Element | null} */ (this); e; e = e.parent) if (e.tag === tag) return e;
    return null;
  }
  get classList() {
    return { contains: (name) => (this.className ?? '').split(' ').includes(name) };
  }
  addEventListener(type, f) {
    this['on' + type] = f;
  }
  dispatchEvent(event) {
    return this.dispatched(event);
  }
}
class HTMLDialogElement extends Element {
  constructor(modal) {
    super();
    this.modal = modal;
    /** @type {Element[]} */ this.children = [];
    this.clicks = 0;
  }
  matches(selector) {
    assert.equal(selector, ':modal');
    return this.modal;
  }
  querySelector(selector) {
    assert.equal(selector, ':scope > .argus-cover');
    return this.children.find((c) => c.classList.contains('argus-cover')) ?? null;
  }
  appendChild(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  // A click on the dialog itself is what a click on its cover is.
  click() {
    this.clicks++;
  }
}

// standIn runs one script against a page of its own and returns what the script
// listens for, asked and marked there.
function standIn(name) {
  const listeners = {};
  const asked = [];
  // The page's <html>, with the marks set on it.
  const marks = new Set();
  const page = {
    setAttribute(name) {
      marks.add(name);
    },
    removeAttribute(name) {
      marks.delete(name);
    },
  };
  let changed;
  // What the element's --app-region is: without the mark of a press handed on
  // the bar drags nothing, as window.css has it.
  const region = (e) => (e.drag?.trim() === 'drag' && !marks.has('data-argus-hand') ? 'no-drag' : (e.drag ?? ''));
  vm.runInNewContext(readFileSync(join(dir, 'shell', name), 'utf8'), {
    Element,
    HTMLDialogElement,
    URL,
    MouseEvent: class {
      constructor(type, init) {
        Object.assign(this, { type }, init);
      }
    },
    document: { documentElement: page, createElement: () => new Element() },
    MutationObserver: class {
      constructor(f) {
        changed = f;
      }
      observe(target, options) {
        assert.equal(target, page);
        assert.equal(JSON.stringify(options), '{"subtree":true,"attributes":true,"attributeFilter":["open"]}');
      }
    },
    location: new URL('mygo://localhost/'),
    window: {
      addEventListener(type, f, capture) {
        assert.equal(capture, true, name + ' listens on the way down');
        (listeners[type] ??= []).push(f);
      },
      mygo: {
        call(...args) {
          asked.push(args);
        },
      },
    },
    getComputedStyle: (e) => ({ getPropertyValue: (p) => (p === '--app-region' ? region(e) : '') }),
  });
  return { listeners, asked, marks, region, changed: (records) => changed(records) };
}

// load runs one script and returns how to send it events.
function load(name) {
  const { listeners, asked, marks, region, changed } = standIn(name);
  // send gives an event to the script's listeners, after what MyGo's own
  // script, which hears it first, would post for a press. A press the script
  // hands on once more comes back through here.
  function send(type, target, event = {}) {
    const seen = { prevented: false, stopped: false };
    const posted = [];
    asked.length = 0;
    function dispatch(e) {
      if (type === 'mousedown' && e.button === 0 && region(target).trim() === 'drag') {
        posted.push(e.detail === 2 ? 'dblclick' : 'drag');
      }
      let over = false;
      const got = {
        type,
        target,
        button: 0,
        ...e,
        preventDefault() {
          seen.prevented = true;
        },
        // Kept from what is below, while the other listeners here still hear it.
        stopPropagation() {
          seen.below = true;
        },
        stopImmediatePropagation() {
          over = true;
          if (e === event) seen.stopped = true;
        },
      };
      for (const f of listeners[type] ?? []) {
        if (over) break;
        f(got);
      }
    }
    if (target)
      target.dispatched = (e) => {
        dispatch(e);
        return true;
      };
    dispatch(event);
    assert.equal(marks.size, 0, 'no mark outlives its event');
    return type === 'mousedown' ? { ...seen, posted } : { ...seen, asked: [...asked] };
  }
  // opened tells the script that these elements' open attribute changed.
  send.opened = (...targets) => changed(targets.map((target) => ({ target })));
  return send;
}

const nothing = { prevented: false, stopped: false, asked: [] };
const unpressed = { prevented: false, stopped: false, posted: [] };
const fill = load('fill.js');
const bar = new Element({}, null, ' drag ');
const filled = {
  prevented: true,
  stopped: true,
  asked: [['Filling.Toggle']],
};
assert.deepEqual(fill('dblclick', bar), filled);
assert.deepEqual(fill('dblclick', new Element({}, null, 'no-drag')), nothing);
assert.deepEqual(fill('dblclick', new Element()), nothing);
assert.deepEqual(fill('dblclick', bar, { button: 2 }), nothing);
assert.deepEqual(fill('dblclick', {}), nothing);

// A press on an empty part drags once; the second one of a double-click
// reaches MyGo's script not at all, which would zoom the window with it.
const pressedOn = (target, event) => fill('mousedown', target, event);
assert.deepEqual(pressedOn(bar, { detail: 1 }), { prevented: true, stopped: false, posted: ['drag'] });
assert.deepEqual(pressedOn(bar, { detail: 2 }), { prevented: true, stopped: false, posted: [] });
assert.deepEqual(pressedOn(bar, { detail: 3 }), { prevented: true, stopped: false, posted: ['drag'] });
// A control, and another button, are left to the page.
assert.deepEqual(pressedOn(new Element({}, null, 'no-drag'), { detail: 1 }), { prevented: false, stopped: false, posted: [] });
assert.deepEqual(pressedOn(bar, { detail: 1, button: 2 }), { prevented: false, stopped: false, posted: [] });

// A modal dialog gets one strip over the bar; nothing else gets one.
const dialog = new HTMLDialogElement(true);
const aside = new HTMLDialogElement(false);
fill.opened(dialog, aside, new Element());
fill.opened(dialog);
assert.equal(dialog.children.length, 1);
assert.equal(aside.children.length, 0);
const [strip] = dialog.children;
assert.equal(strip.className, 'argus-cover');
strip.drag = 'drag'; // window.css
// A click on the strip is a click on the dialog's cover, once.
let kept = false;
strip.onclick({
  stopPropagation() {
    kept = true;
  },
});
assert.deepEqual([dialog.clicks, kept], [1, true]);
// The release that ends a drag along the strip closes nothing: the pointer
// has travelled on the screen since its press.
fill('mousedown', strip, { detail: 1, screenX: 100, screenY: 20 });
strip.onclick({ screenX: 220, screenY: 20, stopPropagation() {} });
assert.equal(dialog.clicks, 1);
strip.onclick({ screenX: 101, screenY: 21, stopPropagation() {} });
assert.equal(dialog.clicks, 2);
// A double-click on the strip: the first click closes the dialog, so the rest
// of it lands on what was under the cover, here a field.
const field = new Element();
assert.deepEqual(fill('mousedown', strip, { detail: 1 }), { prevented: true, stopped: false, posted: ['drag'] });
assert.deepEqual(fill('click', strip, { detail: 1 }), nothing);
assert.deepEqual(fill('mousedown', field, { detail: 2 }), { prevented: true, below: true, stopped: false, posted: [] });
assert.deepEqual(fill('click', field, { detail: 2 }), { prevented: true, stopped: true, asked: [] });
assert.deepEqual(fill('dblclick', field, { detail: 2 }), filled);
// A double-click on the page itself is left alone.
for (const detail of [1, 2]) {
  assert.deepEqual(fill('mousedown', field, { detail }), unpressed);
  assert.deepEqual(fill('click', field, { detail }), nothing);
}
assert.deepEqual(fill('dblclick', field, { detail: 2 }), nothing);

// download.js: a link that offers a download is the app's to save, whether a
// person or the page's own script clicked it; no other click is touched.
{
  let click;
  const called = [];
  vm.runInNewContext(readFileSync(join(dir, 'shell', 'download.js'), 'utf8'), {
    Element,
    window: {
      addEventListener(type, f, capture) {
        assert.deepEqual([type, capture], ['click', true]);
        click = f;
      },
      mygo: {
        call(...args) {
          called.push(args);
        },
      },
    },
  });
  const link = Object.assign(new Element({ download: '' }), { tag: 'a[download]', href: 'mygo://localhost/api/web.log' });
  for (const [target, saved] of [
    [link, true],
    [new Element({}, link), true],
    [new Element(), false],
    [{}, false],
  ]) {
    let prevented = false;
    called.length = 0;
    click({
      target,
      isTrusted: false,
      preventDefault() {
        prevented = true;
      },
    });
    assert.deepEqual([prevented, called], [saved, saved ? [['Downloads.Save', link.href]] : []]);
  }
}

// menu.js: what the app tells of a menu is an event on window.
{
  const on = new Map();
  const dispatched = [];
  vm.runInNewContext(readFileSync(join(dir, 'shell', 'menu.js'), 'utf8'), {
    CustomEvent: class {
      constructor(type) {
        this.type = type;
      }
    },
    window: {
      mygo: {
        on(name, f) {
          on.set(name, f);
        },
      },
      dispatchEvent(e) {
        dispatched.push(e.type);
      },
    },
  });
  const names = ['argus:preferences', 'argus:refresh', 'argus:back'];
  assert.deepEqual([[...on.keys()], dispatched], [names, []]);
  for (const name of names) on.get(name)({});
  assert.deepEqual(dispatched, names);
}

// notice.js: one line, the text as data, gone after five seconds.
{
  let hear, later;
  const shown = [];
  const made = () => ({
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    remove() {
      shown.splice(shown.indexOf(this), 1);
    },
  });
  vm.runInNewContext(readFileSync(join(dir, 'shell', 'notice.js'), 'utf8'), {
    window: {
      mygo: {
        on(name, f) {
          assert.equal(name, 'argus:notice');
          hear = f;
        },
      },
    },
    document: {
      createElement: made,
      body: {
        append(e) {
          if (!shown.includes(e)) shown.push(e);
        },
      },
    },
    setTimeout(f, ms) {
      assert.equal(ms, 5000);
      later = f;
      return 1;
    },
    clearTimeout() {
      later = undefined;
    },
  });
  hear('<b>one</b>');
  hear('two');
  assert.equal(shown.length, 1);
  assert.deepEqual([shown[0].id, shown[0].textContent, shown[0].attributes.role], ['argus-notice', 'two', 'status']);
  later();
  assert.equal(shown.length, 0);
}

// streams.js: the page says its name as it loads, each stream's begins with it,
// and closing one says which. The name is when the page began, and a reload's is
// later than the one before, even when the clock was set back.
{
  const called = [];
  const made = [];
  const session = new Map();
  let now = 5000;
  class EventSource {
    static CLOSED = 2;
    constructor(url, options) {
      made.push([url, options]);
    }
    close() {
      this.closed = true;
    }
  }
  const loaded = (sessionStorage) => {
    const window = {
      EventSource,
      sessionStorage,
      mygo: {
        call(...args) {
          called.push(args);
        },
      },
    };
    vm.runInNewContext(readFileSync(join(dir, 'shell', 'streams.js'), 'utf8'), {
      window,
      URL,
      location: new URL('https://mygo.localhost/#/agents'),
      Date: { now: () => now },
    });
    return window;
  };
  const storage = {
    getItem: (key) => session.get(key) ?? null,
    setItem: (key, value) => session.set(key, String(value)),
  };
  const window = loaded(storage);
  const one = new window.EventSource('/api/stream');
  const two = new window.EventSource('/api/containers/stream?runtime=x', { withCredentials: true });
  assert.equal(window.EventSource.CLOSED, 2);
  assert.ok(one instanceof EventSource);
  const named = made.map(([url]) => new URL(url));
  assert.deepEqual(
    named.map((u) => u.origin + u.pathname),
    ['https://mygo.localhost/api/stream', 'https://mygo.localhost/api/containers/stream'],
  );
  assert.equal(named[1].searchParams.get('runtime'), 'x');
  assert.deepEqual(made[1][1], { withCredentials: true });
  const names = named.map((u) => u.searchParams.get('argus-stream'));
  assert.deepEqual(names, ['5000-1', '5000-2']);
  assert.deepEqual(called, [['Streams.Page', '5000']]);
  two.close();
  assert.deepEqual([two.closed, one.closed, called.slice(1)], [true, undefined, [['Streams.Close', '5000-2']]]);

  // Reloads: at the same moment, after the clock was set back, and later.
  called.length = 0;
  loaded(storage);
  now = 10;
  loaded(storage);
  now = 9000;
  loaded(storage);
  // A web view that keeps nothing still names its page.
  loaded(null);
  assert.deepEqual(
    called.map(([, page]) => page),
    ['5001', '5002', '9000', '9000'],
  );
}

// bars.js: the app is told the top bar's colour and the theme, once each time
// they change.
{
  const called = [];
  let changed,
    loaded,
    /** @type {string | null} */ theme = null,
    colour = 'rgb(34, 39, 46)',
    /** @type {Record<string, unknown> | null} */ bar = null;
  vm.runInNewContext(readFileSync(join(dir, 'shell', 'bars.js'), 'utf8'), {
    document: { documentElement: { getAttribute: () => theme }, querySelector: () => bar },
    MutationObserver: class {
      constructor(f) {
        changed = f;
      }
      observe(_, options) {
        assert.equal(JSON.stringify(options), '{"attributes":true,"attributeFilter":["data-theme"]}');
      }
    },
    getComputedStyle: () => ({ backgroundColor: colour }),
    window: {
      addEventListener(type, f) {
        assert.equal(type, 'load');
        loaded = f;
      },
      mygo: {
        call(...args) {
          called.push(args);
        },
      },
    },
  });
  changed();
  theme = 'dark';
  changed(); // no bar yet
  bar = {};
  loaded();
  changed();
  assert.deepEqual(called, [['Bars.Paint', 'dark', '#22272e']]);
  theme = 'light';
  colour = 'rgb(246, 248, 250)';
  changed();
  colour = 'transparent';
  theme = 'dark';
  changed();
  assert.deepEqual(called.slice(1), [['Bars.Paint', 'light', '#f6f8fa']]);
}

// keys.js: the skip link's focus is given back when no Tab brought it, and
// nothing else is touched.
{
  const listeners = {};
  class El {
    constructor(name = 'BUTTON', cls = '') {
      this.tagName = name;
      this.cls = cls;
    }
    /** @type {boolean | undefined} */ inert;
    get classList() {
      return { contains: (c) => c === this.cls };
    }
    focus() {
      if (!this.inert) {
        document.activeElement = this;
        heard(this);
      }
    }
    blur() {
      document.activeElement = body;
    }
  }
  const body = new El('BODY');
  const link = new El('A', 'skip-link');
  const document = {
    body,
    activeElement: body,
    querySelector: (s) => {
      assert.equal(s, '.skip-link');
      return link;
    },
  };
  const window = {
    addEventListener(type, f) {
      (listeners[type] ??= []).push(f);
    },
  };
  function send(type, target, event = {}) {
    const got = {
      type,
      target,
      prevented: false,
      stopped: false,
      ...event,
      preventDefault() {
        got.prevented = true;
      },
      stopImmediatePropagation() {
        got.stopped = true;
      },
    };
    for (const f of listeners[type] ?? []) f(got);
    return got;
  }
  // What the page's own listeners would hear of a focus.
  let page = 0;
  function heard(target) {
    for (const type of ['focus', 'focusin']) if (!send(type, target).stopped) page++;
  }
  vm.runInNewContext(readFileSync(join(dir, 'shell', 'keys.js'), 'utf8'), { window, document, Element: El });
  const has = () => document.activeElement;
  const down = (key, event = {}) => send('keydown', has(), { key, ...event });
  const up = (key) => send('keyup', has(), { key });
  // A Tab the browser itself moves to the given element with.
  const tabTo = (e, event) => {
    const got = down('Tab', event);
    if (!got.prevented) e.focus();
    up('Tab');
    return got;
  };
  const press = (on) => send('pointerdown', on);

  // The start: the system hands the link the focus.
  link.focus();
  assert.equal(has(), body, 'the link gives it back');
  assert.equal(page, 0, 'before the page hears of it');
  // Every other focus stays, with no key and no press.
  const button = new El();
  button.focus();
  assert.equal(has(), button);
  send('blur', window);
  button.focus();
  assert.equal(has(), button, 'found again');
  // The next Tab goes to the link, past what the page focused by itself; a
  // modifier alone is no key.
  down('Meta');
  assert.equal(down('Tab').prevented, true);
  assert.equal(has(), link);
  up('Tab');
  assert.equal(tabTo(button).prevented, false, 'once');
  tabTo(link, { shiftKey: true });
  assert.equal(has(), link);
  // Found again as the window comes back, it is given back.
  send('blur', window);
  link.focus();
  assert.equal(has(), body);
  // Tab held with another key is not sent there, and after any other key
  // neither is Tab.
  for (const held of ['shiftKey', 'ctrlKey', 'altKey', 'metaKey']) {
    link.focus();
    assert.equal(down('Tab', { [held]: true }).prevented, false, held);
    up('Tab');
  }
  link.focus();
  assert.equal(has(), body, 'a Tab let go brings nothing');
  down('a');
  assert.equal(tabTo(button).prevented, false);
  assert.equal(has(), button);
  // A press takes a shown link away, unless it is on the link, and Tab goes its
  // own way after it.
  tabTo(link);
  press(link);
  assert.equal(has(), link, 'a press on the link itself');
  press(body);
  assert.equal(has(), body);
  assert.equal(tabTo(button).prevented, false);
  link.focus();
  press(body);
  assert.equal(down('Tab').prevented, false);
  up('Tab');
  // A Tab pressed in a frame is not heard here: the link keeps what it brings.
  button.blur();
  document.activeElement = new El('IFRAME');
  send('blur', window);
  link.focus();
  assert.equal(has(), link);
  // Pressing Tab as the window is left does not count afterwards.
  down('Tab');
  send('blur', window);
  link.focus();
  assert.equal(has(), body);
  // Neither after a press.
  down('Tab');
  press(body);
  link.focus();
  assert.equal(has(), body);
  // A key or a press heard here says that the focus is in no frame any more.
  for (const heardHere of [() => down('a'), () => press(body)]) {
    document.activeElement = new El('IFRAME');
    send('blur', window);
    heardHere();
    link.focus();
    assert.equal(has(), body);
  }
  // An element losing the focus is not the window being left.
  document.activeElement = new El('IFRAME');
  send('blur', button);
  link.focus();
  assert.equal(has(), body);
  down('Tab');
  send('blur', button);
  link.focus();
  assert.equal(has(), link);
  up('Tab');
  // A link that takes no focus, as behind a dialog, leaves Tab to go its way.
  press(body);
  button.blur();
  link.focus();
  link.inert = true;
  assert.equal(down('Tab').prevented, false);
  up('Tab');
}

// update.js: the one popup about versions, drawn from what the app says.
{
  // Enough of an element for what the script does with one.
  class El {
    constructor(tag) {
      this.tag = tag;
      /** @type {El[]} */ this.children = [];
      /** @type {El | null} */ this.parent = null;
      this.attributes = {};
      this.listeners = {};
      this.hidden = false;
      this.text = '';
      this.scrollHeight = this.clientHeight = 0;
      this.offsetWidth = 320;
      this.style = { right: '' };
    }
    get isConnected() {
      return this === body || !!this.parent?.isConnected;
    }
    get textContent() {
      return this.text + this.children.map((c) => c.textContent).join('');
    }
    set textContent(text) {
      this.children = [];
      this.text = text;
    }
    append(...more) {
      for (const e of more) {
        for (const c of e.tag === '#fragment' ? e.children : [e]) {
          c.parent = this;
          this.children.push(c);
        }
      }
    }
    replaceChildren(...more) {
      this.children = [];
      this.append(...more);
    }
    insertBefore(e) {
      this.append(e);
    }
    remove() {
      this.parent?.children.splice(this.parent.children.indexOf(this), 1);
      this.parent = null;
    }
    contains(e) {
      return e === this || this.children.some((c) => c.contains(e));
    }
    setAttribute(name, value) {
      this.attributes[name] = value;
    }
    getAttribute(name) {
      return this.attributes[name] ?? null;
    }
    removeAttribute(name) {
      delete this.attributes[name];
    }
    addEventListener(type, f) {
      this.listeners[type] = f;
    }
    all() {
      return [this, ...this.children.flatMap((c) => c.all())];
    }
    // The words of every element of one kind.
    of(tag) {
      return this.all()
        .filter((e) => e.tag === tag)
        .map((e) => e.textContent);
    }
  }
  const body = new El('body');
  const called = [];
  let hear;
  // The panels of the page, and the timer that looks for them.
  let panels = [];
  let look;
  const window = {
    innerWidth: 1100,
    innerHeight: 720,
    setInterval(f) {
      look = f;
      return 7;
    },
    clearInterval(n) {
      assert.equal(n, 7);
      look = undefined;
    },
    mygo: {
      on(name, f) {
        assert.equal(name, 'argus:update');
        hear = f;
      },
      call(name) {
        called.push(name);
        return Promise.resolve({ title: '' });
      },
    },
  };
  const document = {
    body,
    activeElement: body,
    createElement: (tag) => new El(tag),
    createDocumentFragment: () => new El('#fragment'),
    querySelector: () => null,
    querySelectorAll: () => panels.map((r) => ({ getBoundingClientRect: () => r })),
  };
  vm.runInNewContext(readFileSync(join(dir, 'shell', 'update.js'), 'utf8'), { window, document });
  assert.deepEqual(called, ['Updating.State']);
  const offer = { title: 'Argus 0.2.0 is ready', offer: true, notes: '### Added\n\n- One\n\n### Changed\n\n- **Two**' };
  hear(offer);
  const [box] = body.children;
  assert.equal(box.getAttribute('aria-labelledby'), 'argus-update-title');
  assert.deepEqual([box.of('h2'), box.of('h3'), box.of('li')], [['Argus 0.2.0 is ready'], [], ['One', 'Two']]);
  assert.equal(box.of('ul').length, 1, 'one version, one list');
  // Several versions are named, each with its one list.
  hear({ ...offer, notes: '## 0.3.0\n\n### Added\n\n- Three\n\n## 0.2.0\n\n### Fixed\n\n- One\n\n- Two' });
  assert.equal(body.children.length, 1, 'one popup');
  assert.deepEqual([box.of('h3'), box.of('li'), box.of('ul').length], [['0.3.0', '0.2.0'], ['Three', 'One', 'Two'], 2]);
  // One version alone is not numbered again.
  hear({ ...offer, notes: '## 0.2.0\n\nPlain words.\n\n- One\n  goes on' });
  assert.deepEqual([box.of('h3'), box.of('p').includes('Plain words.'), box.of('li')], [[], true, ['One goes on']]);
  const [later, update] = box.all().filter((e) => e.tag === 'button');
  assert.deepEqual([later.textContent, update.textContent], ['Later', 'Update']);
  called.length = 0;
  later.listeners.click();
  update.listeners.click();
  let kept = 0;
  const escape = { key: 'Escape', preventDefault: () => kept++, stopPropagation: () => kept++ };
  box.listeners.keydown(escape);
  assert.deepEqual([called, kept], [['Updating.Later', 'Updating.Update', 'Updating.Later'], 2]);
  // While it installs, neither does anything.
  hear({ ...offer, busy: true });
  assert.equal(update.textContent, 'Updating\u2026');
  called.length = 0;
  later.listeners.click();
  update.listeners.click();
  box.listeners.keydown(escape);
  assert.deepEqual(called, []);
  // It stands beside a panel at the right edge, and goes back when that goes.
  const at = (left, width, bottom = 720) => ({ left, width, right: left + width, bottom });
  /** @type {[ReturnType<typeof at>[], string][]} */
  const stands = [
    [[at(770, 330)], '346px'],
    [[at(700, 400), at(770, 330)], '416px'],
    // Not at the edge, not down to the foot, closed, or too wide to stand beside.
    [[at(0, 236)], ''],
    [[at(770, 330, 400)], ''],
    [[at(1100, 0)], ''],
    [[at(100, 1000)], ''],
    [[], ''],
  ];
  for (const [there, right] of stands) {
    panels = there;
    look();
    assert.equal(box.style.right, right, JSON.stringify(there));
  }
  // A version put back or not installed has one button.
  hear({ title: 'Argus 0.3.0 was not installed', note: 'It was not.' });
  assert.deepEqual([update.hidden, later.textContent], [true, 'OK']);
  hear({ title: '' });
  assert.equal(body.children.length, 0);
  assert.equal(look, undefined, 'nothing looks once it is gone');
}

// offline.js: polls once a second with at most one timer and no overlapping
// checks, and exposes a Server.Get/Server.Set form when window.mygo is present.
{
  const flush = () => new Promise((r) => setImmediate(r));
  class OfflineEl {
    constructor(tag) {
      this.tag = tag;
      /** @type {OfflineEl[]} */ this.children = [];
      this.attributes = {};
      this.listeners = {};
      this.hidden = false;
      this.textContent = '';
      this.value = '';
      this.className = '';
      this.htmlFor = '';
      this.id = '';
      this.type = '';
    }
    setAttribute(name, value) {
      this.attributes[name] = value;
    }
    addEventListener(type, f) {
      this.listeners[type] = f;
    }
    append(...more) {
      this.children.push(...more);
    }
  }
  /** @param {{ mygo?: Record<string, unknown> }} opts */
  const setupOffline = (opts) => {
    const body = new OfflineEl('body');
    const timers = new Map();
    const fetches = [];
    const cleared = [];
    let nextTimer = 1;
    let reloads = 0;
    const window = opts.mygo ? { mygo: opts.mygo } : {};
    vm.runInNewContext(readFileSync(join(dir, 'shell', 'offline.js'), 'utf8'), {
      Error,
      window,
      document: { body, createElement: (tag) => new OfflineEl(tag) },
      location: { reload: () => reloads++ },
      setTimeout(f, ms) {
        assert.equal(ms, 1000);
        const id = nextTimer++;
        timers.set(id, f);
        return id;
      },
      clearTimeout(id) {
        cleared.push(id);
        timers.delete(id);
      },
      fetch(url, init) {
        assert.equal(url, 'shell/ready');
        assert.equal(init.cache, 'no-store');
        return new Promise((resolve, reject) => fetches.push({ resolve, reject }));
      },
    });
    const fire = () => {
      assert.equal(timers.size, 1, 'expected exactly one pending poll timer');
      const [[id, fn]] = timers.entries();
      timers.delete(id);
      fn();
    };
    return { body, timers, fetches, cleared, fire, reloads: () => reloads };
  };

  // Without window.mygo, only polling runs and no form is rendered.
  const bare = setupOffline({});
  assert.equal(bare.body.children.length, 0);
  assert.equal(bare.timers.size, 1);
  bare.fire();
  assert.equal(bare.fetches.length, 1);
  bare.fetches[0].resolve({ ok: false });
  await flush();
  assert.equal(bare.timers.size, 1);
  bare.fire();
  bare.fetches[1].reject(new Error('offline'));
  await flush();
  assert.equal(bare.timers.size, 1);
  bare.fire();
  bare.fetches[2].resolve({ ok: true });
  await flush();
  assert.equal(bare.reloads(), 1);
  assert.equal(bare.timers.size, 0);

  // With Server.Get / Server.Set, form renders, validates, saves, and keeps one poll loop.
  const calls = [];
  /** @type {(name: string, value?: string) => Promise<unknown>} */
  let onSet = () => Promise.resolve('');
  const app = setupOffline({
    mygo: {
      call(name, value) {
        calls.push([name, value]);
        if (name === 'Server.Get') return Promise.resolve('http://127.0.0.1:7850');
        return onSet(name, value);
      },
    },
  });
  await flush();
  assert.deepEqual(calls, [['Server.Get', undefined]]);
  const [form] = app.body.children;
  assert.equal(form.className, 'server-form');
  const [label, row, err] = form.children;
  assert.deepEqual([label.textContent, label.htmlFor], ['Monitor server', 'server-url']);
  const [input, button] = row.children;
  assert.deepEqual(
    [input.id, input.type, input.value, button.type, button.textContent],
    ['server-url', 'url', 'http://127.0.0.1:7850', 'submit', 'Save'],
  );
  assert.deepEqual([err.className, err.attributes.role, err.hidden], ['server-err', 'alert', true]);
  const submit = async (val) => {
    input.value = val;
    let prevented = false;
    form.listeners.submit({ preventDefault: () => (prevented = true) });
    assert.equal(prevented, true);
    await flush();
  };

  // Error from Server.Set (both Error instance and non-Error value).
  onSet = () => Promise.reject(new Error('plain http is allowed only for loopback hosts'));
  await submit('http://example.ts.net:7850');
  assert.deepEqual([err.hidden, err.textContent, app.fetches.length], [false, 'plain http is allowed only for loopback hosts', 0]);
  onSet = () => Promise.reject('bad url');
  await submit('ftp://example.ts.net');
  assert.deepEqual([err.hidden, err.textContent, app.fetches.length], [false, 'bad url', 0]);

  // Saving a valid URL clears the pending timer and triggers one immediate check.
  onSet = () => Promise.resolve('https://example.ts.net:7850');
  await submit('https://example.ts.net:7850/');
  assert.deepEqual([err.hidden, err.textContent, input.value], [true, '', 'https://example.ts.net:7850']);
  assert.equal(app.timers.size, 0);
  assert.equal(app.fetches.length, 1);

  // Repeated Save clicks while a check is in flight spawn neither extra fetches nor extra timers.
  await submit('https://example.ts.net:7851');
  await submit('https://example.ts.net:7852');
  assert.equal(app.fetches.length, 1);
  assert.equal(app.timers.size, 0);

  // Once the in-flight check fails, exactly one timer is scheduled; another Save clears it.
  app.fetches[0].resolve({ ok: false });
  await flush();
  assert.equal(app.timers.size, 1);
  const [pendingId] = app.timers.keys();
  await submit('https://example.ts.net:7853');
  assert.ok(app.cleared.includes(pendingId));
  assert.equal(app.timers.size, 0);
  assert.equal(app.fetches.length, 2);
  app.fetches[1].resolve({ ok: true });
  await flush();
  assert.equal(app.reloads(), 1);
  assert.equal(app.timers.size, 0);
}

console.log('ok');
