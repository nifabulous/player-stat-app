'use strict';

const {runAgent} = require('../runner');
const {recordAgentEvidence, recordAgentFindings} = require('../evidence');
const {resolveBasketballCompetition} = require('../../basketball/competitions');
const {computeCrossCompetitionWorkload} = require('../../basketball/workload');
const {buildTeamStrengthMap, buildMatchupContext} = require('../../team-context');

function runBasketballResearchAgent(db, {
  league = 'NBA',
  season = '2026/27',
  gameId = null,
  asOf = new Date().toISOString(),
  horizonHours = 48,
} = {}) {
  const competition = resolveBasketballCompetition(league);
  const cutoffIso = new Date(asOf).toISOString();
  const horizonEndIso = new Date(Date.parse(cutoffIso) + horizonHours * 3600000).toISOString();

  return runAgent(db, {
    agentName: 'basketball-research',
    agentVersion: '1',
    sport: 'basketball',
    season,
    scope: {league: competition.league, competitionId: competition.id, gameId, asOf: cutoffIso, horizonHours},
    now: cutoffIso,
    execute: ({id}) => {
      const gameClauses = [
        "g.sport = 'basketball'",
        'g.league = ?',
        'g.season = ?',
        "g.status IN ('scheduled', 'live')",
        'julianday(g.scheduled_at) >= julianday(?)',
        'julianday(g.scheduled_at) <= julianday(?)',
        'g.updated_at IS NOT NULL',
        'julianday(g.updated_at) <= julianday(?)',
      ];
      const gameArgs = [competition.league, season, cutoffIso, horizonEndIso, cutoffIso];
      if (gameId) {
        gameClauses.push('g.id = ?');
        gameArgs.push(gameId);
      }

      const games = db.prepare(`SELECT g.id AS gameId, g.scheduled_at AS scheduledAt,
          g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
          ht.name AS homeTeamName, at.name AS awayTeamName
        FROM games g
        JOIN canonical_teams ht ON ht.id = g.home_team_id
        JOIN canonical_teams at ON at.id = g.away_team_id
        WHERE ${gameClauses.join(' AND ')}
        ORDER BY julianday(g.scheduled_at) ASC, g.id ASC`).all(...gameArgs);

      const strengths = buildTeamStrengthMap(db, {season, league: competition.league, before: cutoffIso});
      const evidenceItems = [];
      const findingItems = [];

      const activePlayersQuery = db.prepare(`SELECT DISTINCT l.player_id AS playerId, p.display_name AS playerName, l.team_id AS teamId
        FROM player_game_lines l
        JOIN games g ON g.id = l.game_id
        JOIN canonical_players p ON p.id = l.player_id
        WHERE g.sport = 'basketball' AND g.league = ? AND g.season = ? AND g.status = 'final'
          AND l.team_id IN (?, ?) AND COALESCE(l.played, 1) = 1
          AND julianday(g.scheduled_at) < julianday(?)
          AND g.updated_at IS NOT NULL AND julianday(g.updated_at) <= julianday(?)
          AND l.updated_at IS NOT NULL AND julianday(l.updated_at) <= julianday(?)
          AND NOT EXISTS (
            SELECT 1 FROM player_game_lines l2
            JOIN games g2 ON g2.id = l2.game_id
            WHERE l2.player_id = l.player_id
              AND g2.sport = 'basketball' AND g2.league = g.league AND g2.season = g.season AND g2.status = 'final'
              AND julianday(g2.scheduled_at) < julianday(?)
              AND g2.updated_at IS NOT NULL AND julianday(g2.updated_at) <= julianday(?)
              AND l2.updated_at IS NOT NULL AND julianday(l2.updated_at) <= julianday(?)
              AND (julianday(g2.scheduled_at) > julianday(g.scheduled_at)
                OR (julianday(g2.scheduled_at) = julianday(g.scheduled_at) AND g2.id > g.id))
              AND l2.team_id != l.team_id
          )`);

      const injuryQuery = db.prepare(`SELECT availability_status AS availabilityStatus, reported_status AS reportedStatus, detail, observed_at AS observedAt
        FROM player_injury_reports
        WHERE sport = 'basketball' AND league = ? AND season = ?
          AND canonical_player_id = ? AND canonical_team_id = ?
          AND julianday(observed_at) <= julianday(?)
          AND julianday(observed_at) >= julianday(?, '-7 days')
          AND NOT EXISTS (
            SELECT 1 FROM player_game_lines lg
            JOIN games gg ON gg.id = lg.game_id
            WHERE lg.player_id = player_injury_reports.canonical_player_id
              AND gg.sport = 'basketball' AND gg.status = 'final'
              AND COALESCE(lg.played, 1) = 1
              AND COALESCE(lg.minutes, 0) > 0
              AND julianday(gg.scheduled_at) > julianday(player_injury_reports.observed_at)
              AND julianday(gg.scheduled_at) < julianday(?)
              AND gg.updated_at IS NOT NULL AND julianday(gg.updated_at) <= julianday(?)
              AND lg.updated_at IS NOT NULL AND julianday(lg.updated_at) <= julianday(?)
          )
        ORDER BY julianday(observed_at) DESC, id DESC LIMIT 1`);

      for (const game of games) {
        const matchup = buildMatchupContext(strengths, {teamId: game.homeTeamId, opponentId: game.awayTeamId});
        const players = activePlayersQuery.all(
          competition.league, season, game.homeTeamId, game.awayTeamId,
          cutoffIso, cutoffIso, cutoffIso,
          cutoffIso, cutoffIso, cutoffIso,
        );

        for (const player of players) {
          const injury = injuryQuery.get(
            competition.league, season, player.playerId, player.teamId,
            cutoffIso, cutoffIso, cutoffIso, cutoffIso, cutoffIso,
          );
          if (injury && ['out', 'doubtful', 'questionable'].includes(injury.availabilityStatus)) {
            const evId = `ev-inj-${game.gameId}-${player.playerId}`;
            evidenceItems.push({
              id: evId,
              gameId: game.gameId,
              playerId: player.playerId,
              sourceType: 'injury-report',
              sourceRecordId: `${game.gameId}:${player.playerId}:${injury.observedAt}`,
              observedAt: injury.observedAt,
              evidence: {league: competition.league, ...injury},
            });
            findingItems.push({
              gameId: game.gameId,
              playerId: player.playerId,
              findingType: 'availability',
              severity: injury.availabilityStatus === 'out' ? 'high' : 'medium',
              summary: `${player.playerName} (${competition.league}) is ${injury.availabilityStatus}${injury.detail ? `: ${injury.detail}` : ''}`,
              evidenceIds: [evId],
              recommendation: injury.availabilityStatus === 'out' ? 'exclude' : 'downgrade',
            });
          }

          const workload = computeCrossCompetitionWorkload(db, {
            playerId: player.playerId,
            cutoffAt: cutoffIso,
            targetLeague: competition.league,
          });
          if (workload && (workload.fatigueRisk === 'high' || (workload.daysSinceLastAppearance !== null && workload.daysSinceLastAppearance <= 1.25))) {
            const evId = `ev-wl-${game.gameId}-${player.playerId}`;
            evidenceItems.push({
              id: evId,
              gameId: game.gameId,
              playerId: player.playerId,
              sourceType: 'cross-competition-workload',
              sourceRecordId: `${game.gameId}:${player.playerId}:${cutoffIso}`,
              observedAt: cutoffIso,
              evidence: {league: competition.league, workload},
            });
            findingItems.push({
              gameId: game.gameId,
              playerId: player.playerId,
              findingType: 'cross-competition-fatigue',
              severity: workload.fatigueRisk === 'high' ? 'high' : 'medium',
              summary: `${player.playerName} has ${workload.fatigueRisk} cross-competition fatigue (${workload.minutes7d}m in 7d across ${workload.competitionsPlayed14d} competitions)`,
              evidenceIds: [evId],
              recommendation: workload.fatigueRisk === 'high' ? 'reduce-minutes-expectation' : 'monitor-rotation',
            });
          }

          if (workload && (workload.rotationChanges >= 2 || (workload.recentPlayingTimeVolatility ?? 0) >= 6)) {
            const evId = `ev-rot-${game.gameId}-${player.playerId}`;
            evidenceItems.push({
              id: evId,
              gameId: game.gameId,
              playerId: player.playerId,
              sourceType: 'rotation-volatility',
              sourceRecordId: `${game.gameId}:${player.playerId}:${cutoffIso}`,
              observedAt: cutoffIso,
              evidence: {
                league: competition.league,
                rotationChanges: workload.rotationChanges,
                startingFrequency: workload.startingFrequency,
                volatility: workload.recentPlayingTimeVolatility,
              },
            });
            findingItems.push({
              gameId: game.gameId,
              playerId: player.playerId,
              findingType: 'rotation-volatility',
              severity: 'low',
              summary: `${player.playerName} shows rotation volatility (${workload.rotationChanges} starter role changes, SD ${workload.recentPlayingTimeVolatility ?? 'n/a'}m)`,
              evidenceIds: [evId],
              recommendation: 'widen-minutes-uncertainty',
            });
          }
        }

        if (matchup) {
          const evId = `ev-matchup-${game.gameId}`;
          evidenceItems.push({
            id: evId,
            gameId: game.gameId,
            playerId: null,
            sourceType: 'competition-matchup',
            sourceRecordId: `${game.gameId}:${cutoffIso}`,
            observedAt: cutoffIso,
            evidence: {league: competition.league, matchup},
          });
        }
      }

      if (evidenceItems.length) {
        recordAgentEvidence(db, {agentRunId: id, evidence: evidenceItems, now: cutoffIso});
      }
      if (findingItems.length) {
        recordAgentFindings(db, {agentRunId: id, findings: findingItems, now: cutoffIso});
      }

      return {
        league: competition.league,
        competitionId: competition.id,
        gamesAnalyzed: games.length,
        evidenceCount: evidenceItems.length,
        findingCount: findingItems.length,
      };
    },
  });
}

module.exports = {
  runBasketballResearchAgent,
};
