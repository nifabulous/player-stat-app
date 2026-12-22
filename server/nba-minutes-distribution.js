'use strict';

// NBA playing-minutes scenario distribution (Low / Expected / High).
// Converts a player's pre-cutoff minutes history and context flags into a
// three-point minutes distribution and integrates stat threshold probabilities
// across all three scenarios instead of relying on a single point estimate.

const {negativeBinomialProbabilityAtLeast} = require('./specialist-distributions');

const REGULATION_MINUTES = 48;
const DEFAULT_WEIGHTS = Object.freeze({low: 0.25, expected: 0.50, high: 0.25});

function finite(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function round(value, digits = 3) {
  const numeric = finite(value);
  if (numeric === null) return null;
  const factor = 10 ** digits;
  return Math.round(numeric * factor) / factor;
}

function stdDev(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = clamp(p, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

function buildMinutesDistribution({
  expectedMinutes,
  historyMinutes = [],
  isBackToBack = false,
  blowoutRisk = 0,
  foulTroubleRisk = 0,
  starter = null,
} = {}) {
  const base = finite(expectedMinutes);
  if (base === null || base < 0) throw new Error('expectedMinutes must be a non-negative finite number');
  if (base === 0) {
    return {
      expectedMinutes: 0,
      spreadStdDev: 0,
      scenarios: [
        {label: 'low', minutes: 0, weight: DEFAULT_WEIGHTS.low},
        {label: 'expected', minutes: 0, weight: DEFAULT_WEIGHTS.expected},
        {label: 'high', minutes: 0, weight: DEFAULT_WEIGHTS.high},
      ],
      adjustments: {backToBackDelta: 0, blowoutLowPenalty: 0, foulLowPenalty: 0},
    };
  }

  const cleanHistory = (Array.isArray(historyMinutes) ? historyMinutes : [])
    .map(finite)
    .filter(m => m !== null && m >= 0 && m <= 60);

  const histStd = cleanHistory.length >= 4 ? stdDev(cleanHistory) : 4.5;
  const sorted = [...cleanHistory].sort((a, b) => a - b);
  const empiricalLowGap = sorted.length >= 6 ? Math.max(2, base - percentile(sorted, 0.2)) : histStd;
  const empiricalHighGap = sorted.length >= 6 ? Math.max(2, percentile(sorted, 0.8) - base) : histStd;

  const backToBackDelta = isBackToBack ? -1.0 : 0;
  const bRisk = clamp(finite(blowoutRisk) ?? 0, 0, 1);
  const fRisk = clamp(finite(foulTroubleRisk) ?? 0, 0, 1);
  const blowoutLowPenalty = bRisk * 4.0;
  const foulLowPenalty = fRisk * 3.0;

  const adjExpected = clamp(base + backToBackDelta, 0, REGULATION_MINUTES);
  const lowMinutes = clamp(adjExpected - Math.min(12, empiricalLowGap + blowoutLowPenalty + foulLowPenalty), 0, adjExpected);
  const highMinutes = clamp(adjExpected + Math.min(10, empiricalHighGap), adjExpected, REGULATION_MINUTES);

  const lowGap = adjExpected - lowMinutes;
  const highGap = highMinutes - adjExpected;
  const totalGap = lowGap + highGap;
  // Choose low/high weights so the mixture mean always equals adjExpected.
  const lowWeight = totalGap > 0 ? 0.5 * (highGap / totalGap) : DEFAULT_WEIGHTS.low;
  const highWeight = totalGap > 0 ? 0.5 * (lowGap / totalGap) : DEFAULT_WEIGHTS.high;

  return {
    expectedMinutes: round(adjExpected, 2),
    spreadStdDev: round(histStd, 2),
    scenarios: [
      {label: 'low', minutes: round(lowMinutes, 2), weight: round(lowWeight, 4)},
      {label: 'expected', minutes: round(adjExpected, 2), weight: DEFAULT_WEIGHTS.expected},
      {label: 'high', minutes: round(highMinutes, 2), weight: round(highWeight, 4)},
    ],
    adjustments: {
      backToBackDelta: round(backToBackDelta, 2),
      blowoutLowPenalty: round(blowoutLowPenalty, 2),
      foulLowPenalty: round(foulLowPenalty, 2),
    },
  };
}

// Integrates the Negative Binomial tail probability over Low / Expected / High
// minutes scenarios given a per-minute production rate and opponent multiplier.
function integrateStatProbabilityAcrossMinutes({
  distribution,
  ratePerMinute,
  opponentFactor = 1,
  line,
  side = 'over',
  phi = 0.12,
} = {}) {
  const rate = finite(ratePerMinute);
  const opp = finite(opponentFactor);
  const target = finite(line);
  const normSide = String(side || '').trim().toLowerCase();
  if (rate === null || rate < 0) throw new Error('ratePerMinute must be a non-negative finite number');
  if (opp === null || opp <= 0) throw new Error('opponentFactor must be positive');
  if (target === null) throw new Error('line must be a finite number');
  if (normSide !== 'over' && normSide !== 'under') throw new Error('side must be "over" or "under"');

  const scenarios = Array.isArray(distribution?.scenarios) ? distribution.scenarios : [];
  if (!scenarios.length) throw new Error('distribution.scenarios must be a non-empty array');

  const isInteger = Number.isInteger(target);
  const overThreshold = Math.floor(target) + 1;

  let weightSum = 0;
  let meanMix = 0;
  let pOverMix = 0;
  let pPushMix = 0;
  const breakdown = [];

  for (const s of scenarios) {
    const mins = finite(s.minutes);
    const weight = finite(s.weight);
    if (mins === null || mins < 0 || weight === null || weight <= 0) continue;
    const mu = mins * rate * opp;
    const pOver = negativeBinomialProbabilityAtLeast(mu, overThreshold, phi) ?? 0;
    const pAtOrAbove = isInteger ? (negativeBinomialProbabilityAtLeast(mu, target, phi) ?? pOver) : pOver;
    const pPush = isInteger ? Math.max(0, pAtOrAbove - pOver) : 0;
    const pUnder = Math.max(0, 1 - pOver - pPush);

    weightSum += weight;
    meanMix += weight * mu;
    pOverMix += weight * pOver;
    pPushMix += weight * pPush;
    breakdown.push({
      label: s.label,
      minutes: mins,
      weight,
      expectedStat: round(mu, 3),
      probability: round(normSide === 'over' ? pOver : pUnder, 4),
    });
  }
  if (!(weightSum > 0)) throw new Error('distribution scenarios must have positive total weight');

  const mean = meanMix / weightSum;
  const pOver = pOverMix / weightSum;
  const pPush = pPushMix / weightSum;
  const pUnder = Math.max(0, 1 - pOver - pPush);
  const nonPush = pOver + pUnder;
  const winProb = normSide === 'over' ? pOver : pUnder;

  return {
    side: normSide,
    line: target,
    expectedStat: round(mean, 3),
    winProbability: round(winProb, 4),
    conditionalProbability: round(nonPush > 0 ? winProb / nonPush : null, 4),
    pushProbability: round(pPush, 4),
    scenarios: breakdown,
  };
}

module.exports = {
  buildMinutesDistribution,
  integrateStatProbabilityAcrossMinutes,
};
