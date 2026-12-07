'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {collectStorageReport} = require('../scripts/storage-report');
const {planRetention, applyRetention} = require('../scripts/storage-retention');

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
