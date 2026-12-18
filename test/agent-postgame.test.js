'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {recordPredictionSelections, appendSelectionResult} = require('../server/prediction-selections');
const {main, runPostGameAnalyst} = require('../server/agents/post-game');

function seedPostGame(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active)
      VALUES ('post-home', 'basketball', 'NBA', 'Post Home', 1), ('post-away', 'basketball', 'NBA', 'Post Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('post-player', 'basketball', 'Post Player', '2026-12-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES ('post-game', 'basketball', 'NBA', '2026/27', '2026-12-17T00:00:00.000Z', 'final', 'post-home', 'post-away', 120, 90, 'fixture', '2026-12-17T04:00:00.000Z');
    INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('post-run', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-16T20:00:00.000Z', '2026-12-16T20:00:00.000Z', 'succeeded', '{}');
  `);
  db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at)
      VALUES ('post-prediction', 'post-run', 'post-game', 'post-player', ?, ?, ?, ?, ?, '{}', ?, '2026-12-17T04:00:00.000Z')`).run(
    '2026-12-16T20:00:00.000Z', '2026-12-16T20:00:00.000Z',
    JSON.stringify({availability: {status: 'available'}, recent: []}),
    JSON.stringify({estimate: 33, bands: {}}),
    JSON.stringify({points: {estimate: 14.6, deviation: 4}, minutes: {estimate: 33}}),
    JSON.stringify({played: true, status: 'played', minutes: 19, points: 3}),
  );
  recordPredictionSelections(db, {
    createdAt: '2026-12-16T20:00:00.000Z', selections: [{
      predictionId: 'post-prediction', runId: 'post-run', gameId: 'post-game', playerId: 'post-player',
      provider: 'fixture', quoteCapturedAt: '2026-12-16T19:55:00.000Z', market: 'points', side: 'over', line: 12.5, odds: 1.9,
      modelProbability: 0.7, edge: 0.1, expectedValue: 0.2, snapshot: {},
    }],
  });
  const selectionId = db.prepare('SELECT id FROM prediction_selections WHERE prediction_id = ?').get('post-prediction').id;
  appendSelectionResult(db, {selectionId, status: 'lost', actualValue: 3, gradedAt: '2026-12-17T04:00:00.000Z', source: 'fixture'});
}

