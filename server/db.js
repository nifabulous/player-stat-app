'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {pendingMigrations, backupDatabase, applyMigrations} = require('./migrations');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  idx INTEGER NOT NULL,
  name TEXT NOT NULL,
  games INTEGER NOT NULL,
  UNIQUE (sport, name)
);
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  name TEXT NOT NULL,
  team_id TEXT NOT NULL REFERENCES teams(id),
  pos TEXT NOT NULL,
  age INTEGER,
  points REAL,
  form TEXT,
  trend TEXT,
  trend_name TEXT
);
CREATE TABLE IF NOT EXISTS player_splits (
  player_id TEXT NOT NULL REFERENCES players(id),
  opponent_id TEXT NOT NULL REFERENCES teams(id),
  counts TEXT NOT NULL,
  points REAL,
  PRIMARY KEY (player_id, opponent_id)
);
CREATE TABLE IF NOT EXISTS api_cache (
  url TEXT PRIMARY KEY,
  fetched_at TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS historical_datasets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sport TEXT NOT NULL,
  source TEXT NOT NULL,
  competition TEXT NOT NULL,
  season TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  data TEXT NOT NULL,
  UNIQUE (sport, source, competition, season)
);
`;

// file may be ':memory:' for tests.
function openDb(file, {migrate = true, now = () => new Date().toISOString()} = {}) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), {recursive: true});
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA recursive_triggers = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (file !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA wal_autocheckpoint = 1000;');
    db.exec('PRAGMA cache_size = -64000;');
  }
  db.exec('PRAGMA temp_store = MEMORY;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec(SCHEMA);
  // The app.db file may predate provider-reported points. Keep the migration
  // local and additive so existing snapshots and live data remain readable.
  for (const [table, column] of [['players', 'points'], ['player_splits', 'points']]) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name);
    if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} REAL`);
  }
  if (migrate) {
    const pending = pendingMigrations(db);
    const snapshot = pending.length > 0 && file !== ':memory:' ? backupDatabase(file, now) : null;
    applyMigrations(db, {now});
    // The snapshot only guards the migrations above. Once they commit it goes; a failed one leaves it behind.
    if (snapshot) fs.rmSync(snapshot, {force: true});
  }
  return db;
}

function inTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// Replaces one sport's teams, players and opponent splits in a single transaction.
// data: {source, season, syncedAt, coverage?, teams:[{id, idx, name, games}], players:[{id, name, teamId, pos, age, points, form, trend, trendName}],
//        splits:[{playerId, opponentId, counts, points}]}. coverage ({matches, finished}) is set only for live data.
function replaceSport(db, sport, data, {transaction = true} = {}) {
  const write = () => {
    db.prepare('DELETE FROM player_splits WHERE player_id IN (SELECT id FROM players WHERE sport = ?)').run(sport);
    db.prepare('DELETE FROM players WHERE sport = ?').run(sport);
    db.prepare('DELETE FROM teams WHERE sport = ?').run(sport);

    const insTeam = db.prepare('INSERT INTO teams (id, sport, idx, name, games) VALUES (?, ?, ?, ?, ?)');
    for (const t of data.teams) insTeam.run(t.id, sport, t.idx, t.name, t.games);

    const insPlayer = db.prepare(
      'INSERT INTO players (id, sport, name, team_id, pos, age, points, form, trend, trend_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const p of data.players) {
      insPlayer.run(p.id, sport, p.name, p.teamId, p.pos, p.age ?? null, p.points ?? null,
        p.form ? JSON.stringify(p.form) : null, p.trend ? JSON.stringify(p.trend) : null, p.trendName ?? null);
    }

    const insSplit = db.prepare('INSERT INTO player_splits (player_id, opponent_id, counts, points) VALUES (?, ?, ?, ?)');
    for (const s of data.splits) insSplit.run(s.playerId, s.opponentId, JSON.stringify(s.counts), s.points ?? null);

    const putMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    putMeta.run(`${sport}.source`, data.source);
    putMeta.run(`${sport}.season`, data.season);
    putMeta.run(`${sport}.syncedAt`, data.syncedAt);
    db.prepare('DELETE FROM meta WHERE key = ?').run(`${sport}.coverage`);
    if (data.coverage) putMeta.run(`${sport}.coverage`, JSON.stringify(data.coverage));

    return {teams: data.teams.length, players: data.players.length, splits: data.splits.length};
  };
  return transaction ? inTransaction(db, write) : write();
}

function countPlayers(db, sport) {
  return db.prepare('SELECT COUNT(*) AS n FROM players WHERE sport = ?').get(sport).n;
}

function readSportMeta(db, sport) {
  const meta = {};
  for (const r of db.prepare('SELECT key, value FROM meta WHERE key LIKE ?').all(`${sport}.%`)) {
    meta[r.key.slice(sport.length + 1)] = r.value;
  }
  return meta;
}

