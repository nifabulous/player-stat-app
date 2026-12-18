'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {buildCompetitionCalibration, applyCompetitionCalibration} = require('../server/basketball/calibration');
const {runBasketballReplay} = require('../server/basketball/replay');

test('EuroLeague replay and calibration stay competition-isolated and leak-free', () => {
  const db = openDb(':memory:');
  try {
    db.exec(`
      INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
        ('rmb-el', 'basketball', 'EuroLeague', 'Real Madrid', 1),
        ('oly-el', 'basketball', 'EuroLeague', 'Olympiacos', 1),
        ('lal-nba', 'basketball', 'NBA', 'Los Angeles Lakers', 1),
        ('bos-nba', 'basketball', 'NBA', 'Boston Celtics', 1);
      INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
        ('p-el-1', 'basketball', 'Mario Hezonja', '2026-10-01T00:00:00.000Z'),
        ('p-nba-1', 'basketball', 'LeBron James', '2026-10-01T00:00:00.000Z');
      INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES
        ('el-g1', 'basketball', 'EuroLeague', '2026/27', '2026-12-10T19:00:00.000Z', 'final', 'rmb-el', 'oly-el', 84, 79, 'fixture', '2026-12-10T21:15:00.000Z'),
        ('el-g2', 'basketball', 'EuroLeague', '2026/27', '2026-12-14T19:00:00.000Z', 'final', 'oly-el', 'rmb-el', 77, 81, 'fixture', '2026-12-14T21:15:00.000Z'),
        ('el-future', 'basketball', 'EuroLeague', '2026/27', '2026-12-20T19:00:00.000Z', 'final', 'rmb-el', 'oly-el', 90, 85, 'fixture', '2026-12-20T21:15:00.000Z'),
        ('nba-g1', 'basketball', 'NBA', '2026/27', '2026-12-10T01:00:00.000Z', 'final', 'lal-nba', 'bos-nba', 118, 112, 'fixture', '2026-12-10T03:30:00.000Z');

      INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, started, position, minutes, points, counts_json, updated_at) VALUES
        ('el-g1', 'p-el-1', 'rmb-el', 'fixture', 1, 1, 'SF', 30, 18, '{"reb":6,"ast":3,"tpm":3}', '2026-12-10T21:15:00.000Z'),
        ('el-g2', 'p-el-1', 'rmb-el', 'fixture', 1, 1, 'SF', 28, 16, '{"reb":5,"ast":2,"tpm":2}', '2026-12-14T21:15:00.000Z'),
        ('el-future', 'p-el-1', 'rmb-el', 'fixture', 1, 1, 'SF', 32, 24, '{"reb":7,"ast":4,"tpm":4}', '2026-12-20T21:15:00.000Z'),
        ('nba-g1', 'p-nba-1', 'lal-nba', 'fixture', 1, 1, 'SF', 36, 28, '{"reb":8,"ast":9,"tpm":2}', '2026-12-10T03:30:00.000Z');

      INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json, cycle_key) VALUES
        ('run-el-1', 'basketball', 'EuroLeague', '2026/27', 'player-stat-model', '1', 1, '2026-12-10T17:00:00.000Z', '2026-12-10T18:00:00.000Z', 'succeeded', '{}', 'el-1'),
        ('run-el-2', 'basketball', 'EuroLeague', '2026/27', 'player-stat-model', '1', 1, '2026-12-14T17:00:00.000Z', '2026-12-14T18:00:00.000Z', 'succeeded', '{}', 'el-2'),
        ('run-el-leak', 'basketball', 'EuroLeague', '2026/27', 'player-stat-model', '1', 1, '2026-12-14T20:00:00.000Z', '2026-12-14T20:00:00.000Z', 'succeeded', '{}', 'el-leak'),
        ('run-el-future', 'basketball', 'EuroLeague', '2026/27', 'player-stat-model', '1', 1, '2026-12-20T17:00:00.000Z', '2026-12-20T18:00:00.000Z', 'succeeded', '{}', 'el-future'),
        ('run-nba-1', 'basketball', 'NBA', '2026/27', 'player-stat-model', '1', 1, '2026-12-09T23:00:00.000Z', '2026-12-10T00:00:00.000Z', 'succeeded', '{}', 'nba-1');

      INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json) VALUES
        ('pp-el-1', 'run-el-1', 'el-g1', 'p-el-1', '2026-12-10T17:00:00.000Z', '2026-12-10T18:00:00.000Z', '{}', '{"estimate":28}', '{"points":{"estimate":16},"rebounds":{"estimate":5},"assists":{"estimate":2},"threes":{"estimate":2},"pra":{"estimate":23}}', '{"points":{"15.5":{"over":0.72}}}'),
        ('pp-el-2', 'run-el-2', 'el-g2', 'p-el-1', '2026-12-14T17:00:00.000Z', '2026-12-14T18:00:00.000Z', '{}', '{"estimate":29}', '{"points":{"estimate":15},"rebounds":{"estimate":5},"assists":{"estimate":2},"threes":{"estimate":2},"pra":{"estimate":22}}', '{"points":{"16.5":{"over":0.62}}}'),
        ('pp-el-leak', 'run-el-leak', 'el-g2', 'p-el-1', '2026-12-14T20:00:00.000Z', '2026-12-14T20:00:00.000Z', '{}', '{"estimate":28}', '{"points":{"estimate":16}}', '{}'),
        ('pp-el-future', 'run-el-future', 'el-future', 'p-el-1', '2026-12-20T17:00:00.000Z', '2026-12-20T18:00:00.000Z', '{}', '{"estimate":30}', '{"points":{"estimate":20}}', '{}'),
        ('pp-nba-1', 'run-nba-1', 'nba-g1', 'p-nba-1', '2026-12-09T23:00:00.000Z', '2026-12-10T00:00:00.000Z', '{}', '{"estimate":34}', '{"points":{"estimate":25}}', '{"points":{"24.5":{"over":0.75}}}');

      INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, model_probability, edge, expected_value, snapshot_json, created_at) VALUES
        ('sel-el-1', 'el-g1:p-el-1:points:over:15.5', 'pp-el-1', 'run-el-1', 'el-g1', 'p-el-1', 'stake', '2026-12-10T17:30:00.000Z', 'points', 'over', 15.5, 1.9, 0.72, 0.19, 0.368, '{}', '2026-12-10T17:30:00.000Z'),
        ('sel-el-2', 'el-g2:p-el-1:points:over:16.5', 'pp-el-2', 'run-el-2', 'el-g2', 'p-el-1', 'stake', '2026-12-14T17:30:00.000Z', 'points', 'over', 16.5, 1.85, 0.62, 0.08, 0.147, '{}', '2026-12-14T17:30:00.000Z');
      INSERT INTO prediction_selection_results (selection_id, revision, status, actual_value, payout, profit, graded_at, source, payload_json) VALUES
        ('sel-el-1', 1, 'won', 18, 1.9, 0.9, '2026-12-10T21:20:00.000Z', 'test', '{}'),
        ('sel-el-2', 1, 'lost', 16, 0, -1, '2026-12-14T21:20:00.000Z', 'test', '{}');
    `);

    const elCal = buildCompetitionCalibration(db, {
      league: 'EuroLeague',
      season: '2026/27',
      before: '2026-12-18T00:00:00.000Z',
      minSamples: 2,
    });
    const nbaCal = buildCompetitionCalibration(db, {
      league: 'NBA',
      season: '2026/27',
      before: '2026-12-18T00:00:00.000Z',
      minSamples: 1,
    });

    assert.equal(elCal.competitionId, 'euroleague');
    assert.equal(elCal.sampleCount, 2);
    // Residuals for EuroLeague points: (18-16)=2, (16-15)=1 => bias = 1.5
    assert.equal(elCal.markets.points.bias, 1.5);
    assert.equal(elCal.markets.points.mae, 1.5);

    const applied = applyCompetitionCalibration({
      league: 'EuroLeague',
      market: 'points',
      projectedValue: 15,
      rawProbability: 0.72,
      calibrationModel: elCal,
    });
    assert.equal(applied.calibrationApplied, true);
    assert.equal(applied.calibratedValue, 16.5);

    assert.throws(() => applyCompetitionCalibration({
      league: 'EuroLeague',
      market: 'points',
      projectedValue: 15,
      rawProbability: 0.72,
      calibrationModel: nbaCal,
    }), /Refusing cross-competition calibration/);

    const replay = runBasketballReplay(db, {
      league: 'EuroLeague',
      season: '2026/27',
      before: '2026-12-18T00:00:00.000Z',
      minSamples: 2,
    });
    assert.equal(replay.gamesEvaluated, 2);
    assert.equal(replay.predictionsEvaluated, 2);
    assert.equal(replay.minutesError.sampleCount, 2);
    assert.equal(replay.minutesError.mae, 1.5);
    assert.equal(replay.probabilityCalibration.count, 2);
    assert.ok(replay.probabilityCalibration.rawBrierScore > 0);
    assert.equal(replay.profitability.settledCount, 2);
    assert.equal(replay.profitability.wins, 1);
    assert.equal(replay.profitability.losses, 1);
    assert.equal(replay.profitability.totalProfit, -0.1);
    assert.equal(replay.profitability.roiPct, -5);
  } finally {
    db.close();
  }
});
