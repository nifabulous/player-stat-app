'use strict';

const {finite, round, mean, clamp, countsFromJson} = require('./prediction-core');
const {getCompetitionRules} = require('./basketball/competitions');

function addTeamGame(target, row) {
  const current = target.get(`${row.gameId}:${row.teamId}`) || {
    gameId: row.gameId,
    teamId: row.teamId,
    pointsFor: finite(row.teamId === row.homeTeamId ? row.homeScore : row.awayScore),
    pointsAgainst: finite(row.teamId === row.homeTeamId ? row.awayScore : row.homeScore),
    fga: 0,
    fta: 0,
    tov: 0,
    tpa: 0,
    hasCounts: false,
    hasTpa: true,
  };
  const counts = countsFromJson(row.countsJson);
  if (counts.fieldGoalsAttempted !== null && counts.freeThrowsAttempted !== null && counts.turnovers !== null) {
    current.fga += counts.fieldGoalsAttempted;
    current.fta += counts.freeThrowsAttempted;
    current.tov += counts.turnovers;
    if (counts.threesAttempted !== null) current.tpa += counts.threesAttempted;
    else current.hasTpa = false;
    current.hasCounts = true;
  }
  target.set(`${row.gameId}:${row.teamId}`, current);
}

function possessionStats(rows) {
  const grouped = new Map();
  for (const row of rows) {
    if (!row.teamId || row.homeScore === null || row.awayScore === null) continue;
    addTeamGame(grouped, row);
  }
  const teamTotals = new Map();
  for (const game of grouped.values()) {
    if (!game.hasCounts) continue;
    const possessions = game.fga + 0.44 * game.fta + game.tov;
    if (!Number.isFinite(possessions) || possessions <= 0) continue;
    const current = teamTotals.get(game.teamId) || {
      gamesWithPossessions: 0, possessions: 0, pointsFor: 0, pointsAgainst: 0, turnovers: 0, fga: 0, fta: 0, tpa: 0, tpaComplete: true,
    };
    current.gamesWithPossessions += 1;
    current.possessions += possessions;
    current.pointsFor += game.pointsFor || 0;
    current.pointsAgainst += game.pointsAgainst || 0;
    current.turnovers += game.tov;
    current.fga += game.fga;
    current.fta += game.fta;
    current.tpa += game.tpa;
    current.tpaComplete = current.tpaComplete && game.hasTpa;
    teamTotals.set(game.teamId, current);
  }
  return teamTotals;
}

