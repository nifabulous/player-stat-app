'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {getUpcomingFootballAvailability, getConfirmedFootballLineup, getTeamMatchAvailability} = require('../server/football-availability');

function fixtureDb() {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO football_competitions (id, name, country, kind) VALUES (?, ?, ?, ?)')
    .run('premier-league', 'Premier League', 'England', 'league');
  db.prepare('INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (?, ?, ?, ?)')
    .run(1000001, 'premier-league', '2026/27', 'split');
  db.prepare('INSERT INTO football_teams (id, name, country) VALUES (?, ?, ?)').run('team-home', 'Home FC', 'England');
  db.prepare('INSERT INTO football_teams (id, name, country) VALUES (?, ?, ?)').run('team-away', 'Away FC', 'England');
  db.prepare('INSERT INTO football_players (id, display_name, birth_date) VALUES (?, ?, ?)').run('player-1', 'Player One', null);
  db.prepare('INSERT INTO football_players (id, display_name, birth_date) VALUES (?, ?, ?)').run('player-2', 'Player Two', null);
  db.prepare('INSERT INTO football_players (id, display_name, birth_date) VALUES (?, ?, ?)').run('player-3', 'Player Three', null);
  const sourceId = db.prepare(`INSERT INTO football_source_ids
    (source, kind, source_id, entity_id, confidence, source_name, linked_at) VALUES ('fpl', ?, ?, ?, 'name', ?, ?)`);
  sourceId.run('team', '2026/27:1', 'team-home', 'Home FC', '2026-11-28T10:00:00.000Z');
  sourceId.run('team', '2026/27:2', 'team-away', 'Away FC', '2026-11-28T10:00:00.000Z');
  sourceId.run('player', '2026/27:101', 'player-1', 'Player One', '2026-11-28T10:00:00.000Z');
  sourceId.run('player', '2026/27:102', 'player-2', 'Player Two', '2026-11-28T10:00:00.000Z');
  sourceId.run('player', '2026/27:103', 'player-3', 'Player Three', '2026-11-28T10:00:00.000Z');
  const insert = db.prepare(`INSERT INTO football_player_status_snapshots
    (captured_at, source, season_label, source_player_id, player_id, team_source_id, status, news,
     chance_of_playing_next_round, chance_of_playing_this_round)
    VALUES (?, 'fpl', '2026/27', ?, ?, '1', ?, ?, ?, ?)`);
  insert.run('2026-11-28T10:00:00.000Z', '101', 'player-1', 'a', null, 100, 100);
  insert.run('2026-11-28T10:00:00.000Z', '102', 'player-2', 'd', 'Ankle', 25, 50);
  insert.run('2026-11-28T10:00:00.000Z', '103', 'player-3', 'i', 'Out', 0, 0);
  insert.run('2026-11-28T21:00:00.000Z', '102', 'player-2', 'a', null, 100, 100);
  db.prepare(`INSERT INTO football_matches
    (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, neutral_venue, status, home_score, away_score, lines_source, lineups_source)
    VALUES ('availability-match', 1000001, '2026-11-20', '2026-11-20T15:00:00.000Z', 'team-home', 'team-away', 0, 'finished', 2, 0, 'transfermarkt', 'transfermarkt')`).run();
  db.prepare(`INSERT INTO football_source_matches
    (source, source_match_id, match_id, season_id, season_label, match_date, kickoff_time,
     home_source_team_id, away_source_team_id, home_source_team_name, away_source_team_name,
     neutral_venue, home_score, away_score, status)
    VALUES ('transfermarkt', 'availability-match', 'availability-match', 1000001, '2026/27', '2026-11-20', '2026-11-20T15:00:00.000Z',
      '1', '2', 'Home FC', 'Away FC', 0, 2, 0, 'finished')`).run();
  db.prepare(`INSERT INTO football_lineups
    (match_id, source, source_player_id, player_id, source_team_id, team_id, role)
    VALUES ('availability-match', 'transfermarkt', '101', 'player-1', '1', 'team-home', 'starter')`).run();
  db.prepare('UPDATE football_matches SET lineups_observed_at = ? WHERE id = ?')
    .run('2026-11-20T14:00:00.000Z', 'availability-match');
  return db;
}

