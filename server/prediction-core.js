'use strict';


// Immutable version for the current feature/weight contract.  A new version is
// required whenever the forecast algorithm or one of its defaults changes so
// historical scorecards never mix incompatible forecasts.
const MODEL_NAME = 'rolling-form';
const MODEL_VERSION = '7';
const MODEL_ALGORITHM = 'rolling-form-v7';
const MODEL_CONFIG_FINGERPRINT = 'rolling-form-v7:recent10:weighted-per-minute:possession-context:h2h:prior-season:residual-bias-interval-calibration:alias-name-match:availability-freshness:market-scopes:recommendation-gate:sparse-pf-interval:market-freshness-36h:ticket-plan:negbin-counts:teammate-absence-usage';
const DEFAULT_HORIZON = 2;
const DEFAULT_THRESHOLDS = {
  points: 10, rebounds: 5, assists: 5, threes: 2, turnovers: 2, blocks: 1,
  pointsRebounds: 15, pointsAssists: 15, pra: 20, assistsRebounds: 8, stealsBlocks: 1.5,
  firstQuarterPoints: 4, personalFouls: 2,
};

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function finite(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function round(value, digits = 2) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const factor = 10 ** digits;
  return Math.round(number * factor) / factor;
}

function mean(values) {
  const numbers = values.filter(value => Number.isFinite(value));
  return numbers.length ? numbers.reduce((sum, value) => sum + value, 0) / numbers.length : null;
}

function standardDeviation(values, fallback = 0) {
  const numbers = values.filter(value => Number.isFinite(value));
  if (numbers.length < 2) return fallback;
  const average = mean(numbers);
  return Math.sqrt(numbers.reduce((sum, value) => sum + ((value - average) ** 2), 0) / numbers.length);
}

function clamp(value, lower, upper) {
  return Math.min(upper, Math.max(lower, value));
}

function weightedMean(values) {
  const numbers = values.filter(value => Number.isFinite(value));
  if (!numbers.length) return null;
  let total = 0;
  let weightTotal = 0;
  numbers.forEach((value, index) => {
    const weight = 1 / (index + 1);
    total += value * weight;
    weightTotal += weight;
  });
  return total / weightTotal;
}

// Abramowitz and Stegun approximation; sufficient for stable display probabilities.
function normalCdf(value) {
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * x);
  const polynomial = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return 0.5 * (1 + sign * polynomial);
}

function probabilityAtLeast(average, deviation, threshold) {
  if (!Number.isFinite(average) || !Number.isFinite(threshold)) return null;
  if (!deviation || deviation < 0.25) return average >= threshold ? 1 : 0;
  return round(1 - normalCdf((threshold - average) / deviation), 4);
}

// Low-mean box-score counts are discrete and heavily right-skewed. A Poisson
// tail is a better first approximation than a normal tail for threes, steals,
// blocks, turnovers, and fouls. Negative-binomial dispersion can be added once
// replay calibration proves the Poisson variance assumption is too narrow.
function poissonProbabilityAtLeast(average, threshold) {
  if (!Number.isFinite(average) || !Number.isFinite(threshold)) return null;
  const lambda = Math.max(0, average);
  const firstCount = Math.max(0, Math.ceil(threshold));
  if (firstCount === 0) return 1;
  if (lambda === 0) return 0;
  let probability = Math.exp(-lambda);
  let cumulative = probability;
  for (let count = 1; count < firstCount; count++) {
    probability *= lambda / count;
    cumulative += probability;
  }
  return round(clamp(1 - cumulative, 0, 1), 4);
}

function poissonOverUnderProbabilities(average, line) {
  if (!Number.isFinite(average) || !Number.isFinite(line)) return null;
  const overProbability = poissonProbabilityAtLeast(average, Math.floor(line) + 1);
  const atLeastCeil = poissonProbabilityAtLeast(average, Math.ceil(line));
  if (overProbability === null || atLeastCeil === null) return null;
  const underProbability = round(clamp(1 - atLeastCeil, 0, 1), 4);
  const pushProbability = round(clamp(1 - overProbability - underProbability, 0, 1), 4);
  return {overProbability, underProbability, pushProbability};
}

