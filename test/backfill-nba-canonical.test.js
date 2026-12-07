'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb, replaceHistoricalDataset, readHistoricalDataset} = require('../server/db');
const {batchFromHistoricalSnapshot, backfillNbaHistory} = require('../server/backfill-nba-canonical');

function snapshot() {
  return {
    id: 49, source: 'flashscore-web', season: '2026/27', sport: 'basketball',
    data: {dataset: {teams: [{id: 'fs-t1', name: 'Home Team'}, {id: 'fs-t2', name: 'Away Team'}]}, matches: [{id: 'fs-g1', date: '2026-11-24T00:00:00.000Z', teams: ['fs-t1', 'fs-t2'], score: {home: 20, away: 18}, lines: [
      {playerId: 'fs-p1', name: 'Home Player', teamId: 'fs-t1', pos: 'SF', points: 20, counts: {gp: 1, min: 30, fga: 10, fgm: 7, tpa: 3, tpm: 2, fta: 4, ftm: 4, reb: 5, ast: 4, stl: 1, blk: 0, tov: 2}},
      {playerId: 'fs-p2', name: 'Away Player', teamId: 'fs-t2', pos: 'SF', points: 18, counts: {gp: 1, min: 30, fga: 10, fgm: 6, tpa: 2, tpm: 1, fta: 5, ftm: 4, reb: 6, ast: 3, stl: 0, blk: 1, tov: 2}},
    ]}]},
  };
}

test('converts historical matches and discards legacy SF placeholders', () => {
  const batch = batchFromHistoricalSnapshot(snapshot());
  assert.equal(batch.provider, 'flashscore-web');
  assert.equal(batch.games[0].playerLines[0].rawPosition, null);
  assert.equal(batch.games[0].homeScore, 20);
});

test('backfills a historical snapshot idempotently while preserving the source row', () => {
  const db = openDb(':memory:');
  const input = snapshot();
  replaceHistoricalDataset(db, {sport: 'basketball', source: input.source, competition: 'NBA', season: input.season, importedAt: '2026-11-24T09:00:00.000Z', data: {history: {players: 2, matches: 1}, dataset: input.data.dataset, matches: input.data.matches}});
  const first = backfillNbaHistory(db, {now: '2026-11-24T10:00:00.000Z'});
  assert.equal(first[0].status, 'succeeded');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM games').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM historical_datasets').get().n, 1);
  const second = backfillNbaHistory(db, {now: '2026-11-24T11:00:00.000Z'});
  assert.equal(second[0].canonicalGamesChanged, 0);
  db.close();
});

test('dry-run backfill closes its import run without promoting rows', () => {
  const db = openDb(':memory:');
  const input = snapshot();
  replaceHistoricalDataset(db, {sport: 'basketball', source: input.source, competition: 'NBA', season: input.season, importedAt: '2026-11-24T09:00:00.000Z', data: {history: {players: 2, matches: 1}, dataset: input.data.dataset, matches: input.data.matches}});
  const result = backfillNbaHistory(db, {dryRun: true, now: '2026-11-24T10:00:00.000Z'});
  assert.equal(result[0].status, 'dry-run');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM games').get().n, 0);
  assert.equal(db.prepare('SELECT status FROM import_runs').get().status, 'succeeded');
  db.close();
});
