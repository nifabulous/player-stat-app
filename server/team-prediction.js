'use strict';

const {finite, mean, round, standardDeviation, weightedMean, clamp} = require('./prediction-core');
const {marketComparisons, gameMarketSnapshot} = require('./market-lines');
const {getCompetitionRules} = require('./basketball/competitions');

const COUNT_MARKETS = Object.freeze({
  threes: 'tpm',
  steals: 'stl',
  blocks: 'blk',
  turnovers: 'tov',
});

const TEAM_SCORE_ANCHOR_WEIGHT = 0.35;
const HOME_COURT_POINTS = 1.5;
const AVAILABILITY_FRESHNESS_HOURS = 36;
// Recent team history already contains replacement players, so do not remove
// an unavailable contributor's full scoring average a second time.
const REPLACEMENT_POINTS_RETENTION = 0.7;

function parsedCounts(value) {
  try { return JSON.parse(value || '{}'); } catch { return {}; }
}

function sum(values) {
  const numbers = values.map(finite);
  return numbers.every(value => value !== null) ? numbers.reduce((total, value) => total + value, 0) : null;
}

function forecast(values) {
  const usable = values.map(finite).filter(value => value !== null);
  if (!usable.length) return null;
  const estimate = mean(usable);
  const deviation = Math.max(standardDeviation(usable, 0), estimate * 0.1, 0.5);
  return {
    estimate: round(estimate),
    lower: round(Math.max(0, estimate - 1.25 * deviation)),
    upper: round(estimate + 1.25 * deviation),
    deviation: round(deviation),
    games: usable.length,
  };
}

function calibrateTeamScore({ownPoints, opponentAllowed, leagueAverage = 112, home = false} = {}) {
  const observed = [finite(ownPoints), finite(opponentAllowed)].filter(value => value !== null);
  if (!observed.length) return null;
  const matchupMean = mean(observed);
  const league = finite(leagueAverage) ?? 112;
  const blended = matchupMean * (1 - TEAM_SCORE_ANCHOR_WEIGHT) + league * TEAM_SCORE_ANCHOR_WEIGHT;
  const homeAdjustment = home ? HOME_COURT_POINTS : -HOME_COURT_POINTS;
  return {
    estimate: round(Math.max(0, blended + homeAdjustment)),
    anchorWeight: TEAM_SCORE_ANCHOR_WEIGHT,
    homeAdjustment,
    method: 'league-anchor-v2',
  };
}

function calibratedPointForecast(stats, opponentStats, {leagueAverage = 112, home = false} = {}) {
  const ownValues = stats.map(row => row.pointsFor).filter(value => value !== null);
  const opponentValues = opponentStats.map(row => row.pointsAgainst).filter(value => value !== null);
  if (!ownValues.length && !opponentValues.length) return null;
  const ownPoints = weightedMean(ownValues);
  const opponentAllowed = weightedMean(opponentValues);
  const calibrated = calibrateTeamScore({ownPoints, opponentAllowed, leagueAverage, home});
  if (!calibrated) return null;
  const volatilityValues = [...stats.map(row => row.pointsFor), ...opponentStats.map(row => row.pointsAgainst)].filter(value => value !== null);
  const deviation = Math.max(standardDeviation(volatilityValues, 10), calibrated.estimate * 0.08, 4);
  return {
    ...calibrated,
    lower: round(Math.max(0, calibrated.estimate - 1.25 * deviation)),
    upper: round(calibrated.estimate + 1.25 * deviation),
    deviation: round(deviation),
    games: Math.max(stats.length, opponentStats.length),
  };
}

function gameStats(db, {teamId, season, league = 'NBA', cutoffAt}) {
  const competition = getCompetitionRules(league);
  const games = db.prepare(`SELECT g.id AS gameId, g.scheduled_at AS scheduledAt,
      CASE WHEN g.home_team_id = ? THEN g.home_score ELSE g.away_score END AS pointsFor,
      CASE WHEN g.home_team_id = ? THEN g.away_score ELSE g.home_score END AS pointsAgainst
    FROM games g
    WHERE g.sport = 'basketball' AND g.league = ? AND g.season = ?
      AND g.status = 'final' AND g.scheduled_at < ? AND g.updated_at <= ? AND (g.home_team_id = ? OR g.away_team_id = ?)
    ORDER BY g.scheduled_at DESC, g.id DESC`).all(teamId, teamId, competition.league, season, cutoffAt, cutoffAt, teamId, teamId);
  if (!games.length) return [];
  const linesByGame = new Map();
  const placeholders = games.map(() => '?').join(',');
  const allLines = db.prepare(
    `SELECT game_id AS gameId, points, counts_json AS countsJson FROM player_game_lines WHERE team_id = ? AND game_id IN (${placeholders}) AND COALESCE(played, 1) = 1 AND updated_at IS NOT NULL AND updated_at GLOB '[0-9][0-9][0-9][0-9]-*' AND updated_at <= ?`
  ).all(teamId, ...games.map(g => g.gameId), cutoffAt);
  for (const line of allLines) {
    if (!linesByGame.has(line.gameId)) linesByGame.set(line.gameId, []);
    linesByGame.get(line.gameId).push(line);
  }
  return games.map(game => {
    const lines = linesByGame.get(game.gameId) || [];
    const counts = Object.fromEntries(Object.entries(COUNT_MARKETS).map(([market, key]) => [market, sum(lines.map(line => parsedCounts(line.countsJson)[key]))]));
    return {
      ...game,
      pointsFor: finite(game.pointsFor),
      pointsAgainst: finite(game.pointsAgainst),
      ...counts,
    };
  });
}

