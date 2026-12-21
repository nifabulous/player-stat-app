'use strict';

// Shared Prediction Robustness Engine for basketball and football specialists.
// Evaluates how fragile a selection is relative to volatility, outlier games,
// boundary finishes, plausible stress-test perturbations, and extreme model-vs-
// market disagreements. Pure and deterministic so it can be run identically in
// live scoring, backtests, and UI drill-downs.

const {negativeBinomialProbabilityAtLeast} = require('./specialist-distributions');

const CUSHION_BANDS = Object.freeze([
  Object.freeze({key: 'very-fragile', label: 'Very fragile', min: -Infinity, max: 0.2}),
  Object.freeze({key: 'fragile', label: 'Fragile', min: 0.2, max: 0.4}),
  Object.freeze({key: 'moderate', label: 'Moderate', min: 0.4, max: 0.6}),
  Object.freeze({key: 'strong', label: 'Strong', min: 0.6, max: 0.8}),
  Object.freeze({key: 'very-strong', label: 'Very strong', min: 0.8, max: Infinity}),
]);

const DEFAULTS = Object.freeze({
  minAdjustedCushion: 0.2,
  extremeModelMarketGap: 0.15,
  extremeAdjustedCushion: 1.5,
  minStressSurvived: 3,
  minuteShock: 5,
  rateShockRatio: 0.1,
  paceShockRatio: 0.04,
  roleShockRatio: 0.15,
});

