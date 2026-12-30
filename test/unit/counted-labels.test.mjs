// Labels that count say one of a thing as one. Run with:
//   node --test test/unit/counted-labels.test.mjs

import assert from 'node:assert/strict';
import test from 'node:test';

const { diffWords, moreMatches, moreJobs } = await import('../../web/app/util.js');

test("a change's added and removed lines", () => {
  assert.equal(diffWords(1, 1), '1 addition, 1 deletion');
  assert.equal(diffWords(0, 2), '0 additions, 2 deletions');
});

test('the names a list does not show', () => {
  assert.equal(moreMatches(1), '1 more match: type to narrow');
  assert.equal(moreMatches(2), '2 more matches: type to narrow');
});

test('the jobs a table does not name', () => {
  assert.equal(moreJobs(1), '1 more job');
  assert.equal(moreJobs(3), '3 more jobs');
});
