const form = document.querySelector('.dc-answer');
if (!form) return { form: false, hash: location.hash };
return {
  hash: location.hash,
  says: Array.from(form.querySelectorAll('[role="status"], .dc-result, p'))
    .map((e) => e.textContent)
    .join(' | ')
    .slice(0, 200),
  text: form.innerText.split('\n').slice(-3).join(' | '),
};
