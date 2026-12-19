'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {listAgentDecisions} = require('../server/agents/decisions');
const {critique, runPredictionCritic} = require('../server/agents/prediction-critic');

function row(overrides = {}) {
  return {
    selectionId: 'critic-selection', gameId: 'critic-game', playerId: 'critic-player', playerName: 'Critic Player',
    market: 'points', side: 'over', line: 20.5, odds: 1.9, modelProbability: 0.72, edge: 0.08, expectedValue: 0.12,
    quoteCapturedAt: '2026-12-17T23:30:00.000Z', featureSnapshot: {
      availability: {status: 'available', observedAt: '2026-12-17T23:30:00.000Z'}, recent: [{points: 21}, {points: 22}, {points: 21}, {points: 20}, {points: 19}],
    }, ...overrides,
  };
}

test('prediction critic challenges small and fragile samples independently', () => {
  const result = critique(row({featureSnapshot: {availability: {status: 'available'}, recent: [{points: 21}, {points: 20}, {points: 21}]}}), '2026-12-18T00:00:00.000Z');
  assert.equal(result.decision, 'uncertain');
  assert.ok(result.reasonCodes.includes('SMALL_HISTORICAL_SAMPLE'));
  assert.ok(result.reasonCodes.includes('FRAGILE_HIT_MARGIN'));
  const weak = critique(row({featureSnapshot: {availability: {status: 'available'}, recent: [{points: 10}, {points: 11}, {points: 12}, {points: 13}, {points: 14}]}}), '2026-12-18T00:00:00.000Z');
  assert.equal(weak.decision, 'uncertain');
  assert.ok(weak.reasonCodes.includes('RECENT_HIT_RATE_WEAK'));
  const largeWeak = critique(row({featureSnapshot: {availability: {status: 'available', observedAt: '2026-12-17T23:30:00.000Z'}, recent: [{points: 10}, {points: 11}, {points: 12}, {points: 13}, {points: 14}, {points: 15}]}}), '2026-12-18T00:00:00.000Z');
  assert.equal(largeWeak.decision, 'unsupported');
  const overPushes = critique(row({featureSnapshot: {availability: {status: 'available'}, recent: [{points: 20.5}, {points: 21.5}, {points: 21.5}]}}), '2026-12-18T00:00:00.000Z');
  assert.equal(overPushes.reasonCodes.includes('RECENT_HIT_RATE_WEAK'), false);
  const underPushes = critique(row({side: 'under', featureSnapshot: {availability: {status: 'available'}, recent: [{points: 20.5}, {points: 19}, {points: 18}]}}), '2026-12-18T00:00:00.000Z');
  assert.equal(underPushes.reasonCodes.includes('RECENT_HIT_RATE_WEAK'), false);
  const futureQuote = critique(row({quoteCapturedAt: '2026-12-18T01:00:00.000Z'}), '2026-12-18T00:00:00.000Z');
  assert.equal(futureQuote.decision, 'wait');
  assert.equal(futureQuote.sensitivity.sampleSize, null);
  const missingQuote = critique(row({quoteCapturedAt: null}), '2026-12-18T00:00:00.000Z');
  assert.equal(missingQuote.decision, 'wait');
  assert.ok(missingQuote.reasonCodes.includes('MISSING_QUOTE_TIME'));
  const questionable = critique(row({featureSnapshot: {availability: {status: 'questionable', observedAt: '2026-12-17T23:30:00.000Z'}, recent: [{points: 21}, {points: 22}, {points: 21}, {points: 22}, {points: 23}]}}), '2026-12-18T00:00:00.000Z');
  assert.notEqual(questionable.decision, 'supported');
  assert.ok(questionable.reasonCodes.includes('AVAILABILITY_UNCONFIRMED'));
  const neutral = critique(row({featureSnapshot: {availability: {status: 'available', observedAt: '2026-12-17T23:30:00.000Z'}, recent: [
    {points: 21}, {points: 21}, {points: 21}, {points: 21}, {points: 21}, {points: 21}, {points: 20}, {points: 20}, {points: 20}, {points: 20},
  ]}}), '2026-12-18T00:00:00.000Z');
  const missingEv = critique(row({expectedValue: null, featureSnapshot: {availability: {status: 'available', observedAt: '2026-12-17T23:30:00.000Z'}, recent: [
    {points: 24}, {points: 25}, {points: 26}, {points: 27}, {points: 28}, {points: 29},
  ]}}), '2026-12-18T00:00:00.000Z');
  assert.equal(missingEv.decision, 'uncertain');
  assert.ok(missingEv.reasonCodes.includes('MISSING_EXPECTED_VALUE'));
  const negEv = critique(row({expectedValue: -0.04, modelProbability: 0.66, odds: 1.45, featureSnapshot: {availability: {status: 'available', observedAt: '2026-12-17T23:30:00.000Z'}, recent: [
    {points: 24}, {points: 25}, {points: 26}, {points: 27}, {points: 28}, {points: 29},
  ]}}), '2026-12-18T00:00:00.000Z');
  assert.equal(negEv.decision, 'uncertain');
  assert.ok(negEv.reasonCodes.includes('NON_POSITIVE_EXPECTED_VALUE'));
  assert.equal(neutral.decision, 'uncertain');
  assert.ok(neutral.reasonCodes.includes('NEUTRAL_HIT_RATE'));
  const fiveGameSupport = critique(row({featureSnapshot: {availability: {status: 'available', observedAt: '2026-12-17T23:30:00.000Z'}, recent: [{points: 21}, {points: 21}, {points: 21}, {points: 21}, {points: 20}]}}), '2026-12-18T00:00:00.000Z');
  assert.notEqual(fiveGameSupport.decision, 'supported');
  assert.ok(fiveGameSupport.reasonCodes.includes('SMALL_HISTORICAL_SAMPLE'));
  const staleAvailability = critique(row({featureSnapshot: {availability: {status: 'available', observedAt: '2026-12-16T00:00:00.000Z'}, recent: [{points: 21}, {points: 22}, {points: 21}, {points: 22}, {points: 23}]}}), '2026-12-18T00:00:00.000Z');
  assert.notEqual(staleAvailability.decision, 'supported');
  assert.ok(staleAvailability.reasonCodes.includes('STALE_OR_MISSING_AVAILABILITY'));
  const missingLine = critique(row({line: null, featureSnapshot: {availability: {status: 'available', observedAt: '2026-12-17T23:30:00.000Z'}, recent: [{points: 21}, {points: 22}, {points: 21}, {points: 22}, {points: 23}]}}), '2026-12-18T00:00:00.000Z');
  assert.notEqual(missingLine.decision, 'supported');
  assert.ok(missingLine.reasonCodes.includes('MISSING_MARKET_LINE'));
});

