'use strict';

// Agent effectiveness evaluation framework (Recovery Plan Phase 3, PR 11).
// Compares variants A through F on identical non-push observations strictly
// using the shared common-set scorer in `nba-benchmarks.js`, and measures
// rejected-selection quality for filtering agents such as the Critic.

const {evaluateBenchmarks} = require('./nba-benchmarks');
const {parseStrictUtcMs} = require('./ledger-sequence');

const VARIANT_KEYS = Object.freeze([
  'A_stat_only',
  'B_stat_calibrated',
  'C_calibrated_market',
  'D_model_analyst',
  'E_model_analyst_critic',
  'F_full_system',
]);

function round(value, digits = 4) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function isPreCutoffObservation(obs, cutoffMs) {
  if (cutoffMs === null) return true;
  const atMs = parseStrictUtcMs(obs?.at);
  const obsMs = parseStrictUtcMs(obs?.observedAt);
  if (!Number.isFinite(atMs) || !Number.isFinite(obsMs)) return false;
  return atMs < cutoffMs && obsMs <= cutoffMs;
}

function evaluateAgentVariants(observations = [], {variantKeys = VARIANT_KEYS, asOf = null} = {}) {
  let cutoffMs = null;
  if (asOf !== null && asOf !== undefined) {
    cutoffMs = parseStrictUtcMs(asOf);
    if (!Number.isFinite(cutoffMs)) throw new Error('asOf must be a valid ISO timestamp');
  }
  const eligible = (Array.isArray(observations) ? observations : [])
    .filter(obs => obs && typeof obs === 'object' && isPreCutoffObservation(obs, cutoffMs));

  const keys = Array.isArray(variantKeys) && variantKeys.length ? [...new Set(variantKeys)] : [...VARIANT_KEYS];
  const base = evaluateBenchmarks(eligible, keys);
  const baselineKey = keys.includes('A_stat_only') ? 'A_stat_only' : keys[0];
  const baseline = base.models[baselineKey] || null;

  const variants = {};
  for (const key of keys) {
    const metrics = base.models[key];
    const deltaLogLoss = baseline?.logLoss !== null && metrics?.logLoss !== null
      ? round(metrics.logLoss - baseline.logLoss, 4)
      : null;
    const deltaBrier = baseline?.brierScore !== null && metrics?.brierScore !== null
      ? round(metrics.brierScore - baseline.brierScore, 4)
      : null;
    const degradesBaseline = key !== baselineKey && deltaLogLoss !== null && deltaLogLoss > 0;
    variants[key] = {
      ...metrics,
      deltaLogLossVsBaseline: deltaLogLoss,
      deltaBrierVsBaseline: deltaBrier,
      shadowRecommended: key !== baselineKey && (deltaLogLoss === null || degradesBaseline),
    };
  }

  return {
    baselineKey,
    totalInput: Array.isArray(observations) ? observations.length : 0,
    eligibleAfterCutoff: eligible.length,
    pushesExcluded: base.pushesExcluded,
    commonObservations: base.commonObservations,
    excludedObservations: base.excludedObservations,
    rankedByLogLoss: base.rankedByLogLoss,
    variants,
  };
}

// Evaluates whether a filtering agent (e.g. Critic or Analyst) removes worse
// picks than it keeps. Excludes pushes explicitly.
function evaluateFilterRejections(observations = [], {asOf = null} = {}) {
  let cutoffMs = null;
  if (asOf !== null && asOf !== undefined) {
    cutoffMs = parseStrictUtcMs(asOf);
    if (!Number.isFinite(cutoffMs)) throw new Error('asOf must be a valid ISO timestamp');
  }
  let keptCount = 0;
  let keptWins = 0;
  let rejectedCount = 0;
  let rejectedWins = 0;
  let pushesExcluded = 0;

  for (const obs of Array.isArray(observations) ? observations : []) {
    if (!obs || typeof obs !== 'object' || !isPreCutoffObservation(obs, cutoffMs)) continue;
    if (obs.push === true || obs.outcome === 'push' || obs.result === 'push' || obs.won === null) {
      pushesExcluded += 1;
      continue;
    }
    if (obs.won !== true && obs.won !== false && obs.won !== 1 && obs.won !== 0) continue;
    if (typeof obs.rejected !== 'boolean') continue;
    const won = obs.won === true || obs.won === 1 ? 1 : 0;
    if (obs.rejected) {
      rejectedCount += 1;
      rejectedWins += won;
    } else {
      keptCount += 1;
      keptWins += won;
    }
  }

  const keptWinRate = keptCount ? round(keptWins / keptCount, 4) : null;
  const rejectedWinRate = rejectedCount ? round(rejectedWins / rejectedCount, 4) : null;
  const winRateLift = keptWinRate !== null && rejectedWinRate !== null
    ? round(keptWinRate - rejectedWinRate, 4)
    : null;

  return {
    pushesExcluded,
    kept: {count: keptCount, wins: keptWins, winRate: keptWinRate},
    rejected: {count: rejectedCount, wins: rejectedWins, winRate: rejectedWinRate},
    winRateLift,
    addsValue: winRateLift !== null ? winRateLift > 0 : null,
  };
}

module.exports = {
  VARIANT_KEYS,
  evaluateAgentVariants,
  evaluateFilterRejections,
};