function teamProjection(stats, opponentStats, options = {}) {
  const points = calibratedPointForecast(stats, opponentStats, options);
  const markets = {points};
  for (const market of Object.keys(COUNT_MARKETS)) markets[market] = forecast(stats.map(row => row[market]));
  return markets;
}

const AVAILABILITY_SAMPLE_GAMES = 5;

function recentTeamContributors(db, {teamId, stats}) {
  const gameIds = stats.slice(0, AVAILABILITY_SAMPLE_GAMES).map(row => row.gameId).filter(Boolean);
  if (!gameIds.length) return [];
  return db.prepare(`SELECT l.player_id AS playerId,
      COALESCE(p.preferred_name, p.display_name) AS playerName,
      AVG(l.points) AS pointsPerGame,
      AVG(l.minutes) AS minutesPerGame,
      AVG(CASE WHEN l.started = 1 THEN 1.0 ELSE 0.0 END) AS starterRate,
      COUNT(*) AS appearances,
      MAX(g.scheduled_at) AS lastAppearanceAt
    FROM player_game_lines l
    JOIN games g ON g.id = l.game_id
    JOIN canonical_players p ON p.id = l.player_id
    WHERE l.team_id = ? AND l.game_id IN (${gameIds.map(() => '?').join(', ')})
      AND COALESCE(l.played, 1) = 1 AND l.points IS NOT NULL
    GROUP BY l.player_id, COALESCE(p.preferred_name, p.display_name)
    ORDER BY pointsPerGame DESC, playerName ASC`).all(teamId, ...gameIds);
}

function availabilityWeight(evidence, cutoffAt) {
  const status = evidence?.status || 'unknown';
  const base = {out: 1, questionable: 0.5}[status] || 0;
  const observed = Date.parse(evidence?.observedAt || '');
  const cutoff = Date.parse(cutoffAt || '');
  const freshnessHours = Number.isFinite(observed) && Number.isFinite(cutoff)
    ? Math.max(0, (cutoff - observed) / 3_600_000)
    : AVAILABILITY_FRESHNESS_HOURS;
  const freshnessScore = clamp(1 - freshnessHours / AVAILABILITY_FRESHNESS_HOURS, 0, 1);
  const confidence = clamp(finite(evidence?.confidence) ?? 1, 0.5, 1);
  return {
    status,
    weight: round(base * freshnessScore * confidence, 4),
    freshnessHours: round(freshnessHours, 2),
    freshnessScore: round(freshnessScore, 4),
  };
}

function latestAvailabilityForGame(db, {gameId, cutoffAt}) {
  // A game collects thousands of observations. The lookup index finds each player's latest one without reading the rest.
  const rows = db.prepare(`SELECT e.player_id AS playerId, e.status, e.expected_role AS expectedRole,
      e.starter_status AS starterStatus, e.source, e.source_url AS sourceUrl,
      e.observed_at AS observedAt, e.confidence
    FROM (SELECT DISTINCT player_id FROM player_availability_evidence WHERE game_id = ?1) p
    JOIN player_availability_evidence e ON e.id = (SELECT x.id FROM player_availability_evidence x
      WHERE x.game_id = ?1 AND x.player_id = p.player_id AND x.observed_at <= ?2
      ORDER BY x.observed_at DESC, x.id DESC LIMIT 1)
    ORDER BY e.observed_at DESC, e.id DESC`).all(gameId, cutoffAt);
  return new Map(rows.map(row => [row.playerId, row]));
}

