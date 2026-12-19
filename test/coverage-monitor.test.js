'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {buildPredictionCoverageReport} = require('../server/coverage-monitor');

test('buildPredictionCoverageReport summarizes missing coverage, overdue results, and calibration exclusions', () => {
  const db = openDb(':memory:');
  try {
    db.prepare("INSERT INTO football_competitions (id, name, kind) VALUES ('premier-league', 'Premier League', 'league')").run();
    db.prepare("INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2026/27', 'split')").run();
    db.prepare("INSERT INTO football_teams (id, name) VALUES ('h', 'Home'), ('a', 'Away')").run();
    db.prepare(`INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status) VALUES
      ('m1', 1000001, '2026-12-19', '2026-12-19T12:00:00.000Z', 'h', 'a', 'scheduled'),
      ('m2', 1000001, '2026-12-19', '2026-12-19T13:00:00.000Z', 'h', 'a', 'finished'),
      ('m3', 1000001, '2026-12-19', '2026-12-19T18:00:00.000Z', 'h', 'a', 'scheduled')`).run();

    db.prepare(`INSERT INTO football_prediction_runs (id, competition_id, season_label, model_name, model_version, generated_at, cutoff_at, horizon, status, config_json)
      VALUES ('r1', 'premier-league', '2026/27', 'poisson', '1', '2026-12-19T11:00:00.000Z', '2026-12-19T11:00:00.000Z', 1, 'succeeded', '{}')`).run();
    db.prepare(`INSERT INTO football_predictions (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json, market_json)
      VALUES ('p1', 'r1', 'm1', '2026-12-19T11:00:00.000Z', '2026-12-19T11:00:00.000Z', '{}', '{}', '{}')`).run();
    // Quote imported AFTER prediction cutoff => excluded from calibration
    db.prepare(`INSERT INTO football_market_quotes
      (match_id, source, bookmaker, market, snapshot, quote_key, line, selection, odds, entity_type, entity_key, captured_at, imported_at)
      VALUES ('m1', 'sportybet', 'sportybet', 'total_goals', 'pre_close', 'o25', 2.5, 'Over', 1.9, 'match', '', '2026-12-19T11:00:00.000Z', '2026-12-19T11:00:10.000Z')`).run();

    const report = buildPredictionCoverageReport(db, {
      date: '2026-12-19',
      now: '2026-12-19T14:30:00.000Z',
    });

    assert.equal(report.statusSemantics, 'historical-unknown');
    assert.equal(report.football.scheduledReachedKickoff, 2);
    assert.equal(report.football.stillScheduledPastKickoff, null);
    assert.equal(report.football.pregamePredictionsRecorded, 1);
    assert.equal(report.football.missingPredictions, 1);
    assert.equal(report.football.missingBookmakerQuotes, 1);
    assert.equal(report.football.missingClosingQuotes, 2);
    assert.equal(report.football.unsettledPredictions, 1);
    assert.equal(report.football.excludedFromCalibration.total, 1);
    assert.equal(report.football.excludedFromCalibration.reasons.quote_imported_after_cutoff, 1);

    // Post-kickoff prediction must NOT count as pregame coverage; null imported_at on any row flags missing_quote_import_time
    db.prepare(`INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status) VALUES
      ('m4', 1000001, '2026-12-19', '2026-12-19T12:00:00.000Z', 'h', 'a', 'finished')`).run();
    db.prepare(`INSERT INTO football_predictions (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json, market_json)
      VALUES ('p4', 'r1', 'm4', '2026-12-19T12:05:00.000Z', '2026-12-19T12:05:00.000Z', '{}', '{}', '{}')`).run();
    db.prepare(`INSERT INTO football_market_quotes
      (match_id, source, bookmaker, market, snapshot, quote_key, line, selection, odds, entity_type, entity_key, captured_at, imported_at)
      VALUES ('m1', 'sportybet', 'sportybet', 'total_goals', 'pre_close', 'u25', 2.5, 'Under', 1.9, 'match', '', '2026-12-19T10:55:00.000Z', NULL)`).run();

    const report2 = buildPredictionCoverageReport(db, {
      date: '2026-12-19',
      now: '2026-12-19T14:30:00.000Z',
    });
    assert.equal(report2.football.pregamePredictionsRecorded, 1);
    assert.equal(report2.football.missingPredictions, 2);
    assert.equal(report2.football.excludedFromCalibration.reasons.post_kickoff_cutoff, 1);
    assert.equal(report2.football.excludedFromCalibration.reasons.missing_quote_import_time, 1);

    // Basketball: post-tipoff prediction must NOT count as pregame coverage
    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('bt_h', 'basketball', 'NBA', 'BHome', 1), ('bt_a', 'basketball', 'NBA', 'BAway', 1)`).run();
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
      ('bp_1', 'basketball', 'Player One', '2026-12-01T00:00:00.000Z')`).run();
    db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
      ('bg_1', 'basketball', 'NBA', '2026/27', '2026-12-19T12:00:00.000Z', 'scheduled', 'bt_h', 'bt_a', 'espn', '2026-12-19T12:00:00.000Z')`).run();
    db.prepare(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json) VALUES
      ('bpr_1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-19T12:10:00.000Z', '2026-12-19T12:10:00.000Z', 'succeeded', '{}')`).run();
    db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json) VALUES
      ('bpp_1', 'bpr_1', 'bg_1', 'bp_1', '2026-12-19T12:10:00.000Z', '2026-12-19T12:10:00.000Z', '{}', '{}', '{}', '{}')`).run();

    const report3 = buildPredictionCoverageReport(db, {
      date: '2026-12-19',
      now: '2026-12-19T14:30:00.000Z',
    });
    assert.equal(report3.basketball.scheduledReachedTipoff, 1);
    assert.equal(report3.basketball.missingPredictions, 1);

    // Football: prediction generated after its stated cutoff must be excluded from calibration
    db.prepare(`INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status) VALUES
      ('m5', 1000001, '2026-12-19', '2026-12-19T12:00:00.000Z', 'h', 'a', 'finished')`).run();
    db.prepare(`INSERT INTO football_predictions (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json, market_json)
      VALUES ('p5', 'r1', 'm5', '2026-12-19T11:30:00.000Z', '2026-12-19T11:00:00.000Z', '{}', '{}', '{}')`).run();
    const report4 = buildPredictionCoverageReport(db, {
      date: '2026-12-19',
      now: '2026-12-19T14:30:00.000Z',
    });
    assert.equal(report4.football.excludedFromCalibration.reasons.generated_after_cutoff, 1);

    // Quote imported AFTER report asOf must not be counted in coverage
    db.prepare(`INSERT INTO football_market_quotes
      (match_id, source, bookmaker, market, snapshot, quote_key, line, selection, odds, entity_type, entity_key, captured_at, imported_at)
      VALUES ('m2', 'sportybet', 'sportybet', 'total_goals', 'close', 'o25', 2.5, 'Over', 1.9, 'match', '', '2026-12-19T12:55:00.000Z', '2026-12-19T15:00:00.000Z')`).run();
    const report5 = buildPredictionCoverageReport(db, {
      date: '2026-12-19',
      now: '2026-12-19T14:30:00.000Z',
    });
    assert.equal(report5.football.missingClosingQuotes, report4.football.missingClosingQuotes);

    // Settlement timestamp AFTER asOf must still count as unsettled; future same-day failed import must not count
    db.prepare(`UPDATE football_predictions SET settled_at = '2026-12-19T16:00:00.000Z' WHERE id = 'p1'`).run();
    const report6 = buildPredictionCoverageReport(db, {
      date: '2026-12-19',
      now: '2026-12-19T14:30:00.000Z',
    });
    assert.equal(report6.football.unsettledPredictions, report4.football.unsettledPredictions);
    db.prepare(`INSERT INTO import_runs (id, started_at, finished_at, season, requested_source, status, summary_json) VALUES
      ('ir_early', '2026-12-19T13:55:00.000Z', '2026-12-19T14:00:00.000Z', '2026/27', 'espn', 'failed', '{}'),
      ('ir_late', '2026-12-19T18:00:00.000Z', '2026-12-19T18:05:00.000Z', '2026/27', 'espn', 'failed', '{}')`).run();
    const report7 = buildPredictionCoverageReport(db, {
      date: '2026-12-19',
      now: '2026-12-19T14:30:00.000Z',
    });
    assert.equal(report7.basketball.failedImports, 1);
  } finally {
    db.close();
  }
});
