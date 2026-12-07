'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {buildLiveDataset, seasonLabel, mostCommon} = require('../server/aggregate');
const {keysFor} = require('../server/keys');

// A complete football count set with every value zero, then overridden per test.
const fb = (over = {}) => Object.fromEntries(keysFor('football').map(k => [k, 0])) && {
  ...Object.fromEntries(keysFor('football').map(k => [k, 0])), apps: 1, min: 90, ...over,
};

const TEAMS = [{id: 'fbt-1', name: 'Alpha'}, {id: 'fbt-2', name: 'Beta'}, {id: 'fbt-3', name: 'Gamma'}];

function line(playerId, teamId, over = {}, extra = {}) {
  return {playerId, name: `Player ${playerId}`, teamId, pos: 'FW', rating: null, counts: fb(over), ...extra};
}

function build(matches, extra = {}) {
  return buildLiveDataset({sport: 'football', source: 'API-Football', season: '2026', teams: TEAMS, matches,
    syncedAt: '2026-11-20T00:00:00.000Z', ...extra});
}

const splitOf = (data, playerId, opponentId) =>
  data.splits.find(s => s.playerId === playerId && s.opponentId === opponentId);

test('splits add up each player\'s counts per opponent across matches', () => {
  const data = build([
    {id: 1, date: '2026-08-01', teams: ['fbt-1', 'fbt-2'], lines: [line('fb-7', 'fbt-1', {g: 2, sh: 3})]},
    {id: 2, date: '2026-08-08', teams: ['fbt-1', 'fbt-3'], lines: [line('fb-7', 'fbt-1', {g: 1, sh: 5})]},
    {id: 3, date: '2026-08-15', teams: ['fbt-2', 'fbt-1'], lines: [line('fb-7', 'fbt-1', {g: 4, sh: 1})]},
  ]);
  assert.equal(splitOf(data, 'fb-7', 'fbt-2').counts.g, 6);
  assert.equal(splitOf(data, 'fb-7', 'fbt-2').counts.sh, 4);
  assert.equal(splitOf(data, 'fb-7', 'fbt-3').counts.g, 1);
  assert.equal(splitOf(data, 'fb-7', 'fbt-2').counts.min, 180);
});

test('a null in any match makes that split null, not a partial sum', () => {
  const data = build([
    {id: 1, date: '2026-08-01', teams: ['fbt-1', 'fbt-2'], lines: [line('fb-7', 'fbt-1', {sob: null})]},
    {id: 2, date: '2026-08-08', teams: ['fbt-1', 'fbt-2'], lines: [line('fb-7', 'fbt-1', {sob: 3})]},
    {id: 3, date: '2026-08-15', teams: ['fbt-1', 'fbt-3'], lines: [line('fb-7', 'fbt-1', {sob: 2})]},
  ]);
  assert.equal(splitOf(data, 'fb-7', 'fbt-2').counts.sob, null);
  assert.equal(splitOf(data, 'fb-7', 'fbt-3').counts.sob, 2);
});

test('preserves authoritative basketball points when component counts disagree', () => {
  const data = buildLiveDataset({
    sport: 'basketball', source: 'flashscore-web', season: '2026/27',
    teams: [{id: 'bbt-1', name: 'Alpha'}, {id: 'bbt-2', name: 'Beta'}],
    matches: [{
      id: 'game-1', date: '2026-11-05', teams: ['bbt-1', 'bbt-2'],
      lines: [{
        playerId: 'bb-1', name: 'Player One', teamId: 'bbt-1', pos: 'SF', rating: null,
        points: 35,
        counts: {gp: 1, min: 36, fga: 18, fgm: 13, tpa: 2, tpm: 1, fta: 8, ftm: 6,
          reb: 8, ast: 4, stl: 1, blk: 0, tov: 1},
      }],
    }],
    syncedAt: '2026-11-20T00:00:00.000Z',
  });
  assert.equal(data.players.find(p => p.id === 'bb-1').points, 35);
  assert.equal(data.splits.find(s => s.playerId === 'bb-1').points, 35);
});

