#!/usr/bin/env node
// Only the checks of what goes stale on an open page or loses the reader's
// place: stale() of live.mjs, on its own.
//
//   node test/browser/stale.mjs [--out DIR] [--chrome PATH]

process.argv.push('--stale');
await import('./live.mjs');
