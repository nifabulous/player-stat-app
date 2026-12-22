'use strict';

// Canonical NBA availability state classifier and zero-minute-miss tracker.
// Maps existing game-specific availability evidence onto the seven Recovery Plan
// states without ever treating absence from an ESPN injury report as unavailable.

const AVAILABILITY_STATES = Object.freeze({
  CONFIRMED_ACTIVE: 'confirmed_active',
  PROBABLE: 'probable',
  QUESTIONABLE: 'questionable',
  DOUBTFUL: 'doubtful',
  CONFIRMED_OUT: 'confirmed_out',
  UNKNOWN: 'unknown',
  STALE_EVIDENCE: 'stale_evidence',
});

const STATE_BEHAVIOUR = Object.freeze({
  confirmed_active: Object.freeze({eligibleForProjection: true, eligibleForRecommendation: true, requireRefresh: false, multiScenario: false}),
  probable: Object.freeze({eligibleForProjection: true, eligibleForRecommendation: true, requireRefresh: false, multiScenario: false, uncertaintyFlag: true}),
  questionable: Object.freeze({eligibleForProjection: true, eligibleForRecommendation: false, requireRefresh: true, multiScenario: true}),
  doubtful: Object.freeze({eligibleForProjection: true, eligibleForRecommendation: false, requireRefresh: true, multiScenario: true}),
  confirmed_out: Object.freeze({eligibleForProjection: false, eligibleForRecommendation: false, requireRefresh: false, multiScenario: false}),
  unknown: Object.freeze({eligibleForProjection: true, eligibleForRecommendation: false, requireRefresh: true, multiScenario: false}),
  stale_evidence: Object.freeze({eligibleForProjection: true, eligibleForRecommendation: false, requireRefresh: true, multiScenario: false}),
});

const RAW_STATUS_MAP = new Map([
  ['available', AVAILABILITY_STATES.CONFIRMED_ACTIVE],
  ['active', AVAILABILITY_STATES.CONFIRMED_ACTIVE],
  ['confirmed_active', AVAILABILITY_STATES.CONFIRMED_ACTIVE],
  ['probable', AVAILABILITY_STATES.PROBABLE],
  ['questionable', AVAILABILITY_STATES.QUESTIONABLE],
  ['day-to-day', AVAILABILITY_STATES.QUESTIONABLE],
  ['gtd', AVAILABILITY_STATES.QUESTIONABLE],
  ['doubtful', AVAILABILITY_STATES.DOUBTFUL],
  ['out', AVAILABILITY_STATES.CONFIRMED_OUT],
  ['confirmed_out', AVAILABILITY_STATES.CONFIRMED_OUT],
  ['inactive', AVAILABILITY_STATES.CONFIRMED_OUT],
  ['suspended', AVAILABILITY_STATES.CONFIRMED_OUT],
]);

function classifyAvailabilityState(evidence = {}, {asOf = null, maxAgeHours = 36} = {}) {
  const raw = String(evidence?.effectiveStatus || evidence?.status || '').trim().toLowerCase();
  const assessment = String(evidence?.assessment || '').trim().toLowerCase();
  const hasObserved = Boolean(evidence?.observedAt);
  let isFresh = evidence?.isFresh !== false;

  // Missing or conflicting evidence stays unknown (absence from ESPN never marks out).
  if (!hasObserved || assessment === 'not_listed' || assessment === 'awaiting_report') {
    return {state: AVAILABILITY_STATES.UNKNOWN, ...STATE_BEHAVIOUR.unknown, reason: assessment || 'no-evidence'};
  }
  if (asOf !== null && asOf !== undefined) {
    const obsMs = Date.parse(evidence.observedAt);
    const cutoffMs = Date.parse(asOf);
    if (!Number.isFinite(obsMs) || !Number.isFinite(cutoffMs)) {
      return {state: AVAILABILITY_STATES.UNKNOWN, ...STATE_BEHAVIOUR.unknown, reason: 'invalid-timestamp'};
    }
    if (obsMs > cutoffMs) {
      return {state: AVAILABILITY_STATES.UNKNOWN, ...STATE_BEHAVIOUR.unknown, reason: 'observation-after-cutoff'};
    }
    if (cutoffMs - obsMs > maxAgeHours * 3_600_000) isFresh = false;
  }
  if (!isFresh) {
    return {state: AVAILABILITY_STATES.STALE_EVIDENCE, ...STATE_BEHAVIOUR.stale_evidence, reason: 'stale-observation'};
  }
  if (assessment === 'needs_review') {
    return {state: AVAILABILITY_STATES.UNKNOWN, ...STATE_BEHAVIOUR.unknown, reason: 'conflicting-evidence'};
  }
  const mapped = RAW_STATUS_MAP.get(raw) || AVAILABILITY_STATES.UNKNOWN;
  return {state: mapped, ...STATE_BEHAVIOUR[mapped], reason: raw || 'unrecognized-status'};
}