function negativeBinomialOverUnderProbabilities(average, variance, line) {
  if (!Number.isFinite(average) || !Number.isFinite(line)) return null;
  const mu = Math.max(0, average);
  const varNum = Number.isFinite(variance) ? Math.max(0, variance) : mu;
  if (mu === 0 || varNum <= mu * 1.05) return poissonOverUnderProbabilities(mu, line);
  const k = clamp((mu * mu) / (varNum - mu), 0.25, 200);
  const p = k / (k + mu);
  const ceilLine = Math.ceil(line);
  const overStart = Math.floor(line) + 1;
  const limit = Math.max(overStart + 1, ceilLine + 1);
  let prob = p ** k;
  let ltCeil = 0;
  let ltOverStart = 0;
  let exactAtCeil = 0;
  for (let count = 0; count <= limit; count++) {
    if (count < ceilLine) ltCeil += prob;
    if (count < overStart) ltOverStart += prob;
    if (count === ceilLine && Number.isInteger(line)) exactAtCeil = prob;
    prob *= ((count + k) / (count + 1)) * (1 - p);
  }
  const underProbability = round(clamp(ltCeil, 0, 1), 4);
  const overProbability = round(clamp(1 - ltOverStart, 0, 1), 4);
  const pushProbability = round(clamp(Number.isInteger(line) ? exactAtCeil : (1 - overProbability - underProbability), 0, 1), 4);
  return {overProbability, underProbability, pushProbability};
}

function negativeBinomialProbabilityAtLeast(average, variance, threshold) {
  if (!Number.isFinite(average) || !Number.isFinite(threshold)) return null;
  const mu = Math.max(0, average);
  const varNum = Number.isFinite(variance) ? Math.max(0, variance) : mu;
  if (mu === 0 || varNum <= mu * 1.05) return poissonProbabilityAtLeast(mu, threshold);
  const k = clamp((mu * mu) / (varNum - mu), 0.25, 200);
  const p = k / (k + mu);
  const firstCount = Math.max(0, Math.ceil(threshold));
  if (firstCount === 0) return 1;
  let prob = p ** k;
  let cumulative = 0;
  for (let count = 0; count < firstCount; count++) {
    cumulative += prob;
    prob *= ((count + k) / (count + 1)) * (1 - p);
  }
  return round(clamp(1 - cumulative, 0, 1), 4);
}

function countsFromJson(json) {
  const counts = parseJson(json, {});
  return {
    // Keep the raw shooting/turnover counts available to team-context feature
    // construction.  Player forecasts only use the derived box-score fields,
    // so adding these keys is backwards-compatible with existing snapshots.
    fieldGoalsAttempted: finite(counts.fga),
    freeThrowsAttempted: finite(counts.fta),
    threesAttempted: finite(counts.tpa),
    rebounds: finite(counts.reb),
    assists: finite(counts.ast),
    threes: finite(counts.tpm),
    steals: finite(counts.stl),
    blocks: finite(counts.blk),
    turnovers: finite(counts.tov),
    personalFouls: finite(counts.pf),
    firstQuarterPoints: finite(counts.q1pts),
  };
}

function lineValues(line) {
  const counts = countsFromJson(line.countsJson);
  const points = finite(line.points);
  const pointsRebounds = points !== null && counts.rebounds !== null ? points + counts.rebounds : null;
  const pointsAssists = points !== null && counts.assists !== null ? points + counts.assists : null;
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
    pointsAssists,
    pra,
    assistsRebounds,
    stealsBlocks,
    firstQuarterPoints: counts.firstQuarterPoints,
    personalFouls: counts.personalFouls,
  };
}

function mapRun(row) {
  if (!row) return null;
  return {
    id: row.id,
    sport: row.sport,
    league: row.league,
    season: row.season,
    modelName: row.modelName,
    modelVersion: row.modelVersion,
    horizon: row.horizon,
    generatedAt: row.generatedAt,
    cutoffAt: row.cutoffAt,
    status: row.status,
    config: parseJson(row.configJson, {}),
  };
}

