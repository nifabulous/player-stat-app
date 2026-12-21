'use strict';

const {tailProbabilities} = require('../specialist-distributions');

function finite(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function round(value, digits = 4) {
  const numeric = finite(value);
  if (numeric === null) return null;
  const factor = 10 ** digits;
  return Math.round(numeric * factor) / factor;
}

function validHistory(history = []) {
  return (Array.isArray(history) ? history : [])
    .filter(row => {
      const minutes = finite(row?.minutes);
      const value = finite(row?.value);
      return minutes !== null && minutes > 0 && value !== null && Number.isInteger(value) && value >= 0;
    })
    .map(row => ({...row, minutes: Number(row.minutes), value: Number(row.value)}));
}

function weightedRate(rows, {halfLife, leagueRate, priorMinutes}) {
  const decay = Math.log(2) / Math.max(1, Number(halfLife) || 1);
  let weightedSum = 0;
  let weightedMin = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[rows.length - 1 - index];
    const weight = Math.exp(-decay * index);
    weightedSum += weight * row.value;
    weightedMin += weight * row.minutes;
  }
  const prior = Math.max(0, finite(priorMinutes) ?? 0);
  const priorRate = Math.max(0, finite(leagueRate) ?? 0);
  return weightedMin + prior > 0 ? (weightedSum + prior * priorRate) / (weightedMin + prior) : priorRate;
}

function weightedMinutes(rows, halfLife, fallback) {
  if (!rows.length) return fallback;
  const decay = Math.log(2) / Math.max(1, Number(halfLife) || 1);
  let weightSum = 0;
  let minSum = 0;
  for (let index = 0; index < rows.length; index += 1) {
    const weight = Math.exp(-decay * index);
    weightSum += weight;
    minSum += rows[rows.length - 1 - index].minutes * weight;
  }
  return weightSum > 0 ? minSum / weightSum : fallback;
}

function windowSummary(rows, size) {
  const slice = rows.slice(-size);
  if (!slice.length) return {games: 0, mean: null, perMinute: null, values: []};
  const totalValue = slice.reduce((sum, r) => sum + r.value, 0);
  const totalMin = slice.reduce((sum, r) => sum + r.minutes, 0);
  return {
    games: slice.length,
    mean: round(totalValue / slice.length, 2),
    perMinute: totalMin > 0 ? round(totalValue / totalMin, 4) : null,
    values: slice.map(r => r.value),
  };
}

function dataReliability(games, missing, lowSampleThreshold) {
  if (games >= 20 && missing === 0) return 'High';
  if (games >= lowSampleThreshold && missing <= Math.max(1, Math.floor(games * 0.1))) return 'Medium';
  return 'Low';
}

function reasonCodesFor(spec, {games, missing, rate, leagueRate, recentRate, expectedMinutes, baseMinutes, opponentFactor}) {
  const codes = [];
  if (games < spec.lowSampleThreshold) codes.push('LOW_SAMPLE_SIZE');
  if (missing > 0) codes.push('MISSING_STAT_HISTORY');
  if (rate >= leagueRate * spec.highRateMultiplier) codes.push('HIGH_RATE');
  if (rate <= leagueRate * spec.lowRateMultiplier) codes.push('LOW_RATE');
  if (opponentFactor >= 1.03) codes.push('FAVORABLE_OPPONENT_MATCHUP');
  if (opponentFactor <= 0.97) codes.push('TOUGH_OPPONENT_MATCHUP');
  if (baseMinutes > 0 && expectedMinutes >= baseMinutes + 2) codes.push('MINUTES_INCREASE');
  if (baseMinutes > 0 && expectedMinutes <= baseMinutes - 2) codes.push('MINUTES_REDUCTION');
  if (recentRate !== null && rate > 0 && recentRate >= rate * 1.25) codes.push('RECENT_SPIKE');
  if (recentRate !== null && rate > 0 && recentRate <= rate * 0.75) codes.push('RECENT_DECLINE');
  return [...new Set(codes)];
}

function scoreStatPlayer(history, spec, {
  leagueRate = spec.fallbackLeagueRate,
  leagueMinutes = spec.fallbackLeagueMinutes,
  expectedMinutes = null,
  baseMinutes = null,
  opponentFactor = 1,
  missingGames = 0,
} = {}) {
  const rows = validHistory(history);
  const safeLeagueRate = Math.max(0, finite(leagueRate) ?? spec.fallbackLeagueRate);
  const safeOpponent = clamp(finite(opponentFactor) ?? 1, 0.85, 1.15);
  const ratePerMin = weightedRate(rows, {
    halfLife: spec.rateHalfLife,
    leagueRate: safeLeagueRate,
    priorMinutes: spec.priorMinutes,
  });
  const adjustedRate = Math.max(0, ratePerMin * safeOpponent);
  const computedMinutes = weightedMinutes(rows, spec.minutesHalfLife, leagueMinutes);
  const finalMinutes = Math.max(0, finite(expectedMinutes) ?? computedMinutes);
  const referenceMinutes = Math.max(0, finite(baseMinutes) ?? computedMinutes);
  const expectedValue = Math.max(0, finalMinutes * adjustedRate);

  const probabilities = tailProbabilities(expectedValue, {
    phi: spec.overdispersionPhi,
    model: 'negative-binomial',
    thresholds: spec.thresholds,
  });

  const last5 = windowSummary(rows, 5);
  const last10 = windowSummary(rows, 10);
  const last20 = windowSummary(rows, 20);
  const codes = reasonCodesFor(spec, {
    games: rows.length,
    missing: Math.max(0, Number(missingGames) || 0),
    rate: ratePerMin,
    leagueRate: safeLeagueRate,
    recentRate: last5.perMinute,
    expectedMinutes: finalMinutes,
    baseMinutes: referenceMinutes,
    opponentFactor: safeOpponent,
  });

  return {
    games: rows.length,
    missingGames: Math.max(0, Number(missingGames) || 0),
    reliability: dataReliability(rows.length, Math.max(0, Number(missingGames) || 0), spec.lowSampleThreshold),
    expectedMinutes: round(finalMinutes, 2),
    baseRatePerMinute: round(ratePerMin, 4),
    adjustedRatePerMinute: round(adjustedRate, 4),
    opponentFactor: round(safeOpponent, 4),
    expectedValue: round(expectedValue, 3),
    probabilities: Object.fromEntries(
      Object.entries(probabilities).map(([key, value]) => [key, round(value, 4)]),
    ),
    last5,
    last10,
    last20,
    reasonCodes: codes,
  };
}

module.exports = {
  scoreStatPlayer,
  validHistory,
  weightedRate,
  weightedMinutes,
  windowSummary,
};
