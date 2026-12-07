'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');

test('applies additive indexes for prediction and scheduled-game reads', () => {
  const db = openDb(':memory:');
  const indexes = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map(row => row.name));
  assert.ok(indexes.has('prediction_runs_recent_idx'));
  assert.ok(indexes.has('player_predictions_player_run_idx'));
  assert.ok(indexes.has('games_season_date_idx'));
  db.close();
});

test('uses a bounded SQLite busy timeout for writable databases', () => {
  const db = openDb(':memory:');
  assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
  db.close();
});
