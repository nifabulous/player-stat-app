'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {normalizeTeamName, teamNamesMatch} = require('../server/basketball/team-matching');
const {buildBasketballIdentityReport} = require('../server/basketball/identity-reconcile');

test('normalizes NBA city aliases so LA Clippers matches Los Angeles Clippers', () => {
  assert.equal(normalizeTeamName('LA Clippers', {league: 'NBA'}), normalizeTeamName('Los Angeles Clippers', {league: 'NBA'}));
  assert.equal(teamNamesMatch('LA Clippers', 'Los Angeles Clippers', {league: 'NBA'}), true);
  assert.equal(teamNamesMatch('NY Knicks', 'New York Knicks', {league: 'NBA'}), true);
  assert.equal(teamNamesMatch('NO Pelicans', 'New Orleans Pelicans', {league: 'NBA'}), true);
  assert.equal(teamNamesMatch('GS Warriors', 'Golden State Warriors', {league: 'NBA'}), true);
  assert.equal(teamNamesMatch('SA Spurs', 'San Antonio Spurs', {league: 'NBA'}), true);
  assert.equal(teamNamesMatch('OKC Thunder', 'Oklahoma City Thunder', {league: 'NBA'}), true);
  assert.equal(normalizeTeamName('LAC', {league: 'EuroLeague'}), 'lac', 'NBA aliases must not apply outside NBA');
  assert.equal(normalizeTeamName('La Laguna Tenerife', {league: 'EuroLeague'}), 'la laguna tenerife');
});

test('identity report flags duplicate teams, duplicate games, quarantined conflicts, and duplicate players', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('t-lac-1', 'basketball', 'NBA', 'LA Clippers', 1),
      ('t-lac-2', 'basketball', 'NBA', 'Los Angeles Clippers', 1),
      ('t-den', 'basketball', 'NBA', 'Denver Nuggets', 1),
      ('t-cha', 'basketball', 'NBA', 'Charlotte Hornets', 1),
      ('t-phi', 'basketball', 'NBA', 'Philadelphia 76ers', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES
      ('g-lac-espn', 'basketball', 'NBA', '2026/27', '2026-12-22T03:30:00.000Z', 'scheduled', 't-lac-2', 't-den', NULL, NULL, 'espn-schedule', '2026-12-21T20:00:00.000Z'),
      ('g-lac-sb', 'basketball', 'NBA', '2026/27', '2026-12-22T03:30:00.000Z', 'scheduled', 't-lac-1', 't-den', NULL, NULL, 'sportybet', '2026-12-21T20:00:00.000Z'),
      ('g-cha-1', 'basketball', 'NBA', '2026/27', '2026-12-22T00:00:00.000Z', 'final', 't-cha', 't-phi', 110, 102, 'espn-schedule', '2026-12-22T03:00:00.000Z'),
      ('g-cha-2', 'basketball', 'NBA', '2026/27', '2026-12-22T00:00:00.000Z', 'final', 't-cha', 't-phi', 109, 102, 'sportybet', '2026-12-22T03:00:00.000Z');
    INSERT INTO canonical_players (id, sport, display_name, preferred_name, created_at) VALUES
      ('p-1', 'basketball', 'Jalen Williams', 'Jalen Williams', '2026-10-01T00:00:00.000Z'),
      ('p-2', 'basketball', 'Jalen Williams', 'Jalen Williams', '2026-10-02T00:00:00.000Z');
  `);

  const report = buildBasketballIdentityReport(db, {league: 'NBA', season: '2026/27'});
  assert.equal(report.summary.duplicateTeamGroups, 1);
  assert.equal(report.duplicateTeams[0].normalizedName, 'los angeles clippers');
  assert.equal(report.summary.duplicateGameGroups, 2);
  assert.equal(report.summary.quarantinedGameGroups, 1);
  assert.equal(report.quarantinedGames[0].reason, 'conflicting-scores');
  assert.equal(report.summary.duplicatePlayerGroups, 1);
  assert.equal(report.duplicatePlayers[0].normalizedName, 'jalen williams');
  db.close();
});

test('reports overlapping 6-hour fixture pairs without transitively merging a 10-hour span', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('t-h', 'basketball', 'NBA', 'Boston Celtics', 1),
      ('t-a', 'basketball', 'NBA', 'Miami Heat', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
      ('g-0', 'basketball', 'NBA', '2026/27', '2026-12-22T00:00:00.000Z', 'scheduled', 't-h', 't-a', 'a', '2026-12-21T20:00:00.000Z'),
      ('g-5', 'basketball', 'NBA', '2026/27', '2026-12-22T05:00:00.000Z', 'scheduled', 't-h', 't-a', 'b', '2026-12-21T20:00:00.000Z'),
      ('g-10', 'basketball', 'NBA', '2026/27', '2026-12-22T10:00:00.000Z', 'scheduled', 't-h', 't-a', 'c', '2026-12-21T20:00:00.000Z');
  `);
  const report = buildBasketballIdentityReport(db, {league: 'NBA', season: '2026/27'});
  assert.equal(report.summary.duplicateGameGroups, 2, 'should report (00:00, 05:00) and (05:00, 10:00) separately');
  assert.equal(report.summary.quarantinedGameGroups, 2);
  assert.equal(report.quarantinedGames[0].reason, 'overlapping-candidates');
  assert.ok(report.duplicateGames.every(g => g.count === 2));
  db.close();
});
