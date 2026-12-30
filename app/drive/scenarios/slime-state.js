const box = document.querySelector('.ag-box[data-id="' + window.__id + '"]');
const m = box.querySelector('.mascot');
return {
  trustedEvent: window.__trusted,
  clickHeard: window.__click,
  joyful: m.classList.contains('m-joy'),
  hearts: m.querySelectorAll('.m-hearts *').length,
  animations: m
    .getAnimations({ subtree: true })
    .filter((a) => a.playState === 'running')
    .map((a) => a.animationName)
    .filter(Boolean),
  hash: location.hash,
  selected: box.classList.contains('is-selected'),
  opened: !!document.querySelector('.ag-doc') && !document.querySelector('.ag-doc').hidden,
};