function finite(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function round(value, digits = 3) {
  const numeric = finite(value);
  if (numeric === null) return null;
  const factor = 10 ** digits;
  return Math.round(numeric * factor) / factor;
}

function mean(values) {
  return values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function stdDev(values) {
  if (values.length < 2) return null;
  const avg = mean(values);
  const variance = values.reduce((sum, v) => sum + ((v - avg) ** 2), 0) / (values.length - 1);
  return variance >= 0 ? Math.sqrt(variance) : null;
}

function classifyCushion(adjustedCushion) {
  if (adjustedCushion === null) return {key: 'unknown', label: 'Unknown'};
  for (const band of CUSHION_BANDS) {
    if (adjustedCushion >= band.min && adjustedCushion < band.max) {
      return {key: band.key, label: band.label};
    }
  }
  return {key: 'unknown', label: 'Unknown'};
}

function hitRateFor(values, side, line) {
  if (!values.length || finite(line) === null) return null;
  let wins = 0;
  let decided = 0;
  for (const value of values) {
    if (value === line) continue;
    decided += 1;
    if (side === 'over' ? value > line : value < line) wins += 1;
  }
  return decided ? round(wins / decided, 4) : null;
}

function boundaryFrequency(values, line, tolerance = 1) {
  if (!values.length || finite(line) === null) return null;
  const near = values.filter(v => Math.abs(v - line) <= tolerance).length;
  return round(near / values.length, 4);
}

function outlierDependence(values) {
  if (values.length < 5) return {gap: null, trimmedMean: null, flag: false};
  const avg = mean(values);
  const med = median(values);
  const sorted = [...values].sort((a, b) => a - b);
  const trimCount = Math.max(1, Math.floor(values.length * 0.1));
  const trimmed = sorted.slice(trimCount, sorted.length - trimCount);
  const trimmedMean = trimmed.length ? mean(trimmed) : avg;
  const gap = avg - med;
  const flag = Math.abs(avg - trimmedMean) >= Math.max(0.5, Math.abs(avg) * 0.12);
  return {gap: round(gap, 2), trimmedMean: round(trimmedMean, 2), flag};
}

function runStressTests({projection, line, side, expectedMinutes = null, odds = null, phi = 0.12, options = {}}) {
  const cfg = {...DEFAULTS, ...options};
  const proj = finite(projection);
  const target = finite(line);
  if (proj === null || target === null || proj < 0) {
    return {scenarios: [], survived: 0, total: 0};
  }
  const numericOdds = finite(odds);
  const breakEven = numericOdds && numericOdds > 1 ? 1 / numericOdds : null;
  const threshold = Math.floor(target) + 1;
  const minutes = finite(expectedMinutes);
  const sign = side === 'over' ? -1 : 1;
  const hasMinutes = minutes !== null && minutes > 0;
  const minuteFactor = hasMinutes
    ? Math.max(0, (minutes + sign * cfg.minuteShock) / minutes)
    : 1 + sign * 0.15;
  const minuteLabel = hasMinutes
    ? (side === 'over' ? 'Five fewer minutes' : 'Five extra minutes')
    : (side === 'over' ? '15% fewer minutes' : '15% extra minutes');

  const scenarios = [
    {key: 'normal', label: 'Normal conditions', factor: 1},
    {key: 'minutes', label: minuteLabel, factor: minuteFactor},
    {key: 'rate', label: side === 'over' ? '10% lower production rate' : '10% higher production rate', factor: 1 + sign * cfg.rateShockRatio},
    {key: 'pace', label: side === 'over' ? 'Slower game pace' : 'Faster game pace', factor: 1 + sign * cfg.paceShockRatio},
    {key: 'role', label: side === 'over' ? 'Reduced role' : 'Expanded role', factor: 1 + sign * cfg.roleShockRatio},
  ].map(scenario => {
    const stressed = Math.max(0, proj * scenario.factor);
    const clearsLine = side === 'over' ? stressed > target : stressed < target;
    const isInteger = Number.isInteger(target);
    const overThreshold = Math.floor(target) + 1;
    const pOver = negativeBinomialProbabilityAtLeast(stressed, overThreshold, phi);
    const pPush = isInteger
      ? Math.max(0, negativeBinomialProbabilityAtLeast(stressed, target, phi) - pOver)
      : 0;
    const pUnder = Math.max(0, 1 - pOver - pPush);
    const stressedProb = side === 'over' ? pOver : pUnder;
    const nonPushMass = Math.max(0, 1 - pPush);
    const conditionalWinProb = nonPushMass > 0 ? stressedProb / nonPushMass : 0;
    const clearsBreakEven = breakEven === null ? true : (conditionalWinProb > breakEven);
    const pass = clearsLine && clearsBreakEven;
    return {
      key: scenario.key,
      label: scenario.label,
      projection: round(stressed, 2),
      stressedProbability: round(stressedProb, 4),
      pushProbability: round(pPush, 4),
      clearsLine,
      clearsBreakEven,
      pass,
    };
  });

  const survived = scenarios.filter(s => s.pass).length;
  return {scenarios, survived, total: scenarios.length};
}

function evaluatePredictionRobustness({
  side,
  line,
  projection,
  history = [],
  expectedMinutes = null,
  stdDevOverride = null,
  odds = null,
  modelProbability = null,
  marketProbability = null,
  phi = 0.12,
  options = {},
} = {}) {
  const cfg = {...DEFAULTS, ...options};
  const normalizedSide = String(side || '').trim().toLowerCase();
  if (normalizedSide !== 'over' && normalizedSide !== 'under') {
    throw new Error('side must be "over" or "under"');
  }
  const proj = finite(projection);
  const target = finite(line);
  if (proj === null || target === null) {
    throw new Error('projection and line must be finite numbers');
  }
  if (proj < 0) {
    throw new Error('projection must be non-negative');
  }

  const values = (Array.isArray(history) ? history : [])
    .map(v => (typeof v === 'object' && v !== null ? finite(v.value) : finite(v)))
    .filter(v => v !== null && v >= 0);

  const histMean = mean(values);
  const histMedian = median(values);
  const histStd = finite(stdDevOverride) ?? stdDev(values);
  const safeStd = histStd !== null && histStd > 0 ? histStd : null;

  const rawCushion = normalizedSide === 'over' ? proj - target : target - proj;
  const adjustedCushion = safeStd !== null ? rawCushion / safeStd : null;
  const band = classifyCushion(adjustedCushion);

  const hitRateAll = hitRateFor(values, normalizedSide, target);
  const hitRateLast5 = hitRateFor(values.slice(-5), normalizedSide, target);
  const hitRateLast10 = hitRateFor(values.slice(-10), normalizedSide, target);
  const hitRateLast20 = hitRateFor(values.slice(-20), normalizedSide, target);
  const nearLineFreq = boundaryFrequency(values.slice(-20), target, 1);
  const outliers = outlierDependence(values.slice(-20));
  const stress = runStressTests({projection: proj, line: target, side: normalizedSide, expectedMinutes, odds, phi, options: cfg});

  const numericOdds = finite(odds);
  const breakEvenProb = numericOdds && numericOdds > 1 ? 1 / numericOdds : null;
  const mProb = finite(modelProbability);
  const mktProb = finite(marketProbability);
  if (mProb !== null && (mProb < 0 || mProb > 1)) {
    throw new Error('modelProbability must be between 0 and 1');
  }
  if (mktProb !== null && (mktProb < 0 || mktProb > 1)) {
    throw new Error('marketProbability must be between 0 and 1');
  }
  const expectedValue = mProb !== null && numericOdds && numericOdds > 1 ? mProb * numericOdds - 1 : null;
  const modelMarketGap = mProb !== null && mktProb !== null ? Math.abs(mProb - mktProb) : null;

  const reasons = [];
  let decision = 'CONSIDER';

  if (numericOdds === null || !(numericOdds > 1) || mProb === null || values.length === 0) {
    decision = 'FORECAST_ONLY';
    reasons.push('Requires live odds, model probability, and historical observations before recommending.');
  } else if (rawCushion <= 0) {
    decision = 'PASS';
    reasons.push('Projection does not clear the market line.');
  } else if (adjustedCushion !== null && adjustedCushion < cfg.minAdjustedCushion) {
    decision = 'PASS';
    reasons.push('Volatility-adjusted cushion is very fragile.');
  }
  if (expectedValue !== null && expectedValue <= 0) {
    decision = 'PASS';
    reasons.push('Available odds do not provide positive expected value.');
  }
  if (stress.total > 0 && stress.survived < cfg.minStressSurvived && decision === 'CONSIDER') {
    decision = 'PASS';
    reasons.push(`Only survived ${stress.survived} of ${stress.total} stress-test scenarios.`);
  }
  if (modelMarketGap !== null && modelMarketGap >= cfg.extremeModelMarketGap) {
    decision = 'RECHECK';
    reasons.push('Large model-vs-market disagreement; verify lineup, role, and injury inputs.');
  } else if (adjustedCushion !== null && adjustedCushion >= cfg.extremeAdjustedCushion && (hitRateLast20 === null || hitRateLast20 < 0.6)) {
    decision = 'RECHECK';
    reasons.push('Unusually large cushion without strong recent hit-rate support.');
  }
  if (outliers.flag) {
    reasons.push('Mean may be skewed by outlier games.');
  }

  return {
    side: normalizedSide,
    line: target,
    projection: round(proj, 2),
    rawCushion: round(rawCushion, 2),
    stdDev: round(safeStd, 2),
    adjustedCushion: round(adjustedCushion, 2),
    classification: band.key,
    classificationLabel: band.label,
    historyGames: values.length,
    mean: round(histMean, 2),
    median: round(histMedian, 2),
    hitRates: {
      last5: hitRateLast5,
      last10: hitRateLast10,
      last20: hitRateLast20,
      all: hitRateAll,
    },
    boundaryFrequency: nearLineFreq,
    outlierDependence: outliers,
    stressTest: stress,
    odds: numericOdds,
    breakEvenProb: round(breakEvenProb, 4),
    expectedValue: round(expectedValue, 4),
    modelMarketGap: round(modelMarketGap, 4),
    decision,
    reasons,
  };
}

function calculatePushAwareEv({conditionalWinProb, pushProb = 0, odds}) {
  const win = finite(conditionalWinProb);
  const push = finite(pushProb);
  const price = finite(odds);
  if (win === null || push === null || price === null || !(price > 1)) return null;
  if (win < 0 || win > 1 || push < 0 || push > 1) return null;
  if (push === 1) return 0;
  return round((1 - push) * (win * price - 1), 4);
}

module.exports = {
  CUSHION_BANDS,
  DEFAULTS,
  calculatePushAwareEv,
  classifyCushion,
  evaluatePredictionRobustness,
  runStressTests,
};
