'use strict';

const crypto = require('node:crypto');
const {personalFoulsFromCounts} = require('./personal-fouls-coverage');

function idFor(value) { return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 32); }
function parseJson(value, fallback = {}) { try { return JSON.parse(value || ''); } catch { return fallback; } }

function persistSpecialistForecasts(db, {
  agentRunId,
  agentName,
  modelVersion,
  sport = 'basketball',
  league = 'NBA',
  season,
  forecastAt,
  dataCutoff,
  projections = [],
} = {}) {
  if (!agentRunId || !agentName || !modelVersion) throw new Error('agentRunId, agentName, and modelVersion are required');
  const insert = db.prepare(`INSERT OR IGNORE INTO specialist_forecasts
    (id, agent_run_id, agent_name, model_version, sport, league, season, game_id, player_id,
     forecast_at, data_cutoff, expected_minutes, foul_rate_per_minute, expected_personal_fouls,
     probabilities_json, opponent_factor, injury_status, reason_codes_json, input_evidence_json, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`);
  let inserted = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const item of projections) {
      if (!item?.gameId || !item?.playerId) continue;
      const id = `forecast-${idFor(`${agentRunId}:${item.gameId}:${item.playerId}`)}`;
      const result = insert.run(id, agentRunId, agentName, modelVersion, sport, league, season, item.gameId, item.playerId,
        forecastAt, dataCutoff, item.expectedMinutes ?? null, item.adjustedFoulRatePerMinute ?? item.foulRatePerMinute ?? null,
        item.expectedPersonalFouls ?? null, JSON.stringify(item.probabilities || {}), item.opponentFactor ?? null,
        item.injuryStatus ?? null, JSON.stringify(item.reasonCodes || []), JSON.stringify({agentRunId, gameId: item.gameId, playerId: item.playerId}), forecastAt);
      inserted += result.changes;
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return {inserted, skipped: projections.length - inserted};
}

