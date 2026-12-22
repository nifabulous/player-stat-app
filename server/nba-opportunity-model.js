'use strict';

// Shadow-mode opportunity-based forecasting model (Recovery Plan PR 7).
// Separates underlying opportunities per minute from conversion efficiency
// using Bayesian shrinkage, so temporary conversion streaks do not distort
// expected stat output. Returns status: "tracking-required" when tracking
// data is unavailable instead of fabricating inputs.

const {parseStrictUtcMs} = require('./ledger-sequence');

const MARKET_CONFIG = Object.freeze({
  assists: {
    opportunityLabel: 'potentialAssists',
    priorOpportunities: 150,
    defaultPriorConversion: 0.50,
    maxConversionRatio: 1,
  },
  rebounds: {
    opportunityLabel: 'reboundChances',
    priorOpportunities: 200,
    defaultPriorConversion: 0.60,
    maxConversionRatio: 1,
  },
  threes: {
    opportunityLabel: 'threePointAttempts',
    priorOpportunities: 250,
    defaultPriorConversion: 0.355,
    maxConversionRatio: 1,
  },
  points: {
    opportunityLabel: 'scoringAttempts',
    priorOpportunities: 200,
    defaultPriorConversion: 1.08,
    maxConversionRatio: 4,
  },
});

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

function projectFromOpportunities({
  market,
  projectedMinutes,
  history = [],
  priorConversionRate = null,
  priorOpportunities = null,
  minGames = 3,
  asOf = null,
} = {}) {
  const normalizedMarket = String(market || '').trim().toLowerCase();
  const config = Object.hasOwn(MARKET_CONFIG, normalizedMarket) ? MARKET_CONFIG[normalizedMarket] : null;
  if (!config) {
    throw new Error(`Unsupported opportunity market: ${market}`);
  }
  const cutoffMs = parseStrictUtcMs(asOf);
  if (!Number.isFinite(cutoffMs)) {
    throw new Error('asOf must be a valid ISO timestamp');
  }
  const minutes = finite(projectedMinutes);
  if (minutes === null || minutes < 0 || minutes > 48) {
    throw new Error('projectedMinutes must be a finite number between 0 and 48');
  }

  const validLogs = [];
  const seenLogKeys = new Set();
  let rejectedFuture = 0;
  let rejectedInvalid = 0;
  let rejectedDuplicate = 0;
  for (const row of Array.isArray(history) ? history : []) {
    const observedMs = parseStrictUtcMs(row?.observedAt);
    if (!Number.isFinite(observedMs)) {
      rejectedInvalid += 1;
      continue;
    }
    if (observedMs > cutoffMs) {
      rejectedFuture += 1;
      continue;
    }
    const logMinutes = finite(row?.minutes);
    const opportunities = finite(row?.opportunities);
    const converted = finite(row?.converted);
    if (
      logMinutes === null || logMinutes <= 0 || logMinutes > 65
      || opportunities === null || opportunities < 0
      || converted === null || converted < 0
      || converted > opportunities * config.maxConversionRatio
    ) {
      rejectedInvalid += 1;
      continue;
    }
    const dedupId = row?.gameId
      ? `game:${row.gameId}`
      : (row?.logId ? `log:${row.logId}` : `sig:${observedMs}|${logMinutes}|${opportunities}|${converted}`);
    if (seenLogKeys.has(dedupId)) {
      rejectedDuplicate += 1;
      continue;
    }
    seenLogKeys.add(dedupId);
    validLogs.push({minutes: logMinutes, opportunities, converted});
  }

  if (validLogs.length < minGames) {
    return {
      shadowOnly: true,
      market: normalizedMarket,
      opportunityLabel: config.opportunityLabel,
      status: 'tracking-required',
      available: false,
      reason: validLogs.length === 0 ? 'no-valid-tracking-logs' : 'insufficient-tracking-games',
      gamesUsed: validLogs.length,
      minGames,
      rejectedFuture,
      rejectedInvalid,
      rejectedDuplicate,
      expected: null,
    };
  }

  const totalMinutes = validLogs.reduce((sum, r) => sum + r.minutes, 0);
  const totalOpportunities = validLogs.reduce((sum, r) => sum + r.opportunities, 0);
  const totalConverted = validLogs.reduce((sum, r) => sum + r.converted, 0);

  if (totalOpportunities <= 0) {
    return {
      shadowOnly: true,
      market: normalizedMarket,
      opportunityLabel: config.opportunityLabel,
      status: 'tracking-required',
      available: false,
      reason: 'zero-recorded-opportunities',
      gamesUsed: validLogs.length,
      minGames,
      rejectedFuture,
      rejectedInvalid,
      expected: null,
    };
  }

  const rawPriorRate = finite(priorConversionRate);
  if (rawPriorRate !== null && (rawPriorRate < 0 || rawPriorRate > config.maxConversionRatio)) {
    throw new Error(`priorConversionRate out of bounds for ${normalizedMarket}`);
  }
  const effectivePriorRate = rawPriorRate !== null ? rawPriorRate : config.defaultPriorConversion;
  const rawPriorOpp = finite(priorOpportunities);
  if (rawPriorOpp !== null && rawPriorOpp < 0) {
    throw new Error('priorOpportunities must be non-negative');
  }
  const effectivePriorOpp = rawPriorOpp !== null ? rawPriorOpp : config.priorOpportunities;

  const opportunityRatePerMin = totalOpportunities / totalMinutes;
  const rawConversionRate = totalConverted / totalOpportunities;
  const shrunkConversionRate = (totalConverted + effectivePriorOpp * effectivePriorRate)
    / (totalOpportunities + effectivePriorOpp);
  const expectedOpportunities = minutes * opportunityRatePerMin;
  const expected = expectedOpportunities * shrunkConversionRate;
  const conversionGap = rawConversionRate - shrunkConversionRate;

  return {
    shadowOnly: true,
    market: normalizedMarket,
    opportunityLabel: config.opportunityLabel,
    status: 'ready',
    available: true,
    gamesUsed: validLogs.length,
    totalMinutes: round(totalMinutes, 2),
    totalOpportunities: round(totalOpportunities, 2),
    totalConverted: round(totalConverted, 2),
    rejectedFuture,
    rejectedInvalid,
    rejectedDuplicate,
    projectedMinutes: round(minutes, 2),
    opportunityRatePerMin: round(opportunityRatePerMin, 4),
    expectedOpportunities: round(expectedOpportunities, 2),
    rawConversionRate: round(rawConversionRate, 4),
    priorConversionRate: round(effectivePriorRate, 4),
    priorOpportunities: effectivePriorOpp,
    shrunkConversionRate: round(shrunkConversionRate, 4),
    conversionGap: round(conversionGap, 4),
    conversionSignal: conversionGap > 0.05 ? 'running-hot' : conversionGap < -0.05 ? 'running-cold' : 'neutral',
    expected: round(expected, 2),
  };
}

function summarizeOpportunityReadiness(historyByMarket = {}, {asOf = null, projectedMinutes = 30, minGames = 3} = {}) {
  const markets = Object.keys(MARKET_CONFIG);
  const results = {};
  let readyCount = 0;
  for (const market of markets) {
    const result = projectFromOpportunities({
      market,
      projectedMinutes,
      history: historyByMarket[market] || [],
      minGames,
      asOf,
    });
    results[market] = result;
    if (result.available) readyCount += 1;
  }
  return {
    shadowOnly: true,
    readyCount,
    totalMarkets: markets.length,
    markets: results,
  };
}

module.exports = {
  MARKET_CONFIG,
  projectFromOpportunities,
  summarizeOpportunityReadiness,
};
