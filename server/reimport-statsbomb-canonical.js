'use strict';

// Re-imports the eleven StatsBomb open-data snapshots already stored as historical blobs. Each
// season is its own canonical transaction; a failed download leaves earlier seasons committed and
// the process exits immediately so a retry is deterministic.

const fs = require('node:fs');
const path = require('node:path');
const {openDb} = require('./db');
const {normalizeSeason, competitionId: lookupCompetitionId} = require('./football-normalize');
const {stamp} = require('./football-entities');
const {importStatsBombCanonical} = require('./import-statsbomb-canonical');

const STATSBOMB_SEASONS = Object.freeze([
  {competitionId: 43, seasonId: 3, competition: 'FIFA World Cup', season: '2018'},
  {competitionId: 55, seasonId: 43, competition: 'UEFA Euro', season: '2020'},
  {competitionId: 43, seasonId: 106, competition: 'FIFA World Cup', season: '2022'},
  {competitionId: 223, seasonId: 282, competition: 'Copa America', season: '2024'},
  {competitionId: 55, seasonId: 282, competition: 'UEFA Euro', season: '2024'},
  {competitionId: 11, seasonId: 90, competition: 'La Liga', season: '2020/2021'},
  {competitionId: 1267, seasonId: 107, competition: 'African Cup of Nations', season: '2023'},
  {competitionId: 9, seasonId: 281, competition: '1. Bundesliga', season: '2023/2024'},
  {competitionId: 7, seasonId: 108, competition: 'Ligue 1', season: '2021/2022'},
  {competitionId: 7, seasonId: 235, competition: 'Ligue 1', season: '2022/2023'},
  {competitionId: 11, seasonId: 42, competition: 'La Liga', season: '2019/2020'},
]);

function markBlob(db, {blobId, seasonId, status, now}) {
  db.prepare(`INSERT INTO football_blob_migrations (blob_id, season_id, replaced_by, parity_status, checked_at)
    VALUES (?, ?, 'statsbomb-reimport', ?, ?)
    ON CONFLICT(blob_id) DO UPDATE SET season_id = excluded.season_id, replaced_by = excluded.replaced_by,
      parity_status = excluded.parity_status, checked_at = excluded.checked_at`)
    .run(blobId, seasonId, status, stamp(now));
}

function verifySnapshot(db, row, result) {
  const competitionKey = lookupCompetitionId(row.competition);
  const normalized = normalizeSeason({source: 'statsbomb', competitionId: competitionKey, label: row.season});
  const season = db.prepare('SELECT id FROM football_seasons WHERE competition_id = ? AND label = ?')
    .get(competitionKey, normalized.label);
  const expected = JSON.parse(row.data).history?.matches;
  const actual = season ? db.prepare(`SELECT COUNT(*) AS total, COUNT(match_id) AS attached
      FROM football_source_matches WHERE source = 'statsbomb' AND season_id = ?`).get(season.id) : {total: 0, attached: 0};
  const passed = Boolean(season && Number.isInteger(Number(expected)) && actual.total === Number(expected) && actual.attached === actual.total
    && result.matchesWritten === actual.attached);
  return {passed, blobId: row.id, seasonId: season?.id ?? null, expectedMatches: expected,
    actualMatches: actual.total, attachedMatches: actual.attached, result};
}

function legacyRow(db, pair) {
  return db.prepare(`SELECT id, competition, season, data FROM historical_datasets
    WHERE source = 'statsbomb-open-data' AND competition = ? AND season = ?`).get(pair.competition, pair.season);
}

async function reimportStatsBombAll(db, {fetchImpl = globalThis.fetch, concurrency = 1, now = () => new Date().toISOString(), pairs = STATSBOMB_SEASONS} = {}) {
  const reports = [];
  for (const pair of pairs) {
    const legacy = legacyRow(db, pair);
    if (!legacy) throw new Error(`missing StatsBomb legacy blob for ${pair.competition} ${pair.season}`);
    const result = await importStatsBombCanonical(db, {...pair, fetchImpl, concurrency, now});
    const report = verifySnapshot(db, legacy, result);
    markBlob(db, {blobId: legacy.id, seasonId: report.seasonId, status: report.passed ? 'passed' : 'failed', now});
    reports.push(report);
    if (!report.passed) throw new Error(`StatsBomb parity failed for blob ${legacy.id}`);
  }
  return {reports};
}

function writeStatsBombParityReport(db, {now = new Date().toISOString(), repairDir = path.join(__dirname, '..', 'data', 'repairs')} = {}) {
  const reports = [];
  for (const pair of STATSBOMB_SEASONS) {
    const legacy = legacyRow(db, pair);
    if (!legacy) continue;
    const migration = db.prepare(`SELECT season_id AS seasonId, parity_status AS parityStatus
      FROM football_blob_migrations WHERE blob_id = ?`).get(legacy.id);
    const actual = migration?.seasonId ? db.prepare(`SELECT COUNT(*) AS total, COUNT(match_id) AS attached
      FROM football_source_matches WHERE source = 'statsbomb' AND season_id = ?`).get(migration.seasonId) : {total: 0, attached: 0};
    reports.push({blobId: legacy.id, seasonId: migration?.seasonId ?? null,
      expectedMatches: JSON.parse(legacy.data).history?.matches, actualMatches: actual.total,
      attachedMatches: actual.attached, parityStatus: migration?.parityStatus ?? 'pending'});
  }
  fs.mkdirSync(repairDir, {recursive: true});
  const generatedAt = typeof now === 'function' ? now() : now;
  const reportPath = path.join(repairDir, `football-parity-statsbomb-${generatedAt.slice(0, 10)}.json`);
  fs.writeFileSync(reportPath, `${JSON.stringify({source: 'statsbomb-open-data', generatedAt, reports}, null, 2)}\n`);
  return {reports, reportPath};
}

module.exports = {STATSBOMB_SEASONS, verifySnapshot, reimportStatsBombAll, writeStatsBombParityReport};

if (require.main === module) {
  const database = process.env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db');
  const repairDir = path.join(__dirname, '..', 'data', 'repairs');
  const db = openDb(database);
  if (process.argv.includes('--report-only')) {
    try { console.log(JSON.stringify({database, ...writeStatsBombParityReport(db)})); }
    finally { db.close(); }
  } else {
  reimportStatsBombAll(db, {concurrency: 1}).then(result => {
    const report = writeStatsBombParityReport(db);
    console.log(JSON.stringify({database, ...result, ...report}));
  }).catch(error => {
    console.error(`StatsBomb canonical re-import failed: ${error.message}`);
    process.exitCode = 1;
  }).finally(() => db.close());
  }
}