function buildTeamStrengthMap(db, {season, league = 'NBA', before}) {
  const competition = getCompetitionRules(league);
  const rows = db.prepare(`SELECT g.id AS gameId, g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
      g.home_score AS homeScore, g.away_score AS awayScore, l.team_id AS teamId, l.counts_json AS countsJson
    FROM games g
    LEFT JOIN player_game_lines l ON l.game_id = g.id AND COALESCE(l.played, 1) = 1
      AND l.updated_at IS NOT NULL AND l.updated_at GLOB '[0-9][0-9][0-9][0-9]-*' AND l.updated_at <= ?
    WHERE g.sport = 'basketball' AND g.league = ? AND g.season = ?
      AND g.status = 'final' AND g.scheduled_at < ?
      AND g.updated_at IS NOT NULL AND g.updated_at GLOB '[0-9][0-9][0-9][0-9]-*' AND g.updated_at <= ?`).all(before, competition.league, season, before, before);
  const grouped = new Map();
  const scoreRows = [];
  const seenScores = new Set();
  for (const row of rows) {
    if (row.teamId) addTeamGame(grouped, row);
    if (row.homeScore !== null && row.awayScore !== null) {
      if (!seenScores.has(`${row.gameId}:${row.homeTeamId}`)) {
        scoreRows.push({teamId: row.homeTeamId, pointsFor: row.homeScore, pointsAgainst: row.awayScore});
        seenScores.add(`${row.gameId}:${row.homeTeamId}`);
      }
      if (!seenScores.has(`${row.gameId}:${row.awayTeamId}`)) {
        scoreRows.push({teamId: row.awayTeamId, pointsFor: row.awayScore, pointsAgainst: row.homeScore});
        seenScores.add(`${row.gameId}:${row.awayTeamId}`);
      }
    }
  }
  const scoresByTeam = new Map();
  for (const row of scoreRows) {
    const current = scoresByTeam.get(row.teamId) || {games: 0, pointsFor: 0, pointsAgainst: 0};
    current.games += 1;
    current.pointsFor += finite(row.pointsFor) || 0;
    current.pointsAgainst += finite(row.pointsAgainst) || 0;
    scoresByTeam.set(row.teamId, current);
  }
  const possessionByTeam = possessionStats(rows);
  const stats = [...scoresByTeam.entries()].map(([teamId, score]) => {
    const possession = possessionByTeam.get(teamId);
    const possessionGames = possession?.gamesWithPossessions || 0;
    const possessionsPerGame = possessionGames ? possession.possessions / possessionGames : null;
    const offensiveRating = possessionGames && possessionsPerGame > 0 ? 100 * possession.pointsFor / possession.possessions : null;
    const defensiveRating = possessionGames && possessionsPerGame > 0 ? 100 * possession.pointsAgainst / possession.possessions : null;
    const trueShooting = possession && possession.pointsFor > 0 && possession.fga + 0.44 * possession.fta > 0
      ? possession.pointsFor / (2 * (possession.fga + 0.44 * possession.fta)) : null;
    return {
      teamId,
      games: score.games,
      pointsPerGame: score.pointsFor / score.games,
      pointsAllowedPerGame: score.pointsAgainst / score.games,
      gamesWithPossessions: possessionGames,
      possessionsPerGame,
      pace: possessionsPerGame,
      offensiveRating,
      defensiveRating,
      turnoverRate: possession && possession.possessions > 0 ? possession.turnovers / possession.possessions : null,
      trueShooting,
      threePointRate: possession?.tpaComplete && possession.fga > 0 ? possession.tpa / possession.fga : null,
    };
  });
  const leagueAveragePpg = mean(scoreRows.map(row => finite(row.pointsFor)).filter(value => value !== null));
  const possessionStatsRows = stats.filter(stat => stat.possessionsPerGame !== null);
  const leagueAveragePossessions = mean(possessionStatsRows.map(stat => stat.possessionsPerGame));
  const leagueAverageOffensiveRating = mean(possessionStatsRows.map(stat => stat.offensiveRating));
  const leagueAverageDefensiveRating = mean(possessionStatsRows.map(stat => stat.defensiveRating));
  const attackOrder = [...stats].sort((a, b) => b.pointsPerGame - a.pointsPerGame || a.teamId.localeCompare(b.teamId));
  const defenseOrder = [...stats].sort((a, b) => a.pointsAllowedPerGame - b.pointsAllowedPerGame || a.teamId.localeCompare(b.teamId));
  attackOrder.forEach((stat, index) => { stat.attackRank = index + 1; });
  defenseOrder.forEach((stat, index) => { stats.find(value => value.teamId === stat.teamId).defenseRank = index + 1; });
  return {
    teams: new Map(stats.map(stat => [stat.teamId, stat])),
    leagueAveragePpg,
    leagueAveragePossessions,
    leagueAveragePace: leagueAveragePossessions,
    leagueAverageOffensiveRating,
    leagueAverageDefensiveRating,
    leagueTeams: stats.length,
    leagueGames: scoreRows.length / 2,
  };
}