// Range bases shown on the page. The stored range (lower, upper) is the 80% band: estimate plus or minus 1.25 deviations.
// The 50% band uses the same deviation with the central-50% multiplier. The middle half uses the spread of the
// player's own recent games (the games the model read, kept in the feature snapshot), centred on the estimate, so a
// single unusual night moves it less than it moves the standard deviation. Every forecast carries all three, so the
// page can switch between them without another request.
const RANGE_BASES = ['band50', 'middle', 'band80'];
const RANGE_STATS = ['points', 'rebounds', 'assists', 'threes', 'turnovers', 'blocks', 'pointsRebounds', 'pointsAssists', 'pra', 'assistsRebounds', 'stealsBlocks', 'firstQuarterPoints', 'personalFouls'];
const CENTRAL_50_Z = 0.674;
const BAND_80_Z = 1.25;
const MIDDLE_MIN_GAMES = 4;
// Ten games understate a player's spread, and the forecast itself carries error, so the raw middle half of recent games
// catches only about 41% of next games (simulated with normal and count-like stats, and seen in settled results).
// Widening it by 1.25 brings the expected hit rate to 50%. This is a fixed small-sample correction, not fitted to our data.
const MIDDLE_SMALL_SAMPLE = 1.25;
// The 50% range is a prediction interval for the next game. The spread of n recent games understates the true spread
// (the model also divides by n), and the forecast has its own error, so 0.674 x SD caught only about 44% of next games.
// The textbook factor is t(0.75, n-1) x sqrt(n / (n-1)) x sqrt(1 + 1/n) over 0.674: 1.15 for 10 games, more for fewer.
// T75[df] is the 75th percentile of Student's t with df degrees of freedom. The model reads at most 10 games.
const T75 = [null, 1.000, 0.816, 0.765, 0.741, 0.727, 0.718, 0.711, 0.706, 0.703];
// The same correction at 80%: the stored model range (1.25 x deviation) caught only about 70% of next games, and less for
// players with few games. T90[df] is the 90th percentile of Student's t. For 10 games the half-width is 1.53 x SD.
const T90 = [null, 3.078, 1.886, 1.638, 1.533, 1.476, 1.440, 1.415, 1.397, 1.383];

function predictionFactor(games, table) {
  const n = Math.min(Math.max(games, 2), 10);
  return table[n - 1] * Math.sqrt(n / (n - 1)) * Math.sqrt(1 + 1 / n);
}

function band50Scale(games) {
  return predictionFactor(games, T75) / CENTRAL_50_Z;
}

