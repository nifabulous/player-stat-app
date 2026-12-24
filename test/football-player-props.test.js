'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {handleFootballRequest} = require('../server/football-route');
const {
  canonicalizeQuotePlayerName,
  parseQuoteProp,
  listFootballPlayerProps,
} = require('../server/football-player-props');

// Every fixture line needs the identity link a real import records when it creates the player.
const LINK_ALL_PLAYERS = `INSERT OR IGNORE INTO football_source_ids (source, kind, source_id, entity_id, confidence, linked_at)
  SELECT DISTINCT source, 'player', source_player_id, player_id, 'exact', '2026-10-01T00:00:00.000Z' FROM football_player_lines`;

function footballPropsFixture(db) {
  db.exec(`
    INSERT INTO football_competitions (id, name, country, kind) VALUES
      ('premier-league', 'Premier League', 'England', 'league');
    INSERT INTO football_seasons (id, competition_id, label, season_format, start_date, end_date) VALUES
      (1000001, 'premier-league', '2026/27', 'split', '2026-08-01', '2027-05-31');
    INSERT INTO football_import_runs (source, competition_id, season_label, started_at, finished_at, status) VALUES
      ('flashscore', 'premier-league', '2026/27', '2026-11-29T00:00:00.000Z', '2026-11-29T00:05:00.000Z', 'succeeded');
    INSERT INTO football_teams (id, name, country) VALUES
      ('ft-home', 'Arsenal', 'England'),
      ('ft-away', 'Chelsea', 'England');
    INSERT INTO football_players (id, display_name, birth_date) VALUES
      ('fp-saka', 'Bukayo Saka', '2001-09-05'),
      ('fp-sub', 'Ethan Nwaneri', '2007-03-21');
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score, result_observed_at) VALUES
      ('fm-1', 1000001, '2026-11-01', '2026-11-01T15:00:00.000Z', 'ft-home', 'ft-away', 'finished', 2, 1, '2026-11-01T17:30:00.000Z'),
      ('fm-2', 1000001, '2026-11-08', '2026-11-08T15:00:00.000Z', 'ft-home', 'ft-away', 'finished', 3, 1, '2026-11-08T17:30:00.000Z'),
      ('fm-3', 1000001, '2026-11-15', '2026-11-15T15:00:00.000Z', 'ft-home', 'ft-away', 'finished', 2, 0, '2026-11-15T17:30:00.000Z'),
      ('fm-4', 1000001, '2026-11-22', '2026-11-22T15:00:00.000Z', 'ft-home', 'ft-away', 'finished', 1, 0, '2026-11-22T17:30:00.000Z'),
      ('fm-up', 1000001, '2026-12-08', '2026-12-08T20:00:00.000Z', 'ft-home', 'ft-away', 'scheduled', NULL, NULL, NULL);
  `);
  const insertLine = db.prepare(`INSERT INTO football_player_lines
    (match_id, source, source_player_id, player_id, source_team_id, team_id, position, minutes, goals, assists, shots, shots_on_target, passes, tackles, fouls, yellow_cards, red_cards, xg, xa)
    VALUES (?, 'flashscore', ?, ?, 'st-h', 'ft-home', 'FW', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`);
  for (const id of ['fm-1', 'fm-2', 'fm-3', 'fm-4']) {
    insertLine.run(id, 'saka', 'fp-saka', 90, 1, 1, 4, 2, 35, 1, 1, 0, 0.7, 0.4);
    insertLine.run(id, 'nwan', 'fp-sub', 80, 1, 0, 3, 1, 25, 1, 1, 0, 0.5, 0.2);
  }
  db.exec(LINK_ALL_PLAYERS);
}

