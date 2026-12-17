'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {auditPredictionActuals, applyPredictionActualCorrections} = require('../server/prediction-reconciliation');
const {parseArgs} = require('../server/reconcile-prediction-actuals');

function seedCorrection(db, actualJson) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active)
      VALUES ('repair-home', 'basketball', 'NBA', 'Repair Home', 1),
             ('repair-away', 'basketball', 'NBA', 'Repair Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('repair-player', 'basketball', 'Repair Player', '2026-12-01T00:00:00.000Z');
    INSERT INTO games
      (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('repair-game', 'basketball', 'NBA', '2026/27', '2026-12-17T00:00:00.000Z', 'final',
        'repair-home', 'repair-away', 'fixture', '2026-12-18T06:00:00.000Z');
    INSERT INTO prediction_runs
      (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('repair-run', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1,
        '2026-12-16T20:00:00.000Z', '2026-12-16T20:00:00.000Z', 'succeeded', '{}');
    INSERT INTO player_game_lines
      (game_id, player_id, team_id, provider, minutes, points, counts_json, updated_at, played, availability_status)
      VALUES ('repair-game', 'repair-player', 'repair-home', 'fixture', 31, 26,
        '{"reb":7,"ast":8,"tpm":3,"stl":1,"blk":0,"tov":2}',
        '2026-12-18T06:00:00.000Z', 1, 'played');
  `);
  db.prepare(`INSERT INTO player_predictions
    (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json,
     minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at)
    VALUES ('repair-prediction', 'repair-run', 'repair-game', 'repair-player',
      '2026-12-16T20:00:00.000Z', '2026-12-16T20:00:00.000Z', '{}', '{}', '{}', '{}', ?, '2026-12-18T06:01:00.000Z')`).run(actualJson);
}

test('audits missing derived actuals without inventing unavailable quarter data', () => {
  const db = openDb(':memory:');
  seedCorrection(db, JSON.stringify({played: true, status: 'played', points: 26, assists: 8, pointsRebounds: 33, pra: 41, assistsRebounds: 15, stealsBlocks: 1, pointsAssists: null, firstQuarterPoints: null}));
  const report = auditPredictionActuals(db, {sport: 'basketball', season: '2026/27'});
  assert.equal(report.scanned, 1);
  assert.equal(report.changedRows, 1);
  assert.deepEqual(report.rows[0].changes, {pointsAssists: {before: null, after: 34}});
  assert.equal(Object.hasOwn(report.rows[0].changes, 'firstQuarterPoints'), false);
  db.close();
});

test('dry-run reconciliation is read-only and apply mode updates only approved fields', () => {
  const db = openDb(':memory:');
  seedCorrection(db, JSON.stringify({played: true, status: 'played', points: 26, assists: 8, pointsRebounds: 33, pra: 41, assistsRebounds: 15, stealsBlocks: 1, pointsAssists: null}));
  const audit = auditPredictionActuals(db, {sport: 'basketball', season: '2026/27'});
  const dryRun = applyPredictionActualCorrections(db, {audit, dryRun: true, now: '2026-12-18T07:00:00.000Z'});
  assert.equal(dryRun.applied, 0);
  assert.equal(JSON.parse(db.prepare('SELECT actual_json AS value FROM player_predictions').get().value).pointsAssists, null);
  const applied = applyPredictionActualCorrections(db, {audit, dryRun: false, now: '2026-12-18T07:00:00.000Z'});
  assert.equal(applied.applied, 1);
  const actual = JSON.parse(db.prepare('SELECT actual_json AS value FROM player_predictions').get().value);
  assert.equal(actual.pointsAssists, 34);
  assert.equal(actual.points, 26);
  assert.equal(db.prepare('SELECT actual_recorded_at AS value FROM player_predictions').get().value, '2026-12-18T06:01:00.000Z');
  db.close();
});

test('reconciliation CLI defaults to a dry run and requires an explicit apply flag', () => {
  assert.deepEqual(parseArgs(['--season', '2026/27']), {sport: 'basketball', season: '2026/27', apply: false, db: null});
  assert.deepEqual(parseArgs(['--sport', 'basketball', '--db', '/tmp/example.db', '--apply']), {
    sport: 'basketball', season: '2026/27', apply: true, db: '/tmp/example.db',
  });
});

