'use strict';

const {settleFootballPredictions, evaluateFootballPredictions} = require('./football-predictions');

const DEFAULT_OVERDUE_MINUTES = 120;
const MAX_CORRECTION_DETAILS = 100;

function parseJson(value, fallback = null) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function buildActualScorePayload(homeScore, awayScore) {
  const h = Number(homeScore);
  const a = Number(awayScore);
  const totalGoals = h + a;
  const result = h > a ? 'home' : h < a ? 'away' : 'draw';
  return {
    homeScore: h,
    awayScore: a,
    result,
    totalGoals,
    over25: totalGoals >= 3,
    bttsYes: h > 0 && a > 0,
  };
}

function findOverdueMatches(db, {nowIso, overdueMinutes = DEFAULT_OVERDUE_MINUTES, limit = 100}) {
  const cutoffIso = new Date(Date.parse(nowIso) - overdueMinutes * 60000).toISOString();
  return db.prepare(`SELECT m.id, m.kickoff_time AS kickoffTime, m.status
    FROM football_matches m
    WHERE m.status = 'scheduled'
      AND m.kickoff_time IS NOT NULL
      AND julianday(m.kickoff_time) <= julianday(?)
    ORDER BY m.kickoff_time ASC, m.id ASC
    LIMIT ?`).all(cutoffIso, Math.max(1, Math.min(500, Number(limit) || 100)));
}

function findIncompleteFinishedMatches(db, {limit = 100} = {}) {
  return db.prepare(`SELECT m.id, m.kickoff_time AS kickoffTime,
      m.home_score AS homeScore, m.away_score AS awayScore
    FROM football_matches m
    WHERE m.status = 'finished'
      AND (m.home_score IS NULL OR m.away_score IS NULL)
    ORDER BY m.kickoff_time DESC, m.id ASC
    LIMIT ?`).all(Math.max(1, Math.min(500, Number(limit) || 100)));
}

function reconcileScoreCorrections(db, {nowIso}) {
  const rows = db.prepare(`SELECT fp.id, fp.match_id AS matchId, fp.actual_json AS actualJson,
      m.home_score AS homeScore, m.away_score AS awayScore
    FROM football_predictions fp
    JOIN football_matches m ON m.id = fp.match_id
    WHERE fp.actual_json IS NOT NULL
      AND m.status = 'finished'
      AND m.home_score IS NOT NULL
      AND m.away_score IS NOT NULL`).all();

  const update = db.prepare('UPDATE football_predictions SET actual_json = ?, settled_at = ? WHERE id = ?');
  const corrections = [];
  let correctedCount = 0;
  for (const row of rows) {
    const prev = parseJson(row.actualJson, {});
    const homeScore = Number(row.homeScore);
    const awayScore = Number(row.awayScore);
    if (!Number.isFinite(homeScore) || !Number.isFinite(awayScore)) continue;
    if (prev?.homeScore === homeScore && prev?.awayScore === awayScore) continue;
    const updated = buildActualScorePayload(homeScore, awayScore);
    update.run(JSON.stringify(updated), nowIso, row.id);
    correctedCount += 1;
    if (corrections.length < MAX_CORRECTION_DETAILS) {
      corrections.push({
        predictionId: row.id,
        matchId: row.matchId,
        previous: {homeScore: prev?.homeScore ?? null, awayScore: prev?.awayScore ?? null},
        updated: {homeScore, awayScore},
      });
    }
  }
  return {correctedCount, corrections};
}

async function runFootballSettlementCycle({
  db,
  now = new Date().toISOString(),
  overdueMinutes = DEFAULT_OVERDUE_MINUTES,
  refreshResults = null,
  limit = 100,
} = {}) {
  if (!db) throw new Error('db is required');
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('now must be an ISO timestamp');
  const nowIso = new Date(nowMs).toISOString();

  const overdueBefore = findOverdueMatches(db, {nowIso, overdueMinutes, limit});
  const incompleteBefore = findIncompleteFinishedMatches(db, {limit});

  let refresh = {status: 'skipped', attempted: 0};
  if (typeof refreshResults === 'function' && (overdueBefore.length || incompleteBefore.length)) {
    const retryIds = [...new Set([...overdueBefore.map(m => m.id), ...incompleteBefore.map(m => m.id)])];
    try {
      const res = await refreshResults({db, now: nowIso, matchIds: retryIds});
      refresh = {status: 'succeeded', attempted: retryIds.length, ...res};
    } catch (error) {
      refresh = {status: 'failed', attempted: retryIds.length, error: error.message};
    }
  }

  const settled = settleFootballPredictions(db, {now: nowIso});
  const correctionResult = reconcileScoreCorrections(db, {nowIso});
  const overdueAfter = findOverdueMatches(db, {nowIso, overdueMinutes, limit});
  const incompleteAfter = findIncompleteFinishedMatches(db, {limit});

  let evaluation = null;
  if (settled.settled > 0 || correctionResult.correctedCount > 0) {
    evaluation = evaluateFootballPredictions(db, {status: 'settled'});
  }

  return {
    asOf: nowIso,
    status: refresh.status === 'failed' ? 'completed-with-warnings' : 'succeeded',
    refresh,
    settled: settled.settled,
    corrected: correctionResult.correctedCount,
    corrections: correctionResult.corrections,
    overdueCount: overdueAfter.length,
    incompleteCount: incompleteAfter.length,
    overdueMatchIds: overdueAfter.map(m => m.id),
    incompleteMatchIds: incompleteAfter.map(m => m.id),
    evaluationRefreshed: Boolean(evaluation),
  };
}

module.exports = {
  DEFAULT_OVERDUE_MINUTES,
  findOverdueMatches,
  findIncompleteFinishedMatches,
  reconcileScoreCorrections,
  runFootballSettlementCycle,
};
