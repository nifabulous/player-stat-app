'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {importFootballMarketQuotes, listFootballMarketQuotes, listFootballQuoteObservations} = require('../server/football-market-quotes');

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

test('preserves immutable football quote observations across capture windows and blocks mutations', () => {
  const db = openDb(':memory:');
  fixture(db);
  const openQuotes = [{market: 'total_goals', quoteKey: 'o25', line: 2.5, selection: 'Over', odds: 1.95}];
  const moveQuotes = [{market: 'total_goals', quoteKey: 'o25', line: 2.5, selection: 'Over', odds: 1.82}];

  importFootballMarketQuotes(db, {
    matchId: 'fm_1', snapshot: 'pre_close', captureWindow: 't24',
    capturedAt: '2026-12-04T12:00:00.000Z', quotes: openQuotes,
  });
  importFootballMarketQuotes(db, {
    matchId: 'fm_1', snapshot: 'pre_close', captureWindow: 't1',
    capturedAt: '2026-12-05T11:00:00.000Z', quotes: moveQuotes,
  });
  // Re-importing the exact same timestamp must not overwrite the original price
  importFootballMarketQuotes(db, {
    matchId: 'fm_1', snapshot: 'pre_close', captureWindow: 't24',
    capturedAt: '2026-12-04T12:00:00.000Z', quotes: [{market: 'total_goals', quoteKey: 'o25', line: 2.5, selection: 'Over', odds: 2.50}],
  });

  // Latest snapshot table keeps the latest price; older re-import cannot regress it
  const latest = listFootballMarketQuotes(db, {matchId: 'fm_1', market: 'total_goals'});
  assert.equal(latest.length, 1);
  assert.equal(latest[0].odds, 1.82);

  const history = listFootballQuoteObservations(db, {matchId: 'fm_1', market: 'total_goals', quoteKey: 'o25'});
  assert.equal(history.length, 2);
  assert.equal(history[0].captureWindow, 't24');
  assert.equal(history[0].odds, 1.95);
  assert.equal(history[1].captureWindow, 't1');
  assert.equal(history[1].odds, 1.82);
  // Bounded limit returns the most recent observation, keeping chronological order
  const bounded = listFootballQuoteObservations(db, {matchId: 'fm_1', market: 'total_goals', quoteKey: 'o25', limit: 1});
  assert.equal(bounded.length, 1);
  assert.equal(bounded[0].captureWindow, 't1');

  // Database triggers prevent UPDATE and DELETE on immutable observations
  assert.throws(
    () => db.prepare('UPDATE football_market_quote_observations SET odds = 3.0 WHERE id = ?').run(history[0].id),
    /immutable/,
  );
  assert.throws(
    () => db.prepare('DELETE FROM football_market_quote_observations WHERE id = ?').run(history[0].id),
    /immutable/,
  );
  // With recursive_triggers = ON, even INSERT OR REPLACE cannot bypass immutability
  assert.throws(
    () => db.prepare(`INSERT OR REPLACE INTO football_market_quote_observations
      (match_id, source, bookmaker, market, snapshot, capture_window, quote_key, line, selection, odds, entity_type, entity_key, captured_at)
      VALUES ('fm_1', 'sportybet', 'sportybet', 'total_goals', 'pre_close', 't24', 'o25', 2.5, 'Over', 3.5, 'match', '', '2026-12-04T12:00:00.000Z')`).run(),
    /immutable/,
  );
  db.close();
});
