'use strict';

const {listBasketballCompetitions, resolveBasketballCompetition} = require('./competitions');
const {generatePredictions} = require('../prediction-generation');
const {projectTeamMarkets} = require('../team-prediction');
const {settlePredictions} = require('../prediction-settlement');
const {settleBasketballSelections} = require('./settlement');
const {computeCrossCompetitionWorkload} = require('./workload');
const {getBasketballProviderCapabilities} = require('../providers/basketball');

function createBasketballAdapter(db) {
  return {
    sport: 'basketball',

    getCompetitions() {
      return listBasketballCompetitions();
    },

    getFixtures({league = 'NBA', season = null, status = null} = {}) {
      const competition = resolveBasketballCompetition(league);
      const clauses = ["sport = 'basketball'", 'league = ?'];
      const args = [competition.league];
      if (season) { clauses.push('season = ?'); args.push(season); }
      if (status) { clauses.push('status = ?'); args.push(status); }
      return db.prepare(`SELECT id, sport, league, season, scheduled_at AS scheduledAt, status,
          home_team_id AS homeTeamId, away_team_id AS awayTeamId,
          home_score AS homeScore, away_score AS awayScore, updated_at AS updatedAt
        FROM games WHERE ${clauses.join(' AND ')} ORDER BY scheduled_at DESC, id DESC`).all(...args);
    },

    getPlayerHistory({playerId, league = 'NBA', cutoffAt = new Date().toISOString()} = {}) {
      const competition = resolveBasketballCompetition(league);
      return db.prepare(`SELECT l.game_id AS gameId, g.league, g.season, g.scheduled_at AS scheduledAt,
          l.team_id AS teamId, l.played, l.started, l.minutes, l.points, l.counts_json AS countsJson
        FROM player_game_lines l JOIN games g ON g.id = l.game_id
        WHERE l.player_id = ? AND g.sport = 'basketball' AND g.league = ?
          AND g.status = 'final' AND julianday(g.scheduled_at) < julianday(?)
          AND g.updated_at IS NOT NULL AND julianday(g.updated_at) <= julianday(?)
          AND l.updated_at IS NOT NULL AND julianday(l.updated_at) <= julianday(?)
        ORDER BY julianday(g.scheduled_at) DESC, g.id DESC`).all(playerId, competition.league, cutoffAt, cutoffAt, cutoffAt);
    },

    getTeamHistory({teamId, league = 'NBA', cutoffAt = new Date().toISOString()} = {}) {
      const competition = resolveBasketballCompetition(league);
      return db.prepare(`SELECT id AS gameId, league, season, scheduled_at AS scheduledAt,
          home_team_id AS homeTeamId, away_team_id AS awayTeamId,
          home_score AS homeScore, away_score AS awayScore
        FROM games
        WHERE sport = 'basketball' AND league = ? AND status = 'final'
          AND (home_team_id = ? OR away_team_id = ?)
          AND julianday(scheduled_at) < julianday(?)
          AND updated_at IS NOT NULL AND julianday(updated_at) <= julianday(?)
        ORDER BY julianday(scheduled_at) DESC, id DESC`).all(competition.league, teamId, teamId, cutoffAt, cutoffAt);
    },

    getWorkload({playerId, league = 'NBA', cutoffAt = new Date().toISOString()} = {}) {
      return computeCrossCompetitionWorkload(db, {playerId, cutoffAt, targetLeague: league});
    },

    generatePredictions({league = 'NBA', season, now = new Date().toISOString(), ...rest} = {}) {
      return generatePredictions(db, {league, season, now, ...rest});
    },

    projectTeamMarkets({gameId, league = null, season, cutoffAt = new Date().toISOString()} = {}) {
      return projectTeamMarkets(db, {gameId, league, season, cutoffAt});
    },

    settleSelections({league = null, season = null, now = new Date().toISOString()} = {}) {
      const predictionSettlement = settlePredictions(db, {now});
      const selectionSettlement = settleBasketballSelections(db, {league, season, now});
      return {predictionSettlement, selectionSettlement};
    },

    getDataHealth({league = 'NBA'} = {}) {
      const competition = resolveBasketballCompetition(league);
      const capabilities = getBasketballProviderCapabilities(competition.league);
      const gameCounts = db.prepare(`SELECT status, COUNT(*) AS count FROM games
        WHERE sport = 'basketball' AND league = ? GROUP BY status`).all(competition.league);
      return {
        sport: 'basketball',
        competitionId: competition.id,
        league: competition.league,
        capabilities,
        gamesByStatus: Object.fromEntries(gameCounts.map(row => [row.status, row.count])),
      };
    },
  };
}

module.exports = {
  createBasketballAdapter,
};