test('post-game analyst classifies a material minutes miss and preserves observed facts', () => {
  const db = openDb(':memory:');
  seedPostGame(db);
  const result = runPostGameAnalyst(db, {sport: 'basketball', season: '2026/27', runId: 'post-run', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.status, 'completed');
  assert.equal(result.result.analyzed, 1);
  const finding = result.result.findings[0];
  assert.equal(finding.selectionId !== undefined, true);
  assert.ok(finding.codes.includes('MINUTES_ERROR'));
  assert.equal(finding.codes.includes('SHOOTING_VARIANCE'), false);
  assert.equal(finding.facts.projectedMinutes, 33);
  assert.equal(finding.facts.actualMinutes, 19);
  assert.equal(finding.facts.actualValue, 3);
  assert.equal(finding.inference, null);
  db.close();
});

test('post-game analyst returns unknown when the settled value is unavailable', () => {
  const db = openDb(':memory:');
  seedPostGame(db);
  const selectionId = db.prepare('SELECT id FROM prediction_selections LIMIT 1').get().id;
  db.prepare('UPDATE prediction_selection_results SET actual_value = NULL WHERE selection_id = ?').run(selectionId);
  const result = runPostGameAnalyst(db, {sport: 'basketball', season: '2026/27', runId: 'post-run', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.result.findings[0].codes.includes('UNKNOWN'), true);
  db.close();
});

test('post-game analyst supports game-only scope', () => {
  const db = openDb(':memory:');
  seedPostGame(db);
  const result = runPostGameAnalyst(db, {sport: 'basketball', season: '2026/27', gameId: 'post-game', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.result.analyzed, 1);
  db.close();
});

test('post-game analyst preserves nullable minutes and projections as unknown', () => {
  const db = openDb(':memory:');
  seedPostGame(db);
  db.prepare("UPDATE player_predictions SET minutes_json = ?, production_json = ?, actual_json = ? WHERE id = 'post-prediction'")
    .run(JSON.stringify({estimate: null}), JSON.stringify({points: {estimate: null, deviation: null}}), JSON.stringify({played: true, status: 'played', minutes: null, points: null}));
  const result = runPostGameAnalyst(db, {sport: 'basketball', season: '2026/27', runId: 'post-run', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.result.findings[0].facts.actualMinutes, null);
  assert.equal(result.result.findings[0].facts.projectedMinutes, null);
  assert.equal(result.result.findings[0].codes.includes('MINUTES_ERROR'), false);
  assert.equal(result.result.findings[0].codes.includes('UNKNOWN'), true);
  db.close();
});

test('post-game analyst treats actual facts without a recorded timestamp as unknown', () => {
  const db = openDb(':memory:');
  seedPostGame(db);
  db.prepare("UPDATE player_predictions SET actual_recorded_at = NULL WHERE id = 'post-prediction'").run();
  const result = runPostGameAnalyst(db, {
    sport: 'basketball', season: '2026/27', runId: 'post-run', now: '2026-12-18T00:00:00.000Z',
  });
  const finding = result.result.findings[0];
  assert.equal(finding.facts.actualMinutes, null);
  assert.equal(finding.codes.includes('MINUTES_ERROR'), false);
  assert.equal(finding.codes.includes('BLOWOUT'), false);
  assert.ok(finding.codes.includes('LARGE_VARIANCE'));
  db.close();
});

test('post-game analyst distinguishes normal and large residuals', () => {
  const db = openDb(':memory:');
  seedPostGame(db);
  const exact = runPostGameAnalyst(db, {sport: 'basketball', season: '2026/27', runId: 'post-run', now: '2026-12-18T00:00:00.000Z'});
  assert.ok(exact.result.findings[0].codes.includes('LARGE_VARIANCE'));
  db.prepare("UPDATE player_predictions SET production_json = ?, actual_json = ? WHERE id = 'post-prediction'")
    .run(JSON.stringify({points: {estimate: 4, deviation: 4}}), JSON.stringify({played: true, status: 'played', minutes: 19, points: 3}));
  const normal = runPostGameAnalyst(db, {sport: 'basketball', season: '2026/27', runId: 'post-run', now: '2026-12-18T00:00:00.000Z'});
  assert.ok(normal.result.findings[0].codes.includes('NORMAL_VARIANCE'));
  assert.equal(normal.result.findings[0].codes.includes('LARGE_VARIANCE'), false);
  db.close();
});

test('post-game analyst does not infer blowout from missing scores', () => {
  const db = openDb(':memory:');
  seedPostGame(db);
  db.prepare("UPDATE games SET home_score = NULL, away_score = NULL WHERE id = 'post-game'").run();
  const result = runPostGameAnalyst(db, {sport: 'basketball', season: '2026/27', runId: 'post-run', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.result.findings[0].codes.includes('BLOWOUT'), false);
  assert.equal(result.result.findings[0].facts.gameMargin, null);
  db.close();
});

test('post-game analyst classifies both directions of material minutes error', () => {
  const db = openDb(':memory:');
  seedPostGame(db);
  db.prepare("UPDATE player_predictions SET minutes_json = ? WHERE id = 'post-prediction'").run(JSON.stringify({estimate: 10}));
  const result = runPostGameAnalyst(db, {sport: 'basketball', season: '2026/27', runId: 'post-run', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.result.findings[0].facts.projectedMinutes, 10);
  assert.ok(result.result.findings[0].codes.includes('MINUTES_ERROR'));
  db.close();
});

test('post-game analyst does not cross sport or season boundaries', () => {
  const db = openDb(':memory:');
  seedPostGame(db);
  const result = runPostGameAnalyst(db, {sport: 'basketball', season: '2025/26', runId: 'post-run', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.result.analyzed, 0);
  db.close();
});

test('post-game analyst only uses facts observable at the as-of time', () => {
  const db = openDb(':memory:');
  seedPostGame(db);
  const beforeGame = runPostGameAnalyst(db, {
    sport: 'basketball', season: '2026/27', runId: 'post-run', now: '2026-12-17T03:00:00.000Z',
  });
  assert.equal(beforeGame.result.analyzed, 0);
  appendSelectionResult(db, {
    selectionId: db.prepare('SELECT id FROM prediction_selections LIMIT 1').get().id,
    status: 'won', actualValue: 15, gradedAt: '2026-12-19T00:00:00.000Z', source: 'correction',
  });
  const asOfBeforeCorrection = runPostGameAnalyst(db, {
    sport: 'basketball', season: '2026/27', runId: 'post-run', now: '2026-12-18T00:00:00.000Z',
  });
  assert.equal(asOfBeforeCorrection.result.analyzed, 1);
  assert.equal(asOfBeforeCorrection.result.findings[0].resultStatus, 'lost');
  const afterCorrection = runPostGameAnalyst(db, {
    sport: 'basketball', season: '2026/27', runId: 'post-run', now: '2026-12-20T00:00:00.000Z',
  });
  assert.equal(afterCorrection.result.findings[0].resultStatus, 'won');
  db.close();
});

test('post-game analyst excludes forecasts created after the outcome', () => {
  const db = openDb(':memory:');
  seedPostGame(db);
  db.prepare("UPDATE player_predictions SET generated_at = ?, cutoff_at = ? WHERE id = 'post-prediction'")
    .run('2026-12-17T05:00:00.000Z', '2026-12-17T05:00:00.000Z');
  db.prepare("UPDATE prediction_selections SET created_at = ?, quote_captured_at = ? WHERE prediction_id = 'post-prediction'")
    .run('2026-12-17T05:00:00.000Z', '2026-12-17T05:00:00.000Z');
  const result = runPostGameAnalyst(db, {
    sport: 'basketball', season: '2026/27', runId: 'post-run', now: '2026-12-18T00:00:00.000Z',
  });
  assert.equal(result.result.analyzed, 0);
  db.close();
});

test('post-game analyst excludes quotes captured after the forecast cutoff', () => {
  const db = openDb(':memory:');
  seedPostGame(db);
  db.prepare("UPDATE prediction_selections SET quote_captured_at = ? WHERE prediction_id = 'post-prediction'")
    .run('2026-12-16T20:05:00.000Z');
  const result = runPostGameAnalyst(db, {
    sport: 'basketball', season: '2026/27', runId: 'post-run', now: '2026-12-18T00:00:00.000Z',
  });
  assert.equal(result.result.analyzed, 0);
  db.close();
});

test('post-game command requires an explicit run or game scope', () => {
  assert.throws(() => main([], {PSL_DB: ':memory:'}), /requires --run-id or --game-id/);
});
