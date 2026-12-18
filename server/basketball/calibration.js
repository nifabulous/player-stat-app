'use strict';

const {finite, round} = require('../prediction-core');
const {resolveBasketballCompetition} = require('./competitions');
const {actualPlayerMetric} = require('./settlement');

const DEFAULT_MARKETS = ['points', 'rebounds', 'assists', 'threes', 'pra'];

function parseJson(raw) {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

function clampProb(p) {
  return Math.max(0.001, Math.min(0.999, p));
}

function binIndexForProb(prob) {
  const clamped = Math.max(0, Math.min(0.999999, prob));
  return Math.min(9, Math.floor(clamped * 10));
}

function computeProbabilityMetrics(observations, priorStrength = 5) {
  const bins = Array.from({length: 10}, (_, index) => ({
    binIndex: index,
    rangeStart: round(index * 0.1, 1),
    rangeEnd: round((index + 1) * 0.1, 1),
    midpoint: round(index * 0.1 + 0.05, 2),
    count: 0,
    wins: 0,
    avgPredicted: null,
    observedRate: null,
    calibratedRate: round(index * 0.1 + 0.05, 4),
    predSum: 0,
  }));

  let brierSum = 0;
  for (const obs of observations) {
    const p = clampProb(obs.probability);
    const y = obs.outcome;
    brierSum += (p - y) ** 2;
    const bin = bins[binIndexForProb(p)];
    bin.count += 1;
    bin.wins += y;
    bin.predSum += p;
  }

  let rawEce = 0;
  let calibratedBrierSum = 0;
  const total = observations.length;

  for (const bin of bins) {
    if (bin.count > 0) {
      bin.avgPredicted = round(bin.predSum / bin.count, 4);
      bin.observedRate = round(bin.wins / bin.count, 4);
      bin.calibratedRate = round(
        clampProb((bin.wins + priorStrength * bin.midpoint) / (bin.count + priorStrength)),
        4,
      );
      rawEce += (bin.count / total) * Math.abs(bin.avgPredicted - bin.observedRate);
    }
    delete bin.predSum;
  }

  let calibratedEce = 0;
  if (total > 0) {
    const looBins = Array.from({length: 10}, () => ({count: 0, predSum: 0, wins: 0}));
    for (const obs of observations) {
      const bin = bins[binIndexForProb(clampProb(obs.probability))];
      // Out-of-sample leave-one-out calibrated rate to avoid in-sample optimism
      const looRate = clampProb(
        ((bin.wins - obs.outcome) + priorStrength * bin.midpoint) / ((bin.count - 1) + priorStrength),
      );
      calibratedBrierSum += (looRate - obs.outcome) ** 2;
      const looBin = looBins[binIndexForProb(looRate)];
      looBin.count += 1;
      looBin.predSum += looRate;
      looBin.wins += obs.outcome;
    }
    for (const looBin of looBins) {
      if (looBin.count > 0) {
        calibratedEce += (looBin.count / total) * Math.abs((looBin.predSum / looBin.count) - (looBin.wins / looBin.count));
      }
    }
  }

  return {
    count: total,
    rawBrierScore: total > 0 ? round(brierSum / total, 4) : null,
    calibratedBrierScore: total > 0 ? round(calibratedBrierSum / total, 4) : null,
    rawEce: total > 0 ? round(rawEce, 4) : null,
    calibratedEce: total > 0 ? round(calibratedEce, 4) : null,
    bins,
  };
}

function loadEligibleHistoricalPredictions(db, {league, season = null, before = null, after = null}) {
  const competition = resolveBasketballCompetition(league);
  const cutoffIso = before ? new Date(before).toISOString() : new Date().toISOString();
  const afterIso = after ? new Date(after).toISOString() : null;

  const clauses = [
    `pr.sport = 'basketball'`,
    `pr.league = ?`,
    `g.sport = 'basketball'`,
    `g.league = ?`,
    `g.status = 'final'`,
    `julianday(g.scheduled_at) < julianday(?)`,
    `pp.cutoff_at IS NOT NULL AND julianday(pp.cutoff_at) < julianday(g.scheduled_at)`,
    `pp.generated_at IS NOT NULL AND julianday(pp.generated_at) <= julianday(pp.cutoff_at)`,
    `g.updated_at IS NOT NULL AND julianday(g.updated_at) <= julianday(?)`,
    `l.updated_at IS NOT NULL AND julianday(l.updated_at) <= julianday(?)`,
    `COALESCE(l.played, 1) = 1`,
  ];
  const args = [competition.league, competition.league, cutoffIso, cutoffIso, cutoffIso];

  if (season) {
    clauses.push(`pr.season = ?`);
    clauses.push(`g.season = ?`);
    args.push(season, season);
  }
  if (afterIso) {
    clauses.push(`julianday(g.scheduled_at) >= julianday(?)`);
    args.push(afterIso);
  }

  const rows = db.prepare(`
    SELECT
      pp.id AS predictionId,
      pp.game_id AS gameId,
      pp.player_id AS playerId,
      pp.generated_at AS generatedAt,
      pp.cutoff_at AS cutoffAt,
      pp.minutes_json AS minutesJson,
      pp.production_json AS productionJson,
      pp.probabilities_json AS probabilitiesJson,
      g.scheduled_at AS scheduledAt,
      g.season AS season,
      l.played AS played,
      l.minutes AS minutes,
      l.points AS points,
      l.counts_json AS countsJson
    FROM player_predictions pp
    JOIN prediction_runs pr ON pr.id = pp.run_id
    JOIN games g ON g.id = pp.game_id
    JOIN player_game_lines l ON l.game_id = pp.game_id AND l.player_id = pp.player_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY julianday(g.scheduled_at) ASC, julianday(pp.generated_at) DESC, pp.id DESC
  `).all(...args);

  const deduped = [];
  const seen = new Set();
  for (const row of rows) {
    const key = `${row.gameId}:${row.playerId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(row);
  }
  return {competition, cutoffIso, rows: deduped};
}

/**
 * Build a strictly competition-isolated empirical calibration model from pre-tipoff forecasts.
 * Never mixes NBA and non-NBA observations.
 */
function buildCompetitionCalibration(db, {
  league = 'NBA',
  season = null,
  before = null,
  after = null,
  markets = DEFAULT_MARKETS,
  minSamples = 5,
} = {}) {
  const {competition, cutoffIso, rows} = loadEligibleHistoricalPredictions(db, {league, season, before, after});
  const marketModels = {};
  const allProbObservations = [];

  for (const market of markets) {
    const residuals = [];
    const absErrors = [];
    const sqErrors = [];
    const marketProbObs = [];

    for (const row of rows) {
      const production = parseJson(row.productionJson);
      const probabilities = parseJson(row.probabilitiesJson);
      const projected = finite(production?.[market]?.estimate);
      const counts = parseJson(row.countsJson);
      const actual = actualPlayerMetric({...row, counts}, market);

      if (projected !== null && actual !== null) {
        const residual = actual - projected;
        residuals.push(residual);
        absErrors.push(Math.abs(residual));
        sqErrors.push(residual ** 2);
      }

      const marketProbs = probabilities?.[market];
      if (actual !== null && marketProbs && typeof marketProbs === 'object') {
        const entries = Array.isArray(marketProbs) ? marketProbs : Object.entries(marketProbs).map(([lineKey, val]) => ({
          line: finite(lineKey),
          ...(typeof val === 'object' ? val : {over: val}),
        }));
        for (const entry of entries) {
          const lineVal = finite(entry.line);
          const overProb = finite(entry.over ?? entry.overProbability ?? entry.probability);
          if (lineVal === null || overProb === null || actual === lineVal) continue;
          const obs = {probability: overProb, outcome: actual > lineVal ? 1 : 0};
          marketProbObs.push(obs);
          allProbObservations.push(obs);
        }
      }
    }

    const n = residuals.length;
    const bias = n > 0 ? round(residuals.reduce((a, b) => a + b, 0) / n, 4) : 0;
    const mae = n > 0 ? round(absErrors.reduce((a, b) => a + b, 0) / n, 4) : null;
    const rmse = n > 0 ? round(Math.sqrt(sqErrors.reduce((a, b) => a + b, 0) / n), 4) : null;

    marketModels[market] = {
      sampleCount: n,
      bias,
      mae,
      rmse,
      probabilityCalibration: computeProbabilityMetrics(marketProbObs),
    };
  }

  return {
    competitionId: competition.id,
    league: competition.league,
    season,
    cutoffAt: cutoffIso,
    minSamples,
    sampleCount: rows.length,
    markets: marketModels,
    probabilityCalibration: computeProbabilityMetrics(allProbObservations),
  };
}

/**
 * Apply a competition-specific calibration model. Refuses cross-competition coefficients.
 */
function applyCompetitionCalibration({
  competitionId = null,
  league = null,
  market,
  rawProbability = null,
  projectedValue = null,
  calibrationModel = null,
} = {}) {
  const target = resolveBasketballCompetition(competitionId || league || 'NBA');
  if (calibrationModel?.competitionId && calibrationModel.competitionId !== target.id) {
    throw new Error(
      `Refusing cross-competition calibration: model is for ${calibrationModel.competitionId}, target is ${target.id}`,
    );
  }

  const marketModel = calibrationModel?.markets?.[market];
  const minSamples = calibrationModel?.minSamples ?? 5;
  if (!calibrationModel || !marketModel || marketModel.sampleCount < minSamples) {
    return {
      competitionId: target.id,
      market,
      projectedValue,
      calibratedValue: projectedValue,
      rawProbability,
      calibratedProbability: rawProbability,
      calibrationApplied: false,
      reason: 'insufficient-competition-samples',
    };
  }

  const numericProjected = finite(projectedValue);
  const calibratedValue = numericProjected !== null
    ? round(Math.max(0, numericProjected + (marketModel.bias || 0)), 2)
    : null;

  const numericProb = finite(rawProbability);
  let calibratedProbability = numericProb;
  let probabilityCalibrated = false;
  if (numericProb !== null) {
    const probCal = (marketModel.probabilityCalibration?.count ?? 0) >= minSamples
      ? marketModel.probabilityCalibration
      : (calibrationModel.probabilityCalibration?.count ?? 0) >= minSamples
        ? calibrationModel.probabilityCalibration
        : null;
    const bins = probCal?.bins;
    if (Array.isArray(bins) && bins.length === 10) {
      const bin = bins[binIndexForProb(clampProb(numericProb))];
      if (bin && bin.count > 0) {
        calibratedProbability = bin.calibratedRate;
        probabilityCalibrated = true;
      }
    }
  }

  return {
    competitionId: target.id,
    market,
    projectedValue: numericProjected,
    calibratedValue,
    rawProbability: numericProb,
    calibratedProbability,
    calibrationApplied: true,
    probabilityCalibrated,
    bias: marketModel.bias || 0,
  };
}

module.exports = {
  DEFAULT_MARKETS,
  buildCompetitionCalibration,
  applyCompetitionCalibration,
  computeProbabilityMetrics,
  loadEligibleHistoricalPredictions,
};
