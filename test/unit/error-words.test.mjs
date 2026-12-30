// What the error card of a document calls what failed: the top agent goes by its own name, never by its kind.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { errorWords } from '../../web/v3/error-words.js';

test('the top agent that was not found is called by its lane name', () => {
  assert.deepEqual(errorWords('orchestrator', 'orchestrator', { status: 404 }, 'Dispatcher'), {
    label: 'Dispatcher',
    shown: 'Dispatcher',
    title: 'Dispatcher was not found',
    gone: true,
  });
  const w = errorWords('orchestrator', 'orchestrator', { status: 404 }, 'Conductor');
  assert.deepEqual([w.label, w.shown, w.title], ['Conductor', 'Conductor', 'Conductor was not found']);
  assert.doesNotMatch(JSON.stringify(w), /rchestrator/);
});

test('the top agent that could not be read is called by name too', () => {
  assert.equal(errorWords('orchestrator', 'orchestrator', { status: 500 }, 'Dispatcher').title, 'Dispatcher could not be read');
});

test('other kinds keep their kind and id', () => {
  assert.deepEqual(errorWords('coordinator', 'North', { status: 404 }, 'Dispatcher'), {
    label: 'Coordinator North',
    shown: 'North',
    title: 'Coordinator North was not found',
    gone: true,
  });
  assert.equal(errorWords('job', 'J-1', { status: 500 }, 'Dispatcher').title, 'The worker could not be read');
  assert.equal(errorWords('job', 'J-1', { status: 404 }, 'Dispatcher').label, 'Worker J-1');
});
