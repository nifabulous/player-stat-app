'use strict';

// Football entities (competitions, seasons, teams, players) and the source-id map every writer resolves through.

const crypto = require('node:crypto');
const {COMPETITIONS, competitionId: lookupCompetitionId} = require('./football-normalize');

const FOOTBALL_ID_FLOOR = 1000001;
const CONFIDENCE = new Set(['exact', 'birth_date', 'anchored', 'name', 'manual']);
const ALIAS_CONFIDENCE = new Set(['exact', 'anchored', 'name', 'manual']);
const KINDS = new Set(['team', 'player']);
const MULTI_ID_SOURCES = new Set(['fbref']);

function stamp(now) {
  return typeof now === 'function' ? now() : (now || new Date().toISOString());
}

function ensureCompetition(db, name) {
  const id = lookupCompetitionId(name);
  const meta = COMPETITIONS[id];
  db.prepare('INSERT INTO football_competitions (id, name, country, kind) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
    .run(id, meta.name, meta.country, meta.kind);
  return {id, name: meta.name, country: meta.country, kind: meta.kind};
}

function ensureSeason(db, {competitionId, label, format}) {
  const existing = db.prepare('SELECT id FROM football_seasons WHERE competition_id = ? AND label = ?').get(competitionId, label);
  if (existing) return existing.id;
  const next = db.prepare('SELECT COALESCE(MAX(id), ?) AS id FROM football_seasons').get(FOOTBALL_ID_FLOOR - 1).id + 1;
  db.prepare('INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (?, ?, ?, ?)')
    .run(next, competitionId, label, format);
  return next;
}

function refreshSeasonDates(db, seasonId) {
  db.prepare(`UPDATE football_seasons SET
      start_date = (SELECT MIN(match_date) FROM football_source_matches WHERE season_id = ?),
      end_date = (SELECT MAX(match_date) FROM football_source_matches WHERE season_id = ?)
    WHERE id = ?`).run(seasonId, seasonId, seasonId);
}

function resolve(db, source, kind, sourceId) {
  const row = db.prepare('SELECT entity_id AS entityId FROM football_source_ids WHERE source = ? AND kind = ? AND source_id = ?')
    .get(source, kind, String(sourceId));
  return row ? row.entityId : null;
}

function mapSourceId(db, {source, kind, sourceId, entityId, confidence, sourceName = null, now}) {
  if (!KINDS.has(kind)) throw new Error(`unknown source id kind "${kind}"`);
  if (!CONFIDENCE.has(confidence)) throw new Error(`unknown link confidence "${confidence}"`);
  db.prepare(`INSERT INTO football_source_ids (source, kind, source_id, entity_id, confidence, source_name, linked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source, kind, source_id) DO UPDATE SET
      entity_id = excluded.entity_id,
      confidence = excluded.confidence,
      source_name = COALESCE(excluded.source_name, football_source_ids.source_name),
      linked_at = excluded.linked_at`)
    .run(source, kind, String(sourceId), entityId, confidence, sourceName, stamp(now));
}

function mapTeamAlias(db, {competitionId, source, sourceTeamId, entityTeamId, confidence, now}) {
  if (!ALIAS_CONFIDENCE.has(confidence)) throw new Error(`unknown team alias confidence "${confidence}"`);
  db.prepare(`INSERT INTO football_team_aliases
      (competition_id, source, source_team_id, entity_team_id, confidence, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(competition_id, source, source_team_id) DO UPDATE SET
      entity_team_id = excluded.entity_team_id,
      confidence = excluded.confidence,
      created_at = excluded.created_at`)
    .run(competitionId, source, String(sourceTeamId), entityTeamId, confidence, stamp(now));
}

function resolveTeamAlias(db, {competitionId, source, sourceTeamId}) {
  return db.prepare(`SELECT entity_team_id AS entityTeamId
    FROM football_team_aliases WHERE competition_id = ? AND source = ? AND source_team_id = ?`)
    .get(competitionId, source, String(sourceTeamId))?.entityTeamId || null;
}

function createTeam(db, {name, country = null}) {
  const id = `ft_${crypto.randomUUID()}`;
  db.prepare('INSERT INTO football_teams (id, name, country) VALUES (?, ?, ?)').run(id, name, country);
  return id;
}

function createPlayer(db, {name, birthDate = null}) {
  const id = `fp_${crypto.randomUUID()}`;
  db.prepare('INSERT INTO football_players (id, display_name, birth_date) VALUES (?, ?, ?)').run(id, name, birthDate);
  return id;
}

function resolveOrCreatePlayer(db, {source, sourcePlayerId, name, birthDate = null, now}) {
  const existing = resolve(db, source, 'player', sourcePlayerId);
  if (existing) {
    if (birthDate) db.prepare('UPDATE football_players SET birth_date = ? WHERE id = ? AND birth_date IS NULL').run(birthDate, existing);
    return existing;
  }
  const id = createPlayer(db, {name, birthDate});
  mapSourceId(db, {source, kind: 'player', sourceId: sourcePlayerId, entityId: id, confidence: 'exact', sourceName: name, now});
  return id;
}

function playerSources(db, playerId) {
  return db.prepare("SELECT DISTINCT source FROM football_source_ids WHERE kind = 'player' AND entity_id = ?")
    .all(playerId).map(row => row.source);
}

function mergePlayers(db, {fromId, intoId}) {
  if (fromId === intoId) return intoId;
  for (const table of ['football_player_lines', 'football_lineups']) {
    const clash = db.prepare(`SELECT a.match_id AS matchId, a.source FROM ${table} a
        JOIN ${table} b ON b.match_id = a.match_id AND b.source = a.source
      WHERE a.player_id = ? AND b.player_id = ? LIMIT 1`).get(fromId, intoId);
    if (clash) throw new Error(`players ${fromId} and ${intoId} both appear in ${clash.source} match ${clash.matchId}`);
  }
  const intoSources = new Set(playerSources(db, intoId));
  const shared = playerSources(db, fromId).filter(source => intoSources.has(source) && !MULTI_ID_SOURCES.has(source));
  if (shared.length) throw new Error(`players ${fromId} and ${intoId} both hold ${shared.join(', ')} ids`);
  db.prepare('UPDATE football_player_lines SET player_id = ? WHERE player_id = ?').run(intoId, fromId);
  db.prepare('UPDATE football_lineups SET player_id = ? WHERE player_id = ?').run(intoId, fromId);
  db.prepare("UPDATE football_source_ids SET entity_id = ? WHERE kind = 'player' AND entity_id = ?").run(intoId, fromId);
  db.prepare(`UPDATE football_players SET birth_date = COALESCE(birth_date, (SELECT birth_date FROM football_players WHERE id = ?))
    WHERE id = ?`).run(fromId, intoId);
  db.prepare('DELETE FROM football_players WHERE id = ?').run(fromId);
  return intoId;
}

function splitSourcePlayer(db, {source, sourcePlayerId, name, now}) {
  const current = resolve(db, source, 'player', sourcePlayerId);
  if (!current) throw new Error(`no ${source} player ${sourcePlayerId}`);
  const birthDate = db.prepare('SELECT birth_date AS birthDate FROM football_players WHERE id = ?').get(current).birthDate;
  const id = createPlayer(db, {name, birthDate});
  mapSourceId(db, {source, kind: 'player', sourceId: sourcePlayerId, entityId: id, confidence: 'manual', sourceName: name, now});
  db.prepare('UPDATE football_player_lines SET player_id = ? WHERE source = ? AND source_player_id = ?').run(id, source, String(sourcePlayerId));
  db.prepare('UPDATE football_lineups SET player_id = ? WHERE source = ? AND source_player_id = ?').run(id, source, String(sourcePlayerId));
  return id;
}

function orphanReport(db) {
  const teams = db.prepare(`SELECT source, source_id AS sourceId, entity_id AS entityId FROM football_source_ids s
    WHERE kind = 'team' AND NOT EXISTS (SELECT 1 FROM football_teams t WHERE t.id = s.entity_id)`).all().map(row => ({...row}));
  const players = db.prepare(`SELECT source, source_id AS sourceId, entity_id AS entityId FROM football_source_ids s
    WHERE kind = 'player' AND NOT EXISTS (SELECT 1 FROM football_players p WHERE p.id = s.entity_id)`).all().map(row => ({...row}));
  return {teams, players, ok: teams.length === 0 && players.length === 0};
}

module.exports = {
  FOOTBALL_ID_FLOOR,
  stamp,
  ensureCompetition,
  ensureSeason,
  refreshSeasonDates,
  resolve,
  mapSourceId,
  mapTeamAlias,
  resolveTeamAlias,
  createTeam,
  createPlayer,
  resolveOrCreatePlayer,
  mergePlayers,
  splitSourcePlayer,
  orphanReport,
};
