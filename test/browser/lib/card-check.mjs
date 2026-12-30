// Shared checks of the Professional cards: an idle card is one row, a busy card
// is a header row and its task, as high as the lines of the title need, no text
// box overlaps another or leaves its card, and the diagram hangs near the top of
// the view.

// Measured in the page; returns plain numbers and names only.
const cardProbe = `(() => {
  const box = (n) => n.getBoundingClientRect();
  const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  const parts = ['.ag-name', '.pr-status', '.pr-tid', '.pr-ttl', '.pr-more', '.ag-time'];
  const out = { idle: [], busy: [], overlaps: [], clipped: [], cut: [], title: [], kind: [], kinds: 0, words: [], base: [], boxes: 0 };
  for (const b of document.querySelectorAll('.ag-cv[data-skin="professional"] .ag-box')) {
    out.boxes++;
    const r = box(b);
    const sc = b.offsetWidth ? r.width / b.offsetWidth : 1; // the zoom of the view: heights are checked at real size
    const open = b.querySelector('.ag-open');
    const rows = [...open.children].filter((c) => !c.classList.contains('ag-bar') && !c.classList.contains('ag-extra'));
    if (b.dataset.type !== 'orchestrator') {
      const solo = !!b.querySelector('.pr-solo');
      if (solo) out.idle.push({ id: b.dataset.id, rows: rows.length, h: Math.round(r.height / sc * 10) / 10, tail: !!b.querySelector('.pr-body'), text: open.textContent.replace(/\\s+/g, ' ').trim() });
      else out.busy.push({ id: b.dataset.id, rows: rows.length, tasks: b.querySelectorAll('.pr-task').length, lines: b.querySelectorAll('.pr-tx').length, h: Math.round(r.height / sc * 10) / 10 });
      // only the last line a card may have is ever cut
      const tx = [...b.querySelectorAll('.pr-tx')], most = b.dataset.type === 'worker' ? 2 : 3;
      tx.forEach((t, i) => { if (t.scrollWidth > t.clientWidth + 1 && i < most - 1) out.title.push(b.dataset.id + ' line ' + (i + 1) + ' of ' + tx.length); });
    }
    // A worker's card has no room for the kind: its header is icon, name and status.
    if (b.dataset.type === 'worker') { out.kinds++; if (b.querySelector('.pr-kind, .pr-head > :not(.pr-ico, .ag-name, .pr-status)')) out.kind.push(b.dataset.id); }
    // the time sits on the title's baseline: a zero-size inline-block's bottom edge is the baseline of its line
    const bl = (n) => { const m = document.createElement('span'); m.style.cssText = 'display:inline-block;width:0;height:0'; n.appendChild(m); const y = m.getBoundingClientRect().bottom; m.remove(); return y; };
    const ttl = b.querySelector('.pr-tx');
    const tm = b.querySelector('.pr-meta .ag-time');
    // The time is whole with any length it can have: nothing of it past the task line, which clips.
    if (tm && box(tm).width > 0) {
      const had = tm.textContent, line = tm.closest('.pr-task');
      for (const t of ['59m', '23h', '12d']) { tm.textContent = t; if (box(tm).right > box(line).right + 0.5) out.cut.push(b.dataset.id + ' time ' + t); }
      tm.textContent = had;
    }
    if (ttl && tm && box(tm).width > 0) { const d = Math.abs(bl(ttl) - bl(tm)) / sc; if (d > 2) out.base.push(b.dataset.id + ' ' + Math.round(d * 10) / 10 + 'px'); }
    const hd = b.querySelector('.pr-head');
    if (hd && /\\b(worker|coordinator|orchestrator|top)\\b/i.test(hd.textContent)) out.words.push(b.dataset.id);
    const els = [];
    for (const sel of parts) for (const n of b.querySelectorAll(sel)) { const q = box(n); if (q.width > 0 && q.height > 0) els.push([sel, n, q]); }
    for (let i = 0; i < els.length; i++) {
      const [s1, n1, q1] = els[i];
      if (q1.left < r.left - 0.5 || q1.right > r.right + 0.5 || q1.top < r.top - 0.5 || q1.bottom > r.bottom + 0.5) out.clipped.push(b.dataset.id + ' ' + s1);
      if (s1 !== '.pr-ttl' && s1 !== '.pr-more' && s1 !== '.ag-name' && n1.scrollWidth > n1.clientWidth + 1) out.cut.push(b.dataset.id + ' ' + s1 + ' ' + n1.scrollWidth + '>' + n1.clientWidth);
      for (let j = i + 1; j < els.length; j++) {
        const [s2, n2, q2] = els[j];
        if (n1.contains(n2) || n2.contains(n1)) continue;
        if (hit(q1, q2)) out.overlaps.push(b.dataset.id + ' ' + s1 + ' x ' + s2);
      }
    }
  }
  const cv = document.querySelector('.ag-cv').getBoundingClientRect();
  const tops = [...document.querySelectorAll('.ag-cv[data-skin="professional"] .ag-box')].map((n) => n.getBoundingClientRect().top);
  out.topGap = tops.length ? Math.round(Math.min(...tops) - cv.top) : null;
  return out;
})()`;