// Tracks every player projected for 0 minutes in a completed pregame specialist
// run who subsequently appeared and logged > 0 minutes in the final box score.
function findZeroMinutePlayedMisses(db, {season = '2026/27', agentName = 'three-pm-specialist', asOf = null} = {}) {
  if (!db) return {count: 0, misses: []};
  const params = [agentName, season];
  let cutoffClause = '';
  if (asOf !== null && asOf !== undefined) {
    cutoffClause = ' AND completed_at <= ?';
    params.push(asOf);
  }
  const runs = db.prepare(`SELECT id, completed_at AS completedAt, result_json AS resultJson
    FROM agent_runs
    WHERE agent_name = ? AND sport = 'basketball' AND season = ? AND status = 'completed'
      AND completed_at IS NOT NULL${cutoffClause}
    ORDER BY completed_at ASC, id ASC`).all(...params);

  const boxParams = [];
  let boxCutoffClause = '';
  if (asOf !== null && asOf !== undefined) {
    boxCutoffClause = ' AND g.scheduled_at < ? AND g.updated_at <= ? AND pgl.updated_at <= ?';
    boxParams.push(asOf, asOf, asOf);
  }
  const boxStmt = db.prepare(`SELECT pgl.minutes, COALESCE(pgl.played, 1) AS played,
      g.scheduled_at AS scheduledAt, g.status
    FROM player_game_lines pgl
    JOIN games g ON g.id = pgl.game_id
    WHERE pgl.game_id = ? AND pgl.player_id = ? AND g.status = 'final'${boxCutoffClause}
    LIMIT 1`);

  const seen = new Set();
  const misses = [];

  for (const run of runs) {
    let parsed;
    try { parsed = JSON.parse(run.resultJson || '{}'); } catch { continue; }
    const list = parsed?.projections || parsed?.allProjections || [];
    for (const item of list) {
      if (!item?.gameId || !item?.playerId) continue;
      if (typeof item.expectedMinutes !== 'number' || item.expectedMinutes !== 0) continue;
      const key = `${run.id}\0${item.gameId}\0${item.playerId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const actual = boxStmt.get(item.gameId, item.playerId, ...boxParams);
      if (!actual) continue;
      if (Date.parse(run.completedAt) >= Date.parse(actual.scheduledAt)) continue;
      const actualMinutes = Number(actual.minutes);
      if (actual.played === 1 && Number.isFinite(actualMinutes) && actualMinutes > 0) {
        misses.push({
          runId: run.id,
          runCompletedAt: run.completedAt,
          gameId: item.gameId,
          playerId: item.playerId,
          playerName: item.playerName || null,
          projectedMinutes: 0,
          actualMinutes,
          recordedStatus: item.injuryStatus || null,
        });
      }
    }
  }
  return {count: misses.length, misses};
}

module.exports = {
  AVAILABILITY_STATES,
  STATE_BEHAVIOUR,
  classifyAvailabilityState,
  findZeroMinutePlayedMisses,
};
