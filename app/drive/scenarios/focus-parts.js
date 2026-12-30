// A confirm dialog, a menu, a list box and a row of the page's own, side by side;
// what each was told is in window.__got.
const gh = await import('/app/gh.js');
const { listbox } = await import('/app/listbox.js');
window.__got = [];
const box = document.body.appendChild(document.createElement('div'));
box.id = 'zz-box';
box.style.cssText = 'position:fixed;left:300px;top:200px;z-index:50;display:flex;gap:8px';
const ask = box.appendChild(document.createElement('button'));
ask.type = 'button';
ask.id = 'zz-ask';
ask.textContent = 'Ask';
ask.addEventListener('click', async () => window.__got.push('ask ' + (await gh.confirmDialog({ title: 'Remove the thing?' }))));
const menu = gh.selectMenu({
  plain: true,
  button: { text: 'Menu' },
  items: [
    { value: 'one', text: 'One' },
    { value: 'two', text: 'Two' },
  ],
  onSelect: (v) => window.__got.push('menu ' + v),
});
menu.button.id = 'zz-menu';
box.append(menu.root);
const list = listbox({ id: 'zz-list', label: 'Size' });
list.setOptions([
  { value: 's', text: 'Small' },
  { value: 'l', text: 'Large' },
]);
list.addEventListener('change', () => window.__got.push('list ' + list.value));
box.append(list);
const row = () => {
  const r = document.createElement('div');
  r.id = 'zz-row';
  r.tabIndex = 0;
  r.textContent = 'Row';
  r.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') window.__got.push('row');
  });
  return r;
};
box.append(row());
/** Puts a new row in the old one's place, as a page that draws itself again, and focuses it. */
window.__redraw = () => {
  const r = row();
  document.querySelector('#zz-row').replaceWith(r);
  r.focus();
};
return 'parts';
