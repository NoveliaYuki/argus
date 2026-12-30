// The button over the glass in the logo's sunny outfit.
for (const b of document.querySelectorAll('#logo-slot .mo-btn')) {
  const r = b.getBoundingClientRect();
  if (/glass|drink|lemon|juice/i.test(b.dataset.prop + ' ' + (b.dataset.tip || '')) && r.width) {
    return [r.left + r.width / 2, r.top + r.height / 2];
  }
}
return null;
