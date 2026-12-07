'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {importSourceSeason} = require('../server/football-import');
const {migrateFlashscoreBlob, parityForBlob, parityForFbrefBlob, auditFbrefBlob} = require('../server/migrate-football-blobs');

const NOW = () => '2026-11-28T12:00:00.000Z';

function blob() {
  return {
    dataset: {teams: [
      {id: 'flashscore-football-team-a', name: 'Alpha FC'},
      {id: 'flashscore-football-team-b', name: 'Beta FC'},
    ]},
    matches: [{
      id: 'flashscore-football-match-1', date: '2026-08-21', status: 'finished',
      teams: ['flashscore-football-team-a', 'flashscore-football-team-b'], score: {home: 2, away: 1},
      lines: [{
        playerId: 'flashscore-football-player-1', name: 'Alpha Player', teamId: 'flashscore-football-team-a', pos: 'FW',
        counts: {min: 90, g: 1, a: 1, sh: 3, sot: 2, pa: 40, pcomp: 35, xgT: 5, xaT: 2, sotf: null, sv: null},
      }],
    }],
  };
}

test('migrates a Flashscore blob through canonical tables and records passed parity', () => {
  const db = openDb(':memory:');
  const result = migrateFlashscoreBlob(db, {blobId: 500, body: blob(), competition: 'Premier League', season: '2026/27', now: NOW});
  assert.equal(result.parity.passed, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 1);
  assert.equal(db.prepare('SELECT home_score AS h, away_score AS a FROM football_matches').get().h, 2);
  assert.equal(db.prepare('SELECT parity_status AS status, season_id AS seasonId FROM football_blob_migrations WHERE blob_id = 500').get().status, 'passed');
  assert.equal(db.prepare('SELECT xg, xa, goals FROM football_player_lines').get().xg, 0.5);
  const again = migrateFlashscoreBlob(db, {blobId: 500, body: blob(), competition: 'Premier League', season: '2026/27', now: NOW});
  assert.equal(again.skipped, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 1);
  db.close();
});

test('parity detects a doctored blob without changing stored rows', () => {
  const db = openDb(':memory:');
  migrateFlashscoreBlob(db, {blobId: 501, body: blob(), competition: 'Premier League', season: '2026/27', now: NOW});
  const doctored = blob();
  doctored.matches[0].lines[0].counts.g = 9;
  const parity = parityForBlob(db, doctored);
  assert.equal(parity.passed, false);
  assert.ok(parity.mismatches[0].fields.includes('goals'));
  assert.equal(db.prepare('SELECT goals FROM football_player_lines').get().goals, 1);
  db.close();
});

function fbrefBlob() {
  return {
    dataset: {teams: [
      {id: 'old-a', name: 'Alpha FC'},
      {id: 'old-b', name: 'Beta FC'},
    ]},
    matches: [{
      id: 'old-fbref-match-1', date: '2024-05-19', teams: ['old-a', 'old-b'],
      lines: [{playerId: 'old-player-1', name: 'Alpha Player', teamId: 'old-a', counts: {
        min: 90, g: 1, a: 1, sh: 3, sot: 2, xgT: 5,
      }}],
    }],
  };
}

test('FBref parquet parity matches legacy blob by date and team names', () => {
  const db = openDb(':memory:');
  importSourceSeason(db, {
    source: 'fbref', competition: 'Premier League', seasonLabel: '2024', matches: [{
      sourceMatchId: 'new-fbref-match-1', date: '2024-05-19', status: 'finished',
      home: {sourceTeamId: 'new-a', name: 'Alpha FC', score: 1},
      away: {sourceTeamId: 'new-b', name: 'Beta FC', score: 0},
      lines: [{sourcePlayerId: 'new-player-1', sourceTeamId: 'new-a', name: 'Alpha Player', minutes: 90,
        stats: {goals: 1, assists: 1, shots: 3, shots_on_target: 2, xg: 0.5}}],
    }],
  }, {now: NOW});
  const seasonId = db.prepare("SELECT id FROM football_seasons WHERE competition_id = 'premier-league' AND label = '2023/24'").get().id;
  const body = fbrefBlob();
  assert.equal(parityForFbrefBlob(db, body, {seasonId}).passed, true);
  const result = auditFbrefBlob(db, {blobId: 700, body, competition: 'Premier League', season: '2024', now: NOW});
  assert.equal(result.parity.passed, true);
  const migration = db.prepare('SELECT replaced_by AS replacedBy, parity_status AS status FROM football_blob_migrations WHERE blob_id = 700').get();
  assert.equal(migration.replacedBy, 'fbref-parquet');
  assert.equal(migration.status, 'passed');
  body.matches[0].lines[0].counts.xgT = 7;
  assert.equal(parityForFbrefBlob(db, body, {seasonId}).passed, false);
  db.close();
});
