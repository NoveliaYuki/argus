// Counts the menu events, and adds one link of each kind over the page; the
// last one is a download.
window.__events = {};
for (const n of ['argus:preferences', 'argus:refresh', 'argus:back']) {
  window.addEventListener(n, () => {
    window.__events[n] = (window.__events[n] || 0) + 1;
  });
}
const links = {
  pull: 'https://git.example.invalid/example/repo/pull/12?tab=files&x=a%20b#diff-1',
  file: 'file:///etc/hosts',
  script: 'javascript:void(window.__ran = 1)',
  custom: 'argus-demo-none://open/thing',
  data: '/api/health',
};
let top = 100;
for (const [id, href] of Object.entries(links)) {
  const a = document.createElement('a');
  a.id = 'try-' + id;
  a.textContent = id;
  a.setAttribute('href', href);
  if (id === 'data') a.setAttribute('download', '');
  Object.assign(a.style, { position: 'fixed', left: '200px', top: top + 'px', zIndex: 99999, padding: '6px', background: '#888' });
  document.body.append(a);
  top += 40;
}
window.__href = location.href;
return Object.keys(links).length;
