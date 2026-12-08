'use strict';

const crypto = require('node:crypto');
const {
  parseJson, finite, round, mean, standardDeviation, clamp, weightedMean, probabilityAtLeast,
  negativeBinomialProbabilityAtLeast, countsFromJson,
  MODEL_NAME, MODEL_VERSION, MODEL_ALGORITHM, MODEL_CONFIG_FINGERPRINT, DEFAULT_HORIZON, DEFAULT_THRESHOLDS,
} = require('./prediction-core');
const {teammateAbsenceAdjustment} = require('./prediction-teammates');
const {loadHistoricalPriors, lookupHistoricalPrior, previousSeasonLabel} = require('./prediction-history');
const {playerNameKeys} = require('./player-names');
const {marketComparisons, marketCoverageSummary, gameMarketSnapshot, teamMarketSnapshot, selectMarketRecommendations, DEFAULT_MARKET_MAX_AGE_HOURS} = require('./market-lines');
const {utcBoundsForLocalDate} = require('./prediction-schedule');
const {buildTeamStrengthMap, buildMatchupContext} = require('./team-context');
const {buildResidualCalibration} = require('./prediction-calibration');
const {RECOMMENDATION_MIN_PLAY_PROBABILITY, recentParticipation, zeroHeavyRecentLog, recommendationGuard} = require('./prediction-participation');

function upcomingGames(db, {sport, season, cutoffAt, horizon, affectedGameIds = null, targetDate = null, timeZone = 'Africa/Lagos'}) {
  const ids = Array.isArray(affectedGameIds) ? [...new Set(affectedGameIds.filter(Boolean))] : [];
  const idClause = ids.length ? ` AND g.id IN (${ids.map(() => '?').join(', ')})` : '';
  const dateBounds = targetDate ? utcBoundsForLocalDate(targetDate, timeZone) : null;
  const dateClause = dateBounds ? ' AND g.scheduled_at >= ? AND g.scheduled_at < ?' : '';
  const games = db.prepare(`SELECT g.id AS gameId, g.scheduled_at AS scheduledAt,
      g.home_team_id AS homeTeamId, home.name AS homeTeamName,
      g.away_team_id AS awayTeamId, away.name AS awayTeamName
    FROM games g
    JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE g.sport = ? AND g.league = 'NBA' AND g.season = ? AND g.status = 'scheduled' AND g.scheduled_at > ?${dateClause}${idClause}
    ORDER BY g.scheduled_at ASC, g.id ASC LIMIT 500`).all(sport, season, cutoffAt, ...(dateBounds ? [dateBounds.start, dateBounds.end] : []), ...ids);
  const appearances = new Map();
  const selected = [];
  for (const game of games) {
    // A requested slate date is an explicit coverage contract: every Match Center
    // fixture on that date is selected, even if the rolling horizon has already
    // used the team's normal two-fixture budget.
    if (targetDate) {
      selected.push({...game, predictionTeamIds: [game.homeTeamId, game.awayTeamId]});
      continue;
    }
    const homeCount = appearances.get(game.homeTeamId) || 0;
    const awayCount = appearances.get(game.awayTeamId) || 0;
    if (homeCount >= horizon && awayCount >= horizon) continue;
    const predictionTeamIds = [];
    if (homeCount < horizon) predictionTeamIds.push(game.homeTeamId);
    if (awayCount < horizon) predictionTeamIds.push(game.awayTeamId);
    selected.push({...game, predictionTeamIds});
    appearances.set(game.homeTeamId, homeCount + 1);
    appearances.set(game.awayTeamId, awayCount + 1);
  }
  return selected;
}

function recentLines(db, {playerId, teamId, season, before}) {
  return db.prepare(`SELECT l.game_id AS gameId, g.scheduled_at AS scheduledAt, l.started, l.minutes, l.points,
      l.counts_json AS countsJson, g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
      g.home_score AS homeScore, g.away_score AS awayScore
    FROM player_game_lines l
    JOIN games g ON g.id = l.game_id
    WHERE l.player_id = ? AND l.team_id = ? AND g.sport = 'basketball' AND g.league = 'NBA'
      AND g.season = ? AND g.status = 'final' AND g.scheduled_at < ?
      AND COALESCE(l.played, 1) = 1
    ORDER BY g.scheduled_at DESC, g.id DESC LIMIT 10`).all(playerId, teamId, season, before);
}

