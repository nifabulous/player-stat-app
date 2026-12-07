'use strict';
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb, countPlayers, listHistoricalDatasets} = require('../server/db');
const {seedSample} = require('../server/seed');
const {fetchStatsBombDataset} = require('../server/providers/statsbomb');
const {importStatsBombDataset} = require('../server/history');
const {importStatsBombCanonical} = require('../server/import-statsbomb-canonical');

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'statsbomb-mini.json'), 'utf8'));

test('fetches and imports StatsBomb match details without changing live football data', async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(url);
    if (url.endsWith('/matches/43/3.json')) return {ok: true, status: 200, json: async () => fixture.matches};
    if (url.endsWith('/lineups/1.json')) return {ok: true, status: 200, json: async () => fixture.lineupsByMatch['1']};
    if (url.endsWith('/events/1.json')) return {ok: true, status: 200, json: async () => fixture.eventsByMatch['1']};
    throw new Error(`unexpected URL ${url}`);
  };
  const fetched = await fetchStatsBombDataset({competitionId: 43, seasonId: 3, fetchImpl});
  assert.equal(fetched.matches.length, 1);
  assert.ok(calls.some(url => url.endsWith('/lineups/1.json')));
  assert.ok(calls.some(url => url.endsWith('/events/1.json')));

  const db = openDb(':memory:');
  seedSample(db, 'football');
  const livePlayers = countPlayers(db, 'football');
  const result = await importStatsBombDataset(db, {competitionId: 43, seasonId: 3, fetchImpl, now: () => '2026-11-21T11:00:00.000Z'});
  assert.deepEqual(result, {
    id: 1,
    sport: 'football',
    source: 'statsbomb-open-data',
    competition: 'FIFA World Cup',
    season: '2018',
    importedAt: '2026-11-21T11:00:00.000Z',
    players: 2,
    matches: 1,
    coverage: {matches: 1, finished: 1},
  });
  assert.equal(countPlayers(db, 'football'), livePlayers);
  assert.equal(listHistoricalDatasets(db, 'football')[0].competition, 'FIFA World Cup');
});

test('StatsBomb download errors do not expose a raw response body', async () => {
  await assert.rejects(
    fetchStatsBombDataset({competitionId: 43, seasonId: 3, fetchImpl: async () => ({ok: false, status: 404, text: async () => 'private payload'})}),
    error => /StatsBomb download failed.*HTTP 404/.test(error.message) && !error.message.includes('private payload'),
  );
});

test('canonical StatsBomb import writes match lines, lineups, and measured NULLs', async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(url);
    if (url.endsWith('/matches/43/3.json')) return {ok: true, status: 200, json: async () => [{...fixture.matches[0], home_score: 2, away_score: 1}]};
    if (url.endsWith('/lineups/1.json')) return {ok: true, status: 200, json: async () => fixture.lineupsByMatch['1']};
    if (url.endsWith('/events/1.json')) return {ok: true, status: 200, json: async () => fixture.eventsByMatch['1']};
    throw new Error(`unexpected URL ${url}`);
  };
  const db = openDb(':memory:');
  const result = await importStatsBombCanonical(db, {competitionId: 43, seasonId: 3, fetchImpl, now: () => '2026-11-28T12:00:00.000Z'});
  assert.equal(result.source, 'statsbomb');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 1);
  assert.deepEqual({...db.prepare('SELECT home_score AS h, away_score AS a FROM football_matches').get()}, {h: 2, a: 1});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_player_lines').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_lineups').get().n, 2);
  const keeper = db.prepare("SELECT shots_on_target_faced AS sotf, xgot_faced AS xgot, saves FROM football_player_lines WHERE source_player_id = 'sb-player-101'").get();
  assert.deepEqual({...keeper}, {sotf: null, xgot: null, saves: 1});
  assert.equal(calls.length, 3);
  db.close();
});