function teamContextSnapshot(strength) {
  if (!strength) return {
    games: 0, pointsPerGame: null, pointsAllowedPerGame: null, attackRank: null, defenseRank: null,
    gamesWithPossessions: 0, possessionsPerGame: null, pace: null, offensiveRating: null, defensiveRating: null,
    turnoverRate: null, trueShooting: null, threePointRate: null,
  };
  return {
    games: strength.games,
    pointsPerGame: round(strength.pointsPerGame),
    pointsAllowedPerGame: round(strength.pointsAllowedPerGame),
    attackRank: strength.attackRank,
    defenseRank: strength.defenseRank,
    gamesWithPossessions: strength.gamesWithPossessions,
    possessionsPerGame: round(strength.possessionsPerGame),
    pace: round(strength.pace),
    offensiveRating: round(strength.offensiveRating),
    defensiveRating: round(strength.defensiveRating),
    turnoverRate: round(strength.turnoverRate, 4),
    trueShooting: round(strength.trueShooting, 4),
    threePointRate: round(strength.threePointRate, 4),
  };
}

function buildMatchupContext(strengths, {teamId, opponentId}) {
  const team = strengths.teams.get(teamId) || null;
  const opponent = strengths.teams.get(opponentId) || null;
  const leaguePpg = strengths.leagueAveragePpg || 110;
  const leagueOffense = strengths.leagueAverageOffensiveRating || leaguePpg;
  const leagueDefense = strengths.leagueAverageDefensiveRating || leaguePpg;
  const teamOffense = team?.offensiveRating ? team.offensiveRating / leagueOffense : team ? team.pointsPerGame / leaguePpg : 1;
  const teamDefense = team?.defensiveRating ? team.defensiveRating / leagueDefense : team ? team.pointsAllowedPerGame / leaguePpg : 1;
  const opponentOffense = opponent?.offensiveRating ? opponent.offensiveRating / leagueOffense : opponent ? opponent.pointsPerGame / leaguePpg : 1;
  const opponentDefense = opponent?.defensiveRating ? opponent.defensiveRating / leagueDefense : opponent ? opponent.pointsAllowedPerGame / leaguePpg : 1;
  const paceValues = [team?.pace, opponent?.pace].filter(value => Number.isFinite(value));
  const leaguePace = strengths.leagueAveragePace || strengths.leagueAveragePossessions || null;
  const paceFactor = leaguePace && paceValues.length ? mean(paceValues) / leaguePace : 1;
  const indexes = {
    points: 0.45 * teamOffense + 0.35 * opponentDefense + 0.1 * opponentOffense + 0.1 * teamDefense,
    assists: 0.4 * teamOffense + 0.3 * opponentDefense + 0.15 * opponentOffense + 0.15 * teamDefense,
    rebounds: 0.25 * teamOffense + 0.25 * opponentDefense + 0.25 * opponentOffense + 0.25 * teamDefense,
    threes: 0.45 * teamOffense + 0.3 * opponentDefense + 0.15 * opponentOffense + 0.1 * teamDefense,
  };
  const adjustment = Object.fromEntries(Object.entries(indexes).map(([key, value]) => [key, round(clamp(1 + 0.45 * (value - 1) + 0.25 * (paceFactor - 1), 0.88, 1.12), 4)]));
  const contextCoverage = [team, opponent].filter(Boolean).length / 2;
  return {
    source: 'season-to-date possession-adjusted team context with PPG fallback',
    league: {
      averagePointsPerGame: round(leaguePpg),
      averagePossessionsPerGame: round(strengths.leagueAveragePossessions),
      averageOffensiveRating: round(strengths.leagueAverageOffensiveRating),
      averageDefensiveRating: round(strengths.leagueAverageDefensiveRating),
      teams: strengths.leagueTeams,
      games: strengths.leagueGames,
    },
    team: teamContextSnapshot(team),
    opponent: teamContextSnapshot(opponent),
    paceFactor: round(paceFactor, 4),
    adjustment,
    coverage: round(contextCoverage, 2),
  };
}

module.exports = {buildTeamStrengthMap, teamContextSnapshot, buildMatchupContext};
