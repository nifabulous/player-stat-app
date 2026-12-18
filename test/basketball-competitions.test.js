'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {BASKETBALL_COMPETITIONS, DEFAULT_BASKETBALL_LEAGUE, getCompetitionRules, listBasketballCompetitions, resolveBasketballCompetition} = require('../server/basketball/competitions');
const {generatePredictions} = require('../server/prediction-generation');
const {projectTeamMarkets} = require('../server/team-prediction');
const {recentParticipation} = require('../server/prediction-participation');

test('basketball competition registry exposes all 15 P1 competitions and defaults to NBA', () => {
  const p1 = listBasketballCompetitions({priority: 'P1'});
  assert.equal(p1.length, 15);
  assert.equal(BASKETBALL_COMPETITIONS.length, 15);
  assert.equal(DEFAULT_BASKETBALL_LEAGUE, 'NBA');

  assert.equal(resolveBasketballCompetition().league, 'NBA');
  assert.equal(resolveBasketballCompetition(null).league, 'NBA');
  assert.equal(resolveBasketballCompetition('euroleague').league, 'EuroLeague');
  assert.equal(resolveBasketballCompetition('acb').league, 'Spanish Liga ACB');
  assert.equal(resolveBasketballCompetition('ncaam').periodType, 'half');
  assert.equal(resolveBasketballCompetition('EuroLeague').regulationMinutes, 40);
  assert.equal(resolveBasketballCompetition('EuroLeague').foulLimit, 5);
  assert.equal(resolveBasketballCompetition('NBA').regulationMinutes, 48);
  assert.equal(resolveBasketballCompetition('NBA').foulLimit, 6);
  assert.throws(() => resolveBasketballCompetition('Unknown League'), /Unsupported basketball competition/);
});

