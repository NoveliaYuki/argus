const main = /** @type {HTMLElement} */ (document.getElementById('main'));
const banner = document.getElementById('banner');
return {
  hash: location.hash,
  live: (document.getElementById('live-text') || {}).textContent,
  banner: banner && !banner.hidden ? banner.textContent.slice(0, 120) : '',
  agents: document.querySelectorAll('.ag-box').length,
  mainText: main.innerText.length,
  dialog: !!document.querySelector('dialog[open]'),
};
