'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {importFootballMarketQuotes, listFootballMarketQuotes} = require('../server/football-market-quotes');

function fixture(db) {
  db.prepare("INSERT INTO football_competitions (id, name, kind) VALUES ('premier-league', 'Premier League', 'league')").run();
  db.prepare("INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2026/27', 'split')").run();
  db.prepare("INSERT INTO football_teams (id, name) VALUES ('ft_home', 'Home'), ('ft_away', 'Away')").run();
  db.prepare("INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status) VALUES ('fm_1', 1000001, '2026-12-05', '2026-12-05T12:00:00.000Z', 'ft_home', 'ft_away', 'scheduled')").run();
}

test('imports and upserts match and player SportyBet quotes without collapsing selections', () => {
  const db = openDb(':memory:'); fixture(db);
  const quotes = [
    {market: 'btts', quoteKey: '29|||match||Yes|74', selection: 'Yes', odds: 1.5, entityType: 'match', sourceMarketId: '29', sourceOutcomeId: '74'},
    {market: 'correct_score', quoteKey: '45|||match||0:0|274', selection: '0:0', odds: 18, entityType: 'match', sourceMarketId: '45', sourceOutcomeId: '274'},
    {market: 'player_goals', quoteKey: '775|variant=pre:playerprops:1:7|player|7|Player 7 1+|id', selection: 'Player 7 1+', line: 1, odds: 2.6, entityType: 'player', entityKey: '7', entityName: 'Player 7', sourceMarketId: '775', sourceOutcomeId: 'id'},
  ];
  assert.equal(importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T10:00:00.000Z', quotes}), 3);
  assert.equal(importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T10:01:00.000Z', quotes}), 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_market_quotes').get().n, 3);
  assert.equal(listFootballMarketQuotes(db, {matchId: 'fm_1', entityType: 'player'})[0].entityName, 'Player 7');
  db.close();
});
