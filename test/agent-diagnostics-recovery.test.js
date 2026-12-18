'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {recordAgentEvidence} = require('../server/agents/evidence');
const {runPredictionAnalyst} = require('../server/agents/prediction-analyst');
const {runPredictionCritic} = require('../server/agents/prediction-critic');
const {runWithRecovery} = require('../server/agents/head-analyst');

test('recordAgentEvidence disambiguates colliding requested IDs within the same run', () => {
  const db = openDb(':memory:');
  try {
    db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, workflow_id, sport, season, scope_json, input_hash, status, provider, model, started_at, result_json)
      VALUES ('ar-1', 'nba-research', '1', NULL, 'basketball', '2026/27', '{}', 'h-1', 'running', 'deterministic', 'rules', '2026-12-18T00:00:00.000Z', '{}')`).run();
    const res = recordAgentEvidence(db, {
      agentRunId: 'ar-1',
      evidence: [
        {id: 'ev-same', sourceType: 'injury', observedAt: '2026-12-18T00:00:00.000Z', evidence: {note: 'first'}},
        {id: 'ev-same', sourceType: 'injury', observedAt: '2026-12-18T00:00:00.000Z', evidence: {note: 'second'}},
      ],
    });
    assert.equal(res.inserted, 2);
    assert.equal(res.ids.length, 2);
    assert.notEqual(res.ids[0], res.ids[1]);
  } finally {
    db.close();
  }
});

test('analyst and critic emit explicit skipReason diagnostics for missing games, quotes, and selections', () => {
  const db = openDb(':memory:');
  try {
    const noGamesA = runPredictionAnalyst(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
    assert.equal(noGamesA.status, 'skipped');
    assert.equal(noGamesA.result.skipReason, 'NO_UPCOMING_GAMES');
    assert.match(noGamesA.result.reason, /0 scheduled games/);

    const noGamesC = runPredictionCritic(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
    assert.equal(noGamesC.status, 'skipped');
    assert.equal(noGamesC.result.skipReason, 'NO_UPCOMING_GAMES');

    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('t-h', 'basketball', 'NBA', 'Home', 1), ('t-a', 'basketball', 'NBA', 'Away', 1)`).run();
    db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
      ('g-1', 'basketball', 'NBA', '2026/27', '2026-12-18T06:00:00.000Z', 'scheduled', 't-h', 't-a', 'espn', '2026-12-18T00:00:00.000Z')`).run();

    const noQuotes = runPredictionAnalyst(db, {season: '2026/27', now: '2026-12-18T01:00:00.000Z'});
    assert.equal(noQuotes.status, 'skipped');
    assert.equal(noQuotes.result.skipReason, 'MISSING_MARKET_QUOTES');
    assert.equal(noQuotes.result.diagnostics.upcomingGames, 1);
    assert.equal(noQuotes.result.diagnostics.upcomingMarketQuotes, 0);

    db.prepare(`INSERT INTO market_lines (id, provider, captured_at, game_id, team_id, market, selection, line, odds, payload_json, imported_at) VALUES
      ('ml-1', 'stake', '2026-12-18T00:30:00.000Z', 'g-1', 't-h', 'points', 'over', 20.5, 1.9, '{}', '2026-12-18T00:30:00.000Z')`).run();
    const noSelections = runPredictionAnalyst(db, {season: '2026/27', now: '2026-12-18T01:05:00.000Z'});
    assert.equal(noSelections.status, 'skipped');
    assert.equal(noSelections.result.skipReason, 'NO_ELIGIBLE_SELECTIONS');
    assert.equal(noSelections.result.diagnostics.upcomingMarketQuotes, 1);

    // Future prediction run/selection created after `now` must not leak into historical skip diagnostics.
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('p-1', 'basketball', 'Player One', '2026-12-01T00:00:00.000Z')`).run();
    db.prepare(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json) VALUES
      ('pr-future', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-18T03:00:00.000Z', '2026-12-18T03:00:00.000Z', 'succeeded', '{}')`).run();
    db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json) VALUES
      ('pp-future', 'pr-future', 'g-1', 'p-1', '2026-12-18T03:00:00.000Z', '2026-12-18T03:00:00.000Z', '{}', '{}', '{}', '{}')`).run();
    db.prepare(`INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, model_probability, snapshot_json, created_at) VALUES
      ('s-future', 'k-future', 'pp-future', 'pr-future', 'g-1', 'p-1', 'stake', '2026-12-18T03:00:00.000Z', 'points', 'over', 20.5, 1.9, 0.70, '{}', '2026-12-18T03:00:00.000Z')`).run();
    const boundedDiag = runPredictionAnalyst(db, {season: '2026/27', now: '2026-12-18T01:10:00.000Z'});
    assert.equal(boundedDiag.result.skipReason, 'NO_ELIGIBLE_SELECTIONS');
    assert.equal(boundedDiag.result.diagnostics.upcomingSelections, 0);
  } finally {
    db.close();
  }
});

test('runWithRecovery retries recoverable agent failures once and stops on non-recoverable failures', () => {
  let calls = 0;
  const recovered = runWithRecovery(() => {
    calls++;
    return calls === 1
      ? {status: 'failed', errorMessage: 'SQLITE_BUSY: database is locked'}
      : {status: 'completed', id: 'run-2'};
  });
  assert.equal(recovered.attempts, 2);
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.run.status, 'completed');

  let nonRecCalls = 0;
  const nonRecovered = runWithRecovery(() => {
    nonRecCalls++;
    return {status: 'failed', errorMessage: 'unsupported sport'};
  });
  assert.equal(nonRecCalls, 1);
  assert.equal(nonRecovered.attempts, 1);
  assert.equal(nonRecovered.recovered, false);
});
