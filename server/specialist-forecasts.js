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
  batchSize = 2000,
} = {}) {
  const selectForecasts = db.prepare(`
    SELECT f.id, f.game_id AS gameId, f.player_id AS playerId, f.status,
           g.scheduled_at AS scheduledAt, l.played, l.counts_json AS countsJson,
           l.updated_at AS lineUpdatedAt
    FROM specialist_forecasts f JOIN games g ON g.id = f.game_id
    LEFT JOIN player_game_lines l ON l.game_id = f.game_id AND l.player_id = f.player_id
    WHERE f.agent_name = ? AND f.sport = ? AND f.season = ?
      AND f.status IN ('pending', 'settled', 'corrected', 'void') AND g.status = 'final'
      AND (? IS NULL OR g.scheduled_at > ? OR (g.scheduled_at = ? AND f.id > ?))
    ORDER BY g.scheduled_at ASC, f.id ASC LIMIT ?
  `);
  const latestSettlement = db.prepare('SELECT * FROM specialist_forecast_settlements WHERE forecast_id = ? ORDER BY revision DESC LIMIT 1');
  // Settlement must read the same actual foul count the model trains on: the
  // latest observation imported by `now` wins over the box-score counts.
  const latestObservation = db.prepare(`SELECT personal_fouls AS personalFouls, observed_at AS observedAt, imported_at AS importedAt FROM personal_foul_observations
    WHERE game_id = ? AND player_id = ? AND imported_at <= ? AND observed_at <= ?
    ORDER BY imported_at DESC, observed_at DESC, id DESC LIMIT 1`);
  const insertSettlement = db.prepare(`INSERT INTO specialist_forecast_settlements
    (id, forecast_id, actual_personal_fouls, actual_played, settlement_status, source, observed_at, revision, settled_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateForecast = db.prepare('UPDATE specialist_forecasts SET status = ?, settled_at = ? WHERE id = ?');
  const result = {settled: 0, void: 0, revised: 0, pending: 0};
  const size = Math.max(1, Math.min(5000, Number(batchSize) || 2000));
  let lastScheduledAt = null;
  let lastId = '';
  for (;;) {
    const forecasts = selectForecasts.all(agentName, sport, season, lastScheduledAt, lastScheduledAt, lastScheduledAt, lastId, size);
    if (!forecasts.length) break;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of forecasts) {
      const played = row.played === null || row.played === undefined ? true : Boolean(row.played);
      const observation = latestObservation.get(row.gameId, row.playerId, now, now);
      const pf = observation ? personalFoulsFromCounts({pf: observation.personalFouls}) : personalFoulsFromCounts(row.countsJson);
      const source = observation ? 'personal_foul_observations' : 'player_game_lines';
      const observedAt = observation
        ? (Date.parse(observation.importedAt || '') > Date.parse(observation.observedAt || '') ? observation.importedAt : (observation.observedAt || observation.importedAt || now))
        : (row.lineUpdatedAt || now);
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
      const changed = !existing
        || existing.actual_personal_fouls !== pf
        || existing.actual_played !== 1
        || existing.settlement_status !== 'settled'
        || existing.source !== source
        || existing.observed_at !== observedAt;
      if (changed) {
        const revision = Number(existing?.revision || 0) + 1;
        insertSettlement.run(`settlement-${idFor(`${row.id}:${revision}:${pf}:${source}:${observedAt}`)}`, row.id, pf, 1, 'settled', source, observedAt, revision, now);
        if (existing) result.revised += 1; else result.settled += 1;
      }
      updateForecast.run(existing && changed ? 'corrected' : row.status === 'corrected' ? 'corrected' : 'settled', now, row.id);
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    const last = forecasts[forecasts.length - 1];
    lastScheduledAt = last.scheduledAt;
    lastId = last.id;
    if (forecasts.length < size) break;
  }
  return result;
}

function listSpecialistForecasts(db, {agentName = 'pf-specialist', sport = 'basketball', season = '2026/27', playerId = null, gameId = null, status = null, limit = 500, offset = 0, latestOnly = false, modelVersion = null} = {}) {
  const clauses = ['f.agent_name = ?', 'f.sport = ?', 'f.season = ?', 'julianday(f.forecast_at) < julianday(g.scheduled_at)', 'julianday(f.data_cutoff) < julianday(g.scheduled_at)'];
  const args = [agentName, sport, season];
  if (playerId) { clauses.push('f.player_id = ?'); args.push(playerId); }
  if (gameId) { clauses.push('f.game_id = ?'); args.push(gameId); }
  if (status) { clauses.push('f.status = ?'); args.push(status); }
  if (modelVersion) { clauses.push('f.model_version = ?'); args.push(modelVersion); }
  const ranked = latestOnly ? `, ROW_NUMBER() OVER (PARTITION BY f.game_id, f.player_id, f.model_version ORDER BY f.forecast_at DESC, f.id DESC) AS forecastRank` : '';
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
      s.revision AS settlementRevision, s.observed_at AS settlementObservedAt,
      g.scheduled_at AS scheduledAt,
      f.created_at AS createdAt${ranked}
    FROM specialist_forecasts f JOIN canonical_players p ON p.id = f.player_id JOIN games g ON g.id = f.game_id
    LEFT JOIN specialist_forecast_settlements s ON s.forecast_id = f.id
      AND s.revision = (SELECT MAX(s2.revision) FROM specialist_forecast_settlements s2 WHERE s2.forecast_id = f.id)
    WHERE ${clauses.join(' AND ')}) rankedForecasts WHERE 1 = 1${latestClause} ORDER BY forecastAt DESC, id ASC${limitClause}`).all(...args)
    .map(row => ({...row, probabilities: parseJson(row.probabilitiesJson, {}), reasonCodes: parseJson(row.reasonCodesJson, [])}));
}