function opponentLines(db, {playerId, teamId, opponentId, season, before}) {
  return db.prepare(`SELECT l.game_id AS gameId, g.scheduled_at AS scheduledAt, l.started, l.minutes, l.points,
      l.counts_json AS countsJson, g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
      g.home_score AS homeScore, g.away_score AS awayScore
    FROM player_game_lines l
    JOIN games g ON g.id = l.game_id
    WHERE l.player_id = ? AND l.team_id = ? AND g.sport = 'basketball' AND g.league = 'NBA'
      AND g.season = ? AND g.status = 'final' AND g.scheduled_at < ?
      AND COALESCE(l.played, 1) = 1
      AND ((g.home_team_id = ? AND g.away_team_id = ?) OR (g.away_team_id = ? AND g.home_team_id = ?))
    ORDER BY g.scheduled_at DESC, g.id DESC LIMIT 10`).all(
    playerId, teamId, season, before, teamId, opponentId, teamId, opponentId);
}

function lineValues(line) {
  const counts = countsFromJson(line.countsJson);
  const points = finite(line.points);
  const pointsRebounds = points !== null && counts.rebounds !== null ? points + counts.rebounds : null;
  const pra = points !== null && counts.rebounds !== null && counts.assists !== null
    ? points + counts.rebounds + counts.assists : null;
  const assistsRebounds = counts.assists !== null && counts.rebounds !== null ? counts.assists + counts.rebounds : null;
  const stealsBlocks = counts.steals !== null && counts.blocks !== null ? counts.steals + counts.blocks : null;
  return {
    points,
    rebounds: counts.rebounds,
    assists: counts.assists,
    threes: counts.threes,
    turnovers: counts.turnovers,
    blocks: counts.blocks,
    steals: counts.steals,
    pointsRebounds,
    pra,
    assistsRebounds,
    stealsBlocks,
    firstQuarterPoints: counts.firstQuarterPoints,
    personalFouls: counts.personalFouls,
  };
}


function opponentHistorySnapshot(lines) {
  const averages = {};
  for (const key of ['points', 'rebounds', 'assists', 'threes', 'turnovers', 'blocks', 'pointsRebounds', 'pra', 'assistsRebounds', 'stealsBlocks', 'firstQuarterPoints', 'personalFouls']) {
    const values = lines.map(line => lineValues(line)[key]).filter(value => value !== null);
    averages[key] = round(mean(values));
  }
  return {
    games: lines.length,
    weight: round(Math.min(0.25, lines.length / 4 * 0.25), 4),
    averages,
    recent: lines.map(line => ({gameId: line.gameId, scheduledAt: line.scheduledAt, ...lineValues(line)})),
  };
}

const AVAILABILITY_FRESHNESS_HOURS = 36;

function availabilityFreshness(observedAt, cutoffAt, maxAgeHours = AVAILABILITY_FRESHNESS_HOURS) {
  const observed = Date.parse(observedAt || '');
  const cutoff = Date.parse(cutoffAt || '');
  if (!Number.isFinite(observed) || !Number.isFinite(cutoff)) {
    return {freshnessHours: null, freshnessScore: null, isFresh: false};
  }
  const freshnessHours = Math.max(0, (cutoff - observed) / 3_600_000);
  const freshnessScore = round(clamp(1 - freshnessHours / maxAgeHours, 0, 1), 4);
  return {freshnessHours: round(freshnessHours, 2), freshnessScore, isFresh: freshnessScore > 0};
}

