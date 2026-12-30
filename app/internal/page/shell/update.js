// The one popup about versions, drawn from what the app says (internal/updating).
// A newer state is written into the same popup: its words change and nothing
// else does. It takes no focus and covers no field; Tab reaches it first, after
// the skip link, and Escape inside it is Later. It stands in the corner, or
// beside a panel that is there, whose own buttons it would lie over.
(function () {
  let box, title, note, notes, problem, update, later;
  // Looks for such a panel while the popup is there: panels open and close by
  // many ways, and none of them tells.
  let watch = 0;
  // What had the focus before it came here, to give it back.
  /** @type {HTMLElement | null} */
  let from = null;
  // An event is newer than the answer to the first question.
  let told = false;
  let written = null;

  function make(tag, parent, className) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    parent.append(e);
    return e;
  }

  function press(button, service) {
    button.addEventListener('click', function () {
      if (button.getAttribute('aria-disabled') !== 'true') window.mygo.call(service);
    });
  }

  function build() {
    box = document.createElement('section');
    box.id = 'argus-update';
    box.setAttribute('aria-labelledby', 'argus-update-title');
    box.setAttribute('aria-live', 'polite');
    title = make('h2', box);
    title.id = 'argus-update-title';
    note = make('p', box);
    notes = make('div', box, 'argus-update-notes');
    problem = make('p', box, 'argus-update-problem');
    const actions = make('div', box, 'argus-update-actions');
    later = make('button', actions, 'gh-btn gh-btn-sm');
    later.type = 'button';
    update = make('button', actions, 'gh-btn gh-btn-sm gh-btn-primary');
    update.type = 'button';
    // A Mac's web view Tabs past a button that does not ask for its turn.
    later.tabIndex = update.tabIndex = 0;
    press(later, 'Updating.Later');
    press(update, 'Updating.Update');
    box.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || later.getAttribute('aria-disabled') === 'true') return;
      e.preventDefault();
      e.stopPropagation();
      window.mygo.call('Updating.Later');
    });
    box.addEventListener('focusin', function (e) {
      if (e.relatedTarget && !box.contains(e.relatedTarget)) from = /** @type {HTMLElement} */ (e.relatedTarget);
    });
  }

  // The changelog's own marks: versions, lists and paragraphs, as plain text.
  // Each version has its one list: "Added", "Changed" and the like say nothing
  // to whoever uses the app. A version is named only beside another; one alone
  // is named in the title.
  function list(markdown) {
    const versions = (String(markdown).match(/^## /gm) || []).length;
    const out = document.createDocumentFragment();
    /** @type {HTMLElement | null} */
    let items = null;
    /** @type {HTMLElement | null} */
    let last = null;
    for (const raw of String(markdown).split('\n')) {
      const line = raw
        .trim()
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\*\*|`/g, '');
      const item = /^[-*+] +(.*)/.exec(line);
      if (item) {
        items = items || make('ul', out);
        const li = make('li', items);
        li.textContent = item[1];
        last = li;
      } else if (line && last && /^ /.test(raw)) {
        last.textContent += ' ' + line;
      } else {
        last = null;
        // A blank line or a heading under a version does not end its list.
        if (!line || /^###/.test(line)) continue;
        items = null;
        block(out, line, versions > 1);
      }
    }
    return out;
  }

  // A line that is no item: a version's heading, or a paragraph.
  function block(out, line, named) {
    const version = /^#+ +(.*)/.exec(line);
    if (!version) make('p', out).textContent = line;
    else if (named) make('h3', out).textContent = version[1];
  }

  function write(e, text) {
    e.textContent = text || '';
    e.hidden = !text;
  }

  function able(button, on) {
    button.setAttribute('aria-disabled', on ? 'false' : 'true');
  }

  // How far from the right edge the panels there reach: 0 without one, or
  // with one that leaves the popup no room beside it.
  function panels() {
    let taken = 0;
    for (const panel of document.querySelectorAll('aside, #mem-side')) {
      const r = panel.getBoundingClientRect();
      const atTheFoot = r.width > 0 && r.right >= window.innerWidth - 2 && r.bottom >= window.innerHeight - 2;
      if (atTheFoot) taken = Math.max(taken, window.innerWidth - r.left);
    }
    return taken + box.offsetWidth + 32 <= window.innerWidth ? taken : 0;
  }

  function stand() {
    const taken = panels();
    box.style.right = taken ? taken + 16 + 'px' : '';
  }

  function close() {
    if (!box || !box.isConnected) return;
    window.clearInterval(watch);
    const held = box.contains(document.activeElement);
    box.remove();
    if (held && from && from.isConnected) from.focus();
  }

  function words(state) {
    write(title, state.title);
    write(note, state.note);
    write(problem, state.problem);
    if (state.notes !== written) {
      written = state.notes;
      notes.replaceChildren(list(state.notes || ''));
    }
    notes.hidden = !state.notes;
  }

  function buttons(state) {
    update.hidden = !state.offer;
    update.textContent = state.busy ? 'Updating\u2026' : 'Update';
    later.textContent = state.offer ? 'Later' : 'OK';
    able(update, !state.busy);
    able(later, !state.busy);
  }

  function show(state) {
    if (!state || !state.title) {
      close();
      return;
    }
    if (!box) build();
    words(state);
    buttons(state);
    if (!box.isConnected) {
      const skip = document.querySelector('.skip-link');
      document.body.insertBefore(box, skip ? skip.nextSibling : document.body.firstChild);
      watch = window.setInterval(stand, 300);
    }
    stand();
    // A list that scrolls is reached by keyboard too.
    if (notes.scrollHeight > notes.clientHeight) notes.tabIndex = 0;
    else notes.removeAttribute('tabindex');
  }

  window.mygo.on('argus:update', function (state) {
    told = true;
    show(state);
  });
  window.mygo.call('Updating.State').then(
    function (state) {
      if (!told) show(state);
    },
    function () {
      // No app behind the page: nothing to offer.
    },
  );
})();
