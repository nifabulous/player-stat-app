'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {openDb} = require('../server/db');
const {
  TRAINING_SCHEMA_VERSION,
  TRAINING_COLUMNS,
  getPredictionTrainingReadiness,
  listPredictionTrainingRows,
  serializePredictionTraining,
  writePredictionTrainingExport,
} = require('../server/prediction-training');
const {parseTrainingArgs} = require('../server/export-prediction-training');

function trainingFixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('training-home', 'basketball', 'NBA', 'Training Home', 1),
      ('training-away', 'basketball', 'NBA', 'Training Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('training-player', 'basketball', 'Training Player', NULL, '2026-11-24T08:00:00.000Z');
    INSERT INTO games
      (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES
        ('training-game', 'basketball', 'NBA', '2026/27', '2026-11-24T10:00:00.000Z', 'final', 'training-home', 'training-away', 110, 100, 'fixture', '2026-11-25T09:00:00.000Z'),
        ('training-game-pending', 'basketball', 'NBA', '2026/27', '2026-11-26T10:00:00.000Z', 'scheduled', 'training-home', 'training-away', NULL, NULL, 'fixture', '2026-11-25T09:00:00.000Z');
    INSERT INTO prediction_runs
      (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('training-run', 'basketball', 'NBA', '2026/27', 'rolling-form', '2', 1, '2026-11-24T09:00:00.000Z', '2026-11-24T09:00:00.000Z', 'succeeded', '{}');
    INSERT INTO player_predictions
      (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at)
      VALUES
      ('training-prediction-settled', 'training-run', 'training-game', 'training-player', '2026-11-24T09:00:00.000Z', '2026-11-24T09:00:00.000Z',
        '{"recentGames":5,"teamContext":{"team":{"attackRank":3}}}',
        '{"estimate":30,"lower":25,"upper":35}',
        '{"points":{"estimate":20,"lower":15,"upper":25},"rebounds":{"estimate":6,"lower":4,"upper":8},"assists":{"estimate":5,"lower":3,"upper":7},"threes":{"estimate":2,"lower":1,"upper":3},"pra":{"estimate":31,"lower":25,"upper":37}}',
        '{"confidence":0.72}',
        '{"minutes":32,"points":24,"rebounds":7,"assists":6,"threes":3,"pra":37}',
        '2026-11-25T09:00:00.000Z'),
      ('training-prediction-pending', 'training-run', 'training-game-pending', 'training-player', '2026-11-24T09:00:00.000Z', '2026-11-24T09:00:00.000Z',
        '{}', '{"estimate":30}', '{"points":{"estimate":20}}', '{"confidence":0.5}', NULL, NULL);
  `);
}

test('parses prediction training export arguments with a deterministic default path', () => {
  assert.deepEqual(parseTrainingArgs(['--sport', 'basketball', '--season', '2026/27', '--format', 'csv']), {
    sport: 'basketball',
    season: '2026/27',
    runId: null,
    format: 'csv',
    outputPath: path.resolve('data/exports/prediction-training-2026-27.csv'),
  });
});

test('lists only settled predictions with versioned feature and outcome fields', () => {
  const db = openDb(':memory:');
  trainingFixture(db);
  const rows = listPredictionTrainingRows(db, {sport: 'basketball', season: '2026/27'});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].schemaVersion, TRAINING_SCHEMA_VERSION);
  assert.equal(rows[0].predictionId, 'training-prediction-settled');
  assert.equal(rows[0].featureSnapshot.recentGames, 5);
  assert.equal(rows[0].forecast.production.points.estimate, 20);
  assert.equal(rows[0].actual.points, 24);
  assert.equal(rows[0].actualRecordedAt, '2026-11-25T09:00:00.000Z');
  db.close();
});

test('deduplicates repeated forecasts for the same player-game-model and keeps the latest cutoff', () => {
  const db = openDb(':memory:');
  trainingFixture(db);
  db.exec(`
    INSERT INTO prediction_runs
      (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('training-run-late', 'basketball', 'NBA', '2026/27', 'rolling-form', '2', 1, '2026-11-24T09:30:00.000Z', '2026-11-24T09:30:00.000Z', 'succeeded', '{}');
    INSERT INTO player_predictions
      (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at)
      VALUES
      ('training-prediction-settled-late', 'training-run-late', 'training-game', 'training-player', '2026-11-24T09:30:00.000Z', '2026-11-24T09:30:00.000Z',
        '{"recentGames":10}',
        '{"estimate":31,"lower":26,"upper":36}',
        '{"points":{"estimate":21,"lower":16,"upper":26}}',
        '{"confidence":0.74}',
        '{"minutes":32,"points":24,"rebounds":7,"assists":6,"threes":3,"pra":37}',
        '2026-11-25T09:00:00.000Z');
  `);
  const rows = listPredictionTrainingRows(db, {sport: 'basketball', season: '2026/27'});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].predictionId, 'training-prediction-settled-late');
  assert.equal(rows[0].featureSnapshot.recentGames, 10);
  const readiness = getPredictionTrainingReadiness(db, {sport: 'basketball', season: '2026/27', minimumRows: 1, preferredRows: 1});
  assert.equal(readiness.settledRows, 1);
  assert.equal(readiness.quality.duplicateOutcomeRows, 1);
  assert.equal(readiness.readyForTraining, true);
  db.close();
});

test('trains on one row per player-game even when several model versions forecast it', () => {
  const db = openDb(':memory:');
  trainingFixture(db);
  // An older champion version (1) forecast the same game later than version 2 did.
  db.exec(`
    INSERT INTO prediction_runs
      (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('training-run-v1', 'basketball', 'NBA', '2026/27', 'rolling-form', '1', 1, '2026-11-24T09:45:00.000Z', '2026-11-24T09:45:00.000Z', 'succeeded', '{}');
    INSERT INTO player_predictions
      (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at)
      VALUES
      ('training-prediction-v1', 'training-run-v1', 'training-game', 'training-player', '2026-11-24T09:45:00.000Z', '2026-11-24T09:45:00.000Z',
        '{"recentGames":4}', '{"estimate":28}', '{"points":{"estimate":18}}', '{"confidence":0.6}',
        '{"minutes":32,"points":24,"rebounds":7,"assists":6,"threes":3,"pra":37}', '2026-11-25T09:00:00.000Z');
  `);
  const rows = listPredictionTrainingRows(db, {sport: 'basketball', season: '2026/27'});
  assert.equal(rows.length, 1, 'one outcome must not count twice in the readiness gate or the holdout');
  assert.equal(rows[0].modelVersion, '2', 'the newest model version is the baseline the challenger must beat');
  const readiness = getPredictionTrainingReadiness(db, {sport: 'basketball', season: '2026/27', minimumRows: 1, preferredRows: 1});
  assert.equal(readiness.settledRows, 1);
  assert.equal(readiness.quality.supersededVersionRows, 1);
  db.close();
});

test('does not train on DNP outcomes', () => {
  const db = openDb(':memory:');
  trainingFixture(db);
  db.exec(`
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at)
      VALUES ('training-player-dnp', 'basketball', 'Training DNP', NULL, '2026-11-24T08:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES ('training-game-dnp', 'basketball', 'NBA', '2026/27', '2026-11-24T11:00:00.000Z', 'final', 'training-home', 'training-away', 110, 100, 'fixture', '2026-11-25T09:00:00.000Z');
    INSERT INTO player_predictions
      (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at)
      VALUES ('training-prediction-dnp', 'training-run', 'training-game-dnp', 'training-player-dnp', '2026-11-24T09:00:00.000Z', '2026-11-24T09:00:00.000Z', '{}', '{}', '{}', '{}',
        '{"played":false,"status":"did-not-play","reason":"OUT","minutes":0,"points":0,"rebounds":0,"assists":0,"threes":0,"pra":0}', '2026-11-25T09:00:00.000Z');
  `);
  assert.equal(listPredictionTrainingRows(db, {sport: 'basketball', season: '2026/27'}).length, 1);
  assert.equal(getPredictionTrainingReadiness(db, {sport: 'basketball', season: '2026/27', minimumRows: 1, preferredRows: 1}).settledRows, 1);
  db.close();
});

test('serializes training rows as JSONL and CSV with stable headers', () => {
  const db = openDb(':memory:');
  trainingFixture(db);
  const rows = listPredictionTrainingRows(db, {sport: 'basketball', season: '2026/27'});
  const jsonl = serializePredictionTraining(rows, {format: 'jsonl'});
  const csv = serializePredictionTraining(rows, {format: 'csv'});
  assert.equal(JSON.parse(jsonl.trim()).schemaVersion, TRAINING_SCHEMA_VERSION);
  assert.match(csv, /^schemaVersion,predictionId,runId/);
  assert.equal(TRAINING_SCHEMA_VERSION, 4);
  assert.ok(TRAINING_COLUMNS.includes('pointsAssistsEstimate'));
  assert.ok(TRAINING_COLUMNS.includes('actualPointsAssists'));
  assert.match(csv, /pointsAssistsEstimate/);
  assert.match(csv, /training-prediction-settled/);
  assert.match(csv, /,24,/);
  db.close();
});

test('writes an explicit training export path and reports row count', () => {
  const db = openDb(':memory:');
  trainingFixture(db);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-stat-training-'));
  const outputPath = path.join(dir, 'training.jsonl');
  const result = writePredictionTrainingExport(db, {sport: 'basketball', season: '2026/27', outputPath, format: 'jsonl'});
  assert.equal(result.schemaVersion, TRAINING_SCHEMA_VERSION);
  assert.equal(result.rows, 1);
  assert.equal(result.outputPath, outputPath);
  assert.equal(fs.readFileSync(outputPath, 'utf8').trim().split('\n').length, 1);
  db.close();
});

test('does not replace an existing training export with an empty result', () => {
  const db = openDb(':memory:');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-stat-training-empty-'));
  const outputPath = path.join(dir, 'training.jsonl');
  fs.writeFileSync(outputPath, '{"previous":true}\n', 'utf8');
  assert.throws(
    () => writePredictionTrainingExport(db, {sport: 'basketball', season: '2026/27', outputPath, format: 'jsonl'}),
    /refusing to replace a non-empty training export with an empty result/,
  );
  assert.equal(fs.readFileSync(outputPath, 'utf8'), '{"previous":true}\n');
  db.close();
});

test('reports ML readiness without treating insufficient data as trainable', () => {
  const db = openDb(':memory:');
  trainingFixture(db);
  const readiness = getPredictionTrainingReadiness(db, {sport: 'basketball', season: '2026/27', minimumRows: 50, preferredRows: 300});
  assert.equal(readiness.schemaVersion, TRAINING_SCHEMA_VERSION);
  assert.equal(readiness.settledRows, 1);
  assert.equal(readiness.readyForTraining, false);
  assert.equal(readiness.statRows.points, 1);
  assert.equal(readiness.quality.duplicatePredictionIds, 0);
  assert.equal(readiness.quality.cutoffViolations, 0);
  assert.equal(readiness.threshold.minimumRows, 50);
  assert.equal(readiness.missingRows, 49);
  assert.match(readiness.nextStep, /49 more settled rows/);
  db.close();
});
