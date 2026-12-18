'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {runPredictionCycle} = require('../server/run-predictions');
const {recordPredictionSelections, listSelectionResults} = require('../server/prediction-selections');

function seedSettledSelection(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('runner-home', 'basketball', 'NBA', 'Runner Home', 1),
      ('runner-away', 'basketball', 'NBA', 'Runner Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('runner-player', 'basketball', 'Runner Player', '2026-11-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('runner-game', 'basketball', 'NBA', '2026/27', '2026-11-25T10:00:00.000Z', 'final',
        'runner-home', 'runner-away', 'fixture', '2026-11-26T06:00:00.000Z');
    INSERT INTO prediction_runs
      (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('runner-run', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1,
        '2026-11-25T08:00:00.000Z', '2026-11-25T08:00:00.000Z', 'succeeded', '{}');
    INSERT INTO player_predictions
      (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at)
      VALUES ('runner-prediction', 'runner-run', 'runner-game', 'runner-player',
        '2026-11-25T08:00:00.000Z', '2026-11-25T08:00:00.000Z', '{}', '{}', '{}', '{}',
        '{"played":true,"status":"played","points":24}', '2026-11-26T06:00:00.000Z');
  `);
  recordPredictionSelections(db, {createdAt: '2026-11-25T08:00:00.000Z', selections: [{
    predictionId: 'runner-prediction', runId: 'runner-run', gameId: 'runner-game', playerId: 'runner-player',
    provider: 'fixture', quoteCapturedAt: '2026-11-25T07:55:00.000Z', market: 'points', side: 'over', line: 20.5, odds: 1.9,
    modelProbability: 0.7, edge: 0.1, expectedValue: 0.33, snapshot: {},
  }]});
}

test('prediction runner reports settlement and prior-run evaluation totals', () => {
  const db = openDb(':memory:');
  const output = runPredictionCycle(db, {
    sport: 'basketball',
    season: '2026/27',
    horizon: 2,
    model: 'rolling-form',
    now: '2026-11-25T09:00:00.000Z',
  });
  assert.equal(output.settled, 0);
  assert.equal(output.evaluation.totals.predictions, 0);
  assert.equal(output.evaluation.totals.settled, 0);
  assert.equal(output.evaluation.totals.coverage, 0);
  assert.ok(output.evaluation.metrics.points);
  assert.ok(output.evaluation.metrics.pra);
  db.close();
});

test('prediction runner grades settled selection ledger rows after settlement', () => {
  const db = openDb(':memory:');
  seedSettledSelection(db);
  const output = runPredictionCycle(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-26T07:00:00.000Z'});
  assert.equal(output.gradedSelections, 1);
  assert.equal(listSelectionResults(db).length, 1);
  db.close();
});