test('canonicalizes quote player names and extracts N+ or over/under prop thresholds', () => {
  const flipped = canonicalizeQuotePlayerName('De Roon, Marten (Roma) 1+');
  assert.equal(flipped.normalized, 'marten de roon');
  assert.equal(flipped.teamHint, 'roma');

  const accented = canonicalizeQuotePlayerName('Ødegaard, Martin (Arsenal)');
  assert.equal(accented.normalized, 'martin odegaard');

  assert.deepEqual(parseQuoteProp({selection: 'De Roon, Marten (Roma) 2+', line: null}), {side: 'over', threshold: 2});
  assert.deepEqual(parseQuoteProp({selection: 'Bakery Jatta (Hamburg)', line: null}), {side: 'over', threshold: 1});
  assert.deepEqual(parseQuoteProp({selection: 'Bukayo Saka Over 2.5', line: 2.5}), {side: 'over', threshold: 3});
  assert.deepEqual(parseQuoteProp({selection: 'Bukayo Saka Under 1.5', line: 1.5}), {side: 'under', threshold: 1});
});

test('projects live football props pre-cutoff and suppresses unused confirmed subs', () => {
  const db = openDb(':memory:');
  footballPropsFixture(db);
  const insertQuote = db.prepare(`INSERT INTO football_market_quotes
    (match_id, source, bookmaker, market, snapshot, quote_key, line, selection, odds, entity_type, entity_key, entity_name, captured_at)
    VALUES ('fm-up', 'sportybet', 'sportybet', ?, 'pre_close', ?, ?, ?, ?, 'player', ?, ?, ?)`);
  insertQuote.run('player_goals', 'k1', null, 'Saka, Bukayo (Arsenal) 1+', 3.2, '101', 'Saka, Bukayo (Arsenal)', '2026-12-08T19:00:00.000Z');
  insertQuote.run('player_shots_on_goal', 'k2', 2, 'Saka, Bukayo (Arsenal) 2+', 2.8, '101', 'Saka, Bukayo (Arsenal)', '2026-12-08T19:00:00.000Z');
  insertQuote.run('player_goals', 'k3', null, 'Nwaneri, Ethan (Arsenal) 1+', 4.0, '102', 'Nwaneri, Ethan (Arsenal)', '2026-12-08T19:00:00.000Z');
  insertQuote.run('player_goals', 'k4-late', null, 'Saka, Bukayo (Arsenal) 1+', 9.9, '101', 'Saka, Bukayo (Arsenal)', '2026-12-08T21:00:00.000Z');

  db.prepare(`UPDATE football_matches SET lineups_source = 'fixture', lineups_observed_at = '2026-12-08T19:05:00.000Z' WHERE id = 'fm-up'`).run();
  db.prepare(`INSERT INTO football_lineups (match_id, source, source_player_id, player_id, source_team_id, team_id, role)
    VALUES ('fm-up', 'fixture', 'saka', 'fp-saka', 'st-h', 'ft-home', 'starter'),
           ('fm-up', 'fixture', 'nwan', 'fp-sub', 'st-h', 'ft-home', 'sub_unused')`).run();

  const report = listFootballPlayerProps(db, {
    matchId: 'fm-up',
    cutoffAt: '2026-12-08T19:30:00.000Z',
  });
  assert.equal(report.matchedProps, 2);
  assert.equal(report.unmatchedQuotes, 0);
  const sakaGoals = report.props.find(p => p.playerId === 'fp-saka' && p.market === 'player_goals');
  assert.equal(sakaGoals.odds, 3.2);
  assert.equal(sakaGoals.lineupRole, 'starter');
  assert.ok(sakaGoals.modelProbability > 0.35);
  assert.ok(sakaGoals.edge > 0);
  // A positive model edge is still only a projection: the report offers no picks.
  assert.equal('recommendations' in report, false);
  assert.equal('recommendable' in sakaGoals, false);
  assert.equal(report.props.some(p => p.playerId === 'fp-sub'), false);
  db.close();
});

