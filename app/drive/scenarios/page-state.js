const { store } = await import('/app/store.js');
return {
  hash: location.hash,
  visibility: document.visibilityState,
  reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
  runningAnimations: document.getAnimations().filter((a) => a.playState === 'running').length,
  pixelRatio: devicePixelRatio,
  cards: document.querySelectorAll('.ag-box').length,
  connected: store.connected,
};