function confidenceDetails({availability, lines, minutesValues, teamContext, opponentHistory}) {
  const baseAvailabilityScore = {out: 0, questionable: 0.35, available: 0.8, unknown: 0.55}[availability.status] ?? 0.55;
  const freshnessScore = finite(availability.freshnessScore);
  const availabilityScore = availability.status === 'unknown' || freshnessScore === null || freshnessScore >= 0.95
    ? baseAvailabilityScore
    : round(0.55 + (baseAvailabilityScore - 0.55) * freshnessScore, 4);
  const sampleScore = clamp(lines.length / 10, 0, 1);
  const minutesSpread = standardDeviation(minutesValues, minutesValues.length ? 8 : 12);
  const minutesStability = round(clamp(1 - minutesSpread / 16, 0.35, 1), 4);
  const contextScore = teamContext.coverage * clamp(Math.min(teamContext.team.games || 0, teamContext.opponent.games || 0) / 10, 0, 1);
  const historyScore = clamp(opponentHistory.games / 4, 0, 1);
  let score = availabilityScore;
  if ((availability.effectiveStatus || availability.status) === 'unknown') {
    // Unknown availability is a prior, not the entire confidence score. The remaining
    // score reflects sample size, role stability, matchup coverage, and H2H evidence.
    score = 0.05 + 0.3 * sampleScore + 0.25 * minutesStability + 0.15 * contextScore + 0.1 * historyScore;
  }
  return {
    score: round(clamp(score, 0, 0.95), 4),
    availabilityScore,
    sampleScore: round(sampleScore, 4),
    minutesStability,
    teamContextScore: round(contextScore, 4),
    opponentHistoryScore: round(historyScore, 4),
    method: 'availability prior plus rolling-sample, minutes-stability, matchup-coverage, and opponent-history evidence',
  };
}

function playersForGame(db, {teamIds, season, before}) {
  const ids = [...new Set(teamIds.filter(Boolean))];
  if (!ids.length) return [];
  const rows = db.prepare(`SELECT l.player_id AS playerId, COALESCE(p.preferred_name, p.display_name) AS playerName, l.team_id AS teamId,
      g.scheduled_at AS lineScheduledAt, g.id AS lineGameId, l.updated_at AS lineUpdatedAt
    FROM player_game_lines l
    JOIN canonical_players p ON p.id = l.player_id
    JOIN games g ON g.id = l.game_id
    WHERE l.team_id IN (${ids.map(() => '?').join(', ')})
      AND g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
      AND g.status = 'final' AND g.scheduled_at < ?
    ORDER BY g.scheduled_at DESC, g.id DESC, l.updated_at DESC, l.team_id ASC, COALESCE(p.preferred_name, p.display_name) ASC`).all(...ids, season, before);
  const latestByPlayer = new Map();
  for (const row of rows) {
    if (!latestByPlayer.has(row.playerId)) latestByPlayer.set(row.playerId, row);
  }
  return [...latestByPlayer.values()].sort((a, b) => a.playerName.localeCompare(b.playerName));
}

function latestAvailability(db, {gameId, playerId, cutoffAt}) {
  const row = db.prepare(`SELECT status, expected_role AS expectedRole, starter_status AS starterStatus,
      source, source_url AS sourceUrl, observed_at AS observedAt, confidence
    FROM player_availability_evidence
    WHERE game_id = ? AND player_id = ? AND observed_at <= ?
    ORDER BY observed_at DESC, id DESC LIMIT 1`).get(gameId, playerId, cutoffAt);
  if (!row) {
    return {
      status: 'unknown', effectiveStatus: 'unknown', expectedRole: null, starterStatus: 'unknown',
      source: null, sourceUrl: null, observedAt: null, confidence: null,
      freshnessHours: null, freshnessScore: null, isFresh: false,
    };
  }
  const freshness = availabilityFreshness(row.observedAt, cutoffAt);
  return {
    ...row,
    effectiveStatus: freshness.freshnessScore === 0 ? 'unknown' : row.status,
    ...freshness,
  };
}

const POISSON_METRICS = new Set(['threes', 'steals', 'blocks', 'turnovers', 'personalFouls']);

