const doc = document.querySelector('.ag-doc');
return { hash: location.hash, text: doc ? doc.innerText.length : 0, title: doc ? doc.innerText.slice(0, 60) : '' };
