'use strict';

const crypto = require('node:crypto');
const {assertNormalizedNbaBatch} = require('./nba-batch');
const {resolveTeam, resolvePlayer, resolveGame} = require('./identity');
const {mapBasketballPosition, resolvePosition, POSITION_SOURCE_PRIORITY} = require('./positions');
const {putTeamAlias, putPlayerAlias, putGameSource, startImportRun, finishImportRun} = require('./canonical-store');
const {rebuildCurrentBasketballDataset} = require('./rebuild-basketball-history');
const {shouldRebuildReadModel} = require('./import-run-policy');

function pointsWarning(line) {
  const c = line.counts;
  if (![line.points, c.fgm, c.tpm, c.ftm].every(value => typeof value === 'number' && Number.isFinite(value))) return null;
  const components = 2 * (c.fgm - c.tpm) + 3 * c.tpm + c.ftm;
  return components === line.points ? null : `provider PTS ${line.points} disagrees with shooting components ${components}`;
}

function validateNbaBatch(input) {
  const batch = assertNormalizedNbaBatch(input);
  const warnings = [];
  let finalGamesSeen = 0;
  for (const game of batch.games) {
    if (game.status === 'final') {
      finalGamesSeen++;
      if (game.playerLines.length === 0) throw new Error(`final game ${game.providerGameId} has no player lines`);
      const totals = new Map([[game.homeProviderTeamId, 0], [game.awayProviderTeamId, 0]]);
      for (const line of game.playerLines) {
        if (line.points === null) throw new Error(`final game ${game.providerGameId} has a player without provider points`);
        if (line.played !== false) totals.set(line.providerTeamId, totals.get(line.providerTeamId) + line.points);
        const warning = pointsWarning(line);
        if (warning) warnings.push({type: 'points-components', providerGameId: game.providerGameId, providerPlayerId: line.providerPlayerId, message: warning});
        if (!line.rawPosition) warnings.push({type: 'unresolved-position', providerGameId: game.providerGameId, providerPlayerId: line.providerPlayerId});
      }
      if (totals.get(game.homeProviderTeamId) !== game.homeScore || totals.get(game.awayProviderTeamId) !== game.awayScore) {
        throw new Error(`final game ${game.providerGameId} player points do not reconcile to team score`);
      }
    }
  }
  return {batch, warnings, counters: {fixturesSeen: batch.games.length, finalGamesSeen}};
}

function runTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function positionForLine(line, fetchedAt) {
  const evidence = line.positionEvidence;
  return evidence?.source === 'official'
    ? resolvePosition({official: {...evidence, rawPosition: evidence.rawPosition || line.rawPosition}})
    : evidence?.source === 'reviewed'
      ? resolvePosition({reviewed: {...evidence, rawPosition: evidence.rawPosition || line.rawPosition}})
      : resolvePosition({flashscore: line.rawPosition ? {rawPosition: line.rawPosition, sourceUrl: line.sourceUrl, retrievedAt: fetchedAt} : null});
}

function storePosition(db, {playerId, season, line, fetchedAt}) {
  const position = positionForLine(line, fetchedAt);
  if (position.primaryPosition) {
    const existing = db.prepare('SELECT source, confidence FROM player_positions WHERE player_id = ? AND season = ?').get(playerId, season);
    const incomingPriority = POSITION_SOURCE_PRIORITY[position.source] ?? 0;
    const existingPriority = POSITION_SOURCE_PRIORITY[existing?.source] ?? 0;
    const shouldStore = !existing || incomingPriority > existingPriority || (incomingPriority === existingPriority && position.confidence >= existing.confidence);
    if (shouldStore) {
      db.prepare(`INSERT INTO player_positions (player_id, season, primary_position, secondary_position, source, confidence, source_url, retrieved_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(player_id, season) DO UPDATE SET primary_position = excluded.primary_position, secondary_position = excluded.secondary_position,
          source = excluded.source, confidence = excluded.confidence, source_url = excluded.source_url, retrieved_at = excluded.retrieved_at`).run(playerId, season, position.primaryPosition, position.secondaryPosition, position.source, position.confidence, position.sourceUrl, position.retrievedAt || fetchedAt);
    }
  }
  return position;
}

