'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {sortPredictionRows} = require('../public/prediction-sort');
const {parseViewState, serializeViewState} = require('../public/view-state');

const panels = fs.readFileSync(path.join(__dirname, '..', 'public', 'app', 'prediction-panels.js'), 'utf8');
const keys = [...panels.matchAll(/predictionSortTh\('([A-Za-z0-9]+)'/g)].map(match => match[1]);

// Two forecasts that differ only in the column under test, so a column with no sort rule keeps them in date order.
function pair(key) {
  const row = (playerName, scheduledAt, value) => ({playerName, scheduledAt, team: {name: playerName}, opponent: {name: 'x'},
    minutes: {estimate: key === 'minutes' ? value : 1}, probabilities: {confidence: key === 'confidence' ? value : 1},
    production: {[key]: {estimate: value}}});
  return [row('Zed', '2026-12-25T01:00:00Z', 1), row('Abe', '2026-12-26T01:00:00Z', 9)];
}

test('every sortable forecast column orders the list by its own figure', () => {
  assert.ok(keys.length >= 17, `found ${keys.length} columns`);
  for (const key of keys.filter(name => !['scheduledAt', 'playerName', 'matchup'].includes(name))) {
    const [low, high] = pair(key);
    assert.deepEqual(sortPredictionRows([low, high], {key, dir: -1}).map(row => row.playerName), ['Abe', 'Zed'], key);
  }
});

test('every sortable forecast column is kept in the URL', () => {
  for (const key of keys.filter(name => name !== 'scheduledAt')) {
    const search = `?${serializeViewState({sport: 'basketball', view: 'predictions', predictionFilters: {}, predictionSort: {key, dir: -1}})}`;
    assert.equal(parseViewState(search).predictionSort?.key, key, key);
  }
});
