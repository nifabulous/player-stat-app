'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {runPredictionCycle} = require('../server/run-predictions');
const {settleSelections} = require('../server/selection-settlement');
const {listSelectionResults} = require('../server/prediction-selections');

function seedSettlementDb(db) {
  db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
    ('t-h', 'basketball', 'NBA', 'Home', 1), ('t-a', 'basketball', 'NBA', 'Away', 1)`).run();
  db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
    ('p-1', 'basketball', 'Player One', '2026-12-01T00:00:00.000Z'),
    ('p-dnp', 'basketball', 'Player DNP', '2026-12-01T00:00:00.000Z')`).run();
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
    ('g-1', 'basketball', 'NBA', '2026/27', '2026-12-18T00:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z')`).run();
  db.prepare(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json) VALUES
    ('pr-1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-17T23:00:00.000Z', '2026-12-17T23:00:00.000Z', 'succeeded', '{}')`).run();

  const actualOne = JSON.stringify({played: true, status: 'played', points: 24, rebounds: 8, assists: 5, firstQuarterPoints: null});
  const actualDnp = JSON.stringify({played: false, status: 'did-not-play', reason: 'ESPN injury report: ankle', points: 0});
  db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at) VALUES
    ('pp-1', 'pr-1', 'g-1', 'p-1', '2026-12-17T23:00:00.000Z', '2026-12-17T23:00:00.000Z', '{}', '{}', '{}', '{}', ?, '2026-12-18T04:00:00.000Z'),
    ('pp-2', 'pr-1', 'g-1', 'p-dnp', '2026-12-17T23:00:00.000Z', '2026-12-17T23:00:00.000Z', '{}', '{}', '{}', '{}', ?, '2026-12-18T04:00:00.000Z')`).run(actualOne, actualDnp);

  const ins = db.prepare(`INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, model_probability, snapshot_json, created_at)
    VALUES (?, ?, ?, 'pr-1', 'g-1', ?, 'stake', '2026-12-17T23:00:00.000Z', ?, ?, ?, ?, 0.70, '{}', '2026-12-17T23:00:00.000Z')`);
  ins.run('s-won', 'k-won', 'pp-1', 'p-1', 'points', 'over', 20.5, 1.9);
  ins.run('s-lost', 'k-lost', 'pp-1', 'p-1', 'rebounds', 'over', 9.5, 2.0);
  ins.run('s-push', 'k-push', 'pp-1', 'p-1', 'assists', 'under', 5.0, 1.85);
  ins.run('s-void', 'k-void', 'pp-2', 'p-dnp', 'points', 'over', 12.5, 1.9);
  ins.run('s-fail', 'k-fail', 'pp-1', 'p-1', 'firstQuarterPoints', 'over', 5.5, 1.9);
}

test('settleSelections settles won, lost, push, void, reports failures, and preserves revisions idempotently', () => {
  const db = openDb(':memory:');
  try {
    seedSettlementDb(db);
    // Historical cycle before actual_recorded_at (2026-12-18T04:00:00Z) must not settle future outcomes.
    const historical = settleSelections(db, {now: '2026-12-18T02:00:00.000Z'});
    assert.equal(historical.totalFinalSelections, 0);
    assert.equal(historical.settled, 0);

    // Row with null actual_recorded_at must not be settled even if games.updated_at <= now.
    db.prepare(`UPDATE player_predictions SET actual_recorded_at = NULL`).run();
    const nullTimestamp = settleSelections(db, {now: '2026-12-18T05:00:00.000Z'});
    assert.equal(nullTimestamp.totalFinalSelections, 0);
    db.prepare(`UPDATE player_predictions SET actual_recorded_at = '2026-12-18T04:00:00.000Z'`).run();

    // Future-created selection / quote must not be settled when now precedes created_at/quote_captured_at.
    db.prepare(`UPDATE prediction_selections SET created_at = '2026-12-18T06:00:00.000Z' WHERE id = 's-won'`).run();
    const preSelection = settleSelections(db, {now: '2026-12-18T05:00:00.000Z'});
    assert.equal(preSelection.totalFinalSelections, 4);
    db.prepare(`UPDATE prediction_selections SET created_at = '2026-12-17T23:00:00.000Z' WHERE id = 's-won'`).run();
    db.prepare(`DELETE FROM prediction_selection_results`).run();

    // Post-tipoff quote_captured_at (>= g.scheduled_at / pr.cutoff_at) must not be settled as pregame selection.
    db.prepare(`UPDATE prediction_selections SET quote_captured_at = '2026-12-18T01:00:00.000Z' WHERE id = 's-won'`).run();
    const postTipoff = settleSelections(db, {now: '2026-12-18T05:00:00.000Z'});
    assert.equal(postTipoff.totalFinalSelections, 4);
    db.prepare(`UPDATE prediction_selections SET quote_captured_at = '2026-12-17T23:00:00.000Z' WHERE id = 's-won'`).run();
    db.prepare(`DELETE FROM prediction_selection_results`).run();

    const first = settleSelections(db, {now: '2026-12-18T05:00:00.000Z'});
    assert.equal(first.totalFinalSelections, 5);
    assert.equal(first.settled, 4);
    assert.equal(first.unchanged, 0);
    assert.equal(first.failedCount, 1);
    assert.equal(first.failures[0].selectionId, 's-fail');
    assert.equal(first.failures[0].reason, 'missing_actual_stat');

    const byId = new Map(listSelectionResults(db).map(r => [`${r.selectionId}:${r.revision}`, r]));
    assert.equal(byId.get('s-won:1').status, 'won');
    assert.equal(byId.get('s-won:1').profit, 0.9);
    assert.equal(byId.get('s-lost:1').status, 'lost');
    assert.equal(byId.get('s-lost:1').profit, -1);
    assert.equal(byId.get('s-push:1').status, 'push');
    assert.equal(byId.get('s-push:1').profit, 0);
    assert.equal(byId.get('s-void:1').status, 'void');
    assert.equal(byId.get('s-void:1').profit, 0);

    const second = settleSelections(db, {now: '2026-12-18T05:05:00.000Z'});
    assert.equal(second.settled, 0);
    assert.equal(second.unchanged, 4);
    assert.equal(second.failedCount, 1);

    // Box-score correction updates both actual_json and actual_recorded_at, creating revision 2 only at/after 05:30Z.
    const corrected = JSON.stringify({played: true, status: 'played', points: 24, rebounds: 8, assists: 4, firstQuarterPoints: null});
    db.prepare(`UPDATE player_predictions SET actual_json = ?, actual_recorded_at = '2026-12-18T05:30:00.000Z' WHERE id = 'pp-1'`).run(corrected);
    const beforeCorrection = settleSelections(db, {now: '2026-12-18T05:15:00.000Z'});
    assert.equal(beforeCorrection.settled, 0);
    const third = settleSelections(db, {now: '2026-12-18T06:00:00.000Z'});
    assert.equal(third.settled, 1);
    assert.equal(third.unchanged, 3);
    const pushHistory = listSelectionResults(db, {selectionId: 's-push'});
    assert.equal(pushHistory.length, 2);
    assert.equal(pushHistory[0].status, 'push');
    assert.equal(pushHistory[1].revision, 2);
    assert.equal(pushHistory[1].status, 'won');
    assert.equal(pushHistory[1].profit, 0.85);
  } finally {
    db.close();
  }
});

test('settlePredictions automatically reconciles prediction_selections after box-score import', () => {
  const db = openDb(':memory:');
  try {
    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('t-h', 'basketball', 'NBA', 'Home', 1), ('t-a', 'basketball', 'NBA', 'Away', 1)`).run();
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
      ('p-1', 'basketball', 'Player One', '2026-12-01T00:00:00.000Z')`).run();
    db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
      ('g-1', 'basketball', 'NBA', '2026/27', '2026-12-18T00:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z')`).run();
    db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, minutes, points, counts_json, played, updated_at) VALUES
      ('g-1', 'p-1', 't-h', 'espn', 34, 28, '{"rebounds":9,"assists":6,"threes":3,"turnovers":2,"blocks":1,"steals":1,"personalFouls":2}', 1, '2026-12-18T04:00:00.000Z')`).run();
    db.prepare(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json) VALUES
      ('pr-1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-17T23:00:00.000Z', '2026-12-17T23:00:00.000Z', 'succeeded', '{}')`).run();
    db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json) VALUES
      ('pp-1', 'pr-1', 'g-1', 'p-1', '2026-12-17T23:00:00.000Z', '2026-12-17T23:00:00.000Z', '{}', '{}', '{}', '{}')`).run();
    db.prepare(`INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, model_probability, snapshot_json, created_at)
      VALUES ('s-auto', 'k-auto', 'pp-1', 'pr-1', 'g-1', 'p-1', 'stake', '2026-12-17T23:00:00.000Z', 'points', 'over', 24.5, 1.95, 0.72, '{}', '2026-12-17T23:00:00.000Z')`).run();

    const output = runPredictionCycle(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-12-18T05:00:00.000Z'});
    assert.equal(output.settled, 1);
    assert.equal(output.gradedSelections, 1);
    const results = listSelectionResults(db, {selectionId: 's-auto'});
    assert.equal(results.length, 1);
    assert.equal(results[0].status, 'won');
    assert.equal(results[0].actualValue, 28);
    assert.equal(results[0].profit, 0.95);
  } finally {
    db.close();
  }
});
