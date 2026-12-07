'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {listFootballMatches, footballMatchDetail, listFootballMatchDatasets} = require('../server/football-matches');

const line = (teamId, playerId, name, pos, counts) => ({playerId, name, teamId, pos, rating: null, counts});

const snapshot = {
  id: 7,
  sport: 'football',
  competition: 'Test League',
  season: '2024',
  source: 'fixture-source',
  data: {
    dataset: {teams: [{id: 't-home', name: 'Home FC'}, {id: 't-away', name: 'Away United'}]},
    matches: [
      {
        id: 'm-1',
        date: '2024-01-02',
        teams: ['t-home', 't-away'],
        lines: [
          line('t-home', 'p1', 'Ann Attack', 'FW', {min: 90, g: 2, a: 0, sh: 4, sot: 2, xgT: 12, pa: 20, pcomp: 15, tk: 0, ic: 0, fo: 1, off: 0, yc: 0, rc: 0, kp: 1}),
          line('t-home', 'p2', 'Bob Back', 'DF', {min: 90, g: 0, a: 1, sh: 0, sot: 0, xgT: 0, pa: 30, pcomp: 25, tk: 3, ic: 2, fo: 2, off: 0, yc: 1, rc: 0, kp: 0}),
          line('t-away', 'p3', 'Cy Keeper', 'GK', {min: 90, g: 0, a: 0, sh: 0, sot: 0, xgT: 0, pa: 10, pcomp: 6, tk: 0, ic: 0, fo: 0, off: 0, yc: 0, rc: 0, kp: 0}),
          line('t-away', 'p4', 'Dee Wing', 'FW', {min: 45, g: 1, a: 0, sh: 2, sot: 1, xgT: 3, pa: 10, pcomp: 6, tk: 1, ic: 0, fo: 0, off: 1, yc: 0, rc: 0, kp: 0}),
        ],
      },
      {
        // Teams listed away first: the first team in the pair is always the home side.
        id: 'm-0',
        date: '2023-12-30',
        teams: ['t-away', 't-home'],
        lines: [line('t-away', 'p3', 'Cy Keeper', 'GK', {min: 90, g: 0, a: 0, sh: 0, sot: 0, xgT: 0, pa: 10, pcomp: 6, tk: 0, ic: 0, fo: 0, off: 0, yc: 0, rc: 0, kp: 0})],
      },
      {id: 'm-empty', date: '2024-02-01', teams: ['t-home', 't-away'], lines: []},
      {id: 'm-scored-empty', date: '2024-02-15', teams: ['t-home', 't-away'], lines: [], score: {home: 3, away: 2}},
      {id: 'm-scheduled', date: '2024-04-01', status: 'scheduled', teams: ['t-home', 't-away'], lines: []},
      {
        // A line without pass counts makes pass completion unknown rather than a wrong percentage.
        id: 'm-gap',
        date: '2024-03-01',
        teams: ['t-home', 't-away'],
        lines: [line('t-home', 'p1', 'Ann Attack', 'FW', {min: 90, g: 1, sh: 1, sot: 0, xgT: 2})],
      },
    ],
  },
};

test('lists scored matches even when player stats are unavailable, newest first', () => {
  const list = listFootballMatches(snapshot);
  assert.deepEqual(list.dataset, {id: 7, sport: 'football', competition: 'Test League', season: '2024', source: 'fixture-source'});
  assert.deepEqual(list.matches.map(m => m.id), ['m-scheduled', 'm-gap', 'm-scored-empty', 'm-1', 'm-0']);
  assert.deepEqual(list.matches.find(m => m.id === 'm-scored-empty').goals, {home: 3, away: 2});
  const m1 = list.matches.find(m => m.id === 'm-1');
  assert.deepEqual(m1.home, {id: 't-home', name: 'Home FC'});
  assert.deepEqual(m1.away, {id: 't-away', name: 'Away United'});
  assert.deepEqual(m1.goals, {home: 2, away: 1});
  const m0 = list.matches.find(m => m.id === 'm-0');
  assert.deepEqual(m0.home, {id: 't-away', name: 'Away United'});
  // Only one side has player lines in this match, so the other side's goals are unknown, not zero.
  assert.deepEqual(m0.goals, {home: 0, away: null});
});

