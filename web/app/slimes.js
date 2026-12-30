// What only the Slimes look draws with: empty until app/slimes-start.js has put it
// here, so that under the Professional look none of it is fetched.

export const slimes = {
  skin: /** @type {typeof import('../v3/slime-skin.js') | null} */ (null),
  dressLogo: /** @type {typeof import('./logo-outfits.js').dressLogo | null} */ (null),
};

/**
 * Puts what the Slimes look draws with into the holder.
 *
 * @param {typeof import('../v3/slime-skin.js')} skin
 * @param {typeof import('../v3/slime-still.js')} stills
 * @param {typeof import('./logo-outfits.js')} outfits
 */
export function fillSlimes(skin, stills, outfits) {
  skin.useStill(stills);
  slimes.skin = skin;
  slimes.dressLogo = outfits.dressLogo;
}

/**
 * Fetches it all at addresses of their own, after a try that failed: a browser
 * may hold on to the failure of an address until the page is loaded again.
 *
 * @param {string} query
 */
export function fetchSlimes(query) {
  return Promise.all([
    import(/** @type {'../v3/slime-skin.js'} */ ('../v3/slime-skin.js' + query)),
    import(/** @type {'../v3/slime-still.js'} */ ('../v3/slime-still.js' + query)),
    import(/** @type {'./logo-outfits.js'} */ ('./logo-outfits.js' + query)),
  ]).then(([skin, stills, outfits]) => fillSlimes(skin, stills, outfits));
}

const SHEET = 'slimes/catalogue/catalogue.css';
let coming = /** @type {Promise<typeof import('../slimes/catalogue/index.js')> | null} */ (null);
let failed = 0; // tries for the library that failed: the next asks at another address

/**
 * The library page's module, its sheet on the page. Asked for only when that page
 * is opened, so that no start waits on it. It is not served to every visitor.
 */
export function loadLibrary() {
  if (coming) return coming;
  const sheet = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: SHEET });
  const styled = new Promise((ok, no) => {
    sheet.onload = ok;
    sheet.onerror = () => no(new Error(SHEET + ' did not come'));
  });
  document.head.append(sheet);
  const address = '../slimes/catalogue/index.js' + (failed ? '?again=' + failed : '');
  coming = Promise.all([import(/** @type {'../slimes/catalogue/index.js'} */ (address)), styled]).then(
    ([module]) => module,
    (err) => {
      sheet.remove();
      coming = null;
      failed++;
      throw err;
    },
  );
  return coming;
}
