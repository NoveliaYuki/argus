const frames = Array.from(document.querySelectorAll('iframe'));
return {
  hash: location.hash,
  frames: frames.map((f) => ({
    src: f.getAttribute('src'),
    sandbox: f.getAttribute('sandbox'),
    height: Math.round(f.getBoundingClientRect().height),
  })),
};
