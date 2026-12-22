'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {recordPredictionSelections} = require('../server/prediction-selections');
const {auditPredictionIntegrity} = require('../server/prediction-integrity');

function seedIntegrity(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active)
      VALUES ('integrity-home', 'basketball', 'NBA', 'Integrity Home', 1),
             ('integrity-away', 'basketball', 'NBA', 'Integrity Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('integrity-player', 'basketball', 'Integrity Player', '2026-12-01T00:00:00.000Z');
    INSERT INTO games
      (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('integrity-game', 'basketball', 'NBA', '2026/27', '2026-12-18T00:00:00.000Z', 'scheduled',
        'integrity-home', 'integrity-away', 'fixture', '2026-12-17T00:00:00.000Z');
    INSERT INTO prediction_runs
      (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('integrity-run', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1,
        '2026-12-17T21:39:22.000Z', '2026-12-17T21:39:22.000Z', 'succeeded', '{}');
  `);
  db.prepare(`INSERT INTO player_predictions
      (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json,
       minutes_json, production_json, probabilities_json)
      VALUES ('integrity-prediction', 'integrity-run', 'integrity-game', 'integrity-player',
        '2026-12-17T21:39:22.000Z', '2026-12-17T21:39:22.000Z', ?, '{}', '{}', '{}')`).run(JSON.stringify({
    recommendedMarkets: [{market: 'points', side: 'over', line: 20.5, odds: 1.9, modelProbability: 0.7, edge: 0.1, expectedValue: 0.2}],
    markets: {points: {provider: 'stake-sportsbook', capturedAt: '2026-12-17T21:39:22.000Z', line: 20.5, overOdds: 1.9, underOdds: 1.8}},
  }));
}

function selection() {
  return {
    predictionId: 'integrity-prediction', runId: 'integrity-run', gameId: 'integrity-game', playerId: 'integrity-player',
    provider: 'stake-sportsbook', quoteCapturedAt: '2026-12-17T21:39:22.000Z', market: 'points', side: 'over',
    line: 20.5, odds: 1.9, modelProbability: 0.7, edge: 0.1, expectedValue: 0.2, snapshot: {},
  };
}

test('blocks publication and identifies missing ledger selection identities', () => {
  const db = openDb(':memory:');
  seedIntegrity(db);
  const report = auditPredictionIntegrity(db, {sport: 'basketball', season: '2026/27', runId: 'integrity-run'});
  assert.equal(report.publicationAllowed, false);
  assert.equal(report.recommendations, 1);
  assert.equal(report.ledgerSelections, 0);
  assert.equal(report.missingSelections.length, 1);
  assert.equal(report.missingSelections[0].market, 'points');
  assert.equal(report.findings[0].code, 'LEDGER_COVERAGE_MISMATCH');
  db.close();
});

test('passes the integrity gate when every recommendation is recorded', () => {
  const db = openDb(':memory:');
  seedIntegrity(db);
  recordPredictionSelections(db, {selections: [selection()], createdAt: '2026-12-17T21:39:22.000Z'});
  const report = auditPredictionIntegrity(db, {sport: 'basketball', season: '2026/27', runId: 'integrity-run'});
  assert.equal(report.publicationAllowed, true);
  assert.equal(report.missingSelections.length, 0);
  assert.equal(report.ledgerSelections, 1);
  db.close();
});

test('blocks publication when counts match but selection identities differ', () => {
  const db = openDb(':memory:');
  seedIntegrity(db);
  recordPredictionSelections(db, {selections: [{...selection(), line: 21.5, odds: 2}], createdAt: '2026-12-17T21:39:22.000Z'});
  const report = auditPredictionIntegrity(db, {sport: 'basketball', season: '2026/27', runId: 'integrity-run'});
  assert.equal(report.recommendations, 1);
  assert.equal(report.ledgerSelections, 1);
  assert.equal(report.publicationAllowed, false);
  assert.equal(report.missingSelections.length, 1);
  assert.equal(report.findings[0].code, 'LEDGER_COVERAGE_MISMATCH');
  db.close();
});

test('fails closed when the selected prediction run did not succeed', () => {
  const db = openDb(':memory:');
  seedIntegrity(db);
  db.prepare("UPDATE prediction_runs SET status = 'failed' WHERE id = 'integrity-run'").run();
  const report = auditPredictionIntegrity(db, {sport: 'basketball', season: '2026/27', runId: 'integrity-run'});
  assert.equal(report.publicationAllowed, false);
  assert.ok(report.findings.some(finding => finding.code === 'RUN_NOT_SUCCESSFUL'));
  db.close();
});

test('fails closed when a forecast snapshot is malformed', () => {
  const db = openDb(':memory:');
  seedIntegrity(db);
  db.prepare("UPDATE player_predictions SET feature_snapshot_json = '{broken' WHERE id = 'integrity-prediction'").run();
  const report = auditPredictionIntegrity(db, {sport: 'basketball', season: '2026/27', runId: 'integrity-run'});
  assert.equal(report.publicationAllowed, false);
  assert.equal(report.malformedSnapshots.count, 1);
  assert.ok(report.findings.some(finding => finding.code === 'MALFORMED_PREDICTION_SNAPSHOT'));
  db.close();
});

test('fails closed when a forecast snapshot omits recommendation schema', () => {
  const db = openDb(':memory:');
  seedIntegrity(db);
  db.prepare("UPDATE player_predictions SET feature_snapshot_json = ? WHERE id = 'integrity-prediction'")
    .run(JSON.stringify({markets: {}}));
  const report = auditPredictionIntegrity(db, {sport: 'basketball', season: '2026/27', runId: 'integrity-run'});
  assert.equal(report.publicationAllowed, false);
  assert.equal(report.malformedSnapshots.count, 1);
  assert.ok(report.findings.some(finding => finding.code === 'MALFORMED_PREDICTION_SNAPSHOT'));
  db.close();
});

test('flags a recorded quote that is after the prediction cutoff', () => {
  const db = openDb(':memory:');
  seedIntegrity(db);
  recordPredictionSelections(db, {selections: [{...selection(), quoteCapturedAt: '2026-12-17T22:00:00.000Z'}], createdAt: '2026-12-17T22:00:00.000Z'});
  const report = auditPredictionIntegrity(db, {sport: 'basketball', season: '2026/27', runId: 'integrity-run'});
  assert.equal(report.publicationAllowed, false);
  assert.equal(report.staleQuotes.count, 1);
  assert.ok(report.findings.some(finding => finding.code === 'POST_CUTOFF_QUOTE'));
  db.close();
});

test('reports exact issue counts while capping detail rows', () => {
  const db = openDb(':memory:');
  seedIntegrity(db);
  recordPredictionSelections(db, {selections: [
    {...selection(), line: 21.5, odds: 2, quoteCapturedAt: '2026-12-17T22:00:00.000Z'},
    {...selection(), line: 22.5, odds: 2.1, quoteCapturedAt: '2026-12-17T22:01:00.000Z'},
    {...selection(), line: 23.5, odds: 2.2, quoteCapturedAt: '2026-12-17T22:02:00.000Z'},
  ], createdAt: '2026-12-17T22:02:00.000Z'});
  const report = auditPredictionIntegrity(db, {sport: 'basketball', season: '2026/27', runId: 'integrity-run', detailLimit: 1});
  assert.equal(report.staleQuotes.count, 3);
  assert.equal(report.staleQuotes.rows.length, 1);
  db.close();
});

test('fails closed when a snapshot is JSON null', () => {
  const db = openDb(':memory:');
  seedIntegrity(db);
  db.prepare("UPDATE player_predictions SET feature_snapshot_json = 'null' WHERE id = 'integrity-prediction'").run();
  const report = auditPredictionIntegrity(db, {sport: 'basketball', season: '2026/27', runId: 'integrity-run'});
  assert.equal(report.publicationAllowed, false);
  assert.equal(report.malformedSnapshots.count, 1);
  db.close();
});

test('fails closed when a recommendation entry is malformed', () => {
  const db = openDb(':memory:');
  seedIntegrity(db);
  db.prepare("UPDATE player_predictions SET feature_snapshot_json = ? WHERE id = 'integrity-prediction'")
    .run(JSON.stringify({recommendedMarkets: [null], markets: {}}));
  const report = auditPredictionIntegrity(db, {sport: 'basketball', season: '2026/27', runId: 'integrity-run'});
  assert.equal(report.publicationAllowed, false);
  assert.equal(report.malformedSnapshots.count, 1);
  db.close();
});

test('fails closed when recommendation line or odds are null or blank', () => {
  const db = openDb(':memory:');
  seedIntegrity(db);
  db.prepare("UPDATE player_predictions SET feature_snapshot_json = ? WHERE id = 'integrity-prediction'")
    .run(JSON.stringify({recommendedMarkets: [{market: 'points', side: 'over', line: null, odds: ' '}], markets: {}}));
  const report = auditPredictionIntegrity(db, {sport: 'basketball', season: '2026/27', runId: 'integrity-run'});
  assert.equal(report.publicationAllowed, false);
  assert.equal(report.malformedSnapshots.count, 1);
  db.close();
});

test('recovery-readiness route rejects non-ISO asOf timestamps', () => {
  const {handlePredictionIntegrityRequest} = require('../server/prediction-integrity-route');
  const db = openDb(':memory:');
  let status = null;
  let body = null;
  handlePredictionIntegrityRequest({
    db,
    url: new URL('http://localhost:3000/api/predictions/recovery-readiness?asOf=December%2017,%201995'),
    validId: () => true,
    send: (s, b) => { status = s; body = b; },
  });
  assert.equal(status, 400);
  assert.match(body.error, /valid ISO timestamp/);
  db.close();
});
