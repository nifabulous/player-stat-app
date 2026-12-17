'use strict';

const {lineValues, parseJson} = require('./prediction-core');

const RECONCILABLE_FIELDS = ['pointsRebounds', 'pointsAssists', 'pra', 'assistsRebounds', 'stealsBlocks', 'firstQuarterPoints', 'personalFouls'];

function auditPredictionActuals(db, {sport = 'basketball', season = '2026/27'} = {}) {
  const rows = db.prepare(`SELECT pp.id AS predictionId, pp.game_id AS gameId, pp.player_id AS playerId,
      pp.actual_json AS actualJson, l.points, l.counts_json AS countsJson
    FROM player_predictions pp
    JOIN prediction_runs pr ON pr.id = pp.run_id AND pr.sport = ? AND pr.season = ?
    LEFT JOIN player_game_lines l ON l.game_id = pp.game_id AND l.player_id = pp.player_id
    WHERE pp.actual_json IS NOT NULL
    ORDER BY pp.id`).all(sport, season);
  const corrections = [];
  const fieldCounts = Object.fromEntries(RECONCILABLE_FIELDS.map(field => [field, 0]));
  for (const row of rows) {
    const actual = parseJson(row.actualJson, null);
    if (!actual || !row.countsJson) continue;
    const derived = lineValues(row);
    const changes = {};
    for (const field of RECONCILABLE_FIELDS) {
      if (derived[field] === null || actual[field] === derived[field]) continue;
      changes[field] = {before: actual[field] ?? null, after: derived[field]};
      fieldCounts[field]++;
    }
    if (Object.keys(changes).length) corrections.push({predictionId: row.predictionId, gameId: row.gameId, playerId: row.playerId, changes});
  }
  return {
    sport, season, scanned: rows.length, changedRows: corrections.length,
    fields: fieldCounts, rows: corrections,
  };
}

function applyPredictionActualCorrections(db, {audit, dryRun = true, now = new Date().toISOString()} = {}) {
  if (!audit || !Array.isArray(audit.rows)) throw new Error('audit report is required');
  if (dryRun) return {applied: 0, skipped: 0, dryRun: true, audit};
  let applied = 0;
  let skipped = 0;
  const update = db.prepare('UPDATE player_predictions SET actual_json = ?, actual_recorded_at = ? WHERE id = ?');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const correction of audit.rows) {
      const currentRow = db.prepare('SELECT actual_json AS actualJson FROM player_predictions WHERE id = ?').get(correction.predictionId);
      const current = parseJson(currentRow?.actualJson, null);
      if (!current) { skipped++; continue; }
      let conflict = false;
      for (const [field, change] of Object.entries(correction.changes)) {
        if ((current[field] ?? null) !== change.before) conflict = true;
      }
      if (conflict) { skipped++; continue; }
      const next = {...current};
      for (const [field, change] of Object.entries(correction.changes)) next[field] = change.after;
      update.run(JSON.stringify(next), now, correction.predictionId);
      applied++;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {applied, skipped, dryRun: false, audit};
}

module.exports = {RECONCILABLE_FIELDS, auditPredictionActuals, applyPredictionActualCorrections};