test('a player represented by two provider ids produces one set of props', () => {
  const db = openDb(':memory:');
  footballPropsFixture(db);
  db.exec(`
    INSERT INTO football_players (id, display_name, birth_date) VALUES ('fp-saka-fb', 'Bukayo Saka', '2001-09-05');
    INSERT INTO football_source_ids (source, kind, source_id, entity_id, confidence, linked_at) VALUES
      ('fbref', 'player', 'fb-saka', 'fp-saka-fb', 'exact', '2026-11-28T16:30:00.000Z');
    INSERT INTO football_import_runs (source, competition_id, season_label, started_at, finished_at, status) VALUES
      ('fbref', 'premier-league', '2026/27', '2026-11-28T16:00:00.000Z', '2026-11-28T16:30:00.000Z', 'succeeded');
    INSERT INTO football_player_lines (match_id, source, source_player_id, player_id, source_team_id, team_id, position, minutes, goals, assists, shots)
    VALUES ('fm-1', 'fbref', 'fb-saka', 'fp-saka-fb', 'st-h', 'ft-home', 'FW', 90, 1, 0, 3),
           ('fm-2', 'fbref', 'fb-saka', 'fp-saka-fb', 'st-h', 'ft-home', 'FW', 90, 0, 0, 2);
  `);
  db.exec(LINK_ALL_PLAYERS);
  const insertQuote = db.prepare(`INSERT INTO football_market_quotes
    (match_id, source, bookmaker, market, snapshot, quote_key, line, selection, odds, entity_type, entity_key, entity_name, captured_at)
    VALUES ('fm-up', 'sportybet', 'sportybet', ?, 'pre_close', ?, ?, ?, ?, 'player', '101', 'Saka, Bukayo (Arsenal)', '2026-12-08T19:00:00.000Z')`);
  insertQuote.run('player_goals', 'k1', null, 'Saka, Bukayo (Arsenal) 1+', 3.2);
  insertQuote.run('player_shots_on_goal', 'k2', 2, 'Saka, Bukayo (Arsenal) 2+', 2.8);
  const report = listFootballPlayerProps(db, {matchId: 'fm-up', cutoffAt: '2026-12-08T19:30:00.000Z'});
  assert.equal(report.matchedProps, 2);
  assert.equal(report.props.length, 2);
  assert.deepEqual(report.props.map(p => p.market).sort(), ['player_goals', 'player_shots_on_goal']);
  // Both quotes resolve to the same single player id, not one prop per provider id.
  assert.equal(new Set(report.props.map(p => p.playerId)).size, 1);
  db.close();
});

test('serves GET /api/football/player-props and rejects invalid query params', () => {
  const db = openDb(':memory:');
  footballPropsFixture(db);
  db.prepare(`INSERT INTO football_market_quotes
    (match_id, source, bookmaker, market, snapshot, quote_key, line, selection, odds, entity_type, entity_key, entity_name, captured_at)
    VALUES ('fm-up', 'sportybet', 'sportybet', 'player_shots', 'pre_close', 'k-shots', null, 'Saka, Bukayo (Arsenal) 2+', 1.85, 'player', '101', 'Saka, Bukayo (Arsenal)', '2026-12-08T18:00:00.000Z')`).run();

  const callRoute = query => {
    let reply = null;
    const url = new URL(`http://localhost/api/football/player-props${query}`);
    const handled = handleFootballRequest({
      db, url, memoByDbVersion: (_d, _k, fn) => fn(),
      send: (status, payload) => { reply = {status, payload}; return true; },
    });
    assert.equal(handled, true);
    return reply;
  };

  const ok = callRoute('?matchId=fm-up&market=player_shots&cutoff=2026-12-08T19:00:00.000Z');
  assert.equal(ok.status, 200);
  assert.equal(ok.payload.props.length, 1);
  assert.equal(ok.payload.props[0].playerId, 'fp-saka');
  assert.equal(ok.payload.props[0].threshold, 2);

  const badMarket = callRoute('?market=invalid_prop');
  assert.equal(badMarket.status, 400);
  db.close();
});