test('match detail sums team figures and converts stored xG back from x10', () => {
  const detail = footballMatchDetail(snapshot, 'm-1');
  const home = detail.match.home;
  assert.equal(home.goals, 2);
  assert.equal(home.figures.shots, 4);
  assert.equal(home.figures.shotsOnTarget, 2);
  assert.equal(home.figures.xg, 1.2);
  assert.equal(home.figures.passesCompleted, 40);
  assert.equal(home.figures.passesAttempted, 50);
  assert.equal(home.figures.passCompletion, 80);
  assert.equal(home.figures.tackles, 3);
  assert.equal(home.figures.yellowCards, 1);
  assert.equal(detail.match.away.figures.offsides, 1);
  assert.match(detail.goalsNote, /Own goals are not included/);
});

test('players are sorted by minutes, then name, and carry their own xG', () => {
  const detail = footballMatchDetail(snapshot, 'm-1');
  assert.deepEqual(detail.match.home.players.map(p => p.name), ['Ann Attack', 'Bob Back']);
  assert.equal(detail.match.home.players[0].xg, 1.2);
  assert.equal(detail.match.away.players[0].name, 'Cy Keeper');
});

test('a missing stat gives null, never a wrong percentage', () => {
  const detail = footballMatchDetail(snapshot, 'm-gap');
  assert.equal(detail.match.home.figures.passesAttempted, null);
  assert.equal(detail.match.home.figures.passCompletion, null);
  assert.equal(detail.match.home.figures.xg, 0.2);
});

test('unknown matches and unscored matches without player lines are not found', () => {
  assert.equal(footballMatchDetail(snapshot, 'nope'), null);
  assert.equal(footballMatchDetail(snapshot, 'm-empty'), null);
  assert.notEqual(footballMatchDetail(snapshot, 'm-scored-empty'), null);
  assert.deepEqual(footballMatchDetail(snapshot, 'm-scored-empty').match.home.players, []);
});

test('lists scheduled historical fixtures without inventing a score', () => {
  const list = listFootballMatches(snapshot);
  const fixture = list.matches.find(match => match.id === 'm-scheduled');
  assert.deepEqual(fixture, {
    id: 'm-scheduled', date: '2024-04-01', status: 'scheduled',
    home: {id: 't-home', name: 'Home FC'}, away: {id: 't-away', name: 'Away United'},
    goals: {home: null, away: null},
  });
  const detail = footballMatchDetail(snapshot, 'm-scheduled');
  assert.equal(detail.match.status, 'scheduled');
  assert.deepEqual(detail.match.home.players, []);
  assert.deepEqual(detail.match.home.figures, {
    goals: null, shots: null, shotsOnTarget: null, xg: null, passesCompleted: null,
    passesAttempted: null, passCompletion: null, tackles: null, interceptions: null,
    fouls: null, offsides: null, yellowCards: null, redCards: null, keyPasses: null,
  });
});

test('lists football datasets that carry match lines, using SQL counts', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE historical_datasets (id INTEGER PRIMARY KEY, sport TEXT, source TEXT, competition TEXT,
    season TEXT, imported_at TEXT, data TEXT)`);
  const insert = db.prepare('INSERT INTO historical_datasets (id, sport, source, competition, season, imported_at, data) VALUES (?, ?, ?, ?, ?, ?, ?)');
  insert.run(1, 'football', 'fbref-pannadata', 'Premier League', '2024', '2025-01-01', JSON.stringify({matches: [{id: 'a'}, {id: 'b'}]}));
  insert.run(2, 'football', 'statsbomb-open-data', 'FIFA World Cup', '2018', '2025-01-01', JSON.stringify({matches: []}));
  insert.run(3, 'basketball', 'hoopR-nba-stats', 'NBA', '2024/25', '2025-01-01', JSON.stringify({matches: [{id: 'c'}]}));
  insert.run(4, 'football', 'fbref-worldfootballR', 'La Liga', '2025', '2025-01-01', JSON.stringify({history: {}}));
  const rows = listFootballMatchDatasets(db);
  assert.deepEqual(rows.map(r => [r.id, r.matchCount]), [[1, 2]]);
});
