'use strict';

const crypto = require('node:crypto');

function finite(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function parseCounts(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function personalFoulsFromCounts(value) {
  const counts = typeof value === 'string' ? parseCounts(value) : (value || {});
  // `pf: 0` is a real observation.  Only absent, null, malformed, or negative
  // values are treated as missing; never turn a missing stat into zero.
  const raw = counts.pf !== null && counts.pf !== undefined ? counts.pf
    : counts.personalFouls !== null && counts.personalFouls !== undefined ? counts.personalFouls
      : counts.fouls !== null && counts.fouls !== undefined ? counts.fouls : null;
  const number = finite(raw);
  return number !== null && Number.isInteger(number) && number >= 0 ? number : null;
}

function setPersonalFouls(countsValue, personalFouls) {
  let counts;
  try {
    const parsed = JSON.parse(countsValue || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {changed: false, counts: null, personalFouls: null, invalid: true};
    counts = parsed;
  } catch {
    return {changed: false, counts: null, personalFouls: null, invalid: true};
  }
  const value = finite(personalFouls);
  if (value === null || value < 0) return {changed: false, counts, personalFouls: null};
  const next = {...counts, pf: value};
  return {changed: JSON.stringify(next) !== JSON.stringify(counts), counts: next, personalFouls: value};
}

function coverageReport(db, {season = '2026/27', league = 'NBA', asOf = null} = {}) {
  const clauses = ["g.sport = 'basketball'", 'g.league = ?', 'g.season = ?', "g.status = 'final'"];
  const args = [league, season];
  if (asOf) { clauses.push('g.scheduled_at < ?', 'g.updated_at <= ?'); args.push(new Date(asOf).toISOString(), new Date(asOf).toISOString()); }
  const rows = db.prepare(`
    SELECT g.id AS gameId, g.scheduled_at AS scheduledAt,
           COUNT(CASE WHEN COALESCE(l.played, 1) = 1 THEN 1 END) AS playedRecords,
           SUM(CASE WHEN COALESCE(l.played, 1) = 1 AND COALESCE(json_extract(l.counts_json, '$.pf'), json_extract(l.counts_json, '$.personalFouls')) IS NOT NULL THEN 1 ELSE 0 END) AS pfRecords,
           SUM(CASE WHEN COALESCE(l.played, 1) = 1 AND COALESCE(json_extract(l.counts_json, '$.pf'), json_extract(l.counts_json, '$.personalFouls')) = 0 THEN 1 ELSE 0 END) AS zeroRecords
    FROM games g LEFT JOIN player_game_lines l ON l.game_id = g.id
    WHERE ${clauses.join(' AND ')}
    GROUP BY g.id ORDER BY g.scheduled_at ASC, g.id ASC
  `).all(...args);
  const missingGames = [];
  let playerGameRecords = 0;
  let recordsWithPersonalFouls = 0;
  let genuineZeroFoulRecords = 0;
  for (const row of rows) {
    const playedRecords = Number(row.playedRecords || 0);
    const pfRecords = Number(row.pfRecords || 0);
    const zeros = Number(row.zeroRecords || 0);
    playerGameRecords += playedRecords;
    recordsWithPersonalFouls += pfRecords;
    genuineZeroFoulRecords += zeros;
    if (playedRecords === 0 || pfRecords < playedRecords) {
      missingGames.push({gameId: row.gameId, scheduledAt: row.scheduledAt, playedRecords, recordsWithPersonalFouls: pfRecords, missingRecords: Math.max(0, playedRecords - pfRecords)});
    }
  }
  return {
    sport: 'basketball', league, season, asOf: asOf ? new Date(asOf).toISOString() : null,
    completedGames: rows.length,
    gamesWithCompletePersonalFouls: rows.length - missingGames.length,
    gamesMissingPersonalFouls: missingGames.length,
    playerGameRecords,
    recordsWithPersonalFouls,
    recordsMissingPersonalFouls: Math.max(0, playerGameRecords - recordsWithPersonalFouls),
    genuineZeroFoulRecords,
    missingGames,
  };
}

function auditPersonalFouls(db, options = {}) { return coverageReport(db, options); }

function observationHash(row) {
  return crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex');
}

function applyPersonalFoulRows(db, rows, {
  provider = 'backfill',
  observedAt = new Date().toISOString(),
  importedAt = new Date().toISOString(),
  dryRun = false,
  sourceUrl = null,
} = {}) {
  if (!Array.isArray(rows)) throw new Error('rows must be an array');
  const result = {dryRun, candidates: rows.length, updated: 0, unchanged: 0, skipped: 0, reasons: {}};
  const updates = [];
  const insertObservation = db.prepare(`INSERT OR IGNORE INTO personal_foul_observations
    (id, game_id, player_id, provider, source_record_id, personal_fouls, observed_at, imported_at, source_url, payload_hash, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateLine = db.prepare(`UPDATE player_game_lines SET counts_json = ?, personal_fouls_observed_at = ?,
    personal_fouls_imported_at = ?, personal_fouls_source = ? WHERE game_id = ? AND player_id = ?`);
  const findLine = db.prepare(`SELECT counts_json AS countsJson,
    personal_fouls_imported_at AS pfImportedAt, personal_fouls_observed_at AS pfObservedAt
    FROM player_game_lines WHERE game_id = ? AND player_id = ?`);
  const reason = key => { result.reasons[key] = (result.reasons[key] || 0) + 1; };
  const work = () => {
    for (const row of rows) {
      const gameId = row.gameId || row.canonicalGameId;
      const playerId = row.playerId || row.canonicalPlayerId;
      if (!gameId || !playerId) { result.skipped++; reason('unresolved-identity'); continue; }
      const foulValue = personalFoulsFromCounts(row.counts ?? row);
      if (foulValue === null) { result.skipped++; reason('missing-personal-fouls'); continue; }
      const line = findLine.get(gameId, playerId);
      if (!line) { result.skipped++; reason('player-line-not-found'); continue; }
      const next = setPersonalFouls(line.countsJson, foulValue);
      if (next.invalid) { result.skipped++; reason('invalid-counts-json'); continue; }
      const sourceRecordId = row.sourceRecordId || row.providerPlayerId || `${gameId}:${playerId}`;
      const payload = row.payload || row;
      const payloadHash = observationHash({gameId, playerId, provider, sourceRecordId, foulValue, payload});
      updates.push({gameId, playerId, foulValue, next, sourceRecordId, payloadHash, payload, line});
    }
    if (dryRun) {
      result.updated = updates.filter(item => item.next.changed).length;
      result.unchanged = updates.filter(item => !item.next.changed).length;
      return;
    }
    for (const item of updates) {
      const hasProvenance = Boolean(item.line.pfImportedAt || item.line.pfObservedAt);
      if (item.next.changed || !hasProvenance) {
        updateLine.run(JSON.stringify(item.next.counts), observedAt, importedAt, provider, item.gameId, item.playerId);
        if (item.next.changed) result.updated++;
        else result.unchanged++;
      } else result.unchanged++;
      insertObservation.run(`pf-observation-${item.payloadHash}`, item.gameId, item.playerId, provider,
        item.sourceRecordId, item.foulValue, observedAt, importedAt, sourceUrl, item.payloadHash, JSON.stringify(item.payload));
    }
  };
  if (dryRun) work();
  else { db.exec('BEGIN IMMEDIATE'); try { work(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; } }
  return result;
}

module.exports = {
  applyPersonalFoulRows,
  backfillPersonalFouls: applyPersonalFoulRows,
  auditPersonalFouls,
  auditCoverage: coverageReport,
  coverageReport,
  getPersonalFoulsCoverage: coverageReport,
  parseCounts,
  personalFoulsFromCounts,
  setPersonalFouls,
};
