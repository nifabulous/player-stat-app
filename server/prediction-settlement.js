'use strict';

const {finite, lineValues} = require('./prediction-core');

const DEFAULT_MISSING_LINE_GRACE_MS = 6 * 60 * 60 * 1000;

/** Settle completed NBA player predictions against imported final box scores and same-day DNP reports. */
function settlePredictions(db, {now = new Date().toISOString(), missingLineGraceMs = DEFAULT_MISSING_LINE_GRACE_MS} = {}) {
  // Unsettled rows, plus settled rows whose box-score line was written after settlement
  // (a provider correction, or a line arriving after an injury-report DNP).
  const rows = db.prepare(`SELECT pp.id, pp.game_id AS gameId, pp.player_id AS playerId, pp.actual_json AS currentActual,
      g.scheduled_at AS scheduledAt, json_extract(pp.feature_snapshot_json, '$.teamId') AS teamId
    FROM player_predictions pp JOIN games g ON g.id = pp.game_id
    WHERE g.status = 'final' AND (
      pp.actual_json IS NULL OR json_extract(pp.actual_json, '$.played') IS NULL
      OR EXISTS (SELECT 1 FROM player_game_lines l WHERE l.game_id = pp.game_id AND l.player_id = pp.player_id
        AND l.updated_at > COALESCE(pp.actual_recorded_at, ''))
    )`).all();
  const line = db.prepare(`SELECT minutes, points, counts_json AS countsJson, played, availability_status AS availabilityStatus,
      not_played_reason AS notPlayedReason
    FROM player_game_lines WHERE game_id = ? AND player_id = ?`);
  const teamBoxScoreLines = db.prepare('SELECT COUNT(*) AS count FROM player_game_lines WHERE game_id = ? AND team_id = ?');
  const update = db.prepare('UPDATE player_predictions SET actual_json = ?, actual_recorded_at = ? WHERE id = ?');
  const sameDayOut = db.prepare(`SELECT reported_status AS reportedStatus, detail
    FROM player_injury_reports
    WHERE canonical_player_id = ? AND availability_status = 'out'
      AND (? IS NULL OR canonical_team_id = ?)
      AND substr(observed_at, 1, 10) = substr(?, 1, 10)
    ORDER BY observed_at DESC, id DESC LIMIT 1`);
  let settled = 0;
  const nowMs = Date.parse(now);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      const actual = line.get(row.gameId, row.playerId);
      if (!actual) {
        if (row.currentActual) continue;
        const injury = sameDayOut.get(row.playerId, row.teamId, row.teamId, row.scheduledAt);
        const scheduledMs = Date.parse(row.scheduledAt);
        const graceElapsed = Number.isFinite(nowMs) && Number.isFinite(scheduledMs)
          && nowMs - scheduledMs >= Number(missingLineGraceMs);
        const teamBoxScoreComplete = Boolean(row.teamId) && (teamBoxScoreLines.get(row.gameId, row.teamId)?.count || 0) >= 5;
        if (!injury && !graceElapsed && !teamBoxScoreComplete) continue;
        const reason = injury
          ? (injury.detail ? `ESPN injury report: ${injury.detail.split(/\s*\u00b7\s*/).filter(Boolean).join(', ')}` : `ESPN injury report: ${injury.reportedStatus || 'out'}`)
          : 'No player line in final provider box score';
        const zeroStats = {
          played: false, status: 'did-not-play', reason, minutes: 0,
          points: 0, rebounds: 0, assists: 0, threes: 0, turnovers: 0,
          blocks: 0, steals: 0, pointsRebounds: 0, pointsAssists: 0, assistsRebounds: 0,
          stealsBlocks: 0, pra: 0, firstQuarterPoints: 0, personalFouls: 0,
        };
        update.run(JSON.stringify(zeroStats), now, row.id);
        settled++;
        continue;
      }
      const played = actual.played === null || actual.played === undefined ? true : Boolean(actual.played);
      const status = actual.availabilityStatus || (played ? 'played' : 'did-not-play');
      const derived = lineValues(actual);
      const values = {played, status, reason: actual.notPlayedReason ?? null, minutes: finite(actual.minutes), ...derived};
      const serialized = JSON.stringify(values);
      // A rewrite with identical values keeps the original settlement time, which the
      // challenger uses to decide when an outcome was known.
      if (serialized === row.currentActual) continue;
      update.run(serialized, now, row.id);
      settled++;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return settled;
}

module.exports = {DEFAULT_MISSING_LINE_GRACE_MS, settlePredictions};
