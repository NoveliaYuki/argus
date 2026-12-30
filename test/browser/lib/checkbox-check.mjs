// Every checkbox is drawn by the pages' own CSS, so that the app's web view
// and Chrome show the same one: the filters of Memory, its semantic search and
// "Include cache reads" of Usage, unchecked, checked, part-checked, disabled
// and under the keyboard's focus, and under the pointer, hovered and pressed;
// and the ones of a pull request's "Viewed", of the stacks' form and removal
// and of a Markdown task list.

import { sleep } from './harness.mjs';

const BOXES = `[...document.querySelectorAll('input[type="checkbox"]')]`;
// What a box is drawn with: nothing of the browser's own, at its one size.
const DRAWN = `${BOXES}.map((b) => { const s = getComputedStyle(b); return s.appearance + ' ' + s.width + ' ' + s.height; })`;
const look = (sel) => `(() => {
  const b = document.querySelector('${sel}');
  const s = getComputedStyle(b);
  const r = getComputedStyle(b, '::after');
  // Without content the ring is not drawn, whatever its border says.
  const ring = [r.content, r.borderTopStyle, r.borderTopWidth, r.borderTopLeftRadius].join(' ');
  return { fill: s.backgroundColor, line: s.borderTopColor, mark: s.backgroundImage, ring };
})()`;
// The fill of a ticked box of `accent` under the pointer, as Chrome mixed it for
// its own: the accent 11 points lighter or darker.
const mixed = (accent, sign) => `(() => {
  const up = (document.documentElement.dataset.theme === 'light' ? -1 : 1) * (${sign});
  const p = document.body.appendChild(document.createElement('i'));
  p.style.color = 'hsl(from var(${accent}) h s calc(l + ' + up * 11 + '))';
  const said = getComputedStyle(p).color;
  p.remove();
  return said;
})()`;
// A colour as bytes, whether it is said as rgb() or as color(srgb).
const bytes = (said) => (said.match(/[\d.]+/g) || []).slice(0, 3).map((n) => Number(n) * (said.startsWith('color') ? 255 : 1));
const near = (a, b) => bytes(a).every((n, i) => Math.abs(n - bytes(b)[i]) <= 1.5);

