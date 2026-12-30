const b = document.querySelector('.ag-box[data-id="' + window.__id + '"] .sl-text').getBoundingClientRect();
return [b.left + b.width / 2, b.top + b.height / 2];
