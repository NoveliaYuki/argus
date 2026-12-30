let frames = 0;
let raf;
const step = () => {
  frames++;
  raf = requestAnimationFrame(step);
};
raf = requestAnimationFrame(step);
await new Promise((done) => setTimeout(done, 3000));
cancelAnimationFrame(raf);
const { store } = await import('/app/store.js');
return {
  origin: location.origin,
  href: location.href,
  visibility: document.visibilityState,
  secureContext: isSecureContext,
  webLocks: !!navigator.locks,
  broadcastChannel: typeof BroadcastChannel,
  framesIn3s: frames,
  streamsOpened: store.opens,
  leader: store.leader,
  connected: store.connected,
  snapshot: !!store.snapshot,
  veil: document.documentElement.hasAttribute('data-veil'),
  scripts: document.querySelectorAll('script[src]').length,
  size: innerWidth + 'x' + innerHeight + ' @' + devicePixelRatio,
};
