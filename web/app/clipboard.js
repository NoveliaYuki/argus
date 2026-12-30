// Copying text to the clipboard. The fallback's hidden field is styled in app.css.

import { el } from './util.js';

/**
 * Copies text, through a hidden field where the browser refuses the clipboard API.
 *
 * @param {string} text
 * @param {HTMLElement} [back] what gets the focus again after the hidden field
 * @returns {Promise<boolean>} whether the text was copied
 */
export async function copyText(text, back) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = /** @type {HTMLTextAreaElement} */ (el('textarea.copy-area', { readonly: true, 'aria-hidden': 'true' }));
    area.value = text;
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      /* not possible here */
    }
    area.remove();
    if (back) back.focus();
    return ok;
  }
}
