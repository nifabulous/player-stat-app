'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  openDb,
  replaceHistoricalDataset,
  listHistoricalDatasets,
  readHistoricalDataset,
  countPlayers,
  readSport,
} = require('../server/db');

function snapshot(source, season, players = 2, matches = 3) {
  return {
    history: {players, matches},
    dataset: {source, season, players: Array.from({length: players}, (_, i) => ({id: `p${i}`}))},
  };
}

test('historical snapshots are isolated, replace by provenance, and can be read back', () => {
  const db = openDb(':memory:');

  const first = replaceHistoricalDataset(db, {
    sport: 'football',
    source: 'statsbomb-open-data',
    competition: 'Demo Cup',
    season: '2019',
    importedAt: '2026-11-20T10:00:00.000Z',
    data: snapshot('statsbomb-open-data', '2019'),
  });
  assert.equal(first.id, 1);

  const replacement = replaceHistoricalDataset(db, {
    sport: 'football',
    source: 'statsbomb-open-data',
    competition: 'Demo Cup',
    season: '2019',
    importedAt: '2026-11-20T11:00:00.000Z',
    data: snapshot('statsbomb-open-data', '2019', 1, 4),
  });
  assert.equal(replacement.id, first.id);

  const basketball = replaceHistoricalDataset(db, {
    sport: 'basketball',
    source: 'hoopR',
    competition: 'Demo League',
    season: '2020',
    importedAt: '2026-11-20T12:00:00.000Z',
    data: snapshot('hoopR', '2020', 4, 5),
  });

  assert.equal(basketball.id, 2);
  assert.deepEqual(listHistoricalDatasets(db), [
    {
      id: 1,
      sport: 'football',
      source: 'statsbomb-open-data',
      competition: 'Demo Cup',
      season: '2019',
      importedAt: '2026-11-20T11:00:00.000Z',
      players: 1,
      matches: 4,
    },
    {
      id: 2,
      sport: 'basketball',
      source: 'hoopR',
      competition: 'Demo League',
      season: '2020',
      importedAt: '2026-11-20T12:00:00.000Z',
      players: 4,
      matches: 5,
    },
  ]);
  assert.equal(listHistoricalDatasets(db, 'football').length, 1);
  assert.equal(listHistoricalDatasets(db, 'cricket').length, 0);
  assert.deepEqual(readHistoricalDataset(db, first.id), {
    id: 1,
    sport: 'football',
    source: 'statsbomb-open-data',
    competition: 'Demo Cup',
    season: '2019',
    importedAt: '2026-11-20T11:00:00.000Z',
    data: snapshot('statsbomb-open-data', '2019', 1, 4),
  });
  assert.equal(readHistoricalDataset(db, 999), null);
  assert.equal(countPlayers(db, 'football'), 0);
  assert.deepEqual(readSport(db, 'football').teams, []);
});