function availabilityAdjustment(db, {gameId, teamId, stats, cutoffAt, baselinePoints, starterRoleMinutesBenchmark = 36}) {
  const contributors = recentTeamContributors(db, {teamId, stats});
  const availability = latestAvailabilityForGame(db, {gameId, cutoffAt});
  const players = [];
  let rawPoints = 0;
  const minutesBenchmark = Math.max(1, finite(starterRoleMinutesBenchmark) ?? 36);
  for (const contributor of contributors) {
    const evidence = availability.get(contributor.playerId);
    const evidenceWeight = evidence ? availabilityWeight(evidence, cutoffAt) : {weight: 0};
    const roleWeight = clamp(0.75 + Math.min((finite(contributor.minutesPerGame) || 0) / minutesBenchmark, 1) * 0.25
      + Math.min(finite(contributor.starterRate) || 0, 1) * 0.1, 0.75, 1.1);
    const weight = evidenceWeight.weight * roleWeight;
    if (!weight) continue;
    const pointsPerGame = finite(contributor.pointsPerGame) || 0;
    const missedPoints = Math.max(0, pointsPerGame * weight);
    if (!missedPoints) continue;
    rawPoints += missedPoints;
    players.push({
      playerId: contributor.playerId,
      playerName: contributor.playerName,
      status: evidence.status,
      weight: round(weight, 4),
      roleWeight: round(roleWeight, 4),
      freshnessHours: evidenceWeight.freshnessHours,
      freshnessScore: evidenceWeight.freshnessScore,
      pointsPerGame: round(pointsPerGame),
      missedPoints: round(missedPoints),
      appearances: contributor.appearances,
      lastAppearanceAt: contributor.lastAppearanceAt,
      observedAt: evidence.observedAt,
      source: evidence.source,
    });
  }
  const cap = baselinePoints === null || baselinePoints === undefined
    ? 0
    : Math.max(0, Number(baselinePoints) * 0.25);
  const replacementCredit = round(rawPoints * REPLACEMENT_POINTS_RETENTION);
  const netRawPoints = round(Math.max(0, rawPoints - replacementCredit));
  const points = round(Math.min(netRawPoints, cap));
  const netScale = rawPoints > 0 ? netRawPoints / rawPoints : 0;
  for (const player of players) {
    player.rawMissedPoints = player.missedPoints;
    player.replacementCredit = round(player.missedPoints * (1 - netScale));
    player.missedPoints = round(player.missedPoints * netScale);
  }
  if (netRawPoints > 0 && points < netRawPoints) {
    let remaining = points;
    for (const player of players) {
      player.missedPoints = round(Math.min(player.missedPoints, remaining));
      remaining = Math.max(0, remaining - player.missedPoints);
    }
  }
  return {points, rawPoints: round(rawPoints), replacementCredit, cap: round(cap), players: players.filter(player => player.missedPoints > 0)};
}

function applyAvailabilityAdjustment(markets, adjustment) {
  if (!markets.points || !adjustment?.points) return markets;
  const delta = Number(adjustment.points) || 0;
  const points = markets.points;
  markets.points = {
    ...points,
    estimate: round(Math.max(0, points.estimate - delta)),
    lower: round(Math.max(0, points.lower - delta)),
    upper: round(Math.max(0, points.upper - delta)),
  };
  return markets;
}

function winnerDecision({home, away} = {}) {
  const side = (team, fallback) => ({
    teamId: team?.teamId || fallback,
    teamName: team?.teamName || null,
    adjusted: finite(team?.points?.estimate),
    raw: finite(team?.rawPoints?.estimate)
      ?? (finite(team?.points?.estimate) === null ? null : finite(team.points.estimate) + (finite(team?.availabilityAdjustment?.points) || 0)),
  });
  const homeSide = side(home, 'home');
  const awaySide = side(away, 'away');
  const rawWinner = homeSide.raw === null || awaySide.raw === null ? null
    : homeSide.raw === awaySide.raw ? null : homeSide.raw > awaySide.raw ? homeSide : awaySide;
  const adjustedWinner = homeSide.adjusted === null || awaySide.adjusted === null ? null
    : homeSide.adjusted === awaySide.adjusted ? null : homeSide.adjusted > awaySide.adjusted ? homeSide : awaySide;
  const availabilityFlip = Boolean(rawWinner && adjustedWinner && rawWinner.teamId !== adjustedWinner.teamId);
  return {
    winnerTeamId: adjustedWinner?.teamId || null,
    winnerTeamName: adjustedWinner?.teamName || null,
    rawWinnerTeamId: rawWinner?.teamId || null,
    rawWinnerTeamName: rawWinner?.teamName || null,
    rawMargin: rawWinner ? round(Math.abs(homeSide.raw - awaySide.raw)) : null,
    adjustedMargin: adjustedWinner ? round(Math.abs(homeSide.adjusted - awaySide.adjusted)) : null,
    availabilityFlip,
    recommendationAllowed: Boolean(adjustedWinner && !availabilityFlip),
    status: availabilityFlip ? 'low-confidence' : adjustedWinner ? 'model' : 'undecided',
    reason: availabilityFlip ? 'availability-adjustment-flip' : adjustedWinner ? 'model-margin' : 'insufficient-score-history',
  };
}