function metricForecast(estimate, observed, threshold, distribution = 'normal', calibration = null, {minimumDeviation = null} = {}) {
  if (!Number.isFinite(Number(estimate)) || !observed?.some(value => Number.isFinite(value))) return null;
  const rawEstimate = Math.max(0, Number(estimate) || 0);
  const usableCalibration = calibration?.ready === true ? calibration : null;
  // Correct only the learned bias, never more than 15% of the raw estimate or
  // three units. This keeps a short-lived residual swing from becoming a new
  // point estimate while still addressing the demonstrated composite overcall.
  const residualMean = finite(usableCalibration?.residualMean);
  const correctionCap = Math.min(3, Math.max(0.5, rawEstimate * 0.15));
  const calibrationAdjustment = residualMean === null ? 0 : round(clamp(-residualMean, -correctionCap, correctionCap));
  const adjustedEstimate = Math.max(0, rawEstimate + calibrationAdjustment);
  const deviation = Math.max(standardDeviation(observed, 0), adjustedEstimate * 0.15, 0.5, finite(usableCalibration?.deviationFloor) || 0, finite(minimumDeviation) || 0);
  const variance = deviation * deviation;
  return {
    estimate: round(adjustedEstimate),
    rawEstimate: round(rawEstimate),
    calibrationAdjustment,
    lower: round(Math.max(0, adjustedEstimate - 1.25 * deviation)),
    upper: round(adjustedEstimate + 1.25 * deviation),
    deviation: round(deviation),
    probabilityAtLeastThreshold: distribution === 'poisson'
      ? negativeBinomialProbabilityAtLeast(adjustedEstimate, variance, threshold)
      : probabilityAtLeast(adjustedEstimate, deviation, threshold),
  };
}

// The team's previous fixture before this one, played or still scheduled. Rest is a schedule
// fact: the second game of a horizon-2 run is a back-to-back even though it has not been played.
function previousTeamGameAt(db, {teamId, season, before}) {
  return db.prepare(`SELECT scheduled_at AS scheduledAt FROM games
    WHERE sport = 'basketball' AND league = 'NBA' AND season = ? AND scheduled_at < ?
      AND (home_team_id = ? OR away_team_id = ?) AND status NOT IN ('postponed', 'cancelled')
    ORDER BY scheduled_at DESC LIMIT 1`).get(season, before, teamId, teamId)?.scheduledAt || null;
}

function daysBetween(earlier, later) {
  const start = earlier ? Date.parse(earlier) : NaN;
  const end = later ? Date.parse(later) : NaN;
  return Number.isFinite(start) && Number.isFinite(end) ? round(Math.max(0, end - start) / 86_400_000) : null;
}

function opportunitySnapshot(game, teamId, lines, {previousTeamGame = null} = {}) {
  const playerDaysSinceLastGame = daysBetween(lines[0]?.scheduledAt, game.scheduledAt);
  const restDays = previousTeamGame ? daysBetween(previousTeamGame, game.scheduledAt) : playerDaysSinceLastGame;
  const knownStarterLines = lines.filter(line => line.started === true || line.started === false || line.started === 1 || line.started === 0);
  const started = knownStarterLines.filter(line => line.started === true || line.started === 1).length;
  const recentMinutes = lines.map(line => finite(line.minutes)).filter(value => value !== null);
  const recentMean = mean(recentMinutes);
  const lastThree = recentMinutes.slice(0, 3);
  const lastThreeMean = mean(lastThree);
  return {
    homeAway: teamId === game.homeTeamId ? 'home' : teamId === game.awayTeamId ? 'away' : 'unknown',
    daysRest: restDays,
    backToBack: restDays !== null && restDays < 1.5,
    playerDaysSinceLastGame,
    // Do not turn an unknown starter flag into a bench appearance.  The rate is
    // only meaningful when the provider supplied a known starter value.
    starterRate: knownStarterLines.length ? round(started / knownStarterLines.length, 4) : null,
    starterEvidenceGames: knownStarterLines.length,
    recentMinutesMean: round(recentMean),
    lastThreeMinutesMean: round(lastThreeMean),
    minutesTrend: recentMean === null || lastThreeMean === null ? null : round(lastThreeMean - recentMean),
    gamesRead: lines.length,
  };
}

