'use strict';

// Independent benchmark models (B0-B4) for NBA player-prop specialists.
// Every challenger (B5, B6) must be evaluated against these baselines on the
// exact same players, games, markets, and information cutoff.

const {negativeBinomialProbabilityAtLeast} = require('./specialist-distributions');

function finite(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function round(value, digits = 4) {
  const numeric = finite(value);
  if (numeric === null) return null;
  const factor = 10 ** digits;
  return Math.round(numeric * factor) / factor;
}

function clampProb(p) {
  return Math.max(0.001, Math.min(0.999, p));
}

function meanOf(values) {
  if (!values.length) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function overProbabilityFromMean(mean, line, phi = 0.12) {
  const mu = finite(mean);
  const target = finite(line);
  if (mu === null || mu < 0 || target === null) return null;
  const isInteger = Number.isInteger(target);
  const pOver = negativeBinomialProbabilityAtLeast(mu, Math.floor(target) + 1, phi);
  if (pOver === null) return null;
  if (!isInteger) return pOver;
  const pAtOrAbove = negativeBinomialProbabilityAtLeast(mu, target, phi);
  const pPush = Math.max(0, (pAtOrAbove ?? pOver) - pOver);
  const pUnder = Math.max(0, 1 - pOver - pPush);
  const nonPush = pOver + pUnder;
  return nonPush > 0 ? pOver / nonPush : null;
}

function marketOverProbability(overOdds, underOdds) {
  const o = finite(overOdds);
  const u = finite(underOdds);
  if (!(o > 1 && u > 1)) return null;
  const invO = 1 / o;
  const invU = 1 / u;
  return invO / (invO + invU);
}

function filterPreCutoffHistory(history, asOf) {
  if (asOf === null || asOf === undefined || typeof asOf !== 'string' || !asOf.trim()) {
    throw new Error('asOf must be a valid ISO timestamp');
  }
  const cutoffMs = Date.parse(asOf);
  if (!Number.isFinite(cutoffMs)) {
    throw new Error('asOf must be a valid ISO timestamp');
  }
  if (!Array.isArray(history)) return [];
  const out = [];
  for (const row of history) {
    if (!row || typeof row !== 'object') continue;
    const val = finite(row.value);
    if (val === null || val < 0) continue;
    const schedMs = typeof row.scheduledAt === 'string' && row.scheduledAt.trim()
      ? Date.parse(row.scheduledAt)
      : NaN;
    const obsMs = typeof row.observedAt === 'string' && row.observedAt.trim()
      ? Date.parse(row.observedAt)
      : NaN;
    if (!Number.isFinite(schedMs) || schedMs >= cutoffMs) continue;
    if (!Number.isFinite(obsMs) || obsMs > cutoffMs) continue;
    out.push({
      value: val,
      minutes: finite(row.minutes),
      scheduledAt: row.scheduledAt,
      observedAt: row.observedAt,
    });
  }
  out.sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
  return out;
}

function isObservedAtOrBefore(value, cutoffMs) {
  if (typeof value !== 'string' || !value.trim()) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms <= cutoffMs;
}

// `asOf` is required (ISO-8601 UTC timestamp); omitting it throws so historical
// benchmark evaluations can never silently read unbounded or post-cutoff rows.
function buildBenchmarkForecasts({
  history = [],
  line,
  expectedMinutes = null,
  expectedMinutesObservedAt = null,
  overOdds = null,
  underOdds = null,
  marketCapturedAt = null,
  phi = 0.12,
  asOf,
} = {}) {
  const target = finite(line);
  if (target === null) throw new Error('line must be a finite number');
  const rows = filterPreCutoffHistory(history, asOf);
  const cutoffMs = Date.parse(asOf);
  const values = rows.map(r => r.value);

  const b0Mean = meanOf(values);
  const b1Mean = values.length >= 5 ? meanOf(values.slice(-5)) : meanOf(values);
  const b2Mean = values.length >= 10 ? meanOf(values.slice(-10)) : meanOf(values);

  const withMins = rows.filter(r => r.minutes !== null && r.minutes > 0);
  const totalMins = withMins.reduce((sum, r) => sum + r.minutes, 0);
  const totalVal = withMins.reduce((sum, r) => sum + r.value, 0);
  const expMin = finite(expectedMinutes);
  const minutesEligible = expMin !== null && expMin >= 0 && isObservedAtOrBefore(expectedMinutesObservedAt, cutoffMs);
  const b3Mean = totalMins > 0 && minutesEligible
    ? (totalVal / totalMins) * expMin
    : null;
  const marketProb = isObservedAtOrBefore(marketCapturedAt, cutoffMs)
    ? marketOverProbability(overOdds, underOdds)
    : null;

  return {
    sampleGames: rows.length,
    line: target,
    b0_season: {mean: round(b0Mean, 3), overProbability: round(overProbabilityFromMean(b0Mean, target, phi), 4)},
    b1_last5: {mean: round(b1Mean, 3), overProbability: round(overProbabilityFromMean(b1Mean, target, phi), 4)},
    b2_last10: {mean: round(b2Mean, 3), overProbability: round(overProbabilityFromMean(b2Mean, target, phi), 4)},
    b3_minutesAdjusted: {mean: round(b3Mean, 3), overProbability: round(overProbabilityFromMean(b3Mean, target, phi), 4)},
    b4_market: {mean: null, overProbability: round(marketProb, 4)},
  };
}

function scoreModel(observations, modelKey) {
  let n = 0;
  let brierSum = 0;
  let logLossSum = 0;
  let predSum = 0;
  let actualSum = 0;
  let absErrSum = 0;
  let sqErrSum = 0;
  let meanCount = 0;

  for (const obs of observations) {
    const entry = obs.models?.[modelKey];
    const prob = finite(entry?.probability);
    const won = obs.won === true || obs.won === 1 ? 1 : 0;
    if (prob === null || prob < 0 || prob > 1) continue;
    const p = clampProb(prob);
    n += 1;
    brierSum += (prob - won) ** 2;
    logLossSum += -(won * Math.log(p) + (1 - won) * Math.log(1 - p));
    predSum += prob;
    actualSum += won;

    const predMean = finite(entry?.mean);
    const actualVal = finite(obs.actualValue);
    if (predMean !== null && actualVal !== null) {
      const err = predMean - actualVal;
      absErrSum += Math.abs(err);
      sqErrSum += err ** 2;
      meanCount += 1;
    }
  }

  if (!n) return {n: 0, brierScore: null, logLoss: null, meanPredicted: null, observedRate: null, calibrationGap: null, mae: null, rmse: null};
  const meanPredicted = predSum / n;
  const observedRate = actualSum / n;
  return {
    n,
    brierScore: round(brierSum / n, 4),
    logLoss: round(logLossSum / n, 4),
    meanPredicted: round(meanPredicted, 4),
    observedRate: round(observedRate, 4),
    calibrationGap: round(Math.abs(meanPredicted - observedRate), 4),
    mae: meanCount ? round(absErrSum / meanCount, 3) : null,
    rmse: meanCount ? round(Math.sqrt(sqErrSum / meanCount), 3) : null,
  };
}

function isPushObservation(obs) {
  if (obs.push === true || obs.outcome === 'push' || obs.result === 'push' || obs.won === null) return true;
  const line = finite(obs.line);
  const actual = finite(obs.actualValue);
  return line !== null && Number.isInteger(line) && actual !== null && actual === line;
}

// Evaluates all specified models strictly on the SAME non-push subset of
// observations where every requested model has a valid probability in [0, 1].
function evaluateBenchmarks(observations = [], modelKeys = null) {
  const validObs = [];
  let pushesExcluded = 0;
  for (const obs of Array.isArray(observations) ? observations : []) {
    if (!obs || typeof obs !== 'object') continue;
    if (isPushObservation(obs)) {
      pushesExcluded += 1;
      continue;
    }
    if (obs.won === true || obs.won === false || obs.won === 1 || obs.won === 0) {
      validObs.push(obs);
    }
  }

  const keys = Array.isArray(modelKeys) && modelKeys.length
    ? [...new Set(modelKeys)]
    : [...new Set(validObs.flatMap(obs => Object.keys(obs.models || {})))].sort();

  const common = validObs.filter(obs => keys.every(key => {
    const p = finite(obs.models?.[key]?.probability);
    return p !== null && p >= 0 && p <= 1;
  }));

  const results = {};
  for (const key of keys) {
    results[key] = scoreModel(common, key);
  }

  const rankedByLogLoss = [...keys]
    .filter(k => results[k].logLoss !== null)
    .sort((a, b) => results[a].logLoss - results[b].logLoss || a.localeCompare(b));

  return {
    totalObservations: validObs.length + pushesExcluded,
    pushesExcluded,
    commonObservations: common.length,
    excludedObservations: validObs.length - common.length,
    rankedByLogLoss,
    models: results,
  };
}

module.exports = {
  buildBenchmarkForecasts,
  evaluateBenchmarks,
  marketOverProbability,
  overProbabilityFromMean,
};
