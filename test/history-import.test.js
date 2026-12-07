'use strict';
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb, readHistoricalDataset} = require('../server/db');
const {HistoryImportError, validateHistoricalInput, importHistoricalDataset} = require('../server/history');

const fixturePath = path.join(__dirname, 'fixtures', 'historical-football.json');
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

test('imports a normalized historical snapshot with provenance and aggregate data', () => {
  const db = openDb(':memory:');
  const result = importHistoricalDataset(db, fixture, {now: () => '2026-11-20T13:00:00.000Z'});

  assert.deepEqual(result, {
    id: 1,
    sport: 'football',
    source: 'statsbomb-open-data',
    competition: 'Demo Competition',
    season: '2019',
    importedAt: '2026-11-20T13:00:00.000Z',
    players: 2,
    matches: 1,
    coverage: {matches: 1, finished: 1},
  });
  const stored = readHistoricalDataset(db, 1);
  assert.deepEqual(stored.data.history, {
    source: 'statsbomb-open-data',
    competition: 'Demo Competition',
    season: '2019',
    players: 2,
    matches: 1,
  });
  assert.equal(stored.data.dataset.season, '2019/20');
  assert.equal(stored.data.dataset.players[0].age, 24);
});

test('re-importing an exact provenance key replaces its snapshot without creating a second row', () => {
  const db = openDb(':memory:');
  const first = importHistoricalDataset(db, fixture, {now: () => '2026-11-20T13:00:00.000Z'});
  const changed = structuredClone(fixture);
  changed.matches[0].lines[0].counts.g = 0;
  const second = importHistoricalDataset(db, changed, {now: () => '2026-11-20T14:00:00.000Z'});
  assert.equal(second.id, first.id);
  assert.equal(readHistoricalDataset(db, first.id).data.dataset.splits[0].counts.g, 0);
});

test('rejects missing provenance, unknown sports, malformed records, and unknown count keys', () => {
  const cases = [
    ['missing source', {...fixture, source: ''}, /source is required/],
    ['unknown sport', {...fixture, sport: 'cricket'}, /sport must be football or basketball/],
    ['bad team', {...fixture, teams: [{id: 't1', name: 'North'}]}, /teams must contain at least two/],
    ['bad match team', {...fixture, matches: [{...fixture.matches[0], teams: ['t1', 'missing']}]}, /unknown team/],
    ['unknown count', (() => {
      const value = structuredClone(fixture);
      value.matches[0].lines[0].counts.extra = 1;
      return value;
    })(), /unknown count key/],
  ];
  for (const [label, input, pattern] of cases) {
    assert.throws(() => validateHistoricalInput(input), error => {
      assert.equal(error instanceof HistoryImportError, true, label);
      assert.match(error.message, pattern, label);
      return true;
    });
  }
});

test('preserves scheduled and finished status on historical match rows', () => {
  const scheduled = structuredClone(fixture);
  scheduled.matches = [{...scheduled.matches[0], status: 'scheduled', score: undefined, lines: []}];
  const normalized = validateHistoricalInput(scheduled);
  assert.equal(normalized.matches[0].status, 'scheduled');

  const finished = structuredClone(fixture);
  finished.matches[0].status = 'finished';
  const db = openDb(':memory:');
  const result = importHistoricalDataset(db, finished, {now: () => '2026-11-20T15:00:00.000Z'});
  assert.equal(readHistoricalDataset(db, result.id).data.matches[0].status, 'finished');
  db.close();
});