function projectTeamMarkets(db, {gameId, season = '2026/27', league = null, cutoffAt = new Date().toISOString()} = {}) {
  const requestedCompetition = league ? getCompetitionRules(league) : null;
  const game = db.prepare(`SELECT g.id AS gameId, g.league, g.scheduled_at AS scheduledAt, g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
      home.name AS homeTeamName, away.name AS awayTeamName
    FROM games g JOIN canonical_teams home ON home.id = g.home_team_id JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE g.id = ? AND g.sport = 'basketball' AND g.updated_at <= ?${requestedCompetition ? ' AND g.league = ?' : ''}`).get(...(requestedCompetition ? [gameId, cutoffAt, requestedCompetition.league] : [gameId, cutoffAt]));
  if (!game) throw new Error('game does not exist');
  const competition = getCompetitionRules(game.league || league || 'NBA');
  const homeStats = gameStats(db, {teamId: game.homeTeamId, season, league: competition.league, cutoffAt});
  const awayStats = gameStats(db, {teamId: game.awayTeamId, season, league: competition.league, cutoffAt});
  const rawLeagueAverage = db.prepare(`SELECT AVG((home_score + away_score) / 2.0) AS points
    FROM games WHERE sport = 'basketball' AND league = ? AND season = ? AND status = 'final'
      AND scheduled_at < ? AND updated_at <= ? AND home_score IS NOT NULL AND away_score IS NOT NULL`).get(competition.league, season, cutoffAt, cutoffAt)?.points;
  const leagueAverage = finite(rawLeagueAverage) ?? competition.defaultLeagueScoringAverage;
  const home = teamProjection(homeStats, awayStats, {leagueAverage, home: true});
  const away = teamProjection(awayStats, homeStats, {leagueAverage, home: false});
  const rawHomePoints = home.points ? {...home.points} : null;
  const rawAwayPoints = away.points ? {...away.points} : null;
  const homeAvailability = availabilityAdjustment(db, {
    gameId, teamId: game.homeTeamId, stats: homeStats, cutoffAt,
    baselinePoints: home.points?.estimate, starterRoleMinutesBenchmark: competition.starterRoleMinutesBenchmark,
  });
  const awayAvailability = availabilityAdjustment(db, {
    gameId, teamId: game.awayTeamId, stats: awayStats, cutoffAt,
    baselinePoints: away.points?.estimate, starterRoleMinutesBenchmark: competition.starterRoleMinutesBenchmark,
  });
  applyAvailabilityAdjustment(home, homeAvailability);
  applyAvailabilityAdjustment(away, awayAvailability);
  home.rawPoints = rawHomePoints;
  away.rawPoints = rawAwayPoints;
  home.availabilityAdjustment = homeAvailability;
  away.availabilityAdjustment = awayAvailability;
  home.markets = marketComparisons(db, {gameId, teamId: game.homeTeamId, production: home, cutoffAt});
  away.markets = marketComparisons(db, {gameId, teamId: game.awayTeamId, production: away, cutoffAt});
  const match = {};
  for (const market of ['points', ...Object.keys(COUNT_MARKETS)]) {
    const left = home[market]?.estimate;
    const right = away[market]?.estimate;
    match[market] = left === null || left === undefined || right === null || right === undefined
      ? null
      : forecast([left + right]);
  }
  match.markets = marketComparisons(db, {gameId, selection: 'match', production: match, cutoffAt});
  return {
    gameId: game.gameId,
    scheduledAt: game.scheduledAt,
    home: {teamId: game.homeTeamId, teamName: game.homeTeamName, ...home},
    away: {teamId: game.awayTeamId, teamName: game.awayTeamName, ...away},
    match,
    winner: winnerDecision({
      home: {teamId: game.homeTeamId, teamName: game.homeTeamName, ...home, rawPoints: rawHomePoints},
      away: {teamId: game.awayTeamId, teamName: game.awayTeamName, ...away, rawPoints: rawAwayPoints},
    }),
    moneyline: gameMarketSnapshot(db, {gameId, cutoffAt}),
    source: 'recency-weighted team box-score aggregates with league-anchor-v2 scoring calibration, home-court adjustment, and freshness-weighted recent-player availability',
    cutoffAt,
  };
}

module.exports = {projectTeamMarkets, forecast, calibrateTeamScore, availabilityWeight, availabilityAdjustment, winnerDecision};