function settleSpecialistForecasts(db, {
  agentName = 'pf-specialist',
  sport = 'basketball',
  season = '2026/27',
  now = new Date().toISOString(),
} = {}) {
  const forecasts = db.prepare(`
    SELECT f.id, f.game_id AS gameId, f.player_id AS playerId, f.status,
           g.scheduled_at AS scheduledAt, l.played, l.counts_json AS countsJson,
           l.updated_at AS lineUpdatedAt
    FROM specialist_forecasts f JOIN games g ON g.id = f.game_id
    LEFT JOIN player_game_lines l ON l.game_id = f.game_id AND l.player_id = f.player_id
    WHERE f.agent_name = ? AND f.sport = ? AND f.season = ?
      AND f.status IN ('pending', 'settled', 'corrected', 'void') AND g.status = 'final'
    ORDER BY g.scheduled_at ASC, f.id ASC
  `).all(agentName, sport, season);
  const latestSettlement = db.prepare('SELECT * FROM specialist_forecast_settlements WHERE forecast_id = ? ORDER BY revision DESC LIMIT 1');
  const insertSettlement = db.prepare(`INSERT INTO specialist_forecast_settlements
    (id, forecast_id, actual_personal_fouls, actual_played, settlement_status, source, observed_at, revision, settled_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateForecast = db.prepare('UPDATE specialist_forecasts SET status = ?, settled_at = ? WHERE id = ?');
  const result = {settled: 0, void: 0, revised: 0, pending: 0};
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of forecasts) {
      const played = row.played === null || row.played === undefined ? true : Boolean(row.played);
      const pf = personalFoulsFromCounts(row.countsJson);
      if (!played) {
        const existing = latestSettlement.get(row.id);
        if (!existing || existing.settlement_status !== 'void') {
          const revision = Number(existing?.revision || 0) + 1;
          insertSettlement.run(`settlement-${idFor(`${row.id}:${revision}:void`)}`, row.id, null, 0, 'void', 'player_game_lines', row.lineUpdatedAt || now, revision, now);
          result.void += 1;
        }
        updateForecast.run('void', now, row.id);
        continue;
      }
      if (pf === null) { result.pending += 1; continue; }
      const existing = latestSettlement.get(row.id);
      const changed = !existing || existing.actual_personal_fouls !== pf || existing.actual_played !== 1 || existing.settlement_status !== 'settled';
      if (changed) {
        const revision = Number(existing?.revision || 0) + 1;
        insertSettlement.run(`settlement-${idFor(`${row.id}:${revision}:${pf}`)}`, row.id, pf, 1, 'settled', 'player_game_lines', row.lineUpdatedAt || now, revision, now);
        if (existing) result.revised += 1; else result.settled += 1;
      }
      updateForecast.run(existing && changed ? 'corrected' : row.status === 'corrected' ? 'corrected' : 'settled', now, row.id);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return result;
}

function listSpecialistForecasts(db, {agentName = 'pf-specialist', sport = 'basketball', season = '2026/27', playerId = null, gameId = null, status = null, limit = 500, offset = 0, latestOnly = false, modelVersion = null} = {}) {
  const clauses = ['f.agent_name = ?', 'f.sport = ?', 'f.season = ?', 'julianday(f.forecast_at) < julianday(g.scheduled_at)', 'julianday(f.data_cutoff) < julianday(g.scheduled_at)'];
  const args = [agentName, sport, season];
  if (playerId) { clauses.push('f.player_id = ?'); args.push(playerId); }
  if (gameId) { clauses.push('f.game_id = ?'); args.push(gameId); }
  if (status) { clauses.push('f.status = ?'); args.push(status); }
  if (modelVersion) { clauses.push('f.model_version = ?'); args.push(modelVersion); }
  const ranked = latestOnly ? `, ROW_NUMBER() OVER (PARTITION BY f.game_id, f.player_id ORDER BY f.forecast_at DESC, f.id DESC) AS forecastRank` : '';
  const latestClause = latestOnly ? ' AND forecastRank = 1' : '';
  const limitClause = ' LIMIT ? OFFSET ?';
  args.push(Math.max(1, Math.min(2000, Number(limit) || 500)), Math.max(0, Number(offset) || 0));
  return db.prepare(`SELECT * FROM (SELECT f.id, f.agent_run_id AS agentRunId, f.agent_name AS agentName, f.model_version AS modelVersion,
      f.game_id AS gameId, f.player_id AS playerId, COALESCE(p.preferred_name, p.display_name) AS playerName,
      f.forecast_at AS forecastAt, f.data_cutoff AS dataCutoff, f.expected_minutes AS expectedMinutes,
      f.foul_rate_per_minute AS foulRatePerMinute, f.expected_personal_fouls AS expectedPersonalFouls,
      f.probabilities_json AS probabilitiesJson, f.opponent_factor AS opponentFactor, f.injury_status AS injuryStatus,
      f.reason_codes_json AS reasonCodesJson, f.status, f.settled_at AS settledAt,
      s.actual_personal_fouls AS actualPersonalFouls, s.actual_played AS actualPlayed, s.settlement_status AS settlementStatus,
      s.revision AS settlementRevision, s.observed_at AS settlementObservedAt
      g.scheduled_at AS scheduledAt,
      f.created_at AS createdAt${ranked}
    FROM specialist_forecasts f JOIN canonical_players p ON p.id = f.player_id JOIN games g ON g.id = f.game_id
    LEFT JOIN specialist_forecast_settlements s ON s.forecast_id = f.id
      AND s.revision = (SELECT MAX(s2.revision) FROM specialist_forecast_settlements s2 WHERE s2.forecast_id = f.id)
    WHERE ${clauses.join(' AND ')}) rankedForecasts WHERE 1 = 1${latestClause} ORDER BY forecastAt DESC, id ASC${limitClause}`).all(...args)
    .map(row => ({...row, probabilities: parseJson(row.probabilitiesJson, {}), reasonCodes: parseJson(row.reasonCodesJson, [])}));
}

function specialistPerformance(db, options = {}) {
  const pageSize = 1000;
  const rows = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = listSpecialistForecasts(db, {...options, latestOnly: true, limit: pageSize, offset});
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  const finiteProbability = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
  const activeRows = rows.filter(row => !row.reasonCodes.includes('INJURY_OUT'));
  const injuryExcluded = rows.length - activeRows.length;
  const dnp = activeRows.filter(row => row.settlementStatus === 'void').length;
  const played = activeRows.filter(row => row.settlementStatus === 'settled' && row.actualPlayed === 1 && Number.isFinite(row.actualPersonalFouls));
  const mae = played.length ? played.reduce((sum, row) => sum + Math.abs(Number(row.expectedPersonalFouls) - row.actualPersonalFouls), 0) / played.length : null;
  const thresholds = {};
  for (let threshold = 1; threshold <= 6; threshold += 1) {
    const key = `p${threshold}Plus`;
    const sample = played.map(row => ({row, probability: finiteProbability(row.probabilities[key])})).filter(item => item.probability !== null);
    thresholds[key] = sample.length ? {
      count: sample.length,
      brier: sample.reduce((sum, item) => sum + ((item.probability - (item.row.actualPersonalFouls >= threshold ? 1 : 0)) ** 2), 0) / sample.length,
    } : {count: 0, brier: null};
  }
  const byModelVersion = {};
  for (const row of rows) {
    if (!byModelVersion[row.modelVersion]) byModelVersion[row.modelVersion] = {forecasts: 0, settled: 0};
    byModelVersion[row.modelVersion].forecasts += 1;
    if (row.settlementStatus === 'settled' && row.actualPlayed === 1) byModelVersion[row.modelVersion].settled += 1;
  }
  return {agentName: options.agentName || 'pf-specialist', season: options.season || '2026/27', forecasts: rows.length, settled: played.length, injuryExcluded, dnp, pending: rows.filter(row => row.status === 'pending').length, mae, thresholds, byModelVersion};
}

module.exports = {listSpecialistForecasts, persistSpecialistForecasts, settleSpecialistForecasts, specialistPerformance};
