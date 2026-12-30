// Line icons (24 x 24, stroke = currentColor), as SVG markup strings.
// Sections may use them for their rail icon: icons.cube, icons.pullRequest.

const svg = (body, extra = '') =>
  '<svg class="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" ' +
  'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"' +
  extra +
  '>' +
  body +
  '</svg>';

/** The line icons, by name. */
export const icons = {
  sidebar: svg('<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M9.5 4.5v15"/>'),
  tree: svg(
    '<circle cx="12" cy="5.5" r="2.4"/><circle cx="6" cy="18.5" r="2.4"/><circle cx="18" cy="18.5" r="2.4"/>' +
      '<path d="M12 8v4.5M6 16v-3.5h12V16"/>',
  ),
  cube: svg('<path d="M12 3.2 19.5 7.4v9.2L12 20.8 4.5 16.6V7.4Z"/><path d="M4.8 7.6 12 11.8l7.2-4.2M12 11.8v8.8"/>'),
  pullRequest: svg(
    '<circle cx="6.5" cy="5.5" r="2.2"/><circle cx="6.5" cy="18.5" r="2.2"/><circle cx="17.5" cy="18.5" r="2.2"/>' +
      '<path d="M6.5 7.7v8.6M17.5 16.3V9.5a3 3 0 0 0-3-3H11"/><path d="m13.2 4.3-2.2 2.2 2.2 2.2"/>',
  ),
  chevronDown: svg('<path d="m6 9 6 6 6-6"/>'),
  close: svg('<path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5"/>'),
  bolt: svg('<path d="M13 3 5.5 13.5H12L11 21l7.5-10.5H12z"/>'),
  battery: svg('<rect x="3" y="7.5" width="16" height="9" rx="2.2"/><path d="M21.5 10.5v3M7 12h4"/>'),
  more: svg('<circle cx="6" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18" cy="12" r="1.3"/>'),
  gear: svg(
    '<circle cx="12" cy="12" r="3"/><path d="M10.3 3.6h3.4l.5 2.3 1.5.7 2-1.3 2.4 2.4-1.3 2 .7 1.5 2.3.5v3.4l-2.3.5-.7 1.5 1.3 2-2.4 2.4-2-1.3-1.5.7-.5 2.3h-3.4l-.5-2.3-1.5-.7-2 1.3-2.4-2.4 1.3-2-.7-1.5-2.3-.5v-3.4l2.3-.5.7-1.5-1.3-2 2.4-2.4 2 1.3 1.5-.7Z"/>',
  ),
  // Tiny icons for the weather chip (one per word).
  weather: {
    clear: tiny(
      '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/>',
    ),
    cloudy: tiny('<path d="M7 18.5h10.2a4 4 0 0 0 .4-8 5.6 5.6 0 0 0-10.8 1.4A3.3 3.3 0 0 0 7 18.5Z"/>'),
    fog: tiny('<path d="M7.2 11.5a5 5 0 0 1 9.6-1.2 3.4 3.4 0 0 1 .9 1.2"/><path d="M4 15h16M6 18.5h12M8 22h8"/>'),
    rain: tiny(
      '<path d="M7 14.5h10.2a3.8 3.8 0 0 0 .4-7.6 5.4 5.4 0 0 0-10.4 1.3A3.2 3.2 0 0 0 7 14.5Z"/><path d="M8.5 17.5l-1 2.5M12.5 17.5l-1 2.5M16.5 17.5l-1 2.5"/>',
    ),
    snow: tiny('<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/><path d="M9.8 4.6 12 6.6l2.2-2M9.8 19.4l2.2-2 2.2 2"/>'),
    storm: tiny(
      '<path d="M7 13.5h10.2a3.8 3.8 0 0 0 .4-7.6 5.4 5.4 0 0 0-10.4 1.3A3.2 3.2 0 0 0 7 13.5Z"/><path d="m12.8 15-2.6 3.6h3.2L11 22"/>',
    ),
    night: tiny('<path d="M19.5 14.6A7.8 7.8 0 0 1 9.4 4.5a7.8 7.8 0 1 0 10.1 10.1Z"/>'),
  },
};

function tiny(body) {
  return (
    '<svg class="icon icon-tiny" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    body +
    '</svg>'
  );
}