test('prefers recently active Last-First duplicate player row over stale First-Last historical row', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO football_competitions (id, name, country, kind) VALUES ('premier-league', 'Premier League', 'England', 'league');
    INSERT INTO football_seasons (id, competition_id, label, season_format, start_date, end_date) VALUES
      (1000001, 'premier-league', '2026/27', 'split', '2025-08-01', '2027-05-31');
    INSERT INTO football_import_runs (source, competition_id, season_label, started_at, finished_at, status) VALUES
      ('flashscore', 'premier-league', '2026/27', '2026-11-29T00:00:00.000Z', '2026-11-29T00:05:00.000Z', 'succeeded');
    INSERT INTO football_teams (id, name, country) VALUES
      ('ft-home', 'Aston Villa', 'England'),
      ('ft-away', 'PSG', 'France');
    INSERT INTO football_players (id, display_name, birth_date) VALUES
      ('fp-old', 'Aaron Wan-Bissaka', '1997-11-26'),
      ('fp-active', 'Wan-Bissaka Aaron', NULL);
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score, result_observed_at, lineups_source, lineups_observed_at) VALUES
      ('fm-old', 1000001, '2025-12-14', '2025-12-14T15:00:00.000Z', 'ft-home', 'ft-away', 'finished', 1, 1, '2025-12-14T17:30:00.000Z', NULL, NULL),
      ('fm-new-1', 1000001, '2026-10-17', '2026-10-17T15:00:00.000Z', 'ft-home', 'ft-away', 'finished', 2, 0, '2026-10-17T17:30:00.000Z', NULL, NULL),
      ('fm-new-2', 1000001, '2026-11-21', '2026-11-21T15:00:00.000Z', 'ft-home', 'ft-away', 'finished', 1, 0, '2026-11-21T17:30:00.000Z', NULL, NULL),
      ('fm-up', 1000001, '2026-12-08', '2026-12-08T20:00:00.000Z', 'ft-home', 'ft-away', 'scheduled', NULL, NULL, NULL, NULL, NULL);
    INSERT INTO football_player_lines
      (match_id, source, source_player_id, player_id, source_team_id, team_id, position, minutes, goals, assists, shots, shots_on_target, passes, tackles, fouls, yellow_cards, red_cards, xg, xa)
    VALUES
      ('fm-old', 'fbref', 'old-1', 'fp-old', 'st-h', 'ft-home', 'DF', 90, 0, 0, 0, 0, 65, 2, 1, 0, 0, 0, 0),
      ('fm-new-1', 'flashscore', 'new-1', 'fp-active', 'st-h', 'ft-home', 'DF', 90, 0, 0, 0, 0, 34, 1, 1, 0, 0, 0, 0),
      ('fm-new-2', 'flashscore', 'new-2', 'fp-active', 'st-h', 'ft-home', 'DF', 85, 0, 0, 0, 0, 32, 1, 0, 0, 0, 0, 0);
    INSERT INTO football_market_quotes
      (match_id, source, bookmaker, market, snapshot, quote_key, line, selection, odds, entity_type, entity_key, entity_name, captured_at)
    VALUES
      ('fm-up', 'sportybet', 'sportybet', 'player_passes', 'pre_close', 'k-wb', 55, 'Wan-Bissaka, Aaron (Aston Villa) 55+', 3.9, 'player', 'wb-1', 'Wan-Bissaka, Aaron (Aston Villa)', '2026-12-08T13:00:00.000Z');
  `);
  db.exec(LINK_ALL_PLAYERS);

  const report = listFootballPlayerProps(db, {matchId: 'fm-up', cutoffAt: '2026-12-08T14:00:00.000Z'});
  assert.equal(report.matchedProps, 1);
  assert.equal(report.props[0].playerId, 'fp-active');
  assert.equal(report.props[0].sampleMatches, 2);
  db.close();
});

test('does not rank duplicate player rows using lines imported or observed after the cutoff', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO football_competitions (id, name, country, kind) VALUES ('premier-league', 'Premier League', 'England', 'league');
    INSERT INTO football_seasons (id, competition_id, label, season_format, start_date, end_date) VALUES
      (1000001, 'premier-league', '2026/27', 'split', '2025-08-01', '2027-05-31');
    INSERT INTO football_import_runs (source, competition_id, season_label, started_at, finished_at, status) VALUES
      ('flashscore', 'premier-league', '2026/27', '2026-12-08T14:30:00.000Z', '2026-12-08T15:00:00.000Z', 'succeeded');
    INSERT INTO football_teams (id, name, country) VALUES
      ('ft-home', 'Aston Villa', 'England'),
      ('ft-away', 'PSG', 'France');
    INSERT INTO football_players (id, display_name, birth_date) VALUES
      ('fp-old', 'Aaron Wan-Bissaka', '1997-11-26'),
      ('fp-late', 'Wan-Bissaka Aaron', NULL);
    INSERT INTO football_import_runs (source, competition_id, season_label, started_at, finished_at, status) VALUES
      ('fbref', 'premier-league', '2026/27', '2026-11-28T16:00:00.000Z', '2026-11-28T16:30:00.000Z', 'succeeded');
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score, result_observed_at, lineups_source, lineups_observed_at) VALUES
      ('fm-old', 1000001, '2025-12-14', '2025-12-14T15:00:00.000Z', 'ft-home', 'ft-away', 'finished', 1, 1, '2025-12-14T17:30:00.000Z', NULL, NULL),
      ('fm-late-obs', 1000001, '2026-11-21', '2026-11-21T15:00:00.000Z', 'ft-home', 'ft-away', 'finished', 2, 0, '2026-12-08T16:00:00.000Z', NULL, NULL),
      ('fm-null-obs', 1000001, '2026-11-28', '2026-11-28T15:00:00.000Z', 'ft-home', 'ft-away', 'finished', 1, 0, NULL, NULL, NULL),
      ('fm-up', 1000001, '2026-12-08', '2026-12-08T20:00:00.000Z', 'ft-home', 'ft-away', 'scheduled', NULL, NULL, NULL, 'fixture', '2026-12-08T19:00:00.000Z');
    INSERT INTO football_player_lines
      (match_id, source, source_player_id, player_id, source_team_id, team_id, position, minutes, goals, assists, shots, shots_on_target, passes, tackles, fouls, yellow_cards, red_cards, xg, xa)
    VALUES
      ('fm-old', 'fbref', 'old-1', 'fp-old', 'st-h', 'ft-home', 'DF', 90, 0, 0, 0, 0, 65, 2, 1, 0, 0, 0, 0),
      ('fm-late-obs', 'flashscore', 'new-1', 'fp-late', 'st-h', 'ft-home', 'DF', 90, 0, 0, 0, 0, 34, 1, 1, 0, 0, 0, 0),
      ('fm-null-obs', 'flashscore', 'new-2', 'fp-late', 'st-h', 'ft-home', 'DF', 85, 0, 0, 0, 0, 32, 1, 0, 0, 0, 0, 0);
    INSERT INTO football_lineups (match_id, source, source_player_id, player_id, source_team_id, team_id, role)
      VALUES ('fm-up', 'fixture', 'new-lu', 'fp-late', 'st-h', 'ft-home', 'starter');
    INSERT INTO football_market_quotes
      (match_id, source, bookmaker, market, snapshot, quote_key, line, selection, odds, entity_type, entity_key, entity_name, captured_at)
    VALUES
      ('fm-up', 'sportybet', 'sportybet', 'player_passes', 'pre_close', 'k-wb', 55, 'Wan-Bissaka, Aaron (Aston Villa) 55+', 3.9, 'player', 'wb-1', 'Wan-Bissaka, Aaron (Aston Villa)', '2026-12-08T13:00:00.000Z');
  `);
  db.exec(LINK_ALL_PLAYERS);

  const preCutoff = listFootballPlayerProps(db, {matchId: 'fm-up', cutoffAt: '2026-12-08T14:00:00.000Z'});
  assert.equal(preCutoff.matchedProps, 1);
  assert.equal(preCutoff.props[0].playerId, 'fp-old');

  const postObs = listFootballPlayerProps(db, {matchId: 'fm-up', cutoffAt: '2026-12-08T17:00:00.000Z'});
  assert.equal(postObs.matchedProps, 1);
  assert.equal(postObs.props[0].playerId, 'fp-late');
  db.close();
});
