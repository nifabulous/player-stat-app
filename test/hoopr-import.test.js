'use strict';
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb, countPlayers, listHistoricalDatasets} = require('../server/db');
const {seedSample} = require('../server/seed');
const {fetchHoopRSeason} = require('../server/providers/hoopr');
const {importHoopRSeason} = require('../server/history');

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'hoopr-player-game-logs.csv'), 'utf8');

function fakeFetch(expectedUrl) {
  return async url => {
    assert.equal(url, expectedUrl);
    return {ok: true, status: 200, text: async () => fixture};
  };
}

test('fetches and imports a hoopR season without changing live basketball data', async () => {
  const url = 'https://github.com/sportsdataverse/sportsdataverse-data/releases/download/nba_stats_player_game_logs/player_game_logs_2025.csv';
  const fetchImpl = fakeFetch(url);
  const fetched = await fetchHoopRSeason({endingYear: 2025, fetchImpl});
  assert.equal(fetched.matches.length, 2);

  const db = openDb(':memory:');
  seedSample(db, 'basketball');
  const livePlayers = countPlayers(db, 'basketball');
  const result = await importHoopRSeason(db, {
    endingYear: 2025,
    fetchImpl,
    now: () => '2026-11-21T10:00:00.000Z',
  });
  assert.deepEqual(result, {
    id: 1,
    sport: 'basketball',
    source: 'hoopR-nba-stats',
    competition: 'NBA',
    season: '2024/25',
    importedAt: '2026-11-21T10:00:00.000Z',
    players: 2,
    matches: 2,
    coverage: {matches: 2, finished: 2},
  });
  assert.equal(countPlayers(db, 'basketball'), livePlayers);
  assert.equal(listHistoricalDatasets(db, 'basketball')[0].season, '2024/25');
});

test('fetchHoopRSeason returns a concise error for a failed release download', async () => {
  await assert.rejects(
    fetchHoopRSeason({endingYear: 2025, fetchImpl: async () => ({ok: false, status: 404, text: async () => 'not found'})}),
    /hoopR release returned HTTP 404/,
  );
});
