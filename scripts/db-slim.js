'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const {DatabaseSync} = require('node:sqlite');

const DEFAULT_CACHE_MAX_AGE_HOURS = 24;

function slug(value) {
  return String(value || 'unknown').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function parseHistoryCounts(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.archived === true) return {alreadyArchived: true, history: parsed.history || {players: 0, matches: 0}};
    const players = Number.isInteger(parsed?.history?.players) ? parsed.history.players : 0;
    const matches = Number.isInteger(parsed?.history?.matches) ? parsed.history.matches : 0;
    return {alreadyArchived: false, history: {players, matches}};
  } catch {
    return {alreadyArchived: false, history: {players: 0, matches: 0}};
  }
}

function planDatabaseSlim(dbPath, {
  now = new Date().toISOString(),
  cacheMaxAgeHours = DEFAULT_CACHE_MAX_AGE_HOURS,
} = {}) {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('now must be an ISO timestamp');
  const maxAge = Number(cacheMaxAgeHours);
  if (!Number.isFinite(maxAge) || maxAge < 0) throw new Error('cacheMaxAgeHours must be non-negative');
  const cacheCutoff = new Date(nowMs - maxAge * 3_600_000).toISOString();
  const sportyBetCutoff = new Date(nowMs - 15 * 60_000).toISOString();
  const sizeBeforeBytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
  const db = new DatabaseSync(dbPath, {open: true});
  try {
    const hasApiCache = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'api_cache'").get());
    const hasBlobMigrations = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'football_blob_migrations'").get());
    const cacheSummary = hasApiCache
      ? db.prepare(`SELECT COUNT(*) AS rows, COALESCE(SUM(LENGTH(body)), 0) AS bytes
          FROM api_cache
          WHERE (url LIKE 'https://%sportybet.com/%/factsCenter/%' AND fetched_at < ?)
             OR (url LIKE 'https://%' AND fetched_at < ?)`).get(sportyBetCutoff, cacheCutoff)
      : {rows: 0, bytes: 0};
    const migratedBlobs = hasBlobMigrations
      ? db.prepare(`SELECT h.id, h.source, h.competition, h.season, LENGTH(h.data) AS bytes,
            COALESCE(json_extract(h.data, '$.archived'), 0) AS archived
          FROM historical_datasets h
          JOIN football_blob_migrations bm ON bm.blob_id = h.id
          WHERE h.sport = 'football' AND bm.parity_status = 'passed'
          ORDER BY h.id ASC`).all().filter(row => !row.archived && row.bytes > 1024)
      : [];
    const blobBytes = migratedBlobs.reduce((sum, row) => sum + Number(row.bytes || 0), 0);
    return {
      dbPath,
      now: new Date(nowMs).toISOString(),
      cacheCutoff,
      sportyBetCutoff,
      cacheMaxAgeHours: maxAge,
      sizeBeforeBytes,
      staleApiCache: {rows: Number(cacheSummary.rows || 0), bytes: Number(cacheSummary.bytes || 0)},
      migratedFootballBlobs: {
        rows: migratedBlobs.length,
        bytes: blobBytes,
        ids: migratedBlobs.map(row => row.id),
      },
      estimatedReclaimableBytes: Number(cacheSummary.bytes || 0) + blobBytes,
    };
  } finally {
    db.close();
  }
}

function applyDatabaseSlim(root, {
  dbPath = path.join(root, 'data', 'app.db'),
  now = new Date().toISOString(),
  cacheMaxAgeHours = DEFAULT_CACHE_MAX_AGE_HOURS,
  vacuum = true,
} = {}) {
  const plan = planDatabaseSlim(dbPath, {now, cacheMaxAgeHours});
  const stamp = plan.now.replace(/[:.]/g, '-');
  const archiveDir = path.join(root, 'data', 'retention-archive', `db-slim-${stamp}`, 'historical-blobs');
  const db = new DatabaseSync(dbPath, {open: true});
  let archivedBlobs = 0;
  let prunedCacheRows = 0;
  const archivedFiles = [];
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 10000;');
    if (plan.migratedFootballBlobs.ids.length) fs.mkdirSync(archiveDir, {recursive: true});
    const readBlob = db.prepare('SELECT id, source, competition, season, data FROM historical_datasets WHERE id = ?');
    const updateBlob = db.prepare('UPDATE historical_datasets SET data = ? WHERE id = ?');
    db.exec('BEGIN IMMEDIATE');
    try {
      if (plan.staleApiCache.rows > 0) {
        const deleted = db.prepare(`DELETE FROM api_cache
          WHERE (url LIKE 'https://%sportybet.com/%/factsCenter/%' AND fetched_at < ?)
             OR (url LIKE 'https://%' AND fetched_at < ?)`).run(plan.sportyBetCutoff, plan.cacheCutoff);
        prunedCacheRows = Number(deleted.changes || 0);
      }
      for (const blobId of plan.migratedFootballBlobs.ids) {
        const row = readBlob.get(blobId);
        if (!row) continue;
        const parsed = parseHistoryCounts(row.data);
        if (parsed.alreadyArchived) continue;
        const fileName = `blob-${row.id}-${slug(row.source)}-${slug(row.competition)}-${slug(row.season)}.json.gz`;
        const archivePath = path.join(archiveDir, fileName);
        fs.writeFileSync(archivePath, zlib.gzipSync(Buffer.from(row.data, 'utf8')));
        const stub = JSON.stringify({
          archived: true,
          archivedAt: plan.now,
          archiveFile: path.relative(root, archivePath),
          history: parsed.history,
        });
        updateBlob.run(stub, row.id);
        archivedBlobs += 1;
        archivedFiles.push(archivePath);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    if (vacuum) db.exec('VACUUM;');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {
    db.close();
  }
  const sizeAfterBytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
  return {
    dryRun: false,
    dbPath,
    sizeBeforeBytes: plan.sizeBeforeBytes,
    sizeAfterBytes,
    reclaimedBytes: Math.max(0, plan.sizeBeforeBytes - sizeAfterBytes),
    prunedCacheRows,
    archivedBlobs,
    archiveDir: archivedBlobs ? archiveDir : null,
    archivedFiles,
  };
}

function parseArgs(argv = []) {
  const out = {dryRun: true, cacheMaxAgeHours: DEFAULT_CACHE_MAX_AGE_HOURS, noVacuum: false, dbPath: null};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--apply') out.dryRun = false;
    else if (arg === '--cache-max-age-hours') out.cacheMaxAgeHours = Number(argv[++index]);
    else if (arg === '--no-vacuum') out.noVacuum = true;
    else if (arg === '--db') out.dbPath = path.resolve(argv[++index]);
    else throw new Error(`unknown option: ${arg}`);
  }
  return out;
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  try {
    const args = parseArgs(process.argv.slice(2));
    const dbPath = args.dbPath || path.join(root, 'data', 'app.db');
    if (args.dryRun) {
      const plan = planDatabaseSlim(dbPath, {cacheMaxAgeHours: args.cacheMaxAgeHours});
      console.log(JSON.stringify({dryRun: true, ...plan}, null, 2));
    } else {
      const result = applyDatabaseSlim(root, {dbPath, cacheMaxAgeHours: args.cacheMaxAgeHours, vacuum: !args.noVacuum});
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (error) {
    console.error(`Database slim failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {DEFAULT_CACHE_MAX_AGE_HOURS, planDatabaseSlim, applyDatabaseSlim, parseArgs};
