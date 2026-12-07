'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb, replaceHistoricalDataset} = require('../server/db');
const {loadHistoricalPriors, lookupHistoricalPrior, previousSeasonLabel} = require('../server/prediction-history');

test('derives the previous cross-year NBA season label', () => {
  assert.equal(previousSeasonLabel('2026/27'), '2025/26');
  assert.equal(previousSeasonLabel('not-a-season'), null);
});

test('aggregates raw prior-season games into per-minute player rates', () => {
  const db = openDb(':memory:');
  replaceHistoricalDataset(db, {
    sport: 'basketball',
    source: 'hoopR-nba-stats',
    competition: 'NBA',
    season: '2025/26',
    importedAt: '2026-11-26T09:00:00.000Z',
    data: {
      history: {source: 'hoopR-nba-stats', competition: 'NBA', season: '2025/26', players: 1, matches: 2},
      dataset: {
        source: 'hoopR-nba-stats',
        season: '2025/26',
        teams: [{id: 'prior-team-a', name: 'Prior Team'}, {id: 'prior-team-b', name: 'Prior Opponent'}],
        players: [{id: 'prior-player', name: 'Prior Player', teamId: 'prior-team-a'}],
        splits: [],
      },
      matches: [
        {id: 'prior-game-1', date: '2026-01-01T00:00:00.000Z', teams: ['prior-team-a', 'prior-team-b'], lines: [
          {playerId: 'prior-player', name: 'Prior Player', teamId: 'prior-team-a', points: 20, counts: {min: 20, reb: 10, ast: 4, tpm: 2}},
        ]},
        {id: 'prior-game-2', date: '2026-01-03T00:00:00.000Z', teams: ['prior-team-a', 'prior-team-b'], lines: [
          {playerId: 'prior-player', name: 'Prior Player', teamId: 'prior-team-a', points: 10, counts: {min: 10, reb: 5, ast: 2, tpm: 1}},
        ]},
      ],
    },
  });

  const priors = loadHistoricalPriors(db, {season: '2025/26'});
  const prior = lookupHistoricalPrior(priors, {playerName: 'Prior Player', teamName: 'Prior Team'});
  assert.equal(prior.games, 2);
  assert.equal(prior.minutesPerGame, 15);
  assert.equal(prior.rates.points, 1);
  assert.equal(prior.rates.rebounds, 0.5);
  assert.equal(prior.rates.assists, 0.2);
  assert.equal(prior.rates.threes, 0.1);
  assert.equal(prior.teamMatched, true);
  db.close();
});

test('returns no prior when the isolated snapshot has no raw matches', () => {
  const db = openDb(':memory:');
  replaceHistoricalDataset(db, {
    sport: 'basketball', source: 'hoopR-nba-stats', competition: 'NBA', season: '2025/26',
    importedAt: '2026-11-26T09:00:00.000Z',
    data: {history: {players: 0, matches: 0}, dataset: {teams: [], players: [], splits: []}},
  });
  const priors = loadHistoricalPriors(db, {season: '2025/26'});
  assert.equal(lookupHistoricalPrior(priors, {playerName: 'Missing Player', teamName: 'No Team'}), null);
  db.close();
});