// Opens the details of the first worker card, reads the kind there and closes
// them again, leaving no card focused or selected.
const detailsProbe = `(async () => {
  const card = document.querySelector('.ag-cv[data-skin="professional"] .ag-box[data-type="worker"]');
  const drawer = document.querySelector('.ag-drawer');
  const role = card.querySelector('.ag-open').getAttribute('aria-label').split(', ')[1];
  card.querySelector('.ag-open').click();
  let row;
  for (let i = 0; i < 80 && !row; i++) {
    await new Promise((r) => setTimeout(r, 100));
    row = [...drawer.querySelectorAll('.ag-dr-row')].find((n) => n.querySelector('.ag-dr-k').textContent === 'Kind');
  }
  const kind = row ? row.querySelector('.ag-dr-v').textContent.trim() : '';
  drawer.querySelector('.ag-dr-close').click();
  document.activeElement.blur();
  document.querySelector('.ag-cv').click();
  return { id: card.dataset.id, role, kind };
})()`;

// What the cards say and on how many rows.
async function checkRows(h, where, r, needIdle) {
  h.check(
    `${where}: an idle card is one row only (icon, name, status), nothing below`,
    (r.idle.length > 0 || !needIdle) &&
      r.idle.every((c) => c.rows === 1 && !c.tail && c.h <= 30 && /Idle/.test(c.text) && !/idle\s*idle/i.test(c.text)),
    JSON.stringify(r.idle),
  );
  h.check(
    `${where}: a busy card is a header row and its task, no higher than the title's lines need`,
    r.busy.length > 0 && r.busy.every((c) => c.rows === 2 && c.tasks === 1 && Math.abs(c.h - 54 - 18 * (c.lines - 1)) <= 1),
    JSON.stringify(r.busy),
  );
  h.check(
    `${where}: a task title is cut only at the end of the last line its card may have`,
    r.title.length === 0,
    JSON.stringify(r.title),
  );
  const told = r.kinds > 0 ? await h.evaluate(detailsProbe) : {};
  h.check(
    `${where}: a worker's kind is not on its card, and its details tell it`,
    r.kind.length === 0 && !!told.role && told.kind === told.role,
    JSON.stringify([r.kinds, r.kind, told]),
  );
}

// Where the text of the cards stands.
function checkFit(h, where, r) {
  h.check(`${where}: the time sits on the task title's baseline (within 2px)`, r.base.length === 0, JSON.stringify(r.base));
  h.check(`${where}: no card carries the word Worker, Coordinator or Top`, r.words.length === 0, JSON.stringify(r.words));
  h.check(`${where}: no text box overlaps another one in a card`, r.boxes > 3 && r.overlaps.length === 0, JSON.stringify(r.overlaps));
  h.check(
    `${where}: no text leaves its card, and no time is cut off`,
    r.clipped.length === 0 && r.cut.length === 0,
    JSON.stringify([r.clipped, r.cut]),
  );
}

/**
 * Probes the agent cards as they are drawn and records the checks.
 * @param {import('./harness.mjs').Harness} h
 * @param {string} where which view it was, for the messages
 * @param {object} [expect]
 * @param {boolean} [expect.top] check that the diagram hangs from the top of the
 *   view (within 80px)
 * @param {boolean} [expect.needIdle] a resting worker is among them
 */
export async function checkCards(h, where, { top = true, needIdle = true } = {}) {
  const r = await h.evaluate(cardProbe);
  await checkRows(h, where, r, needIdle);
  checkFit(h, where, r);
  if (top)
    h.check(
      `${where}: the diagram hangs from the top of the view (within 80px)`,
      r.topGap !== null && r.topGap >= 0 && r.topGap <= 80,
      String(r.topGap),
    );
  return r;
}