function specialistPerformance(db, options = {}) {
  const clauses = ['f.agent_name = ?', 'f.sport = ?', 'f.season = ?', 'julianday(f.forecast_at) < julianday(g.scheduled_at)', 'julianday(f.data_cutoff) < julianday(g.scheduled_at)'];
  const args = [options.agentName || 'pf-specialist', options.sport || 'basketball', options.season || '2026/27'];
  const maxForecasts = Math.max(1, Math.min(100000, Number(options.maxForecasts) || 10000));
  if (options.modelVersion) { clauses.push('f.model_version = ?'); args.push(options.modelVersion); }
  const rows = db.prepare(`
    WITH forecast_scope AS (
      SELECT f.id, f.agent_run_id AS agentRunId, f.agent_name AS agentName, f.model_version AS modelVersion,
             f.game_id AS gameId, f.player_id AS playerId, f.expected_personal_fouls AS expectedPersonalFouls,
             f.probabilities_json AS probabilitiesJson, f.reason_codes_json AS reasonCodesJson, f.status,
             f.forecast_at AS forecastAt, f.data_cutoff AS dataCutoff, g.scheduled_at AS scheduledAt
      FROM specialist_forecasts f JOIN games g ON g.id = f.game_id
      WHERE ${clauses.join(' AND ')}
    ), ranked_forecast_scope AS (
      SELECT fs.*, ROW_NUMBER() OVER (PARTITION BY fs.gameId, fs.playerId, fs.modelVersion ORDER BY fs.forecastAt DESC, fs.id DESC) AS forecastRank
      FROM forecast_scope fs
    ), scoped_forecasts AS (
      SELECT rfs.*, COUNT(*) OVER () AS totalUnique
      FROM ranked_forecast_scope rfs WHERE rfs.forecastRank = 1
      ORDER BY rfs.forecastAt DESC, rfs.id ASC LIMIT ?
    ), ranked_settlements AS (
      SELECT s.*, ROW_NUMBER() OVER (PARTITION BY s.forecast_id ORDER BY s.revision DESC) AS settlementRank
      FROM specialist_forecast_settlements s JOIN scoped_forecasts fs ON fs.id = s.forecast_id
    ), ranked_forecasts AS (
      SELECT fs.id, fs.modelVersion, fs.expectedPersonalFouls, fs.probabilitiesJson, fs.reasonCodesJson, fs.status,
             rs.actual_personal_fouls AS actualPersonalFouls, rs.actual_played AS actualPlayed,
             rs.settlement_status AS settlementStatus, fs.totalUnique
      FROM scoped_forecasts fs LEFT JOIN ranked_settlements rs ON rs.forecast_id = fs.id AND rs.settlementRank = 1
    )
    SELECT modelVersion, MAX(totalUnique) AS totalUnique, COUNT(*) AS forecasts,
      SUM(CASE WHEN instr(reasonCodesJson, '"INJURY_OUT"') > 0 THEN 1 ELSE 0 END) AS injuryExcluded,
      SUM(CASE WHEN instr(reasonCodesJson, '"INJURY_OUT"') = 0 AND settlementStatus = 'void' THEN 1 ELSE 0 END) AS dnp,
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN instr(reasonCodesJson, '"INJURY_OUT"') = 0 AND settlementStatus = 'settled' AND actualPlayed = 1 AND actualPersonalFouls IS NOT NULL THEN 1 ELSE 0 END) AS settled,
      SUM(CASE WHEN instr(reasonCodesJson, '"INJURY_OUT"') = 0 AND settlementStatus = 'settled' AND actualPlayed = 1 AND actualPersonalFouls IS NOT NULL THEN ABS(expectedPersonalFouls - actualPersonalFouls) ELSE 0 END) AS maeSum,
      ${[1, 2, 3, 4, 5, 6].map(threshold => `
        SUM(CASE WHEN instr(reasonCodesJson, '"INJURY_OUT"') = 0 AND settlementStatus = 'settled' AND actualPlayed = 1 AND actualPersonalFouls IS NOT NULL AND json_type(probabilitiesJson, '$.p${threshold}Plus') IN ('integer', 'real') AND json_extract(probabilitiesJson, '$.p${threshold}Plus') BETWEEN 0 AND 1 THEN 1 ELSE 0 END) AS p${threshold}Count,
        SUM(CASE WHEN instr(reasonCodesJson, '"INJURY_OUT"') = 0 AND settlementStatus = 'settled' AND actualPlayed = 1 AND actualPersonalFouls IS NOT NULL AND json_type(probabilitiesJson, '$.p${threshold}Plus') IN ('integer', 'real') AND json_extract(probabilitiesJson, '$.p${threshold}Plus') BETWEEN 0 AND 1 THEN (json_extract(probabilitiesJson, '$.p${threshold}Plus') - CASE WHEN actualPersonalFouls >= ${threshold} THEN 1 ELSE 0 END) * (json_extract(probabilitiesJson, '$.p${threshold}Plus') - CASE WHEN actualPersonalFouls >= ${threshold} THEN 1 ELSE 0 END) ELSE 0 END) AS p${threshold}BrierSum`).join(',')}
    FROM ranked_forecasts GROUP BY modelVersion ORDER BY modelVersion
  `).all(...args, maxForecasts);
  const byModelVersion = {};
  const totalUnique = rows.length ? Number(rows[0].totalUnique || 0) : 0;
  for (const row of rows) {
    const settled = Number(row.settled || 0);
    const thresholds = {};
    for (let threshold = 1; threshold <= 6; threshold += 1) {
      const count = Number(row[`p${threshold}Count`] || 0);
      thresholds[`p${threshold}Plus`] = {count, brier: count ? Number(row[`p${threshold}BrierSum`] || 0) / count : null};
    }
    byModelVersion[row.modelVersion] = {
      forecasts: Number(row.forecasts || 0), settled, injuryExcluded: Number(row.injuryExcluded || 0), dnp: Number(row.dnp || 0),
      pending: Number(row.pending || 0), mae: settled ? Number(row.maeSum || 0) / settled : null, thresholds,
    };
  }
  const versions = Object.values(byModelVersion);
  const forecasts = versions.reduce((sum, row) => sum + row.forecasts, 0);
  const settled = versions.reduce((sum, row) => sum + row.settled, 0);
  const thresholds = {};
  for (let threshold = 1; threshold <= 6; threshold += 1) {
    const key = `p${threshold}Plus`;
    const count = versions.reduce((sum, row) => sum + row.thresholds[key].count, 0);
    const brierSum = versions.reduce((sum, row) => sum + (row.thresholds[key].brier === null ? 0 : row.thresholds[key].brier * row.thresholds[key].count), 0);
    thresholds[key] = {count, brier: count ? brierSum / count : null};
  }
  const injuryExcluded = versions.reduce((sum, row) => sum + row.injuryExcluded, 0);
  const dnp = versions.reduce((sum, row) => sum + row.dnp, 0);
  const pending = versions.reduce((sum, row) => sum + row.pending, 0);
  const maeSum = versions.reduce((sum, row) => sum + (row.mae === null ? 0 : row.mae * row.settled), 0);
  return {agentName: options.agentName || 'pf-specialist', season: options.season || '2026/27', forecasts, settled, injuryExcluded, dnp, pending, mae: settled ? maeSum / settled : null, thresholds, byModelVersion, evaluationLimit: maxForecasts, totalUnique, truncated: totalUnique > maxForecasts};
}

module.exports = {listSpecialistForecasts, persistSpecialistForecasts, settleSpecialistForecasts, specialistPerformance};
