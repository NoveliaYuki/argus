const { sleep, act, all, press, pageSig, rail } = window.__m;
const pages = ['memory', 'usage', 'system', 'containers', 'pr-previews', 'agents'];
const prefs = () => document.querySelector('dialog.prefs');
const colours = () =>
  document.documentElement.dataset.theme + getComputedStyle(document.body).backgroundColor + !!(prefs() && prefs().open);
async function* steps() {
  for (const p of pages) yield* act('page first visit: ' + p, press(rail(p)), pageSig);
  for (let n = 0; n < 3; n++) for (const p of pages) yield* act('page again: ' + p, press(rail(p)), pageSig);
  for (let n = 0; n < 3; n++) {
    yield* act('Preferences open', press(document.getElementById('prefs-button')), () => String(!!(prefs() && prefs().open)), 700);
    yield* act('Preferences close', press(document.querySelector('.prefs-close')), () => String(prefs().open), 700);
  }
  yield press(document.getElementById('prefs-button'));
  await sleep(600);
  for (let n = 0; n < 3; n++) {
    for (const c of ['dark', 'light'])
      yield* act('theme change', press(document.querySelector('.theme-card[data-choice="' + c + '"]')), colours, 800);
    for (const l of ['professional', 'slimes']) {
      yield* act(
        'look change to ' + l,
        press(document.getElementById('look-' + l)),
        () =>
          String(/** @type {HTMLElement} */ (document.getElementById('look-' + l)).getAttribute('aria-checked')) +
          String(document.documentElement.getAttribute('data-look')) +
          document.documentElement.className +
          all('.mascot').length,
        1200,
      );
      await sleep(500);
    }
  }
  document.querySelector('.prefs-close').click();
  await sleep(600);
  for (let n = 0; n < 3; n++) {
    await sleep(800);
    yield* act('Refresh', { menu: 'Refresh' }, () => document.querySelector('.tb-controls').outerHTML, 1200);
  }
  const bar = () => {
    const h = document.querySelector('header.topbar').getBoundingClientRect();
    for (let x = h.right - 8; x > h.left; x -= 12) {
      const t = document.elementFromPoint(x, h.top + h.height / 2);
      if (t && !t.closest('a,button,input,select,.live-box')) return [x, h.top + h.height / 2];
    }
    return [h.left + 200, h.top + h.height / 2];
  };
  for (let n = 0; n < 3; n++) {
    yield* act('fill the screen (double-click)', { double: bar() }, () => innerWidth + 'x' + innerHeight, 900);
    await sleep(500);
    yield* act('put the window back (double-click)', { double: bar() }, () => innerWidth + 'x' + innerHeight, 900);
    await sleep(500);
  }
}
window.__play = steps();
return 'ready';
