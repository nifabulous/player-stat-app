'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {importFootballMarketQuotes} = require('../server/football-market-quotes');
const {evaluateFootballMarketQuotes} = require('../server/football-market-evaluation');

function fixture(db) {
  db.exec(`
    INSERT INTO football_competitions (id, name, kind) VALUES ('premier-league', 'Premier League', 'league');
    INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2026/27', 'split');
    INSERT INTO football_teams (id, name) VALUES ('ft_home', 'Home'), ('ft_away', 'Away');
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score)
      VALUES ('fm_1', 1000001, '2026-12-05', '2026-12-05T12:00:00.000Z', 'ft_home', 'ft_away', 'finished', 2, 1);
    INSERT INTO football_match_team_stats (match_id, team_id, source, corners, yellow_cards, red_cards)
      VALUES ('fm_1', 'ft_home', 'fixture', 5, 2, 0), ('fm_1', 'ft_away', 'fixture', 3, 1, 0);
  `);
}

function quote(market, selection, odds, line = null, quoteKey = `${market}-${selection}-${line ?? ''}`) {
  return {market, selection, odds, line, quoteKey, entityType: 'match'};
}

test('evaluates football market families and opening-to-close movement', () => {
  const db = openDb(':memory:');
  fixture(db);
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T08:00:00.000Z', snapshot: 'pre_close', quotes: [
    quote('btts', 'Yes', 2.0, null, 'btts-yes'),
    quote('corners_total', 'Over 7.5', 1.9, 7.5),
  ]});
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T11:00:00.000Z', snapshot: 'close', quotes: [
    quote('result', 'Home', 2.0),
    quote('btts', 'Yes', 1.8, null, 'btts-yes'),
    quote('total_goals', 'Over 2.5', 1.9, 2.5),
    quote('home_goals_total', 'Over 1.5', 1.8, 1.5),
    quote('corners_total', 'Over 7.5', 1.8, 7.5),
    quote('cards_total', 'Under 3.5', 1.9, 3.5),
  ]});
  const result = evaluateFootballMarketQuotes(db, {competition: 'Premier League', season: '2026/27'});
  assert.equal(result.families.result.wins, 1);
  assert.equal(result.families.btts.settled, 1);
  assert.equal(result.families.total_goals.wins, 1);
  assert.equal(result.families.home_goals_total.wins, 1);
  assert.equal(result.families.corners_total.wins, 1);
  assert.equal(result.families.cards_total.wins, 1);
  assert.equal(result.families.btts.clv.count, 1);
  assert.equal(result.families.btts.clv.average, 0.2);
  db.close();
});

test('does not turn missing corners or cards evidence into a settled loss', () => {
  const db = openDb(':memory:');
  fixture(db);
  db.prepare("INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score) VALUES ('fm_2', 1000001, '2026-12-05', '2026-12-05T13:00:00.000Z', 'ft_home', 'ft_away', 'finished', 0, 0)").run();
  importFootballMarketQuotes(db, {matchId: 'fm_2', capturedAt: '2026-12-05T12:00:00.000Z', quotes: [
    quote('corners_total', 'Over 7.5', 1.8, 7.5),
    quote('cards_total', 'Over 3.5', 1.8, 3.5),
  ]});
  const result = evaluateFootballMarketQuotes(db, {competition: 'Premier League', season: '2026/27'});
  assert.equal(result.families.corners_total.settled, 0);
  assert.equal(result.families.corners_total.skipped, 1);
  assert.equal(result.families.cards_total.settled, 0);
  assert.equal(result.families.cards_total.skipped, 1);
  db.close();
});

test('grades integer-line exact landings as pushes rather than under wins', () => {
  const db = openDb(':memory:');
  fixture(db);
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T11:00:00.000Z', quotes: [
    quote('total_goals', 'Over 3.0', 2.1, 3.0),
    quote('total_goals', 'Under 3.0', 1.75, 3.0),
  ]});
  const result = evaluateFootballMarketQuotes(db, {competition: 'Premier League', season: '2026/27', market: 'total_goals'});
  assert.equal(result.families.total_goals.settled, 2);
  assert.equal(result.families.total_goals.pushes, 2);
  assert.equal(result.families.total_goals.wins, 0);
  assert.equal(result.families.total_goals.losses, 0);
  assert.equal(result.families.total_goals.profit, 0);
  db.close();
});

test('supports N+ card thresholds and computes model-selected backtest results', () => {
  const db = openDb(':memory:');
  fixture(db);
  db.exec(`
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score)
      VALUES ('fm_prev', 1000001, '2026-11-28', '2026-11-28T12:00:00.000Z', 'ft_home', 'ft_away', 'finished', 3, 0);
    INSERT INTO football_match_team_stats (match_id, team_id, source, corners, yellow_cards, red_cards)
      VALUES ('fm_prev', 'ft_home', 'fixture', 6, 1, 0), ('fm_prev', 'ft_away', 'fixture', 3, 2, 0);
  `);
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T11:00:00.000Z', quotes: [
    quote('cards_total', '3+', 1.5, 3),
    quote('cards_total', '5+', 3.2, 5),
    quote('result', 'Home', 2.4),
    quote('result', 'Draw', 3.4),
    quote('result', 'Away', 3.1),
  ]});
  const result = evaluateFootballMarketQuotes(db, {competition: 'Premier League', season: '2026/27'});
  assert.equal(result.families.cards_total.settled, 2);
  assert.equal(result.families.cards_total.wins, 1);
  assert.equal(result.families.cards_total.losses, 1);
  assert.ok(result.modelSelected);
  assert.equal(result.modelSelected.families.result.selected, 1);
  assert.equal(result.modelSelected.families.result.wins, 1);
  db.close();
});
