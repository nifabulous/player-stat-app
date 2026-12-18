'use strict';

const {runAgent} = require('../runner');
const {recordAgentEvidence, recordAgentFindings} = require('../evidence');
const {finite, round} = require('../../prediction-core');
const {resolveBasketballCompetition} = require('../../basketball/competitions');

function runBasketballPostGameInvestigation(db, {
  league = 'NBA',
  season = '2026/27',
  gameId = null,
  asOf = new Date().toISOString(),
} = {}) {
  const competition = resolveBasketballCompetition(league);
  const cutoffIso = new Date(asOf).toISOString();

  return runAgent(db, {
    agentName: 'basketball-post-game',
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
        "g.status = 'final'",
        'g.updated_at IS NOT NULL',
        'julianday(g.updated_at) <= julianday(?)',
        'julianday(g.scheduled_at) <= julianday(?)',
      ];
      const args = [competition.league, season, cutoffIso, cutoffIso];
      if (gameId) {
        clauses.push('pp.game_id = ?');
        args.push(gameId);
      }

      const rows = db.prepare(`SELECT pp.id AS predictionId, pp.game_id AS gameId, pp.player_id AS playerId,
          pp.minutes_json AS minutesJson, pp.production_json AS productionJson,
          p.display_name AS playerName,
          l.minutes AS actualMinutes, l.points AS actualPoints, l.played AS actualPlayed,
          l.updated_at AS lineUpdatedAt
        FROM player_predictions pp
        JOIN games g ON g.id = pp.game_id
        JOIN canonical_players p ON p.id = pp.player_id
        JOIN player_game_lines l ON l.game_id = pp.game_id AND l.player_id = pp.player_id
        WHERE ${clauses.join(' AND ')}
          AND julianday(pp.cutoff_at) < julianday(g.scheduled_at)
          AND julianday(pp.generated_at) < julianday(g.scheduled_at)
          AND l.updated_at IS NOT NULL AND julianday(l.updated_at) <= julianday(?)
        ORDER BY julianday(g.scheduled_at) DESC, julianday(pp.cutoff_at) DESC, julianday(pp.generated_at) DESC, pp.id ASC`).all(...args, cutoffIso);

      const seen = new Set();
      const evidenceItems = [];
      const findingItems = [];
      const minutesThreshold = Math.max(6, Math.round(competition.regulationMinutes * 0.16));

      for (const row of rows) {
        const key = `${row.gameId}:${row.playerId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        let projMinutes = null;
        try { projMinutes = finite(JSON.parse(row.minutesJson || '{}').estimate); } catch {}
        if (projMinutes === null) continue;

        if (row.actualPlayed === 0 && projMinutes >= 10) {
          const evId = `ev-pg-dnp-${row.gameId}-${row.playerId}`;
          evidenceItems.push({
            id: evId,
            gameId: row.gameId,
            playerId: row.playerId,
            sourceType: 'post-game-dnp-surprise',
            sourceRecordId: `${row.gameId}:${row.playerId}:${row.lineUpdatedAt}`,
            observedAt: row.lineUpdatedAt,
            evidence: {league: competition.league, projectedMinutes: projMinutes, actualPlayed: 0},
          });
          findingItems.push({
            gameId: row.gameId,
            playerId: row.playerId,
            findingType: 'unexpected-dnp',
            severity: 'high',
            summary: `${row.playerName} (${competition.league}) was projected ${projMinutes}m but did not play`,
            evidenceIds: [evId],
            recommendation: 'audit-availability-and-rotation',
          });
          continue;
        }

        const actualMinutes = finite(row.actualMinutes);
        if (actualMinutes === null) continue;

        const error = round(actualMinutes - projMinutes, 2);
        if (Math.abs(error) >= minutesThreshold) {
          const evId = `ev-pg-min-${row.gameId}-${row.playerId}`;
          evidenceItems.push({
            id: evId,
            gameId: row.gameId,
            playerId: row.playerId,
            sourceType: 'post-game-minutes-miss',
            sourceRecordId: `${row.gameId}:${row.playerId}:${row.lineUpdatedAt}`,
            observedAt: row.lineUpdatedAt,
            evidence: {league: competition.league, projectedMinutes: projMinutes, actualMinutes, error},
          });
          findingItems.push({
            gameId: row.gameId,
            playerId: row.playerId,
            findingType: 'minutes-variance',
            severity: Math.abs(error) >= minutesThreshold + 4 ? 'high' : 'medium',
            summary: `${row.playerName} (${competition.league}) minutes variance ${error > 0 ? '+' : ''}${error}m (proj ${projMinutes}m, actual ${actualMinutes}m)`,
            evidenceIds: [evId],
            recommendation: 'review-rotation-inputs',
          });
        }
      }

      if (evidenceItems.length) recordAgentEvidence(db, {agentRunId: id, evidence: evidenceItems, now: cutoffIso});
      if (findingItems.length) recordAgentFindings(db, {agentRunId: id, findings: findingItems, now: cutoffIso});

      return {
        league: competition.league,
        competitionId: competition.id,
        auditedPredictions: seen.size,
        findingsRecorded: findingItems.length,
      };
    },
  });
}

module.exports = {
  runBasketballPostGameInvestigation,
};
