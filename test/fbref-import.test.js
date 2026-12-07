'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openDb, countPlayers, readHistoricalDataset} = require('../server/db');
const {importFbrefDataset} = require('../server/history');
const fixture = require('./fixtures/fbref-mini.json');

function csv(rows) {
  const headers = [...new Set(rows.flatMap(row => Object.keys(row)))];
  const quote = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return [headers.join(','), ...rows.map(row => headers.map(header => quote(row[header])).join(','))].join('\n');
}

test('fetches FBref release tables and imports an isolated historical snapshot', async () => {
  const db = openDb(':memory:');
  const urls = [];
  const fetchImpl = async url => {
    urls.push(url);
    const type = ['summary', 'passing', 'defense', 'misc', 'keeper'].find(name => url.includes(`_${name}_player_`));
    return {
      ok: true,
      status: 200,
      text: async () => csv((fixture.rowsByType[type] || []).map(row => ({...row, Season_End_Year: fixture.seasonEndYear}))),
    };
  };
  const result = await importFbrefDataset(db, {
    country: fixture.country,
    tier: fixture.tier,
    seasonEndYear: fixture.seasonEndYear,
    competition: fixture.competition,
    fetchImpl,
    now: () => '2026-11-22T00:00:00.000Z',
  });

  assert.equal(urls.length, 5);
  assert.equal(result.source, 'fbref-worldfootballR');
  assert.equal(result.competition, 'Premier League');
  assert.equal(result.season, '2025');
  assert.equal(result.players, 2);
  assert.equal(result.matches, 1);
  assert.equal(countPlayers(db, 'football'), 0);
  const stored = readHistoricalDataset(db, result.id);
  assert.equal(stored.data.dataset.players.length, 2);
  db.close();
});

test('FBref download errors do not expose a response body', async () => {
  const db = openDb(':memory:');
  await assert.rejects(
    () => importFbrefDataset(db, {
      country: 'ENG', tier: '1st', seasonEndYear: 2025,
      fetchImpl: async () => ({ok: false, status: 403, text: async () => 'private response body'}),
    }),
    error => error.message === 'FBref download returned HTTP 403' && !error.message.includes('private'),
  );
  db.close();
});

test('imports FBref CSVs from a local worldfootballR backfill directory', async () => {
  const db = openDb(':memory:');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'player-stat-fbref-'));
  try {
    for (const type of ['summary', 'passing', 'defense', 'misc', 'keeper']) {
      const filename = `${fixture.country}_M_${fixture.tier}_${type}_player_advanced_match_stats.csv`;
      const rows = (fixture.rowsByType[type] || []).map(row => ({...row, Season_End_Year: fixture.seasonEndYear}));
      fs.writeFileSync(path.join(directory, filename), csv(rows));
    }
    const result = await importFbrefDataset(db, {
      country: fixture.country,
      tier: fixture.tier,
      seasonEndYear: fixture.seasonEndYear,
      competition: fixture.competition,
      dataDir: directory,
      source: 'fbref-pannadata',
      fetchImpl: async () => { throw new Error('network should not be used for local imports'); },
      now: () => '2026-11-22T00:00:00.000Z',
    });
    assert.equal(result.source, 'fbref-pannadata');
    assert.equal(result.players, 2);
    assert.equal(result.matches, 1);
  } finally {
    fs.rmSync(directory, {recursive: true, force: true});
    db.close();
  }
});
