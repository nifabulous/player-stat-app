'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openDb} = require('../server/db');
const {importFplStatusSnapshot, parseFplPayload, fetchFplStatus, main} = require('../server/snapshot-fpl-status');

function fixture() {
  return {
    teams: [{id: 1, name: 'Arsenal'}, {id: 2, name: 'Chelsea'}],
    elements: [
      {id: 10, first_name: 'Bukayo', second_name: 'Saka', team: 1, status: 'a', news: '', chance_of_playing_next_round: 100, chance_of_playing_this_round: 100},
      {id: 11, first_name: 'Mystery', second_name: 'Player', team: 2, status: 'i', news: 'Ankle injury', chance_of_playing_next_round: 25, chance_of_playing_this_round: 0},
    ],
  };
}

function dbWithFootballRows() {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO football_teams (id, name) VALUES ('ft_a', 'Arsenal'), ('ft_c', 'Chelsea')").run();
  db.prepare("INSERT INTO football_players (id, display_name) VALUES ('fp_saka', 'Bukayo Saka')").run();
  return db;
}

test('FPL payload normalization keeps team and availability fields', () => {
  const rows = parseFplPayload(fixture());
  assert.deepEqual(rows, [
    {sourcePlayerId: '10', name: 'Bukayo Saka', teamSourceId: '1', teamName: 'Arsenal', status: 'available', news: null, chanceOfPlayingNextRound: 100, chanceOfPlayingThisRound: 100},
    {sourcePlayerId: '11', name: 'Mystery Player', teamSourceId: '2', teamName: 'Chelsea', status: 'injured', news: 'Ankle injury', chanceOfPlayingNextRound: 25, chanceOfPlayingThisRound: 0},
  ]);
  const missingChance = parseFplPayload({...fixture(), elements: [{...fixture().elements[0], chance_of_playing_next_round: null, chance_of_playing_this_round: ''}]});
  assert.equal(missingChance[0].chanceOfPlayingNextRound, null);
  assert.equal(missingChance[0].chanceOfPlayingThisRound, null);
});

test('FPL snapshot links only confident names and keeps unresolved rows reviewable', () => {
  const db = dbWithFootballRows();
  try {
    const result = importFplStatusSnapshot(db, {payload: fixture(), seasonLabel: '2026/27', capturedAt: '2026-11-28T12:00:00.000Z'});
    assert.equal(result.rows, 2);
    assert.equal(result.linked, 1);
    assert.equal(result.unlinked, 1);
    const rows = db.prepare(`SELECT source_player_id AS sourcePlayerId, player_id AS playerId, team_source_id AS teamSourceId,
      status, news, chance_of_playing_next_round AS nextChance FROM football_player_status_snapshots ORDER BY source_player_id`).all().map(row => ({...row}));
    assert.deepEqual(rows, [
      {sourcePlayerId: '10', playerId: 'fp_saka', teamSourceId: '1', status: 'available', news: null, nextChance: 100},
      {sourcePlayerId: '11', playerId: null, teamSourceId: '2', status: 'injured', news: 'Ankle injury', nextChance: 25},
    ]);
    const second = importFplStatusSnapshot(db, {payload: fixture(), seasonLabel: '2026/27', capturedAt: '2026-11-28T12:00:00.000Z'});
    assert.equal(second.rows, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_player_status_snapshots').get().n, 2);
  } finally {
    db.close();
  }
});

test('FPL fetch rejects non-OK responses without exposing response bodies', async () => {
  await assert.rejects(() => fetchFplStatus({fetchImpl: async () => ({ok: false, status: 429, text: async () => 'secret'})}), /HTTP 429/);
});

test('FPL CLI passes its season option into the snapshot importer', async () => {
  const result = await main(['--season', '2026/27', '--dry-run'], {PSL_DB: ':memory:'}, () => {}, async () => ({ok: true, json: async () => fixture()}));
  assert.equal(result.seasonLabel, '2026/27');
  assert.equal(result.dryRun, true);
});

test('FPL review rows can be written to an explicit repair file', () => {
  const db = dbWithFootballRows();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-fpl-'));
  try {
    const reviewPath = path.join(dir, 'review.json');
    const result = importFplStatusSnapshot(db, {payload: fixture(), seasonLabel: '2026/27', capturedAt: '2026-11-28T12:00:00.000Z', reviewPath});
    assert.equal(result.reviewPath, reviewPath);
    assert.deepEqual(JSON.parse(fs.readFileSync(reviewPath, 'utf8')).unlinked.map(row => row.sourcePlayerId), ['11']);
  } finally {
    db.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