test('upcoming football availability uses the latest status at the cutoff and maps FPL probabilities', () => {
  const db = fixtureDb();
  const result = getUpcomingFootballAvailability(db, {
    seasonLabel: '2026/27',
    cutoffAt: '2026-11-28T20:00:00.000Z',
    teamIds: ['team-home'],
    now: '2026-11-28T22:00:00.000Z',
  });
  assert.equal(result.source, 'fpl');
  assert.equal(result.capturedAt, '2026-11-28T10:00:00.000Z');
  assert.equal(result.players.length, 3);
  assert.deepEqual(result.players.map(row => [row.playerId, row.status, row.chanceOfPlaying]), [
    ['player-1', 'available', 1],
    ['player-3', 'out', 0],
    ['player-2', 'questionable', 0.25],
  ]);
  assert.equal(result.players.find(row => row.playerId === 'player-1').expectedRole, 'starter-likely');
  assert.equal(result.players.find(row => row.playerId === 'player-1').historicalLineup.starterRate, 1);
  assert.equal(result.players.find(row => row.playerId === 'player-1').historicalLineup.lastObservedAt, '2026-11-20T15:00:00.000Z');
  assert.equal(result.players.find(row => row.playerId === 'player-1').starterStatus, 'likely');
  assert.deepEqual(result.coverage, {players: 3, available: 1, questionable: 1, out: 1, unknown: 0});
  db.close();
});

test('upcoming football availability is explicit when no snapshot exists', () => {
  const db = openDb(':memory:');
  const result = getUpcomingFootballAvailability(db, {
    seasonLabel: '2026/27', cutoffAt: '2026-11-28T20:00:00.000Z', now: '2026-11-28T22:00:00.000Z',
  });
  assert.equal(result.source, null);
  assert.equal(result.capturedAt, null);
  assert.deepEqual(result.players, []);
  assert.equal(result.coverage.players, 0);
  db.close();
});

test('confirmed football lineup exposes source, capture time, and roles at a point in time', () => {
  const db = fixtureDb();
  const result = getConfirmedFootballLineup(db, {
    matchId: 'availability-match', cutoffAt: '2026-11-20T15:00:00.000Z',
  });
  assert.equal(result.confirmed, true);
  assert.equal(result.source, 'transfermarkt');
  assert.equal(result.observedAt, '2026-11-20T14:00:00.000Z');
  assert.deepEqual(result.teams.home.starters.map(player => player.playerId), ['player-1']);
  assert.deepEqual(result.teams.away.starters, []);
  db.close();
});

test('multi-league team availability detects confirmed lineups and recent red-card suspensions without FPL', () => {
  const db = openDb(':memory:');
  const {importSourceSeason} = require('../server/football-linking');
  importSourceSeason(db, {
    source: 'flashscore', competition: 'La Liga', seasonLabel: '2026/27',
    matches: [
      {sourceMatchId: 'll-1', date: '2026-11-29', kickoffTime: '2026-11-29T18:00:00.000Z', status: 'finished',
        home: {sourceTeamId: 'll-home', name: 'Home CF', score: 1}, away: {sourceTeamId: 'll-away', name: 'Away CF', score: 0},
        lines: [{sourcePlayerId: 'll-p1', sourceTeamId: 'll-home', name: 'Red Carded', minutes: 60, stats: {red_cards: 1, yellow_cards: 0}}]},
      {sourceMatchId: 'll-2', date: '2026-12-06', kickoffTime: '2026-12-06T18:00:00.000Z', status: 'scheduled',
        home: {sourceTeamId: 'll-home', name: 'Home CF'}, away: {sourceTeamId: 'll-away', name: 'Away CF'},
        lineups: [{sourcePlayerId: 'll-p2', sourceTeamId: 'll-home', name: 'Starter Two', role: 'starter'}],
        lineupsObservedAt: '2026-12-06T17:00:00.000Z'},
    ],
  }, {now: () => '2026-12-06T17:15:00.000Z'});
  const upcoming = db.prepare("SELECT id, home_team_id AS homeTeamId FROM football_matches WHERE status = 'scheduled'").get();
  const preLineup = getTeamMatchAvailability(db, {matchId: upcoming.id, teamId: upcoming.homeTeamId, seasonLabel: '2026/27', cutoffAt: '2026-12-06T15:00:00.000Z'});
  assert.equal(preLineup.status, 'suspension-risk');
  assert.equal(preLineup.suspendedCount, 1);
  assert.equal(preLineup.lineupConfirmed, false);

  const postLineup = getTeamMatchAvailability(db, {matchId: upcoming.id, teamId: upcoming.homeTeamId, seasonLabel: '2026/27', cutoffAt: '2026-12-06T17:15:00.000Z'});
  assert.equal(postLineup.status, 'lineup-confirmed');
  assert.equal(postLineup.lineupConfirmed, true);
  assert.equal(postLineup.suspendedCount, 1);
  db.close();
});
