'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const {getTeamAlias, putTeamAlias, getPlayerAlias, putPlayerAlias} = require('./canonical-store');

function normalizePersonName(value) {
  return String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

function loadAliasOverrides(filePath = path.join(__dirname, '..', 'data', 'player-alias-overrides.json')) {
  if (!fs.existsSync(filePath)) return [];
  const value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!value || value.version !== 1 || !Array.isArray(value.aliases)) throw new Error('player alias overrides must have version 1 and aliases');
  return value.aliases;
}

function resolveTeam(db, value) {
  const alias = getTeamAlias(db, value.provider, value.providerTeamId, value.season);
  if (alias) return {id: alias.canonicalTeamId, created: false, resolution: 'provider-id', confidence: 1, issues: []};
  const exact = db.prepare('SELECT id FROM canonical_teams WHERE sport = ? AND league = ? AND lower(name) = lower(?)').all(value.sport, value.league, value.name);
  const id = exact.length === 1 ? exact[0].id : (value.idFactory || crypto.randomUUID)();
  const resolution = exact.length === 1 ? 'name-team' : 'provider-id';
  if (exact.length !== 1) db.prepare('INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, ?, ?, ?, 1)').run(id, value.sport, value.league, value.name);
  const aliasResult = putTeamAlias(db, {provider: value.provider, providerTeamId: value.providerTeamId, season: value.season, canonicalTeamId: id, sourceUrl: value.sourceUrl});
  return {id, created: aliasResult.created || exact.length !== 1, resolution, confidence: 1, issues: exact.length > 1 ? ['ambiguous team name'] : []};
}

function resolvePlayer(db, value) {
  const alias = getPlayerAlias(db, value.provider, value.providerPlayerId, value.season);
  if (alias) return {id: alias.canonicalPlayerId, created: false, resolution: alias.resolution, confidence: alias.confidence, issues: []};
  const overrides = value.overrides || loadAliasOverrides();
  const reviewed = overrides.find(item => item.provider === value.provider && item.providerPlayerId === value.providerPlayerId && item.season === value.season);
  let id;
  let resolution;
  let confidence;
  let issues = [];
  if (reviewed) {
    id = reviewed.canonicalPlayerId;
    resolution = 'reviewed';
    confidence = 0.95;
  } else {
    const normalized = normalizePersonName(value.providerName);
    const candidates = db.prepare('SELECT id, display_name AS displayName FROM canonical_players WHERE sport = ?').all('basketball')
      .filter(row => normalizePersonName(row.displayName) === normalized);
    const contextFor = candidate => {
      const seasonAlias = db.prepare('SELECT 1 AS found FROM player_aliases WHERE canonical_player_id = ? AND season = ? AND canonical_team_id IS NOT NULL LIMIT 1').get(candidate.id, value.season);
      const seasonLine = db.prepare(`SELECT 1 AS found FROM player_game_lines l
        JOIN games g ON g.id = l.game_id
        WHERE l.player_id = ? AND g.season = ? LIMIT 1`).get(candidate.id, value.season);
      const compatibleAlias = value.canonicalTeamId
        ? db.prepare('SELECT 1 AS found FROM player_aliases WHERE canonical_player_id = ? AND season = ? AND canonical_team_id = ? LIMIT 1').get(candidate.id, value.season, value.canonicalTeamId)
        : null;
      const compatibleLine = value.canonicalTeamId
        ? db.prepare(`SELECT 1 AS found FROM player_game_lines l
          JOIN games g ON g.id = l.game_id
          WHERE l.player_id = ? AND g.season = ? AND l.team_id = ? LIMIT 1`).get(candidate.id, value.season, value.canonicalTeamId)
        : null;
      // A different athlete id from this provider and season already lives on this record: not the same person.
      const otherAthlete = db.prepare(`SELECT 1 AS found FROM player_aliases
        WHERE canonical_player_id = ? AND provider = ? AND season = ? AND provider_player_id <> ? LIMIT 1`)
        .get(candidate.id, value.provider, value.season, value.providerPlayerId);
      return {hasSeasonContext: Boolean(seasonAlias || seasonLine), compatible: Boolean(compatibleAlias || compatibleLine) && !otherAthlete};
    };
    const contextual = candidates.map(candidate => ({...candidate, ...contextFor(candidate)}));
    const compatible = contextual.filter(candidate => candidate.compatible);
    if (contextual.length === 1 && compatible.length === 1 && contextual[0].hasSeasonContext) {
      id = compatible[0].id;
      resolution = 'name-team';
      confidence = 0.8;
    } else {
      id = (value.idFactory || crypto.randomUUID)();
      resolution = 'unresolved';
      confidence = 0;
      if (candidates.length > 1) issues.push('ambiguous full name');
      else if (candidates.length === 1) issues.push('incompatible or missing team context');
    }
  }
  const existing = db.prepare('SELECT id FROM canonical_players WHERE id = ?').get(id);
  if (!existing) db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run(id, 'basketball', value.providerName, value.birthDate ?? null, value.now || new Date().toISOString());
  const aliasResult = putPlayerAlias(db, {
    provider: value.provider,
    providerPlayerId: value.providerPlayerId,
    season: value.season,
    canonicalPlayerId: id,
    providerName: value.providerName,
    canonicalTeamId: value.canonicalTeamId,
    resolution,
    confidence,
    sourceUrl: reviewed?.sourceUrl || value.sourceUrl,
  });
  return {id, created: aliasResult.created || !existing, resolution, confidence, issues};
}

function resolveGame(db, value) {
  const source = db.prepare('SELECT game_id AS gameId FROM game_sources WHERE provider = ? AND provider_game_id = ?').get(value.provider, value.providerGameId);
  if (source) return {id: source.gameId, created: false, resolution: 'provider-id', confidence: 1, issues: []};
  let candidates = db.prepare(`SELECT id, status FROM games WHERE league = ? AND season = ? AND home_team_id = ? AND away_team_id = ?
    AND ABS(julianday(scheduled_at) - julianday(?)) <= 0.25`).all(value.league, value.season, value.homeTeamId, value.awayTeamId, value.scheduledAt);
  // A repaired duplicate stays in the table as cancelled; it must not make the real game ambiguous.
  if (candidates.length > 1) candidates = candidates.filter(candidate => candidate.status !== 'cancelled');
  if (candidates.length > 1) throw new Error(`ambiguous game identity for ${value.providerGameId}`);
  const id = candidates.length === 1 ? candidates[0].id : (value.idFactory || crypto.randomUUID)();
  return {id, created: candidates.length === 0, resolution: candidates.length === 1 ? 'schedule-teams' : 'provider-id', confidence: candidates.length === 1 ? 0.9 : 1, issues: []};
}

module.exports = {normalizePersonName, loadAliasOverrides, resolveTeam, resolvePlayer, resolveGame};
