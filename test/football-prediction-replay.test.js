'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const linking = require('../server/football-linking');
const {replayFootballSeason} = require('../server/football-prediction-replay');
const {parseReplayArgs} = require('../server/replay-football-predictions');

const NOW = () => '2026-11-28T12:00:00.000Z';

test('football replay CLI keeps the date window and point-in-time options explicit', () => {
  const options = parseReplayArgs(['--competition', 'Premier League', '--from-season', '2021', '--to-season=2025',
    '--from', '2025-08-01T00:00:00Z', '--lead-time-minutes=90', '--rolling-window', '10', '--replace']);
  assert.equal(options.competition, 'Premier League');
  assert.equal(options.fromSeason, 2021);
  assert.equal(options.toSeason, 2025);
  assert.equal(options.leadTimeMinutes, 90);
  assert.equal(options.rollingWindow, 10);
  assert.equal(options.replaceExisting, true);
  assert.throws(() => parseReplayArgs(['--to-season', '2019']), /--to-season must not be earlier/);
});

function importFixture(db) {
  return linking.importSourceSeason(db, {
    source: 'transfermarkt', competition: 'Premier League', seasonLabel: '2026/27', matches: [
      {sourceMatchId: 'm1', date: '2026-08-01', status: 'finished',
        home: {sourceTeamId: 'home', name: 'Home FC', score: 2},
        away: {sourceTeamId: 'away', name: 'Away FC', score: 0},
        lines: [{sourcePlayerId: 'p1', sourceTeamId: 'home', name: 'Player One', minutes: 90,
          stats: {goals: 1, assists: 0, shots: 3, rating: 7.5}}],
        lineups: [{sourcePlayerId: 'p1', sourceTeamId: 'home', name: 'Player One', role: 'starter'}]},
      {sourceMatchId: 'm2', date: '2026-08-08', status: 'finished',
        home: {sourceTeamId: 'away', name: 'Away FC', score: 1},
        away: {sourceTeamId: 'home', name: 'Home FC', score: 1},
        lines: [{sourcePlayerId: 'p1', sourceTeamId: 'home', name: 'Player One', minutes: 75,
          stats: {goals: 0, assists: 1, shots: 2, rating: 7}}],
        lineups: [{sourcePlayerId: 'p1', sourceTeamId: 'home', name: 'Player One', role: 'sub_used'}]},
      {sourceMatchId: 'm3', date: '2026-08-15', status: 'finished',
        home: {sourceTeamId: 'home', name: 'Home FC', score: 0},
        away: {sourceTeamId: 'away', name: 'Away FC', score: 3},
        lines: [{sourcePlayerId: 'p1', sourceTeamId: 'home', name: 'Player One', minutes: 90,
          stats: {goals: 2, assists: 0, shots: 4, rating: 8}}],
        lineups: [{sourcePlayerId: 'p1', sourceTeamId: 'home', name: 'Player One', role: 'starter'}]},
    ],
  }, {now: NOW});
}

test('football replay builds point-in-time player and team features without target leakage', () => {
  const db = openDb(':memory:');
  importFixture(db);
  const rows = replayFootballSeason(db, {competition: 'Premier League', season: '2026/27'});
  assert.equal(rows.length, 3);
  assert.equal(rows[0].sport, 'football');
  assert.equal(rows[0].featureSnapshot.player.priorAppearances, 0);
  assert.equal(rows[1].featureSnapshot.player.priorAppearances, 1);
  assert.equal(rows[1].featureSnapshot.player.priorLineupApps, 1);
  assert.equal(rows[1].featureSnapshot.player.priorStarts, 1);
  assert.equal(rows[1].featureSnapshot.player.priorUnused, 0);
  assert.equal(rows[1].featureSnapshot.player.lastLineupRole, 'starter');
  assert.equal(rows[1].featureSnapshot.player.last5.goals, 1);
  assert.equal(rows[1].featureSnapshot.team.priorMatches, 1);
  assert.equal(rows[1].featureSnapshot.team.priorGoalsFor, 2);
  assert.equal(rows[1].featureSnapshot.opponent.priorGoalsAgainst, 2);
  assert.equal(rows[1].target.goals, 0);
  assert.ok(Date.parse(rows[1].cutoffAt) < Date.parse(rows[1].scheduledAt));
  db.close();
});

test('football replay bridges lineup availability when providers use different player ids', () => {
  const db = openDb(':memory:');
  importFixture(db);
  db.prepare('INSERT INTO football_players (id, display_name, birth_date) VALUES (?, ?, ?)')
    .run('fp_lineup_provider', 'Player One', null);
  db.prepare('UPDATE football_lineups SET player_id = ? WHERE source = ?')
    .run('fp_lineup_provider', 'transfermarkt');
  const rows = replayFootballSeason(db, {competition: 'Premier League', season: '2026/27'});
  assert.equal(rows[1].featureSnapshot.player.priorLineupApps, 1);
  assert.equal(rows[1].featureSnapshot.player.priorStarts, 1);
  assert.equal(rows[1].featureSnapshot.player.lastLineupRole, 'starter');
  db.close();
});

test('football replay uses earlier rows as warm-up but only emits the requested date window', () => {
  const db = openDb(':memory:');
  importFixture(db);
  const rows = replayFootballSeason(db, {competition: 'Premier League', season: '2026/27', from: '2026-08-15T00:00:00.000Z'});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].featureSnapshot.player.priorAppearances, 2);
  assert.equal(rows[0].sourceMatchId, 'm3');
  db.close();
});
