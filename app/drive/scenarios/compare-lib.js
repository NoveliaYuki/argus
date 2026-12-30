// Helpers to picture the same moment twice: the slimes on the canvas, and the
// page's own drawings held at that moment, with where each slime lies in the
// view. Run once after diagram-input.js, then call window.__cmp.
const { point, wheel } = window.__cv;
/** @type {Record<string, any>} */
const cmp = {}; // the helpers, for the steps that follow
window.__cmp = cmp;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
cmp.T = 3700; // the moment, in ms of every movement
cmp.theme = (name) => document.documentElement.setAttribute('data-theme', name);

const inView = (m) => {
  const r = m.getBoundingClientRect();
  return r.width > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
};
const running = () => [...document.querySelectorAll('.mascot, .mo-props')].flatMap((n) => n.getAnimations({ subtree: true }));

// The canvas paints every movement held at T.
cmp.canvas = async () => {
  (cmp.held || []).forEach((a) => a.play());
  cmp.held = [];
  MascotGL.tune({ on: true, time: cmp.T });
  const began = performance.now();
  const due = () =>
    [...document.querySelectorAll('.mascot:not(.m-paused)')].filter(inView).filter((m) => {
      const o = MascotGL.of(m);
      return !o || o.state !== 'gl' || Math.abs((m.getBoundingClientRect().width * devicePixelRatio) / 120 / o.res - 1) > 0.02;
    });
  await sleep(700);
  while (due().length && performance.now() - began < 8000) await sleep(100);
  await sleep(1500);
  return {
    waited: Math.round(performance.now() - began),
    notPainted: due().map((m) => m.dataset.item + ' ' + JSON.stringify(MascotGL.of(m))),
    failed: MascotGL.state().failed,
    textureMB: MascotGL.state().textureMB,
  };
};

// The drawings themselves, every running movement held at T.
cmp.drawings = async () => {
  MascotGL.tune({ on: false });
  await sleep(100);
  cmp.held = running().filter((a) => a.animationName && a.playState === 'running');
  cmp.held.forEach((a) => {
    a.pause();
    a.currentTime = cmp.T;
  });
  await sleep(2500); // the followers come to rest
  return { held: cmp.held.length };
};

const cv = () => document.querySelector('.ag-cv');
const word = () => document.querySelector('.ag-zoomword');

/** 100 or 220 % about the middle, then `at` (a card's number) in the middle. */
cmp.view = async (percent, at) => {
  // 100 %; twice, since the page takes the first click after a drag for the drag's end.
  word().click();
  word().click();
  const box = cv().getBoundingClientRect();
  if (percent !== 100) {
    wheel({ ctrlKey: true, deltaY: -Math.log(percent / 100) / 0.01 });
  }
  const cards = [...document.querySelectorAll('.ag-box')];
  const card = cards[at % cards.length].getBoundingClientRect();
  const dx = box.x + box.width / 2 - (card.x + card.width / 2);
  const dy = box.y + box.height / 2 - (card.y + card.height / 2);
  cv().setPointerCapture = () => {};
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  point('pointerdown', x, y);
  point('pointermove', x + dx, y + dy);
  point('pointerup', x + dx, y + dy);
  await sleep(300);
  return word().textContent;
};

/**
 * Where the slimes in view are, in the pixels of a picture of the page: the
 * drawing's box and a margin for what hangs outside it.
 */
cmp.boxes = () =>
  [...document.querySelectorAll('.mascot')]
    .map((m) => {
      const r = m.getBoundingClientRect(),
        k = devicePixelRatio,
        m2 = r.width * 0.25;
      const card = m.closest('.ag-box');
      return {
        name: (card ? card.dataset.id : 'logo') + ' ' + (m.dataset.item || '') + ' ' + (m.dataset.face || ''),
        box: [r.left - m2, r.top - m2, r.right + m2, r.bottom + m2].map((v) => Math.round(v * k)),
        size: Math.round(r.width),
      };
    })
    .filter(
      (s) =>
        s.box[2] > 0 && s.box[3] > 0 && s.box[0] < innerWidth * devicePixelRatio && s.box[1] < innerHeight * devicePixelRatio && s.size > 0,
    );

return 'ready';
