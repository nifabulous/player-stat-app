'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {recordPredictionSelections} = require('../server/prediction-selections');
const {listAgentDecisions} = require('../server/agents/decisions');
const {analyze, horizon, runPredictionAnalyst} = require('../server/agents/prediction-analyst');

function seedAnalyst(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active)
      VALUES ('analyst-home', 'basketball', 'NBA', 'Analyst Home', 1), ('analyst-away', 'basketball', 'NBA', 'Analyst Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('analyst-player', 'basketball', 'Analyst Player', '2026-12-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('analyst-game', 'basketball', 'NBA', '2026/27', '2026-12-18T04:00:00.000Z', 'scheduled', 'analyst-home', 'analyst-away', 'fixture', '2026-12-17T23:00:00.000Z');
    INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('analyst-run', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-17T22:00:00.000Z', '2026-12-17T22:00:00.000Z', 'succeeded', '{}');
    INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
      VALUES ('analyst-prediction', 'analyst-run', 'analyst-game', 'analyst-player', '2026-12-17T22:00:00.000Z', '2026-12-17T22:00:00.000Z', '{"availability":{"status":"available"}}', '{"estimate":30}', '{"points":{"estimate":22}}', '{}');
  `);
  recordPredictionSelections(db, {createdAt: '2026-12-17T22:00:00.000Z', selections: [{
    predictionId: 'analyst-prediction', runId: 'analyst-run', gameId: 'analyst-game', playerId: 'analyst-player', provider: 'fixture',
    quoteCapturedAt: '2026-12-17T21:55:00.000Z', market: 'points', side: 'over', line: 20.5, odds: 1.9,
    modelProbability: 0.72, edge: 0.08, expectedValue: 0.12, snapshot: {},
  }]});
}

test('prediction analyst applies an explicit decision matrix without changing the selection', () => {
  const supported = analyze({selectionId: 's', gameId: 'g', playerId: 'p', playerName: 'Player', market: 'points', side: 'over', line: 20.5, odds: 1.9,
    modelProbability: 0.72, edge: 0.08, expectedValue: 0.12, quoteCapturedAt: '2026-12-17T23:30:00.000Z', featureSnapshot: {availability: {status: 'available'}}}, '2026-12-18T00:00:00.000Z');
  assert.equal(supported.decision, 'supported');
  const stale = analyze({...supported, modelProbability: 0.8, edge: 0.1, quoteCapturedAt: '2026-12-16T00:00:00.000Z'}, '2026-12-18T00:00:00.000Z');
  assert.equal(stale.decision, 'wait');
  const out = analyze({...supported, featureSnapshot: {availability: {status: 'out'}}}, '2026-12-18T00:00:00.000Z');
  assert.equal(out.decision, 'unsupported');
  const futureOut = analyze({selectionId: 's', gameId: 'g', playerId: 'p', playerName: 'Player', market: 'points', side: 'over', line: 20.5, odds: 1.9,
    modelProbability: 0.72, edge: 0.08, expectedValue: 0.12, quoteCapturedAt: '2026-12-17T23:30:00.000Z',
    featureSnapshot: {availability: {status: 'out', observedAt: '2026-12-18T01:00:00.000Z'}}}, '2026-12-18T00:00:00.000Z');
  assert.equal(futureOut.decision, 'supported');
  assert.equal(futureOut.observed.availabilityObservedAt, null);
  assert.equal(futureOut.reasonCodes.includes('POST_CUTOFF_AVAILABILITY'), false);
});

test('prediction analyst persists idempotent decisions for pending selections', () => {
  const db = openDb(':memory:');
  seedAnalyst(db);
  db.prepare("UPDATE player_predictions SET feature_snapshot_json = ? WHERE id = 'analyst-prediction'")
    .run(JSON.stringify({availability: {status: 'available'}}));
  const result = runPredictionAnalyst(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.status, 'completed');
  assert.equal(result.result.analyzed, 1);
  assert.equal(result.result.analyses[0].decision, 'supported');
  const selectionId = db.prepare('SELECT id FROM prediction_selections LIMIT 1').get().id;
  const decisions = listAgentDecisions(db, {agentRunId: result.id, selectionId});
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].decision, 'supported');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prediction_selection_results').get().n, 0);
  const again = runPredictionAnalyst(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(again.id, result.id);
  assert.equal(again.idempotent, true);
  db.close();
});

test('prediction analyst enforces the documented one-hour minimum horizon', () => {
  assert.throws(() => horizon(0.5), /between 1 and 72/);
  assert.equal(horizon(1), 1);
});

test('Analyst support requires finite positive expected value even with a strong model edge', () => {
  const now = '2026-12-18T00:00:00.000Z';
  const row = {modelProbability: 0.72, edge: 0.15, quoteCapturedAt: now, featureSnapshot: {}};
  for (const expectedValue of [undefined, null, '', NaN, Infinity, 0, -0.03]) {
    const result = analyze({...row, expectedValue}, now);
    assert.equal(result.decision, 'uncertain');
    assert.ok(result.reasonCodes.some(code => code.endsWith('EXPECTED_VALUE')));
  }
  assert.equal(analyze({...row, expectedValue: 0.01}, now).decision, 'supported');
});
