// Runs only under the Slimes look: written by app/theme-boot.js into a page that
// starts in it, ahead of the page's own modules, and imported by app/look.js at a
// change to it. A Professional page asks for none of what is imported here.

import * as skin from '../v3/slime-skin.js';
import * as stills from '../v3/slime-still.js';
import * as outfits from './logo-outfits.js';
import { fillSlimes } from './slimes.js';

fillSlimes(skin, stills, outfits);
