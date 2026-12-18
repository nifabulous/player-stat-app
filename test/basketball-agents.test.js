'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {generatePredictions} = require('../server/prediction-generation');
const {listAgentFindings} = require('../server/agents/evidence');
const {
  runBasketballResearchAgent,
  runBasketballMinutesChallenger,
  runBasketballPostGameInvestigation,
} = require('../server/agents/basketball');

test('basketball intelligence agents produce point-in-time EuroLeague research, minutes challenger, and post-game findings', () => {
  const db = openDb(':memory:');
  try {
    db.exec(`
      INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
        ('rmb-el', 'basketball', 'EuroLeague', 'Real Madrid', 1),
        ('oly-el', 'basketball', 'EuroLeague', 'Olympiacos', 1),
        ('rmb-acb', 'basketball', 'Spanish Liga ACB', 'Real Madrid', 1),
        ('bar-acb', 'basketball', 'Spanish Liga ACB', 'FC Barcelona', 1);
      INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
        ('p-hezonja', 'basketball', 'Mario Hezonja', '2026-10-01T00:00:00.000Z');
      INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES
        ('el-g1', 'basketball', 'EuroLeague', '2026/27', '2026-12-12T19:00:00.000Z', 'final', 'rmb-el', 'oly-el', 88, 82, 'fixture', '2026-12-12T22:00:00.000Z'),
        ('acb-g1', 'basketball', 'Spanish Liga ACB', '2026/27', '2026-12-15T18:00:00.000Z', 'final', 'rmb-acb', 'bar-acb', 92, 85, 'fixture', '2026-12-15T21:00:00.000Z'),
        ('el-g2', 'basketball', 'EuroLeague', '2026/27', '2026-12-17T19:00:00.000Z', 'final', 'rmb-el', 'oly-el', 95, 93, 'fixture', '2026-12-17T22:00:00.000Z'),
        ('el-next', 'basketball', 'EuroLeague', '2026/27', '2026-12-19T19:00:00.000Z', 'scheduled', 'rmb-el', 'oly-el', NULL, NULL, 'fixture', '2026-12-18T10:00:00.000Z');
      INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, started, position, minutes, points, counts_json, updated_at) VALUES
        ('el-g1', 'p-hezonja', 'rmb-el', 'fixture', 1, 1, 'SF', 38, 22, '{"reb":6,"ast":3,"tpm":3}', '2026-12-12T22:00:00.000Z'),
        ('acb-g1', 'p-hezonja', 'rmb-acb', 'fixture', 1, 1, 'SF', 35, 24, '{"reb":5,"ast":2,"tpm":4}', '2026-12-15T21:00:00.000Z'),
        ('el-g2', 'p-hezonja', 'rmb-el', 'fixture', 1, 1, 'SF', 43, 25, '{"reb":7,"ast":4,"tpm":3}', '2026-12-17T22:00:00.000Z');
      INSERT INTO player_injury_reports (sport, league, season, provider, provider_injury_id, provider_player_id, provider_team_id, canonical_player_id, canonical_team_id, player_name, team_name, reported_status, availability_status, detail, observed_at, payload_json) VALUES
        ('basketball', 'EuroLeague', '2026/27', 'fixture', 'inj-1', 'p-hezonja', 'rmb-el', 'p-hezonja', 'rmb-el', 'Mario Hezonja', 'Real Madrid', 'questionable', 'questionable', 'Ankle soreness', '2026-12-18T11:00:00.000Z', '{}'),
        ('basketball', 'EuroLeague', '2026/27', 'fixture', 'inj-post', 'p-hezonja', 'rmb-el', 'p-hezonja', 'rmb-el', 'Mario Hezonja', 'Real Madrid', 'out', 'out', 'Post-cutoff scratch', '2026-12-18T15:00:00.000Z', '{}');
    `);

    const asOf = '2026-12-18T12:00:00.000Z';
    generatePredictions(db, {league: 'EuroLeague', season: '2026/27', now: asOf});

    const research = runBasketballResearchAgent(db, {league: 'EuroLeague', season: '2026/27', asOf});
    assert.equal(research.status, 'completed');
    assert.equal(research.result.gamesAnalyzed, 1);
    assert.ok(research.result.findingCount >= 2);

    const researchFindings = listAgentFindings(db, {agentRunId: research.id});
    assert.ok(researchFindings.some(f => f.findingType === 'availability' && f.summary.includes('questionable')));
    assert.ok(researchFindings.every(f => !f.summary.includes('Post-cutoff scratch')));
    assert.ok(researchFindings.some(f => f.findingType === 'cross-competition-fatigue'));

    const researchRepeat = runBasketballResearchAgent(db, {league: 'EuroLeague', season: '2026/27', asOf});
    assert.equal(researchRepeat.idempotent, true);

    const challenger = runBasketballMinutesChallenger(db, {league: 'EuroLeague', season: '2026/27', asOf});
    assert.equal(challenger.status, 'completed');
    assert.equal(challenger.result.evaluated, 1);
    assert.ok(challenger.result.adjustments[0].delta < 0);

    // Finalize el-next with a big minutes surprise (actual 18m vs projected ~39m)
    // and insert a post-tipoff prediction that must be excluded from post-game audit
    db.exec(`
      UPDATE games SET status = 'final', home_score = 80, away_score = 78, updated_at = '2026-12-19T22:00:00.000Z' WHERE id = 'el-next';
      INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, started, position, minutes, points, counts_json, updated_at)
        VALUES ('el-next', 'p-hezonja', 'rmb-el', 'fixture', 1, 1, 'SF', 18, 10, '{"reb":2,"ast":1,"tpm":1}', '2026-12-19T22:00:00.000Z');
      INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json, cycle_key)
        VALUES ('run-post-tipoff', 'basketball', 'EuroLeague', '2026/27', 'player-stat-model', '1', 1, '2026-12-19T20:00:00.000Z', '2026-12-19T20:00:00.000Z', 'succeeded', '{}', 'el:post-tipoff');
      INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
        SELECT 'pp-post-tipoff', 'run-post-tipoff', game_id, player_id, '2026-12-19T20:00:00.000Z', '2026-12-19T20:00:00.000Z', feature_snapshot_json, minutes_json, production_json, probabilities_json
        FROM player_predictions LIMIT 1;
    `);
    const postGame = runBasketballPostGameInvestigation(db, {league: 'EuroLeague', season: '2026/27', asOf: '2026-12-19T22:05:00.000Z'});
    assert.equal(postGame.status, 'completed');
    assert.equal(postGame.result.auditedPredictions, 1);
    assert.equal(postGame.result.findingsRecorded, 1);

    // Also verify unexpected-dnp is emitted when played=0 and minutes is NULL
    db.exec(`
      UPDATE player_game_lines SET played = 0, minutes = NULL WHERE game_id = 'el-next' AND player_id = 'p-hezonja';
    `);
    const postGameDnp = runBasketballPostGameInvestigation(db, {league: 'EuroLeague', season: '2026/27', asOf: '2026-12-19T22:10:00.000Z'});
    assert.equal(postGameDnp.status, 'completed');
    assert.equal(postGameDnp.result.findingsRecorded, 1);
    const dnpFindings = listAgentFindings(db, {agentRunId: postGameDnp.id});
    assert.equal(dnpFindings[0].findingType, 'unexpected-dnp');
  } finally {
    db.close();
  }
});
