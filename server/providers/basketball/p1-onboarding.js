'use strict';

const {listBasketballCompetitions, resolveBasketballCompetition} = require('../../basketball/competitions');
const {getBasketballProviderCapabilities} = require('./index');

/**
 * Assess data readiness and provider capability coverage for any P1 basketball competition.
 */
function assessBasketballCompetitionReadiness(db, {league, season = null} = {}) {
  const competition = resolveBasketballCompetition(league);
  const providerInfo = getBasketballProviderCapabilities(competition.league);

  const gameQuery = season
    ? db.prepare(`SELECT status, COUNT(*) AS cnt FROM games WHERE sport = 'basketball' AND league = ? AND season = ? GROUP BY status`)
    : db.prepare(`SELECT status, COUNT(*) AS cnt FROM games WHERE sport = 'basketball' AND league = ? GROUP BY status`);
  const statusRows = season
    ? gameQuery.all(competition.league, season)
    : gameQuery.all(competition.league);

  const gamesByStatus = Object.fromEntries(statusRows.map(r => [r.status, r.cnt]));
  const finalGames = gamesByStatus.final || 0;
  const scheduledGames = gamesByStatus.scheduled || 0;

  const boxScoreRow = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM player_game_lines l
    JOIN games g ON g.id = l.game_id
    WHERE g.sport = 'basketball' AND g.league = ? AND g.status = 'final'
      ${season ? 'AND g.season = ?' : ''}
  `).get(...(season ? [competition.league, season] : [competition.league]));

  const readiness = finalGames >= 1 && (boxScoreRow?.cnt || 0) >= 1
    ? (scheduledGames >= 1 ? 'ready' : 'historical-only')
    : 'unpopulated';

  return {
    competitionId: competition.id,
    league: competition.league,
    name: competition.name,
    country: competition.country,
    priority: competition.priority,
    seasonFormat: competition.seasonFormat,
    rules: {
      regulationMinutes: competition.regulationMinutes,
      periodCount: competition.periodCount,
      periodMinutes: competition.periodMinutes,
      periodType: competition.periodType,
      overtimeMinutes: competition.overtimeMinutes,
      foulLimit: competition.foulLimit,
      teamTotalMinutes: competition.teamTotalMinutes,
    },
    provider: providerInfo.primaryProvider,
    providers: providerInfo.providers,
    supportedCapabilities: providerInfo.capabilities.supported,
    unsupportedCapabilities: providerInfo.capabilities.unsupported,
    gamesByStatus,
    playerBoxScoreRows: boxScoreRow?.cnt || 0,
    readiness,
  };
}

function listP1BasketballReadiness(db, {season = null} = {}) {
  return listBasketballCompetitions()
    .filter(c => c.priority === 'P1')
    .map(c => assessBasketballCompetitionReadiness(db, {league: c.league, season}));
}

module.exports = {
  assessBasketballCompetitionReadiness,
  listP1BasketballReadiness,
};