// Hovers and presses the ticked box, and lets go away from it, so it stays ticked.
async function underThePointer(h, what, sel, accent) {
  const E = (x) => h.evaluate(x);
  const [x, y] = await h.center(sel);
  const mouse = (type, at) => h.page('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 });
  await h.move(x, y, 2);
  await sleep(150);
  const over = await E(look(sel));
  await mouse('mousePressed', [x, y]);
  await sleep(150);
  const down = await E(look(sel));
  await h.move(5, 5, 2);
  await mouse('mouseReleased', [5, 5]);
  const want = [await E(mixed(accent, 1)), await E(mixed(accent, -1))];
  h.check(
    `${what} ticked keeps a fill of its colour, hovered and pressed`,
    near(over.fill, want[0]) && near(down.fill, want[1]),
    JSON.stringify([over.fill, down.fill, want]),
  );
}

// The boxes of the other places, drawn by the pages' own builders on invented
// things, over the Containers page, whose styles the stacks' boxes take.
const PLACES = `(async () => {
  const [pr, form, list, md] = await Promise.all(
    ['/sections/prfile.js', '/sections/stacks-form.js', '/sections/stacks-list.js', '/v3/markdown.js'].map((m) => import(m)),
  );
  const host = document.body.appendChild(document.createElement('div'));
  host.style.cssText = 'position:fixed;top:60px;left:240px;right:40px;bottom:20px;overflow:auto;z-index:50;background:var(--v3-bg)';
  const part = (id) => Object.assign(host.appendChild(document.createElement('div')), { id });
  const v = { st: {}, narrow: {}, viewedStore: {}, viewedKey: 'check.viewed', entries: [], viewedCount: part('n'), bar: host };
  const file = { path: 'src/invented.txt', status: 'modified', additions: 1, deletions: 1, hunks: [] };
  part('at-viewed').append(pr.fileBox(v, file).box);
  part('at-tasks').append(md.renderMarkdown('- [ ] an invented thing\\n- [x] a done one'));
  const services = [{ name: 'web', image: 'invented:1', ports: [], profiles: [] }];
  const compose = { path: 'compose.yml', project: 'invented', services, profiles: ['debug'], vars: [], warnings: [] };
  const stage = part('at-form');
  const panel = { id: 'check', stage, app: {}, showLink() {}, setStage: (n) => stage.replaceChildren(n) };
  form.showForm(panel, { name: 'invented', folder: '/invented', composes: [compose], dockerfile: null });
  list.act(panel, { name: 'invented', folder: '/invented' }, 'remove', document.body);
})()`;

async function otherPlaces(h, open) {
  const E = (x) => h.evaluate(x);
  await open('containers', '#tb-refresh');
  await E(PLACES);
  await sleep(400);
  const places = [
    ['the box of the removal of a stack', '.stk-remove input', '--blue'],
    ["a pull request's Viewed box", '#at-viewed .pr-viewed input', '--blue'],
    ['the box of the stacks form', '#at-form .stk-check input', '--blue'],
    ['a Markdown task', '#at-tasks input', ''],
  ];
  for (const [what, sel, accent] of places) {
    const drawn = await E(
      `[...document.querySelectorAll('${sel}')].map((b) => { const s = getComputedStyle(b); return s.appearance + ' ' + s.width + ' ' + s.height; })`,
    );
    h.check(`${what} is drawn by the page`, drawn.length > 0 && drawn.every((d) => d === 'none 13px 13px'), JSON.stringify(drawn));
    if (accent) {
      // The dialog is over the others: it is looked at first, then closed.
      if (!(await E(`document.querySelector('${sel}').checked`))) await E(`document.querySelector('${sel}').click()`);
      await sleep(200);
      await underThePointer(h, what, sel, accent);
    }
    if (sel.startsWith('.stk-remove')) await E(`document.querySelector('.stk-remove [data-dialog-cancel]')?.click()`);
  }
}

/**
 * Checks how the checkboxes of Memory and Usage are drawn.
 *
 * @param {import('./harness.mjs').Harness} h with its browser open
 * @param {string} base a server with notes and a usage page
 */
export async function checkCheckboxes(h, base) {
  const E = (x) => h.evaluate(x);
  const open = async (page, box) => {
    await h.page('Page.navigate', { url: 'about:blank' });
    await h.page('Page.navigate', { url: base + '#/' + page });
    await h.until(`!document.documentElement.hasAttribute('data-veil') && !!document.querySelector('${box}')`, 20000);
  };
  const all = async (page) => {
    const drawn = await E(DRAWN);
    const own = drawn.filter((d) => d !== 'none 13px 13px');
    h.check(
      `every checkbox of ${page} is drawn by the page`,
      drawn.length > 0 && !own.length,
      JSON.stringify([drawn.length, own.slice(0, 3)]),
    );
  };

  // Wide enough for the filters to stand open.
  await h.viewport(1440, 900);
  await open('memory', '.mem-f-indent input');
  await all('Memory');
  // A namespace of a group with several: ticked alone, the group's tick is part-checked.
  const one = '.mem-f-indent > label:first-child:not(:last-child) input';
  const of = await E(`document.querySelector('${one}').closest('.mem-f-grp').dataset.group`);
  const group = `.mem-f-grp[data-group="${of}"] .mem-f-group input`;
  const off = await E(look(one));
  await E(`document.querySelector('${one}').click()`);
  await sleep(300);
  const on = await E(look(one));
  h.check('a ticked one is filled and has a tick', on.fill !== off.fill && on.mark.includes('path'), JSON.stringify([off.fill, on.fill]));
  const part = await E(look(group));
  h.check(
    'a part-checked group has a dash',
    (await E(`document.querySelector('${group}').indeterminate`)) && part.fill === on.fill && part.mark.includes('rect'),
    JSON.stringify(part),
  );
  await E(`document.querySelector('${one}').focus()`);
  await h.key('Tab');
  await h.key('Tab', { shift: true });
  const ringed = await E(look(one));
  const at = await E(`document.activeElement.outerHTML.slice(0, 80)`);
  h.check('the keyboard’s focus draws a square ring on it', ringed.ring === '"" solid 2px 0px', ringed.ring + ' ' + at);
  await E(`document.activeElement.blur()`);
  await underThePointer(h, 'a box', one, '--v3-accent');
  await E(`document.querySelector('${one}').disabled = true`);
  await sleep(300);
  const shut = await E(look(one));
  h.check('a disabled one is greyed', shut.fill !== on.fill && shut.mark.includes('gradient'), JSON.stringify(shut));
  await E(`document.querySelector('${group}').indeterminate = true`);
  await E(`document.querySelector('${group}').disabled = true`);
  await sleep(300);
  const both = await E(look(group));
  h.check(
    'a disabled part-checked one has its dash, greyed',
    both.fill === shut.fill && both.mark.includes('gradient') && both.mark.includes('rect'),
    JSON.stringify(both),
  );

  await open('usage', '#v3u-cache-toggle');
  await all('Usage');
  await otherPlaces(h, open);
}