function promoteNbaBatch(inputDb, input, {importRunId, now = new Date().toISOString(), dryRun = false, positionsOnly = false, rebuildReadModel = true, idFactory = crypto.randomUUID} = {}) {
  if (!importRunId) throw new Error('importRunId is required for promotion');
  const db = inputDb;
  try {
    const validated = validateNbaBatch(input);
    if (dryRun) return {status: 'dry-run', warnings: validated.warnings, counters: validated.counters};
    const result = runTransaction(db, () => {
      const teamMap = new Map();
      let aliasesCreated = 0;
      let unresolvedIdentities = 0;
      for (const team of validated.batch.teams) {
        const resolved = resolveTeam(db, {provider: validated.batch.provider, providerTeamId: team.providerTeamId, season: validated.batch.season, sport: 'basketball', league: validated.batch.league, name: team.name, sourceUrl: team.sourceUrl, idFactory});
        teamMap.set(team.providerTeamId, resolved.id);
        if (resolved.created) aliasesCreated++;
        unresolvedIdentities += resolved.issues.length;
      }
      const counters = {...validated.counters, aliasesCreated, unresolvedIdentities, canonicalGamesChanged: 0, playerLinesChanged: 0, positionEvidenceRows: 0, warningCount: validated.warnings.length};
      for (const row of validated.batch.positionRows || []) {
        const teamId = teamMap.get(row.providerTeamId);
        const player = resolvePlayer(db, {provider: validated.batch.provider, providerPlayerId: row.providerPlayerId, season: validated.batch.season, providerName: row.providerName, providerTeamId: row.providerTeamId, canonicalTeamId: teamId, birthDate: null, sourceUrl: row.sourceUrl, idFactory});
        if (player.resolution === 'unresolved') unresolvedIdentities++;
        const position = storePosition(db, {
          playerId: player.id,
          season: validated.batch.season,
          line: {rawPosition: row.rawPosition, positionEvidence: row.positionEvidence, sourceUrl: row.sourceUrl},
          fetchedAt: validated.batch.fetchedAt,
        });
        if (position.primaryPosition) counters.positionEvidenceRows++;
      }
      for (const game of validated.batch.games) {
        if (positionsOnly && game.status !== 'final') continue;
        const homeTeamId = teamMap.get(game.homeProviderTeamId);
        const awayTeamId = teamMap.get(game.awayProviderTeamId);
        const resolvedGame = resolveGame(db, {provider: validated.batch.provider, providerGameId: game.providerGameId, season: validated.batch.season, league: validated.batch.league, scheduledAt: game.scheduledAt, homeTeamId, awayTeamId, idFactory});
        const existing = db.prepare('SELECT id, status, home_score AS homeScore, away_score AS awayScore, selected_source AS selectedSource FROM games WHERE id = ?').get(resolvedGame.id);
        if (positionsOnly) {
          if (!existing) throw new Error(`positions-only requires an existing canonical game for ${game.providerGameId}`);
          for (const line of game.playerLines) {
            const teamId = teamMap.get(line.providerTeamId);
            const player = resolvePlayer(db, {provider: validated.batch.provider, providerPlayerId: line.providerPlayerId, season: validated.batch.season, providerName: line.providerName, providerTeamId: line.providerTeamId, canonicalTeamId: teamId, birthDate: line.birthDate, sourceUrl: line.sourceUrl, idFactory});
            if (player.resolution === 'unresolved') unresolvedIdentities++;
            const position = storePosition(db, {playerId: player.id, season: validated.batch.season, line, fetchedAt: validated.batch.fetchedAt});
            if (position.primaryPosition && !((validated.batch.positionRows || []).length > 0)) counters.positionEvidenceRows++;
          }
          continue;
        }
        let gameFieldsChanged = false;
        if (!existing) {
          db.prepare('INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(resolvedGame.id, 'basketball', validated.batch.league, validated.batch.season, game.scheduledAt, game.status, homeTeamId, awayTeamId, game.homeScore, game.awayScore, validated.batch.provider, now);
          counters.canonicalGamesChanged++;
        } else {
          const changed = existing.status !== game.status || existing.homeScore !== game.homeScore || existing.awayScore !== game.awayScore || existing.selectedSource !== validated.batch.provider;
          gameFieldsChanged = changed;
          db.prepare('UPDATE games SET scheduled_at = ?, status = ?, home_team_id = ?, away_team_id = ?, home_score = ?, away_score = ?, selected_source = ?, updated_at = ? WHERE id = ?').run(game.scheduledAt, game.status, homeTeamId, awayTeamId, game.homeScore, game.awayScore, validated.batch.provider, now, resolvedGame.id);
          if (changed) counters.canonicalGamesChanged++;
          if (existing.status === 'final' && (existing.homeScore !== game.homeScore || existing.awayScore !== game.awayScore)) validated.warnings.push({type: 'corrected-final-score', providerGameId: game.providerGameId});
        }
        const source = putGameSource(db, {gameId: resolvedGame.id, provider: validated.batch.provider, providerGameId: game.providerGameId, sourceUrl: game.sourceUrl, status: game.status, scheduledAt: game.scheduledAt, homeScore: game.homeScore, awayScore: game.awayScore, payload: game.payload, fetchedAt: validated.batch.fetchedAt, importRunId});
        if (source.changed && existing && !gameFieldsChanged) counters.canonicalGamesChanged++;
        const storedLineCount = existing ? db.prepare('SELECT COUNT(*) AS n FROM player_game_lines WHERE game_id = ?').get(resolvedGame.id).n : 0;
        const playerLineShapeChanged = Boolean(existing && game.status === 'final' && storedLineCount !== game.playerLines.length);
        if (!source.changed && existing && !playerLineShapeChanged) continue;
        db.prepare('DELETE FROM player_game_lines WHERE game_id = ?').run(resolvedGame.id);
        for (const line of game.playerLines) {
          const teamId = teamMap.get(line.providerTeamId);
          const player = resolvePlayer(db, {provider: validated.batch.provider, providerPlayerId: line.providerPlayerId, season: validated.batch.season, providerName: line.providerName, providerTeamId: line.providerTeamId, canonicalTeamId: teamId, birthDate: line.birthDate, sourceUrl: line.sourceUrl, idFactory});
          if (player.resolution === 'unresolved') unresolvedIdentities++;
          const position = storePosition(db, {playerId: player.id, season: validated.batch.season, line, fetchedAt: validated.batch.fetchedAt});
          db.prepare('INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at, played, availability_status, not_played_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(resolvedGame.id, player.id, teamId, validated.batch.provider, line.started === null ? null : (line.started ? 1 : 0), position.primaryPosition, line.minutes, line.points, JSON.stringify(line.counts), line.rating, line.sourceUrl, now, line.played === false ? 0 : 1, line.availabilityStatus, line.notPlayedReason);
          counters.playerLinesChanged++;
        }
      }
      if (rebuildReadModel && shouldRebuildReadModel(counters)) {
        rebuildCurrentBasketballDataset(db, {season: validated.batch.season, now, withinTransaction: true});
      }
      counters.unresolvedIdentities = unresolvedIdentities;
      return {counters, warnings: validated.warnings};
    });
    const summary = {warnings: result.warnings};
    finishImportRun(db, importRunId, {status: 'succeeded', finishedAt: now, counters: result.counters, summary});
    return {status: 'succeeded', ...result};
  } catch (error) {
    try { finishImportRun(db, importRunId, {status: 'failed', finishedAt: now, summary: {error: error.message}}); } catch {}
    throw error;
  }
}

module.exports = {validateNbaBatch, promoteNbaBatch};