function buildForecast(db, {game, player, teamId, teamName, opponentId, season, cutoffAt, thresholds, strengths, historicalPriors, nameKeysById = null, intervalCalibration = null, marketSelection = {}, marketMaxAgeHours = DEFAULT_MARKET_MAX_AGE_HOURS}) {
  const lines = recentLines(db, {playerId: player.playerId, teamId, season, before: cutoffAt});
  if (!lines.length) return null;
  const participationQuality = zeroHeavyRecentLog(recentParticipation(db, {playerId: player.playerId, teamId, season, before: cutoffAt}));
  const historicalPrior = lookupHistoricalPrior(historicalPriors, {playerName: player.playerName, teamName, nameKeys: [...(nameKeysById?.get(player.playerId) || [])]});
  const priorWeight = historicalPrior && historicalPrior.games >= 2
    ? round(clamp((6 - lines.length) / 6 * 0.35, 0, 0.35) * (historicalPrior.teamMatched ? 1 : 0.5), 4)
    : 0;
  const matchup = buildMatchupContext(strengths || buildTeamStrengthMap(db, {season, before: cutoffAt}), {teamId, opponentId});
  const versusLines = opponentLines(db, {playerId: player.playerId, teamId, opponentId, season, before: cutoffAt});
  const opponentHistory = opponentHistorySnapshot(versusLines);
  const availability = latestAvailability(db, {gameId: game.gameId, playerId: player.playerId, cutoffAt});
  const opportunity = opportunitySnapshot(game, teamId, lines, {previousTeamGame: previousTeamGameAt(db, {teamId, season, before: game.scheduledAt})});
  const minutesValues = lines.map(line => finite(line.minutes)).filter(value => value !== null);
  const currentMinutes = weightedMean(minutesValues);
  const priorMinutes = finite(historicalPrior?.minutesPerGame);
  const minutesBase = currentMinutes === null
    ? (priorMinutes || 0)
    : priorMinutes === null || priorWeight === 0
      ? currentMinutes
      : currentMinutes * (1 - priorWeight) + priorMinutes * priorWeight;
  const evidenceStatus = availability.effectiveStatus || availability.status;
  const teammateAbsence = teammateAbsenceAdjustment(db, {
    gameId: game.gameId, playerId: player.playerId, teamId, season, cutoffAt,
    baseMinutes: minutesBase, playerStatus: evidenceStatus,
  });
  const adjustedMinutesBase = minutesBase * teammateAbsence.minutesFactor;
  // The current production model is a conservative two-stage approximation:
  // availability determines the probability of appearing, then the rolling
  // minutes mean is the conditional minutes-if-play estimate.
  const basePlayProbability = evidenceStatus === 'out' ? 0 : evidenceStatus === 'questionable' ? 0.8 : 1;
  const freshnessScore = finite(availability.freshnessScore);
  const playProbability = evidenceStatus === 'unknown' || freshnessScore === null || freshnessScore >= 0.95
    ? basePlayProbability
    : round(1 - (1 - basePlayProbability) * freshnessScore, 4);
  // Sportsbook props void on DNP and settled accuracy metrics exclude DNPs, so
  // non-out forecasts remain conditional on playing rather than taking a 20%
  // unconditional playProbability haircut that creates false Under edges.
  const minutesEstimate = evidenceStatus === 'out'
    ? Math.max(0, adjustedMinutesBase * playProbability)
    : Math.max(0, adjustedMinutesBase);
  const minutesCalibration = intervalCalibration?.metrics?.minutes?.ready ? intervalCalibration.metrics.minutes : null;
  const minutesDeviation = Math.max(standardDeviation(minutesValues, 3), 2, finite(minutesCalibration?.deviationFloor) || 0);
  const baseMetricKeys = ['points', 'rebounds', 'assists', 'threes', 'turnovers', 'blocks', 'steals', 'firstQuarterPoints', 'personalFouls'];
  const compositeMetricKeys = ['pointsRebounds', 'pra', 'assistsRebounds', 'stealsBlocks'];
  const metricKeys = [...baseMetricKeys, ...compositeMetricKeys];
  const metricValues = Object.fromEntries(metricKeys.map(key => [key, []]));
  const rates = Object.fromEntries(baseMetricKeys.map(key => [key, []]));
  for (const line of lines) {
    const minutes = finite(line.minutes);
    const values = lineValues(line);
    for (const key of baseMetricKeys) {
      const value = values[key];
      if (value !== null) {
        metricValues[key].push(value);
        if (minutes > 0) rates[key].push(value / minutes);
      }
    }
    for (const key of compositeMetricKeys) if (values[key] !== null) metricValues[key].push(values[key]);
  }
  const estimates = {};
  for (const key of baseMetricKeys) {
    const currentRate = weightedMean(rates[key]);
    const priorRate = finite(historicalPrior?.rates?.[key]);
    const versusRates = versusLines.map(line => {
      const minutes = finite(line.minutes);
      const value = lineValues(line)[key];
      return minutes > 0 && value !== null ? value / minutes : null;
    }).filter(value => value !== null);
    const versusRate = weightedMean(versusRates);
    const historyWeight = opponentHistory.weight || 0;
    if (currentRate === null && priorRate === null && versusRate === null) {
      estimates[key] = null;
      continue;
    }
    const baseRate = currentRate === null
      ? (priorRate ?? versusRate)
      : priorRate === null || priorWeight === 0
        ? currentRate
        : currentRate * (1 - priorWeight) + priorRate * priorWeight;
    const blendedRate = versusRate === null ? baseRate : baseRate * (1 - historyWeight) + versusRate * historyWeight;
    const usageBoost = ['points', 'assists', 'rebounds', 'threes'].includes(key) ? teammateAbsence.usageFactor : 1;
    estimates[key] = blendedRate * minutesEstimate * usageBoost * (matchup.adjustment[key] || 1);
  }
  estimates.pointsRebounds = estimates.points !== null && estimates.rebounds !== null ? estimates.points + estimates.rebounds : null;
  estimates.pra = estimates.points !== null && estimates.rebounds !== null && estimates.assists !== null
    ? estimates.points + estimates.rebounds + estimates.assists : null;
  estimates.assistsRebounds = estimates.assists !== null && estimates.rebounds !== null ? estimates.assists + estimates.rebounds : null;
  estimates.stealsBlocks = estimates.steals !== null && estimates.blocks !== null ? estimates.steals + estimates.blocks : null;
  const production = Object.fromEntries(metricKeys.map(key => {
    const distribution = POISSON_METRICS.has(key) ? 'poisson' : 'normal';
    const metricCalibration = intervalCalibration?.metrics?.[key]?.ready ? intervalCalibration.metrics[key] : null;
    const minimumDeviation = key === 'personalFouls' && metricValues[key].length < 3 ? 1.5 : null;
    return [key, metricForecast(estimates[key], metricValues[key], thresholds[key], distribution, metricCalibration, {minimumDeviation})];
  }));
  const markets = marketComparisons(db, {gameId: game.gameId, playerId: player.playerId, production, cutoffAt, maxAgeHours: marketMaxAgeHours});
  const marketCoverageBase = marketCoverageSummary(markets, []);
  const recommendationGuardResult = recommendationGuard({availability, playProbability, marketCoverage: marketCoverageBase, participationQuality});
  const recommendedMarkets = recommendationGuardResult.allowed
    ? selectMarketRecommendations(markets, marketSelection)
    : [];
  const marketCoverage = marketCoverageSummary(markets, recommendedMarkets);
  const gameMarkets = gameMarketSnapshot(db, {gameId: game.gameId, cutoffAt, maxAgeHours: marketMaxAgeHours});
  const teamMarkets = teamMarketSnapshot(db, {gameId: game.gameId, teamId, cutoffAt, maxAgeHours: marketMaxAgeHours});
  const confidenceBreakdown = confidenceDetails({availability, lines, minutesValues, teamContext: matchup, opponentHistory});
  const confidence = confidenceBreakdown.score;
  const featureSnapshot = {
    sport: 'basketball',
    league: 'NBA',
    season,
    gameId: game.gameId,
    playerId: player.playerId,
    teamId,
    opponentId,
    cutoffAt,
    recentGames: lines.length,
    recent: lines.map(line => {
      const counts = countsFromJson(line.countsJson);
      return {
        gameId: line.gameId,
        scheduledAt: line.scheduledAt,
        minutes: finite(line.minutes),
        points: finite(line.points),
        ...lineValues(line),
        started: line.started === null || line.started === undefined ? null : Boolean(line.started),
      };
    }),
    availability: {...availability},
    teamContext: matchup,
    opponentHistory,
    opportunity,
    confidenceBreakdown,
    confidence,
    playProbability,
    markets,
    recommendedMarkets,
    marketCoverage,
    recommendationGuard: recommendationGuardResult,
    participationQuality,
    personalFoulsEvidence: {
      observations: metricValues.personalFouls.length,
      minimumObservations: 3,
      sparse: metricValues.personalFouls.length < 3,
    },
    gameMarkets,
    teamMarkets,
    teammateAbsence,
    intervalCalibration: intervalCalibration?.ready ? intervalCalibration : null,
    historicalPrior: historicalPrior ? {
      season: historicalPriors.season,
      source: historicalPriors.source,
      matched: true,
      teamMatched: historicalPrior.teamMatched,
      games: historicalPrior.games,
      minutesPerGame: historicalPrior.minutesPerGame,
      rates: historicalPrior.rates,
      weight: priorWeight,
    } : {
      season: historicalPriors?.season || null,
      source: historicalPriors?.source || null,
      matched: false,
      teamMatched: false,
      games: 0,
      minutesPerGame: null,
      rates: {points: null, rebounds: null, assists: null, threes: null},
      weight: 0,
    },
  };
  return {
    featureSnapshot,
    recommendedMarkets,
    recommendationGuard: recommendationGuardResult,
    minutes: {
      estimate: round(minutesEstimate),
      lower: round(Math.max(0, minutesEstimate - 1.25 * minutesDeviation)),
      upper: round(minutesEstimate + 1.25 * minutesDeviation),
      deviation: round(minutesDeviation),
    },
    production,
    probabilities: {
      pointsOver10: production.points?.probabilityAtLeastThreshold ?? null,
      reboundsOver5: production.rebounds?.probabilityAtLeastThreshold ?? null,
      assistsOver5: production.assists?.probabilityAtLeastThreshold ?? null,
      threesOver2: production.threes?.probabilityAtLeastThreshold ?? null,
      praOver20: production.pra?.probabilityAtLeastThreshold ?? null,
      turnoversOver2: production.turnovers?.probabilityAtLeastThreshold ?? null,
      blocksOver1: production.blocks?.probabilityAtLeastThreshold ?? null,
      pointsReboundsOver15: production.pointsRebounds?.probabilityAtLeastThreshold ?? null,
      assistsReboundsOver8: production.assistsRebounds?.probabilityAtLeastThreshold ?? null,
      stealsBlocksOver1_5: production.stealsBlocks?.probabilityAtLeastThreshold ?? null,
      firstQuarterPointsOver4: production.firstQuarterPoints?.probabilityAtLeastThreshold ?? null,
      personalFoulsOver2: production.personalFouls?.probabilityAtLeastThreshold ?? null,
      confidence,
      playProbability,
    },
  };
}