test('team games count only matches with player lines between two known teams', () => {
  const data = build([
    {id: 1, date: '2026-08-01', teams: ['fbt-1', 'fbt-2'], lines: [line('fb-7', 'fbt-1')]},
    {id: 2, date: '2026-08-08', teams: ['fbt-1', 'fbt-2'], lines: []},                        // no stats yet
    {id: 3, date: '2026-08-15', teams: ['fbt-1', 'fbt-9'], lines: [line('fb-7', 'fbt-1')]},   // unknown opponent
    {id: 4, date: '2026-08-22', teams: ['fbt-2', 'fbt-3'], lines: [line('fb-8', 'fbt-2')]},
  ], {finishedMatches: 4});
  const games = Object.fromEntries(data.teams.map(t => [t.id, t.games]));
  assert.deepEqual(games, {'fbt-1': 1, 'fbt-2': 2, 'fbt-3': 1});
  assert.deepEqual(data.coverage, {matches: 2, finished: 4});
});

test('a line for a team that is not in the match is skipped', () => {
  const data = build([
    {id: 1, date: '2026-08-01', teams: ['fbt-1', 'fbt-2'], lines: [line('fb-7', 'fbt-3'), line('fb-8', 'fbt-1')]},
  ]);
  assert.equal(data.players.some(p => p.id === 'fb-7'), false);
  assert.equal(data.players.some(p => p.id === 'fb-8'), true);
});

test('a moved player takes the team of their latest match', () => {
  const data = build([
    {id: 1, date: '2026-08-01', teams: ['fbt-1', 'fbt-2'], lines: [line('fb-7', 'fbt-1')]},
    {id: 2, date: '2026-10-01', teams: ['fbt-3', 'fbt-2'], lines: [line('fb-7', 'fbt-3')]},
    {id: 3, date: '2026-09-01', teams: ['fbt-1', 'fbt-2'], lines: [line('fb-7', 'fbt-1')]},
  ]);
  assert.equal(data.players.find(p => p.id === 'fb-7').teamId, 'fbt-3');
});

test('position is the most common one across matches', () => {
  const data = build([
    {id: 1, date: '2026-08-01', teams: ['fbt-1', 'fbt-2'], lines: [line('fb-7', 'fbt-1', {}, {pos: 'FW'})]},
    {id: 2, date: '2026-08-08', teams: ['fbt-1', 'fbt-2'], lines: [line('fb-7', 'fbt-1', {}, {pos: 'MF'})]},
    {id: 3, date: '2026-08-15', teams: ['fbt-1', 'fbt-2'], lines: [line('fb-7', 'fbt-1', {}, {pos: 'FW'})]},
  ]);
  assert.equal(data.players[0].pos, 'FW');
  assert.equal(mostCommon(new Map([['A', 1], ['B', 3]])), 'B');
});

test('form is the last five ratings, oldest first, and null with fewer than five', () => {
  const matchWithRating = (i, rating) => ({
    id: i, date: `2026-08-${String(i).padStart(2, '0')}`, teams: ['fbt-1', 'fbt-2'],
    lines: [line('fb-7', 'fbt-1', {}, {rating})],
  });
  const six = build([1, 2, 3, 4, 5, 6].map(i => matchWithRating(i, 5 + i / 10)));
  assert.deepEqual(six.players[0].form, [5.2, 5.3, 5.4, 5.5, 5.6]);
  const four = build([1, 2, 3, 4].map(i => matchWithRating(i, 6)));
  assert.equal(four.players[0].form, null);
});

test('ages come from the squad list; unknown ages stay null; trend is always null for live data', () => {
  const data = build([
    {id: 1, date: '2026-08-01', teams: ['fbt-1', 'fbt-2'], lines: [line('fb-7', 'fbt-1'), line('fb-8', 'fbt-2')]},
  ], {ages: {'fb-7': 24}});
  const p7 = data.players.find(p => p.id === 'fb-7');
  const p8 = data.players.find(p => p.id === 'fb-8');
  assert.equal(p7.age, 24);
  assert.equal(p8.age, null);
  assert.equal(p7.trend, null);
  assert.equal(p7.trendName, null);
});

test('season labels: a start year becomes a season range, other labels stay as they are', () => {
  assert.equal(seasonLabel('2026'), '2026/27');
  assert.equal(seasonLabel('2099'), '2099/00');
  assert.equal(seasonLabel('2025/26'), '2025/26');
});

test('teams with no matches get zero games and the output keeps every team', () => {
  const data = build([{id: 1, date: '2026-08-01', teams: ['fbt-1', 'fbt-2'], lines: [line('fb-7', 'fbt-1')]}]);
  assert.equal(data.teams.length, 3);
  assert.equal(data.teams.find(t => t.id === 'fbt-3').games, 0);
  assert.deepEqual(data.teams.map(t => t.idx), [0, 1, 2]);
});
