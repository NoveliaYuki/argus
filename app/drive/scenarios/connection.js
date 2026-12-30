const { store } = await import('/app/store.js');
const banner = /** @type {HTMLElement} */ (document.getElementById('banner'));
return {
  connected: store.connected,
  streamsOpened: store.opens,
  live: /** @type {HTMLElement} */ (document.getElementById('live-text')).textContent,
  banner: banner.hidden ? '' : banner.textContent.slice(0, 160),
  log: window.__log,
  page: /** @type {HTMLElement} */ (document.getElementById('main')).innerText.replace(/\s+/g, ' ').slice(0, 160),
};
