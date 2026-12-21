'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {normalizeSportyBetSeason, resolveSportyBetCompetition, syncSportyBetBasketballFixtures} = require('../server/basketball/sportybet-fixtures');

test('normalizes SportyBet season start years to canonical season labels', () => {
  assert.equal(normalizeSportyBetSeason('2026'), '2026/27');
  assert.equal(normalizeSportyBetSeason('2026/27'), '2026/27');
});

test('maps SportyBet tournament labels to configured basketball competitions', () => {
  assert.equal(resolveSportyBetCompetition('International - Eurocup 26/27').league, 'EuroCup');
  assert.equal(resolveSportyBetCompetition('Spain Liga ACB').league, 'Spanish Liga ACB');
  assert.equal(resolveSportyBetCompetition('Turkiye Super Lig').league, 'Turkish Basketball Super League');
  assert.equal(resolveSportyBetCompetition('Australia NBL').league, 'Australian NBL');
  assert.equal(resolveSportyBetCompetition('Chinese Basketball Association').league, 'Chinese Basketball Association');
  assert.equal(resolveSportyBetCompetition('Turkish Basketball Super League').league, 'Turkish Basketball Super League');
  assert.equal(resolveSportyBetCompetition('German Basketball Bundesliga').league, 'German Basketball Bundesliga');
  assert.equal(resolveSportyBetCompetition("NCAA Division I Men's Basketball").league, "NCAA Division I Men's Basketball");
  assert.equal(resolveSportyBetCompetition("NCAA Division I Women's Basketball"), null);
  assert.equal(resolveSportyBetCompetition('Made Up League'), null);
});

test('syncs SportyBet upcoming events into scheduled canonical basketball games', () => {
  const db = openDb(':memory:');
  const result = syncSportyBetBasketballFixtures(db, {
    season: '2026/27',
    now: '2026-12-20T23:00:00.000Z',
    events: [{
      eventId: 'sr:match:fixture-1',
      estimateStartTime: Date.parse('2026-12-22T17:00:00.000Z'),
      homeTeamId: 'sr:competitor:home',
      awayTeamId: 'sr:competitor:away',
      homeTeamName: 'Besiktas JK',
      awayTeamName: 'Fenerbahce Istanbul',
      tournamentName: 'International - Euroleague',
      markets: [],
    }],
  });
  assert.equal(result.fixturesSeen, 1);
  assert.equal(result.gamesCreated, 1);
  const game = db.prepare("SELECT g.league, g.status, h.name AS home, a.name AS away FROM games g JOIN canonical_teams h ON h.id=g.home_team_id JOIN canonical_teams a ON a.id=g.away_team_id WHERE g.id = ?").get(result.gameIds[0]);
  assert.equal(game.league, 'EuroLeague');
  assert.equal(game.status, 'scheduled');
  assert.equal(game.home, 'Besiktas JK');
  assert.equal(game.away, 'Fenerbahce Istanbul');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM game_sources WHERE provider='sportybet' AND provider_game_id='sr:match:fixture-1'").get().n, 1);
  db.close();
});

test('reuses a preloaded scheduled game when SportyBet adds sponsor or city tokens', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('pre-home', 'basketball', 'EuroLeague', 'Besiktas JK', 1),
      ('pre-away', 'basketball', 'EuroLeague', 'Fenerbahce Istanbul', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('pre-game', 'basketball', 'EuroLeague', '2026/27', '2026-12-22T17:00:00.000Z', 'scheduled',
        'pre-home', 'pre-away', 'euroleague-api', '2026-12-20T23:00:00.000Z');
  `);
  const result = syncSportyBetBasketballFixtures(db, {
    season: '2026/27',
    now: '2026-12-20T23:00:00.000Z',
    events: [{
      eventId: 'sr:match:fixture-variant',
      estimateStartTime: Date.parse('2026-12-22T17:00:00.000Z'),
      homeTeamId: 'sr:competitor:variant-home',
      awayTeamId: 'sr:competitor:variant-away',
      homeTeamName: 'Besiktas Fuzul Istanbul',
      awayTeamName: 'Fenerbahce Tarfin Istanbul',
      tournamentName: 'International - Euroleague',
    }],
  });
  assert.equal(result.gamesCreated, 0);
  assert.equal(result.gameIds[0], 'pre-game');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM games WHERE league='EuroLeague'").get().n, 1);
  assert.equal(db.prepare("SELECT selected_source AS source FROM games WHERE id='pre-game'").get().source, 'euroleague-api');
  db.close();
});
