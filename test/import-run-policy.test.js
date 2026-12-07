'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {classifyPayloadChange, shouldRebuildReadModel} = require('../server/import-run-policy');

test('classifies new, unchanged, and changed provider payloads', () => {
  assert.equal(classifyPayloadChange(null, 'hash-a'), 'new');
  assert.equal(classifyPayloadChange({payloadHash: 'hash-a'}, 'hash-a'), 'unchanged');
  assert.equal(classifyPayloadChange({payloadHash: 'hash-a'}, 'hash-b'), 'changed');
});

test('rebuilds only when canonical or position rows changed', () => {
  assert.equal(shouldRebuildReadModel({canonicalGamesChanged: 0, playerLinesChanged: 0, positionEvidenceRows: 0}), false);
  assert.equal(shouldRebuildReadModel({canonicalGamesChanged: 1, playerLinesChanged: 0, positionEvidenceRows: 0}), true);
  assert.equal(shouldRebuildReadModel({canonicalGamesChanged: 0, playerLinesChanged: 0, positionEvidenceRows: 1}), true);
});
