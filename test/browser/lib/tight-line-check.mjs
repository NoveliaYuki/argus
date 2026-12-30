// Line 2 of a two-line containers row: the project's name and the uptime are
// never gone, and one that gives way ends in an ellipsis. On a row too tight
// for all of it the image gives way first, then the project, the uptime last.

import { sleep } from './harness.mjs';

export const TIGHT_LINE = `(() => { const bad = []; let tight = 0, cut = 0;
  for (const m of document.querySelectorAll('.ctr-row .ctr-meta')) {
    const line = m.getBoundingClientRect();
    if (!line.height || getComputedStyle(m).flexWrap !== 'wrap') continue; // the two-line row only
    const name = m.closest('.ctr-row').querySelector('.ctr-name').textContent;
    const facts = (cls, floor) => {
      const e = m.querySelector(cls), b = e.getBoundingClientRect(), css = getComputedStyle(e), least = floor * parseFloat(css.fontSize);
      return { cls, said: !e.hidden && !!e.textContent, b, cut: e.scrollWidth > e.clientWidth, least, ellipsis: css.textOverflow === 'ellipsis' };
    };
    const project = facts('.ctr-project', 3), image = facts('.ctr-image', 2), uptime = facts('.ctr-uptime', 3);
    for (const part of [project, uptime]) {
      if (!part.said) continue;
      if (!part.b.width || part.b.top >= line.bottom - 1 || part.b.right > line.right + 0.5) bad.push(name + ': ' + part.cls + ' is gone');
      else if (part.cut && (!part.ellipsis || part.b.width < part.least - 1)) bad.push(name + ': ' + part.cls + ' is cut to ' + Math.round(part.b.width) + ' px');
    }
    if (!m.classList.contains('is-tight')) continue;
    tight++;
    // "Given way": no wider than the least it keeps.
    const spare = (part) => part.said && part.b.width > part.least + 1;
    if (project.said && project.cut) {
      cut++;
      if (spare(image)) bad.push(name + ': the project gives way before the image');
    }
    if (uptime.cut && (spare(image) || spare(project))) bad.push(name + ': the uptime gives way before the image and the project');
  }
  return { tight, cut, bad }; })()`;

/**
 * Checks the containers list at the widths of a phone, where rows are too tight:
 * long project names in a flat list, one container stopped with its ports. The
 * fake runtime and the layout are put back as they were.
 * @param {import('./harness.mjs').Harness} h
 * @param {any} fake the FakeRuntime
 */
export async function checkTightLines(h, fake) {
  const E = (x) => h.evaluate(x);
  const theme = h.opts.theme || 'dark';
  const at = (id) => fake.find(id.repeat(32));
  const changed = [
    ['a1', 'storefront-region-north'],
    ['b2', 'warehouse-region-north'],
    ['d4', 'warehouse-region-north'],
  ];
  const before = changed.map(([id]) => ({ ...at(id) }));
  for (const [id, project] of changed) at(id).project = project;
  at('d4').State = 'exited';
  at('d4').Status = 'Exited (143) Less than a second ago';
  const choose = async (value) => {
    await E(
      `(document.querySelector('.ctr-layout > .gh-btn').click(), document.querySelector('.ctr-layout .gh-menu-item[data-value="${value}"]').click(), true)`,
    );
    await sleep(200);
  };
  await h.until(
    `!document.querySelector('.ctr-layout').hidden && document.querySelector('.ctr-row[data-id="${'d4'.repeat(6)}"]').dataset.state === 'stopped'`,
    8000,
  );
  await choose('flat');
  const bad = [];
  let tight = 0,
    cut = 0;
  const see = async (w) => {
    const got = await E(TIGHT_LINE);
    tight += got.tight;
    cut += got.cut;
    bad.push(...got.bad.map((x) => w + ' ' + x));
  };
  for (let w = 280; w <= 640; w += 6) {
    await h.viewport(w, 900);
    await sleep(100);
    await see(w);
    if (w === 280 || w === 322) await h.shot('tight-' + w + '-' + theme);
  }
  for (const w of [760, 1440]) {
    await h.viewport(w, 900);
    await sleep(200);
    await see(w);
    await h.shot('tight-' + w + '-' + theme);
  }
  h.check(
    "line 2 at a phone's widths: the project and the uptime give way and never vanish, the image first",
    bad.length === 0 && tight > 0 && cut > 0,
    JSON.stringify([tight, cut, bad.length, bad.slice(0, 6)]),
  );
  await choose('group');
  changed.forEach(([id], i) => {
    const c = at(id);
    if (!('project' in before[i])) delete c.project;
    Object.assign(c, before[i]);
  });
  await h.until(`document.querySelector('.ctr-row[data-id="${'d4'.repeat(6)}"]').dataset.state !== 'stopped'`, 8000);
}