function quantile(sorted, q) {
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

// The same floors the model applies to the deviation (15% of the estimate or 0.5; 2 for minutes), scaled to a 50% band.
function rangeFloor(estimate, key) {
  return CENTRAL_50_Z * (key === 'minutes' ? 2 : Math.max(estimate * 0.15, 0.5));
}

function rangeBasesFor(forecast, recentValues, key, calibration = null) {
  const estimate = finite(forecast?.estimate);
  if (estimate === null) return null;
  // A partial calibration snapshot is informative for diagnostics but must not
  // widen production ranges until this metric has crossed the readiness gate.
  const usableCalibration = calibration?.ready === false ? null : calibration;
  const lower80 = finite(forecast.lower);
  const upper80 = finite(forecast.upper);
  const deviation = finite(forecast.deviation) ?? (upper80 === null ? null : (upper80 - estimate) / BAND_80_Z);
  const band = half => ({lower: round(Math.max(0, estimate - half)), upper: round(estimate + half)});
  const values = (recentValues || []).filter(Number.isFinite).sort((a, b) => a - b);
  // Spread from the recent games the model read; without two of them, the stored deviation (with its floors) stands in.
  const recentSpread = values.length >= 2 ? standardDeviation(values, 0) : deviation;
  const calibratedSpread = finite(usableCalibration?.deviationFloor);
  const spread = recentSpread === null ? calibratedSpread : Math.max(recentSpread, calibratedSpread ?? 0);
  const spreadGames = values.length >= 2 ? values.length : 10;
  const calibratedBand80 = finite(usableCalibration?.band80HalfWidth);
  const middleHalf = values.length >= MIDDLE_MIN_GAMES
    ? Math.max(MIDDLE_SMALL_SAMPLE * (quantile(values, 0.75) - quantile(values, 0.25)) / 2, rangeFloor(estimate, key))
    : null;
  return {
    band50: spread === null ? null : band(Math.max(band50Scale(spreadGames) * CENTRAL_50_Z * spread, rangeFloor(estimate, key))),
    middle: middleHalf === null ? null : band(middleHalf),
    // The stored range stays in the forecast for the model's own checks; the page shows the corrected one.
    band80: spread === null
      ? (calibratedBand80 === null && (lower80 === null || upper80 === null) ? null : band(Math.max(calibratedBand80 || 0, BAND_80_Z * rangeFloor(estimate, key) / CENTRAL_50_Z)))
      : band(Math.max(predictionFactor(spreadGames, T90) * spread, calibratedBand80 || 0, BAND_80_Z * rangeFloor(estimate, key) / CENTRAL_50_Z)),
  };
}

function attachRangeBases(minutes, production, recent, calibration = null) {
  const rows = Array.isArray(recent) ? recent : [];
  const valuesFor = key => rows.map(row => finite(row?.[key])).filter(value => value !== null);
  if (minutes && typeof minutes === 'object' && minutes.estimate !== undefined) minutes.bands = rangeBasesFor(minutes, valuesFor('minutes'), 'minutes', calibration?.metrics?.minutes);
  for (const key of RANGE_STATS) {
    const forecast = production?.[key];
    if (forecast && typeof forecast === 'object' && forecast.estimate !== undefined) forecast.bands = rangeBasesFor(forecast, valuesFor(key), key, calibration?.metrics?.[key]);
  }
}

function compactFeatureSnapshot(snapshot) {
  return {
    availability: snapshot?.availability ? {
      status: snapshot.availability.status || 'unknown',
      effectiveStatus: snapshot.availability.effectiveStatus || snapshot.availability.status || 'unknown',
      expectedRole: snapshot.availability.expectedRole || null,
      starterStatus: snapshot.availability.starterStatus || 'unknown',
      source: snapshot.availability.source || null,
      observedAt: snapshot.availability.observedAt || null,
      confidence: finite(snapshot.availability.confidence),
      freshnessHours: finite(snapshot.availability.freshnessHours),
      freshnessScore: finite(snapshot.availability.freshnessScore),
      isFresh: Boolean(snapshot.availability.isFresh),
    } : null,
    teamContext: snapshot?.teamContext || null,
    intervalCalibration: snapshot?.intervalCalibration || null,
    confidenceBreakdown: snapshot?.confidenceBreakdown || null,
    markets: snapshot?.markets || {},
    recommendedMarkets: Array.isArray(snapshot?.recommendedMarkets) ? snapshot.recommendedMarkets : [],
    recommendationGuard: snapshot?.recommendationGuard || null,
    gameMarkets: snapshot?.gameMarkets || null,
    teamMarkets: snapshot?.teamMarkets || null,
    personalFoulsEvidence: snapshot?.personalFoulsEvidence || null,
    teammateAbsence: snapshot?.teammateAbsence || null,
    historicalPrior: snapshot?.historicalPrior ? {
      season: snapshot.historicalPrior.season || null,
      source: snapshot.historicalPrior.source || null,
      matched: Boolean(snapshot.historicalPrior.matched),
      teamMatched: Boolean(snapshot.historicalPrior.teamMatched),
      games: finite(snapshot.historicalPrior.games) || 0,
      weight: finite(snapshot.historicalPrior.weight) || 0,
    } : null,
  };
}

function mapPrediction(row, {compact = false} = {}) {
  const featureSnapshot = parseJson(row.featureSnapshotJson, {});
  const prediction = {
    id: row.id,
    runId: row.runId,
    gameId: row.gameId,
    scheduledAt: row.scheduledAt,
    playerId: row.playerId,
    playerName: row.playerName,
    team: {id: row.teamId, name: row.teamName},
    opponent: {id: row.opponentId, name: row.opponentName},
    ...(row.homeTeamName || row.awayTeamName ? {
      fixture: {
        homeTeamId: row.homeTeamId || null,
        homeTeamName: row.homeTeamName || null,
        awayTeamId: row.awayTeamId || null,
        awayTeamName: row.awayTeamName || null,
      },
    } : {}),
    featureSnapshot,
    minutes: parseJson(row.minutesJson, {}),
    production: parseJson(row.productionJson, {}),
    probabilities: parseJson(row.probabilitiesJson, {}),
    actual: row.actualJson ? parseJson(row.actualJson, null) : null,
    actualRecordedAt: row.actualRecordedAt || null,
  };
  attachRangeBases(prediction.minutes, prediction.production, featureSnapshot.recent, featureSnapshot.intervalCalibration);
  if (compact) prediction.featureSnapshot = compactFeatureSnapshot(featureSnapshot);
  return prediction;
}


module.exports = {
  parseJson, finite, round, mean, standardDeviation, clamp, weightedMean, normalCdf, probabilityAtLeast,
  poissonProbabilityAtLeast, poissonOverUnderProbabilities,
  negativeBinomialProbabilityAtLeast, negativeBinomialOverUnderProbabilities,
  countsFromJson, lineValues, mapRun, RANGE_BASES, rangeBasesFor, attachRangeBases, compactFeatureSnapshot, mapPrediction,
  MODEL_NAME, MODEL_VERSION, MODEL_ALGORITHM, MODEL_CONFIG_FINGERPRINT, DEFAULT_HORIZON, DEFAULT_THRESHOLDS,
};