test('generatePredictions and projectTeamMarkets isolate NBA and EuroLeague rules and data', () => {
  const db = openDb(':memory:');
  try {
    db.exec(`
      INSERT INTO canonical_teams (id, sport, league, name, active)
        VALUES ('nba-h', 'basketball', 'NBA', 'NBA Home', 1),
               ('nba-a', 'basketball', 'NBA', 'NBA Away', 1),
               ('el-h', 'basketball', 'EuroLeague', 'Real Madrid', 1),
               ('el-a', 'basketball', 'EuroLeague', 'Olympiacos', 1);
      INSERT INTO canonical_players (id, sport, display_name, created_at)
        VALUES ('nba-p1', 'basketball', 'NBA Star', '2026-12-01T00:00:00.000Z'),
               ('el-p1', 'basketball', 'Euro Star', '2026-12-01T00:00:00.000Z');
      INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
        VALUES ('nba-g1', 'basketball', 'NBA', '2026/27', '2026-12-10T01:00:00.000Z', 'final', 'nba-h', 'nba-a', 118, 110, 'fixture', '2026-12-10T04:00:00.000Z'),
               ('nba-next', 'basketball', 'NBA', '2026/27', '2026-12-20T01:00:00.000Z', 'scheduled', 'nba-h', 'nba-a', NULL, NULL, 'fixture', '2026-12-18T10:00:00.000Z'),
               ('el-g1', 'basketball', 'EuroLeague', '2026/27', '2026-12-10T19:00:00.000Z', 'final', 'el-h', 'el-a', 84, 78, 'fixture', '2026-12-10T22:00:00.000Z'),
               ('el-next', 'basketball', 'EuroLeague', '2026/27', '2026-12-20T19:00:00.000Z', 'scheduled', 'el-h', 'el-a', NULL, NULL, 'fixture', '2026-12-18T10:00:00.000Z');
      INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, updated_at)
        VALUES ('nba-g1', 'nba-p1', 'nba-h', 'fixture', 1, 'PG', 44, 30, '{"reb":6,"ast":8,"tpm":4}', '2026-12-10T04:00:00.000Z'),
               ('el-g1', 'el-p1', 'el-h', 'fixture', 1, 'SG', 42, 20, '{"reb":4,"ast":5,"tpm":3}', '2026-12-10T22:00:00.000Z');
    `);

    // 1. Default NBA behavior (backward-compatible)
    const nbaResult = generatePredictions(db, {
      season: '2026/27',
      now: '2026-12-18T12:00:00.000Z',
      cycleKey: 'slate-2026-12-20',
    });
    assert.equal(nbaResult.run.league, 'NBA');
    assert.equal(nbaResult.run.config.competition.regulationMinutes, 48);
    assert.ok(nbaResult.run.config.historicalPrior !== null);
    assert.equal(nbaResult.predictions.length, 1);
    assert.equal(nbaResult.predictions[0].playerId, 'nba-p1');
    assert.equal(nbaResult.predictions[0].minutes.estimate, 44);

    // 2. EuroLeague isolated prediction run (same cycleKey must not collide with NBA)
    const elResult = generatePredictions(db, {
      league: 'EuroLeague',
      season: '2026/27',
      now: '2026-12-18T12:00:00.000Z',
      cycleKey: 'slate-2026-12-20',
    });
    assert.equal(elResult.skippedExisting, undefined);
    assert.equal(elResult.run.league, 'EuroLeague');
    assert.equal(elResult.run.config.competition.regulationMinutes, 40);
    assert.equal(elResult.run.config.competition.foulLimit, 5);
    assert.equal(elResult.run.config.historicalPrior, null);
    assert.equal(elResult.run.config.intervalCalibration, null);
    assert.equal(elResult.predictions.length, 1);
    assert.equal(elResult.predictions[0].playerId, 'el-p1');
    // Overtime minutes (42) are preserved rather than truncated at 40-min regulation
    assert.equal(elResult.predictions[0].minutes.estimate, 42);

    // 3. Participation & team projections respect league boundaries
    assert.equal(recentParticipation(db, {playerId: 'el-p1', teamId: 'el-h', season: '2026/27', before: '2026-12-18T12:00:00.000Z'}).length, 0);
    assert.equal(recentParticipation(db, {playerId: 'el-p1', teamId: 'el-h', season: '2026/27', league: 'EuroLeague', before: '2026-12-18T12:00:00.000Z'}).length, 1);

    const elTeam = projectTeamMarkets(db, {gameId: 'el-next', season: '2026/27', cutoffAt: '2026-12-18T12:00:00.000Z'});
    assert.ok(elTeam.home.points.estimate < 95);
    const rules = getCompetitionRules('EuroLeague');
    assert.equal(rules.defaultLeagueScoringAverage, 82);

    // 4. Post-cutoff fixture announcement and post-cutoff line/game updates must be excluded
    db.exec(`
      INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
        VALUES ('el-future-announced', 'basketball', 'EuroLeague', '2026/27', '2026-12-21T19:00:00.000Z', 'scheduled', 'el-h', 'el-a', NULL, NULL, 'fixture', '2026-12-18T14:00:00.000Z'),
               ('el-g0', 'basketball', 'EuroLeague', '2026/27', '2026-12-08T19:00:00.000Z', 'final', 'el-h', 'el-a', 140, 130, 'fixture', '2026-12-18T14:00:00.000Z'),
               ('el-b2b-post', 'basketball', 'EuroLeague', '2026/27', '2026-12-19T19:00:00.000Z', 'scheduled', 'el-h', 'el-a', NULL, NULL, 'fixture', '2026-12-18T14:00:00.000Z');
      INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, updated_at)
        VALUES ('el-g0', 'el-p1', 'el-h', 'fixture', 1, 'SG', 10, 2, '{"reb":0,"ast":0,"tpm":0}', '2026-12-18T14:00:00.000Z');
    `);
    const replayCheck = generatePredictions(db, {
      league: 'EuroLeague',
      season: '2026/27',
      now: '2026-12-18T12:00:00.000Z',
    });
    assert.equal(replayCheck.predictions.length, 1);
    assert.equal(replayCheck.predictions[0].gameId, 'el-next');
    assert.equal(replayCheck.predictions[0].featureSnapshot.recentGames, 1);
    // el-b2b-post (updated 14:00Z) must not affect daysRest (10 days since el-g1)
    assert.equal(replayCheck.predictions[0].featureSnapshot.opportunity.daysRest, 10);
    // el-g0 (140-130 updated 14:00Z) must not inflate team projection or alter matchup context at 12:00Z
    assert.deepEqual(replayCheck.predictions[0].featureSnapshot.matchup, elResult.predictions[0].featureSnapshot.matchup);
    const elTeamAtCutoff = projectTeamMarkets(db, {gameId: 'el-next', season: '2026/27', cutoffAt: '2026-12-18T12:00:00.000Z'});
    assert.equal(elTeamAtCutoff.home.points.estimate, elTeam.home.points.estimate);

    // Post-cutoff player_game_lines update on an already-final pre-cutoff game must not affect team count projections
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES (?, 'basketball', ?, ?)`).run('el-p2', 'EuroLeague Bench', '2026-12-01T00:00:00.000Z');
    db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, started, position, minutes, points, counts_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      'el-g1', 'el-p2', 'el-h', 'fixture', 1, 0, 'PF', 20, 25,
      JSON.stringify({reb: 20, ast: 10, tpm: 6}),
      '2026-12-18T15:00:00.000Z',
    );
    const elTeamAfterLateLine = projectTeamMarkets(db, {gameId: 'el-next', season: '2026/27', cutoffAt: '2026-12-18T12:00:00.000Z'});
    assert.equal(elTeamAfterLateLine.home.threes.estimate, elTeamAtCutoff.home.threes.estimate);
    const replayAfterLateLine = generatePredictions(db, {
      league: 'EuroLeague',
      season: '2026/27',
      now: '2026-12-18T12:00:00.000Z',
    });
    assert.deepEqual(replayAfterLateLine.predictions[0].featureSnapshot.matchup, elResult.predictions[0].featureSnapshot.matchup);

    assert.throws(
      () => projectTeamMarkets(db, {gameId: 'el-future-announced', season: '2026/27', cutoffAt: '2026-12-18T12:00:00.000Z'}),
      /game does not exist/,
    );

    // 5. Same club playing in another competition (Spanish Liga ACB) must not alter EuroLeague matchup context
    const baselineMatchup = replayCheck.predictions[0].featureSnapshot.matchup;
    assert.ok(baselineMatchup !== null);
    db.exec(`
      INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
        VALUES ('acb-g1', 'basketball', 'Spanish Liga ACB', '2026/27', '2026-12-12T19:00:00.000Z', 'final', 'el-h', 'el-a', 150, 145, 'fixture', '2026-12-12T22:00:00.000Z');
      INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, updated_at)
        VALUES ('acb-g1', 'el-p1', 'el-h', 'fixture', 1, 'SG', 30, 40, '{"fga":30,"fta":10,"tov":5,"tpa":15}', '2026-12-12T22:00:00.000Z');
    `);
    const afterAcbMatchup = generatePredictions(db, {
      league: 'EuroLeague',
      season: '2026/27',
      now: '2026-12-18T12:00:00.000Z',
    }).predictions[0].featureSnapshot.matchup;
    assert.deepEqual(afterAcbMatchup, baselineMatchup);
  } finally {
    db.close();
  }
});
