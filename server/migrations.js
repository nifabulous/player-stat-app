'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');

const MIGRATION_DIR = path.join(__dirname, 'migrations');
const DEFAULT_DB_BACKUP_RETENTION = 2;
const MIGRATIONS = fs.readdirSync(MIGRATION_DIR)
  .filter(name => /^\d+-.+\.sql$/.test(name))
  .sort()
  .map(name => ({
    version: Number(name.match(/^\d+/)[0]),
    name,
    sql: fs.readFileSync(path.join(MIGRATION_DIR, name), 'utf8'),
  }));

function migrationRows(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").all();
  if (tables.length === 0) return [];
  return db.prepare('SELECT version, name, applied_at AS appliedAt FROM schema_migrations ORDER BY version').all();
}

function pendingMigrations(db) {
  const applied = new Set(migrationRows(db).map(row => row.version));
  return MIGRATIONS.filter(migration => !applied.has(migration.version));
}

function utcStamp(now) {
  const value = typeof now === 'function' ? now() : now;
  return new Date(value || Date.now()).toISOString().replace(/[:.]/g, '-');
}

function backupDatabase(dbPath, now = () => new Date().toISOString(), backupDir = path.join(path.dirname(dbPath), 'backups'), options = {}) {
  if (!dbPath || dbPath === ':memory:') return null;
  if (!fs.existsSync(dbPath)) return null;
  fs.mkdirSync(backupDir, {recursive: true});
  const target = path.join(backupDir, `${path.basename(dbPath)}-${utcStamp(now)}.db`);
  const snapshot = new DatabaseSync(dbPath);
  try {
    const sqlTarget = `'${String(target).replaceAll("'", "''")}'`;
    snapshot.exec(`VACUUM INTO ${sqlTarget}`);
  } catch (error) {
    try { fs.rmSync(target, {force: true}); } catch {}
    throw new Error(`database backup failed: ${error.message}`);
  } finally {
    snapshot.close();
  }
  pruneDatabaseBackups(backupDir, {keep: options.keep ?? DEFAULT_DB_BACKUP_RETENTION});
  return target;
}

function pruneDatabaseBackups(directory, {keep = DEFAULT_DB_BACKUP_RETENTION} = {}) {
  const limit = Number.isSafeInteger(Number(keep)) && Number(keep) >= 1 ? Number(keep) : DEFAULT_DB_BACKUP_RETENTION;
  if (!fs.existsSync(directory)) return {removed: [], journals: []};
  const entries = fs.readdirSync(directory, {withFileTypes: true});
  const snapshots = entries.filter(entry => entry.isFile() && entry.name.endsWith('.db')).map(entry => {
    const file = path.join(directory, entry.name);
    return {file, mtime: fs.statSync(file).mtimeMs};
  }).sort((a, b) => b.mtime - a.mtime);
  const removed = snapshots.slice(limit).map(item => { fs.rmSync(item.file, {force: true}); return item.file; });
  const journals = entries.filter(entry => entry.isFile() && entry.name.endsWith('.db-journal')).map(entry => path.join(directory, entry.name));
  for (const file of journals) fs.rmSync(file, {force: true});
  return {removed, journals};
}

function applyMigrations(db, {now = () => new Date().toISOString()} = {}) {
  const pending = pendingMigrations(db);
  for (const migration of pending) {
    const appliedAt = typeof now === 'function' ? now() : now;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, appliedAt);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return pending.map(migration => ({version: migration.version, name: migration.name}));
}

module.exports = {DEFAULT_DB_BACKUP_RETENTION, MIGRATIONS, pendingMigrations, backupDatabase, pruneDatabaseBackups, applyMigrations};