function readSport(db, sport) {
  const meta = readSportMeta(db, sport);
  const hasTeamLogos = Boolean(db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'team_logos'").get());
  const teams = db.prepare(hasTeamLogos
    ? `SELECT t.id, t.idx, t.name, t.games,
        (SELECT tl.logo_url FROM team_logos tl JOIN canonical_teams ct ON ct.id = tl.team_id
          WHERE tl.team_id = t.id AND ct.sport = t.sport ORDER BY CASE tl.provider WHEN 'espn' THEN 0 ELSE 1 END, tl.captured_at DESC LIMIT 1) AS logoUrl
       FROM teams t WHERE t.sport = ? ORDER BY t.idx`
    : 'SELECT id, idx, name, games, NULL AS logoUrl FROM teams WHERE sport = ? ORDER BY idx').all(sport);
  const players = db.prepare(
    'SELECT id, name, team_id AS teamId, pos, age, points, form, trend, trend_name AS trendName FROM players WHERE sport = ? ORDER BY rowid')
    .all(sport)
    .map(p => ({...p, form: p.form ? JSON.parse(p.form) : null, trend: p.trend ? JSON.parse(p.trend) : null}));
  const splits = db.prepare(
    `SELECT s.player_id AS playerId, s.opponent_id AS opponentId, s.counts, s.points
       FROM player_splits s JOIN players p ON p.id = s.player_id
      WHERE p.sport = ? ORDER BY s.rowid`)
    .all(sport)
    .map(s => ({playerId: s.playerId, opponentId: s.opponentId, points: s.points, counts: JSON.parse(s.counts)}));
  return {sport, meta, teams, players, splits};
}

function historyCounts(data) {
  const history = data && data.history;
  if (!history || !Number.isInteger(history.players) || !Number.isInteger(history.matches)) {
    throw new Error('historical dataset data must include integer history.players and history.matches');
  }
  return {players: history.players, matches: history.matches};
}

function replaceHistoricalDataset(db, {sport, source, competition, season, importedAt, data}) {
  historyCounts(data);
  const serialized = JSON.stringify(data);
  inTransaction(db, () => {
    const existing = db.prepare(
      'SELECT id FROM historical_datasets WHERE sport = ? AND source = ? AND competition = ? AND season = ?')
      .get(sport, source, competition, season);
    if (existing) {
      db.prepare('UPDATE historical_datasets SET imported_at = ?, data = ? WHERE id = ?')
        .run(importedAt, serialized, existing.id);
    } else {
      db.prepare(
        'INSERT INTO historical_datasets (sport, source, competition, season, imported_at, data) VALUES (?, ?, ?, ?, ?, ?)')
        .run(sport, source, competition, season, importedAt, serialized);
    }
  });
  const row = db.prepare(
    'SELECT id, sport, source, competition, season, imported_at AS importedAt FROM historical_datasets WHERE sport = ? AND source = ? AND competition = ? AND season = ?')
    .get(sport, source, competition, season);
  return row;
}

// Listing used to read and parse every dataset body (about 240 MB in the live database) on every page load.
// Counts are cached per database by row identity (id and import time). A re-import sets a new import time, so a body is re-read only after it changes.
const historyCountCaches = new WeakMap();

function listHistoricalDatasets(db, sport) {
  const filter = sport === undefined ? '' : 'WHERE h.sport = ?';
  // Passed football blobs are compatibility inputs only; their canonical season is listed below.
  // Keep the fallback query usable for old test databases that do not have the football tables.
  const hasBlobMigrations = Boolean(db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'football_blob_migrations'").get());
  const migrationJoin = hasBlobMigrations ? 'LEFT JOIN football_blob_migrations bm ON bm.blob_id = h.id' : '';
  const migrationFilter = hasBlobMigrations ? "AND (h.sport <> 'football' OR bm.parity_status IS NULL OR bm.parity_status <> 'passed')" : '';
  const rows = db.prepare(`SELECT h.id, h.sport, h.source, h.competition, h.season, h.imported_at AS importedAt
    FROM historical_datasets h ${migrationJoin} ${filter ? `${filter} ` : 'WHERE 1=1 '}${migrationFilter} ORDER BY h.id`).all(...(sport === undefined ? [] : [sport]));
  if (!historyCountCaches.has(db)) historyCountCaches.set(db, new Map());
  const cache = historyCountCaches.get(db);
  const readBody = db.prepare('SELECT data FROM historical_datasets WHERE id = ?');
  const current = new Set();
  const listed = rows.map(row => {
    const key = `${row.id}|${row.importedAt}`;
    current.add(key);
    if (!cache.has(key)) cache.set(key, {sport: row.sport, counts: historyCounts(JSON.parse(readBody.get(row.id).data))});
    return {
      id: row.id,
      sport: row.sport,
      source: row.source,
      competition: row.competition,
      season: row.season,
      importedAt: row.importedAt,
      ...cache.get(key).counts,
    };
  });
  // A filtered listing only saw one sport's rows, so it may only evict that sport's stale entries.
  for (const [key, entry] of cache) {
    if (!current.has(key) && (sport === undefined || entry.sport === sport)) cache.delete(key);
  }
  let canonical = [];
  if (sport === undefined || sport === 'football') {
    const {seasonListing} = require('./football-table-store');
    canonical = seasonListing(db);
  }
  return [...listed, ...canonical].sort((a, b) => Number(a.id) - Number(b.id));
}

function readHistoricalDataset(db, id) {
  if (Number(id) >= 1000001) {
    const {readFootballSeason} = require('./football-table-store');
    return readFootballSeason(db, Number(id));
  }
  const {redirectSeasonId, readFootballSeason} = require('./football-table-store');
  const redirected = redirectSeasonId(db, Number(id));
  if (redirected) return readFootballSeason(db, redirected);
  const row = db.prepare(
    'SELECT id, sport, source, competition, season, imported_at AS importedAt, data FROM historical_datasets WHERE id = ?')
    .get(id);
  if (!row) return null;
  return {
    id: row.id,
    sport: row.sport,
    source: row.source,
    competition: row.competition,
    season: row.season,
    importedAt: row.importedAt,
    data: JSON.parse(row.data),
  };
}

module.exports = {
  openDb,
  replaceSport,
  readSportMeta,
  readSport,
  countPlayers,
  replaceHistoricalDataset,
  listHistoricalDatasets,
  readHistoricalDataset,
};
