'use strict';

const crypto = require('node:crypto');

const SECRET_KEY = /key|token|authorization|cookie|secret|password/i;
const DEFAULT_COUNTERS = {
  fixturesSeen: 0,
  finalGamesSeen: 0,
  canonicalGamesChanged: 0,
  playerLinesChanged: 0,
  aliasesCreated: 0,
  unresolvedIdentities: 0,
  warningCount: 0,
};

function assertSafe(value, path = 'summary') {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) throw new Error(`secret-bearing ${path} is not allowed`);
    assertSafe(child, `${path}.${key}`);
  }
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
  return value;
}

function canonicalJson(value) {
  assertSafe(value);
  return JSON.stringify(sorted(value));
}

function payloadHash(payload) {
  return crypto.createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

function startImportRun(db, {id = crypto.randomUUID(), season, requestedSource, selectedSource = null, fallbackFromRunId = null, now = new Date().toISOString(), summary = {}}) {
  assertSafe(summary);
  const counters = {...DEFAULT_COUNTERS};
  db.prepare(`INSERT INTO import_runs
    (id, started_at, season, requested_source, selected_source, fallback_from_run_id, status,
     fixtures_seen, final_games_seen, canonical_games_changed, player_lines_changed, aliases_created,
     unresolved_identities, warning_count, summary_json)
    VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, now, season, requestedSource, selectedSource, fallbackFromRunId,
      counters.fixturesSeen, counters.finalGamesSeen, counters.canonicalGamesChanged,
      counters.playerLinesChanged, counters.aliasesCreated, counters.unresolvedIdentities,
      counters.warningCount, canonicalJson(summary));
  return {id, status: 'running', season, requestedSource, selectedSource, fallbackFromRunId};
}

function finishImportRun(db, id, {status, finishedAt = new Date().toISOString(), counters = {}, summary = {}}) {
  if (!['succeeded', 'failed', 'fallback'].includes(status)) throw new Error(`invalid terminal import status: ${status}`);
  assertSafe(summary);
  const values = {...DEFAULT_COUNTERS, ...counters};
  const result = db.prepare(`UPDATE import_runs SET finished_at = ?, status = ?, fixtures_seen = ?, final_games_seen = ?,
    canonical_games_changed = ?, player_lines_changed = ?, aliases_created = ?, unresolved_identities = ?, warning_count = ?, summary_json = ?
    WHERE id = ?`).run(finishedAt, status, values.fixturesSeen, values.finalGamesSeen, values.canonicalGamesChanged,
    values.playerLinesChanged, values.aliasesCreated, values.unresolvedIdentities, values.warningCount, canonicalJson(summary), id);
  if (result.changes !== 1) throw new Error(`import run not found: ${id}`);
  return db.prepare('SELECT * FROM import_runs WHERE id = ?').get(id);
}

function getTeamAlias(db, provider, providerTeamId, season) {
  return db.prepare('SELECT provider, provider_team_id AS providerTeamId, season, canonical_team_id AS canonicalTeamId, source_url AS sourceUrl FROM team_aliases WHERE provider = ? AND provider_team_id = ? AND season = ?').get(provider, providerTeamId, season) || null;
}

function putTeamAlias(db, value) {
  const existing = getTeamAlias(db, value.provider, value.providerTeamId, value.season);
  if (existing && existing.canonicalTeamId !== value.canonicalTeamId) throw new Error('team alias cannot be rebound');
  if (!existing) db.prepare('INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id, source_url) VALUES (?, ?, ?, ?, ?)').run(value.provider, value.providerTeamId, value.season, value.canonicalTeamId, value.sourceUrl ?? null);
  return {created: !existing};
}

function getPlayerAlias(db, provider, providerPlayerId, season) {
  return db.prepare('SELECT provider, provider_player_id AS providerPlayerId, season, canonical_player_id AS canonicalPlayerId, provider_name AS providerName, canonical_team_id AS canonicalTeamId, resolution, confidence, source_url AS sourceUrl FROM player_aliases WHERE provider = ? AND provider_player_id = ? AND season = ?').get(provider, providerPlayerId, season) || null;
}

function putPlayerAlias(db, value) {
  const existing = getPlayerAlias(db, value.provider, value.providerPlayerId, value.season);
  if (existing && existing.canonicalPlayerId !== value.canonicalPlayerId) throw new Error('player alias cannot be rebound');
  if (!existing) db.prepare('INSERT INTO player_aliases (provider, provider_player_id, season, canonical_player_id, provider_name, canonical_team_id, resolution, confidence, source_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(value.provider, value.providerPlayerId, value.season, value.canonicalPlayerId, value.providerName, value.canonicalTeamId ?? null, value.resolution, value.confidence, value.sourceUrl ?? null);
  return {created: !existing};
}

function getGameSource(db, provider, providerGameId) {
  return db.prepare('SELECT game_id AS gameId, provider, provider_game_id AS providerGameId, source_url AS sourceUrl, status, scheduled_at AS scheduledAt, home_score AS homeScore, away_score AS awayScore, payload_json AS payloadJson, payload_hash AS payloadHash, fetched_at AS fetchedAt FROM game_sources WHERE provider = ? AND provider_game_id = ?').get(provider, providerGameId) || null;
}

function putGameSource(db, value) {
  const hash = value.payloadHash || payloadHash(value.payload);
  const payloadJson = canonicalJson(value.payload);
  const existing = getGameSource(db, value.provider, value.providerGameId);
  db.prepare(`INSERT INTO game_sources (game_id, provider, provider_game_id, source_url, status, scheduled_at, home_score, away_score, payload_json, payload_hash, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider, provider_game_id) DO UPDATE SET game_id = excluded.game_id, source_url = excluded.source_url, status = excluded.status,
      scheduled_at = excluded.scheduled_at, home_score = excluded.home_score, away_score = excluded.away_score,
      payload_json = excluded.payload_json, payload_hash = excluded.payload_hash, fetched_at = excluded.fetched_at`)
    .run(value.gameId, value.provider, value.providerGameId, value.sourceUrl ?? null, value.status, value.scheduledAt,
      value.homeScore ?? null, value.awayScore ?? null, payloadJson, hash, value.fetchedAt);
  const observation = db.prepare('INSERT OR IGNORE INTO game_source_observations (provider, provider_game_id, payload_hash, import_run_id, observed_at, status, home_score, away_score, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(value.provider, value.providerGameId, hash, value.importRunId, value.fetchedAt, value.status, value.homeScore ?? null, value.awayScore ?? null, payloadJson);
  return {changed: !existing || existing.payloadHash !== hash, observationInserted: observation.changes === 1, payloadHash: hash};
}

function listGames(db, {season, status, from, to} = {}) {
  const clauses = [];
  const args = [];
  if (season) { clauses.push('season = ?'); args.push(season); }
  if (status) { clauses.push('status = ?'); args.push(status); }
  if (from) { clauses.push('scheduled_at >= ?'); args.push(from); }
  if (to) { clauses.push('scheduled_at < ?'); args.push(to); }
  const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
  return db.prepare(`SELECT id, sport, league, season, scheduled_at AS scheduledAt, status, home_team_id AS homeTeamId, away_team_id AS awayTeamId, home_score AS homeScore, away_score AS awayScore, selected_source AS selectedSource, updated_at AS updatedAt FROM games${where} ORDER BY scheduled_at, id`).all(...args);
}

function listImportRuns(db) {
  return db.prepare('SELECT id, started_at AS startedAt, finished_at AS finishedAt, season, requested_source AS requestedSource, selected_source AS selectedSource, fallback_from_run_id AS fallbackFromRunId, status, fixtures_seen AS fixturesSeen, final_games_seen AS finalGamesSeen, canonical_games_changed AS canonicalGamesChanged, player_lines_changed AS playerLinesChanged, aliases_created AS aliasesCreated, unresolved_identities AS unresolvedIdentities, warning_count AS warningCount, summary_json AS summaryJson FROM import_runs ORDER BY rowid').all().map(row => ({...row, summary: JSON.parse(row.summaryJson), summaryJson: undefined}));
}

module.exports = {
  canonicalJson,
  payloadHash,
  startImportRun,
  finishImportRun,
  getTeamAlias,
  putTeamAlias,
  getPlayerAlias,
  putPlayerAlias,
  getGameSource,
  putGameSource,
  listGames,
  listImportRuns,
};
