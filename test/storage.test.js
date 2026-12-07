'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {collectStorageReport} = require('../scripts/storage-report');
const {planRetention, applyRetention} = require('../scripts/storage-retention');
const {planDatabaseSlim, applyDatabaseSlim} = require('../scripts/db-slim');
const {openDb} = require('../server/db');

const root = path.resolve(__dirname, '..');

test('storage report includes database, backup, raw-data, and free-space sections', () => {
  const report = collectStorageReport(root, {freeBytes: 182 * 1024 * 1024});
  assert.equal(report.database.path, path.join(root, 'data', 'app.db'));
  assert.ok(report.backups.files >= 0);
  assert.ok(report.rawData.bytes >= 0);
  assert.equal(report.freeSpace.warning, true);
});

test('retention planning is read-only and requires explicit targets', () => {
  const plan = planRetention(root, {dryRun: true});
  assert.equal(plan.dryRun, true);
  assert.ok(Array.isArray(plan.candidates));
  assert.equal(plan.mutations, 0);
  assert.match(plan.message, /No files were changed/);
});

test('retention apply archives explicitly named old backups and rejects directories', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-retention-'));
  const backupDir = path.join(tempRoot, 'data', 'backups');
  fs.mkdirSync(backupDir, {recursive: true});
  const oldBackup = path.join(backupDir, 'old.db');
  const latestBackup = path.join(backupDir, 'latest.db');
  fs.writeFileSync(oldBackup, 'backup');
  fs.writeFileSync(latestBackup, 'latest');
  fs.utimesSync(oldBackup, new Date('2026-01-01T00:00:00.000Z'), new Date('2026-01-01T00:00:00.000Z'));
  fs.utimesSync(latestBackup, new Date('2026-01-02T00:00:00.000Z'), new Date('2026-01-02T00:00:00.000Z'));
  try {
    const result = applyRetention(tempRoot, {keep: 1, targets: [oldBackup]});
    assert.equal(result.moved.length, 1);
    assert.equal(fs.existsSync(oldBackup), false);
    assert.equal(fs.existsSync(result.moved[0].archivePath), true);
    assert.throws(() => applyRetention(tempRoot, {keep: 1, targets: [backupDir]}), /exact backup file/);
  } finally {
    fs.rmSync(tempRoot, {recursive: true, force: true});
  }
});

test('database slim archives passed football blobs as gzip and prunes expired api_cache without losing unmigrated datasets', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-db-slim-'));
  const dbPath = path.join(tempRoot, 'data', 'app.db');
  const db = openDb(dbPath);
  db.prepare('INSERT INTO api_cache (url, fetched_at, body) VALUES (?, ?, ?)').run(
    'https://www.sportybet.com/api/ng/factsCenter/pcUpcomingEvents?_t=1', '2026-12-07T10:00:00.000Z', 'x'.repeat(5000));
  db.prepare('INSERT INTO api_cache (url, fetched_at, body) VALUES (?, ?, ?)').run(
    'stake-rate-limit:stake-sportsbook', '2026-12-01T10:00:00.000Z', '{"until":"2026-12-08T00:00:00.000Z"}');
  db.prepare(`INSERT INTO historical_datasets (id, sport, source, competition, season, imported_at, data)
    VALUES (1, 'football', 'flashscore-football', 'Premier League', '2023/24', '2026-11-20T00:00:00.000Z', ?),
           (2, 'basketball', 'hoopR-nba-stats', 'NBA', '2024/25', '2026-11-20T00:00:00.000Z', ?)`).run(
    JSON.stringify({history: {players: 520, matches: 380}, payload: 'y'.repeat(12000)}),
    JSON.stringify({history: {players: 450, matches: 1230}, payload: 'z'.repeat(4000)}),
  );
  db.prepare('INSERT INTO football_competitions (id, name, kind) VALUES (?, ?, ?)').run('premier-league', 'Premier League', 'league');
  db.prepare('INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, ?, ?, ?)').run('premier-league', '2023/24', 'split');
  db.prepare('INSERT INTO football_blob_migrations (blob_id, season_id, replaced_by, parity_status, checked_at) VALUES (1, 1000001, ?, ?, ?)').run('migration', 'passed', '2026-11-28T00:00:00.000Z');
  db.close();
  try {
    const plan = planDatabaseSlim(dbPath, {now: '2026-12-07T11:00:00.000Z'});
    assert.equal(plan.staleApiCache.rows, 1);
    assert.equal(plan.migratedFootballBlobs.rows, 1);

    const applied = applyDatabaseSlim(tempRoot, {dbPath, now: '2026-12-07T11:00:00.000Z'});
    assert.equal(applied.prunedCacheRows, 1);
    assert.equal(applied.archivedBlobs, 1);
    assert.equal(fs.existsSync(applied.archivedFiles[0]), true);

    const verifyDb = openDb(dbPath, {migrate: false});
    assert.equal(verifyDb.prepare('SELECT COUNT(*) AS n FROM api_cache').get().n, 1, 'rate-limit sentinel preserved');
    const stub = JSON.parse(verifyDb.prepare('SELECT data FROM historical_datasets WHERE id = 1').get().data);
    assert.equal(stub.archived, true);
    assert.deepEqual(stub.history, {players: 520, matches: 380});
    const hoopr = JSON.parse(verifyDb.prepare('SELECT data FROM historical_datasets WHERE id = 2').get().data);
    assert.equal(hoopr.payload.length, 4000, 'unmigrated hoopR dataset untouched');
    verifyDb.close();
  } finally {
    fs.rmSync(tempRoot, {recursive: true, force: true});
  }
});

test('retention can purge only explicitly named archived backups', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-retention-purge-'));
  const backupDir = path.join(tempRoot, 'data', 'backups');
  fs.mkdirSync(backupDir, {recursive: true});
  const oldBackup = path.join(backupDir, 'old.db');
  const latestBackup = path.join(backupDir, 'latest.db');
  fs.writeFileSync(oldBackup, 'backup');
  fs.writeFileSync(latestBackup, 'latest');
  fs.utimesSync(oldBackup, new Date('2026-01-01T00:00:00.000Z'), new Date('2026-01-01T00:00:00.000Z'));
  fs.utimesSync(latestBackup, new Date('2026-01-02T00:00:00.000Z'), new Date('2026-01-02T00:00:00.000Z'));
  try {
    const result = applyRetention(tempRoot, {keep: 1, targets: [oldBackup], purge: true});
    assert.equal(result.purged.length, 1);
    assert.equal(fs.existsSync(oldBackup), false);
    assert.equal(fs.existsSync(result.moved[0].archivePath), false);
  } finally {
    fs.rmSync(tempRoot, {recursive: true, force: true});
  }
});