test('prediction critic records a separate decision run without changing selection results', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('critic-home', 'basketball', 'NBA', 'Critic Home', 1), ('critic-away', 'basketball', 'NBA', 'Critic Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('critic-player', 'basketball', 'Critic Player', '2026-12-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('critic-game', 'basketball', 'NBA', '2026/27', '2026-12-18T04:00:00.000Z', 'scheduled', 'critic-home', 'critic-away', 'fixture', '2026-12-17T23:00:00.000Z');
    INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('critic-run', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-17T22:00:00.000Z', '2026-12-17T22:00:00.000Z', 'succeeded', '{}');
    INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
      VALUES ('critic-prediction', 'critic-run', 'critic-game', 'critic-player', '2026-12-17T22:00:00.000Z', '2026-12-17T22:00:00.000Z', '{"availability":{"status":"available"},"recent":[{"points":21},{"points":22},{"points":21},{"points":20},{"points":19}]}', '{"estimate":30}', '{}', '{}');
  `);
  const {recordPredictionSelections} = require('../server/prediction-selections');
  recordPredictionSelections(db, {createdAt: '2026-12-17T22:00:00.000Z', selections: [{
    predictionId: 'critic-prediction', runId: 'critic-run', gameId: 'critic-game', playerId: 'critic-player', provider: 'fixture',
    quoteCapturedAt: '2026-12-17T23:30:00.000Z', market: 'points', side: 'over', line: 20.5, odds: 1.9,
    modelProbability: 0.72, edge: 0.08, expectedValue: 0.12, snapshot: {},
  }]});
  const result = runPredictionCritic(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.status, 'completed');
  assert.equal(result.result.analyzed, 1);
  const selectionId = db.prepare('SELECT id FROM prediction_selections LIMIT 1').get().id;
  assert.equal(listAgentDecisions(db, {agentRunId: result.id, selectionId})[0].decision, 'uncertain');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prediction_selection_results').get().n, 0);
  db.close();
});
