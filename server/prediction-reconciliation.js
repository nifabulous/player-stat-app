'use strict';

const {lineValues, parseJson} = require('./prediction-core');

const RECONCILABLE_FIELDS = ['pointsRebounds', 'pointsAssists', 'pra', 'assistsRebounds', 'stealsBlocks', 'firstQuarterPoints', 'personalFouls'];

function auditPredictionActuals(db, {sport = 'basketball', season = '2026/27'} = {}) {
  const rows = db.prepare(`WITH ranked_lines AS (
      SELECT pp.id AS predictionId, pp.game_id AS gameId, pp.player_id AS playerId,
        pp.actual_json AS actualJson, l.points, l.counts_json AS countsJson,
        ROW_NUMBER() OVER (PARTITION BY pp.id ORDER BY
          CASE WHEN l.provider = g.selected_source THEN 0 ELSE 1 END,
          l.updated_at DESC, l.provider ASC) AS lineRank
    FROM player_predictions pp
    JOIN prediction_runs pr ON pr.id = pp.run_id AND pr.sport = ? AND pr.season = ?
    JOIN games g ON g.id = pp.game_id
    LEFT JOIN player_game_lines l ON l.game_id = pp.game_id AND l.player_id = pp.player_id
    WHERE pp.actual_json IS NOT NULL
    ) SELECT predictionId, gameId, playerId, actualJson, points, countsJson
      FROM ranked_lines WHERE lineRank = 1 ORDER BY predictionId`).all(sport, season);
  const duplicateRows = db.prepare(`SELECT pp.id AS predictionId, pp.game_id AS gameId, pp.player_id AS playerId
    FROM player_predictions pp
    JOIN prediction_runs pr ON pr.id = pp.run_id AND pr.sport = ? AND pr.season = ?
    JOIN player_game_lines l ON l.game_id = pp.game_id AND l.player_id = pp.player_id
    WHERE pp.actual_json IS NOT NULL
    GROUP BY pp.id HAVING COUNT(*) > 1`).all(sport, season);
  const conflicts = [];
  const duplicateLines = db.prepare(`SELECT provider, points, counts_json AS countsJson
    FROM player_game_lines WHERE game_id = ? AND player_id = ? ORDER BY updated_at DESC, provider ASC`);
  for (const duplicate of duplicateRows) {
    const signatures = new Set(duplicateLines.all(duplicate.gameId, duplicate.playerId).map(line => {
      const values = lineValues(line);
      return JSON.stringify({points: values.points, rebounds: values.rebounds, assists: values.assists, threes: values.threes,
        turnovers: values.turnovers, blocks: values.blocks, steals: values.steals, pointsRebounds: values.pointsRebounds,
        pointsAssists: values.pointsAssists, pra: values.pra, assistsRebounds: values.assistsRebounds,
        stealsBlocks: values.stealsBlocks, firstQuarterPoints: values.firstQuarterPoints, personalFouls: values.personalFouls});
    }));
    if (signatures.size > 1) conflicts.push({predictionId: duplicate.predictionId, gameId: duplicate.gameId, playerId: duplicate.playerId});
  }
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
    conflicts, fields: fieldCounts, rows: corrections,
  };
}

function applyPredictionActualCorrections(db, {audit, dryRun = true, now = new Date().toISOString()} = {}) {
  if (!audit || !Array.isArray(audit.rows)) throw new Error('audit report is required');
  if (Array.isArray(audit.conflicts) && audit.conflicts.length && !dryRun) throw new Error('conflicting provider lines require manual review before reconciliation');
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