function generatePredictions(db, {
  sport = 'basketball',
  season = '2026/27',
  horizon = DEFAULT_HORIZON,
  model = MODEL_NAME,
  now = new Date().toISOString(),
  runId = crypto.randomUUID(),
  cycleKey = null,
  thresholds = DEFAULT_THRESHOLDS,
  affectedGameIds = null,
  targetDate = null,
  timeZone = process.env.PSL_TIMEZONE || 'Africa/Lagos',
  marketSelection = {},
  marketMaxAgeHours = DEFAULT_MARKET_MAX_AGE_HOURS,
} = {}) {
  if (sport !== 'basketball') throw new Error('predictions currently support basketball only');
  if (model !== MODEL_NAME) throw new Error(`unknown prediction model: ${model}`);
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > 2) throw new Error('horizon must be 1 or 2');
  if (targetDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(targetDate))) throw new Error('targetDate must be YYYY-MM-DD or null');
  const cutoffAt = now;
  const config = {
    thresholds: {...DEFAULT_THRESHOLDS, ...thresholds},
    recentGames: 10,
    availability: 'latest-evidence-with-36h-freshness-decay',
    availabilityFreshnessHours: AVAILABILITY_FRESHNESS_HOURS,
    teamContext: 'season-to-date possession-adjusted team context with PPG fallback',
    intervalCalibration: 'point-in-time settled residuals where metric sample >= 50',
    opponentHistory: {maxGames: 10, shrinkageCap: 0.25},
    historicalPrior: {season: previousSeasonLabel(season), source: 'hoopR-nba-stats', maxWeight: 0.35, decayGames: 6},
    marketSelection: {minEdge: 0.03, minExpectedValue: 0, minProbability: 0.5, allowStale: false, ...marketSelection},
    marketMaxAgeHours,
    recommendationGuard: {minimumPlayProbability: RECOMMENDATION_MIN_PLAY_PROBABILITY},
    targetDate,
    timeZone,
    algorithm: MODEL_ALGORITHM,
    configFingerprint: MODEL_CONFIG_FINGERPRINT,
    cycleKey: cycleKey || null,
  };
  if (cycleKey) {
    const existing = db.prepare(`SELECT id, sport, league, season, model_name AS modelName, model_version AS modelVersion,
        horizon, generated_at AS generatedAt, cutoff_at AS cutoffAt, status, config_json AS configJson
      FROM prediction_runs WHERE sport = ? AND season = ? AND cycle_key = ?`).get(sport, season, cycleKey);
    if (existing) {
      return {run: {...existing, config: JSON.parse(existing.configJson || '{}')}, predictions: [], skippedExisting: true};
    }
  }
  const runInsert = db.prepare(`INSERT INTO prediction_runs
    (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json, cycle_key)
    VALUES (?, ?, 'NBA', ?, ?, ?, ?, ?, ?, 'succeeded', ?, ?)`);
  const run = {id: runId, sport, league: 'NBA', season, modelName: MODEL_NAME, modelVersion: MODEL_VERSION, horizon, generatedAt: now, cutoffAt, status: 'succeeded', config};
  const games = upcomingGames(db, {sport, season, cutoffAt, horizon, affectedGameIds, targetDate, timeZone});
  const strengths = buildTeamStrengthMap(db, {season, before: cutoffAt});
  const intervalCalibration = buildResidualCalibration(db, {
    sport, season, modelName: MODEL_NAME, before: cutoffAt, minSamples: 50,
  });
  const historicalPriors = loadHistoricalPriors(db, {season: previousSeasonLabel(season), source: 'hoopR-nba-stats'});
  // Every name each player is known by, so last season's hoopR line is found under ESPN or Flashscore names.
  const nameKeysById = playerNameKeys(db);
  const insertPrediction = db.prepare(`INSERT INTO player_predictions
    (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const predictions = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    runInsert.run(run.id, sport, season, MODEL_NAME, MODEL_VERSION, horizon, now, cutoffAt, JSON.stringify(config), cycleKey || null);
    for (const game of games) {
      const sides = [
        {teamId: game.homeTeamId, teamName: game.homeTeamName, opponentId: game.awayTeamId, opponentName: game.awayTeamName},
        {teamId: game.awayTeamId, teamName: game.awayTeamName, opponentId: game.homeTeamId, opponentName: game.homeTeamName},
      ];
      const selectedSides = sides.filter(value => game.predictionTeamIds?.includes(value.teamId) ?? true);
      const sideByTeam = new Map(selectedSides.map(side => [side.teamId, side]));
      for (const player of playersForGame(db, {teamIds: selectedSides.map(side => side.teamId), season, before: cutoffAt})) {
        const side = sideByTeam.get(player.teamId);
        if (!side) continue;
        const forecast = buildForecast(db, {game, player, teamId: side.teamId, teamName: side.teamName, opponentId: side.opponentId, season, cutoffAt, thresholds: config.thresholds, strengths, historicalPriors, nameKeysById, intervalCalibration, marketSelection, marketMaxAgeHours});
        if (!forecast) continue;
        const id = crypto.randomUUID();
        insertPrediction.run(id, run.id, game.gameId, player.playerId, now, cutoffAt,
          JSON.stringify(forecast.featureSnapshot), JSON.stringify(forecast.minutes), JSON.stringify(forecast.production), JSON.stringify(forecast.probabilities));
        predictions.push({id, runId: run.id, gameId: game.gameId, scheduledAt: game.scheduledAt, playerId: player.playerId, playerName: player.playerName,
          team: {id: side.teamId, name: side.teamName}, opponent: {id: side.opponentId, name: side.opponentName}, ...forecast, actual: null, actualRecordedAt: null});
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {run, predictions};
}

const DEFAULT_MISSING_LINE_GRACE_MS = 6 * 60 * 60 * 1000;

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
          blocks: 0, steals: 0, pointsRebounds: 0, assistsRebounds: 0,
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


module.exports = {
  generatePredictions,
  settlePredictions,
  // Replays use the exact same feature construction as the live champion. Keep
  // these helpers internal to the server package; the public API remains the
  // generated prediction contract above.
  buildForecast,
  buildTeamStrengthMap,
  playersForGame,
  lineValues,
  metricForecast,
  recommendationGuard,
  recentParticipation,
  zeroHeavyRecentLog,
};

