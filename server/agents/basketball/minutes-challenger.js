'use strict';

const {runAgent} = require('../runner');
const {recordAgentEvidence, recordAgentFindings} = require('../evidence');
const {finite, round} = require('../../prediction-core');
const {resolveBasketballCompetition} = require('../../basketball/competitions');
const {computeCrossCompetitionWorkload} = require('../../basketball/workload');

/**
 * Competition-aware playing-minutes challenger. Computes bounded minutes
 * adjustments scaled to competition.regulationMinutes (40m for EuroLeague,
 * 48m for NBA) without mutating baseline forecasts.
 */
function runBasketballMinutesChallenger(db, {
  league = 'NBA',
  season = '2026/27',
  gameId = null,
  asOf = new Date().toISOString(),
} = {}) {
  const competition = resolveBasketballCompetition(league);
  const cutoffIso = new Date(asOf).toISOString();

  return runAgent(db, {
    agentName: 'basketball-minutes-challenger',
    agentVersion: '1',
    sport: 'basketball',
    season,
    scope: {league: competition.league, competitionId: competition.id, gameId, asOf: cutoffIso},
    now: cutoffIso,
    execute: ({id}) => {
      const clauses = [
        "g.sport = 'basketball'",
        'g.league = ?',
        'g.season = ?',
        'julianday(g.scheduled_at) > julianday(?)',
        'julianday(pp.cutoff_at) <= julianday(?)',
        'julianday(pp.generated_at) <= julianday(?)',
        'julianday(pp.cutoff_at) < julianday(g.scheduled_at)',
        'g.updated_at IS NOT NULL',
        'julianday(g.updated_at) <= julianday(?)',
      ];
      const args = [competition.league, season, cutoffIso, cutoffIso, cutoffIso, cutoffIso];
      if (gameId) {
        clauses.push('pp.game_id = ?');
        args.push(gameId);
      }

      const predictions = db.prepare(`SELECT pp.id AS predictionId, pp.game_id AS gameId, pp.player_id AS playerId,
          pp.minutes_json AS minutesJson, p.display_name AS playerName
        FROM player_predictions pp
        JOIN games g ON g.id = pp.game_id
        JOIN canonical_players p ON p.id = pp.player_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY pp.generated_at DESC, pp.id ASC`).all(...args);

      const seen = new Set();
      const evidenceItems = [];
      const findingItems = [];
      const adjustments = [];
      const scale = competition.regulationMinutes / 48;

      for (const row of predictions) {
        const key = `${row.gameId}:${row.playerId}`;
        if (seen.has(key)) continue;
        seen.add(key);

        let baselineMinutes = null;
        try { baselineMinutes = finite(JSON.parse(row.minutesJson || '{}').estimate); } catch {}
        if (baselineMinutes === null) continue;

        const workload = computeCrossCompetitionWorkload(db, {
          playerId: row.playerId,
          cutoffAt: cutoffIso,
          targetLeague: competition.league,
        });
        if (!workload) continue;

        let delta = 0;
        const reasons = [];
        if (workload.fatigueRisk === 'high') {
          delta -= round(2.5 * scale, 2);
          reasons.push('high-cross-competition-fatigue');
        } else if (workload.fatigueRisk === 'moderate') {
          delta -= round(1.2 * scale, 2);
          reasons.push('moderate-cross-competition-fatigue');
        }
        if (workload.daysSinceLastAppearance !== null && workload.daysSinceLastAppearance <= 1.25) {
          delta -= round(1.0 * scale, 2);
          reasons.push('short-rest-across-competitions');
        }
        if (workload.overtimeGames14d >= 1) {
          delta -= round(0.75 * scale, 2);
          reasons.push('recent-overtime-load');
        }

        const maxShift = round(4.5 * scale, 2);
        const boundedShift = Math.max(-maxShift, Math.min(maxShift, round(delta, 2)));
        const challengerMinutes = round(Math.max(0, baselineMinutes + boundedShift), 2);
        const actualDelta = round(challengerMinutes - baselineMinutes, 2);

        adjustments.push({
          predictionId: row.predictionId,
          gameId: row.gameId,
          playerId: row.playerId,
          baselineMinutes,
          challengerMinutes,
          delta: actualDelta,
          reasons,
        });

        if (Math.abs(actualDelta) >= 0.5) {
          const evId = `ev-min-${row.gameId}-${row.playerId}`;
          evidenceItems.push({
            id: evId,
            gameId: row.gameId,
            playerId: row.playerId,
            sourceType: 'minutes-challenger',
            sourceRecordId: `${row.gameId}:${row.playerId}:${cutoffIso}`,
            observedAt: cutoffIso,
            evidence: {league: competition.league, baselineMinutes, challengerMinutes, delta: actualDelta, reasons, workload},
          });
          findingItems.push({
            gameId: row.gameId,
            playerId: row.playerId,
            findingType: 'minutes-adjustment',
            severity: Math.abs(actualDelta) >= 2 ? 'medium' : 'low',
            summary: `${row.playerName} (${competition.league}) challenger minutes ${challengerMinutes}m vs baseline ${baselineMinutes}m (${reasons.join(', ')})`,
            evidenceIds: [evId],
            recommendation: actualDelta < 0 ? 'trim-minutes-projection' : 'boost-minutes-projection',
          });
        }
      }

      if (evidenceItems.length) recordAgentEvidence(db, {agentRunId: id, evidence: evidenceItems, now: cutoffIso});
      if (findingItems.length) recordAgentFindings(db, {agentRunId: id, findings: findingItems, now: cutoffIso});

      return {
        league: competition.league,
        competitionId: competition.id,
        evaluated: adjustments.length,
        adjustedCount: findingItems.length,
        adjustments,
      };
    },
  });
}

module.exports = {
  runBasketballMinutesChallenger,
};
