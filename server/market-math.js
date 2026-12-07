'use strict';

function finite(value) {
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function round(value, digits = 4) {
  const number = finite(value);
  if (number === null) return null;
  const factor = 10 ** digits;
  return Math.round(number * factor) / factor;
}

function decimalProbability(odds) {
  const value = finite(odds);
  return value && value > 1 ? 1 / value : null;
}

function normalizeTwoWayOdds(overOdds, underOdds) {
  const over = decimalProbability(overOdds);
  const under = decimalProbability(underOdds);
  if (over === null || under === null) return null;
  const total = over + under;
  if (!(total > 0)) return null;
  return {
    overProbability: round(over / total),
    underProbability: round(under / total),
    overround: round(total - 1),
  };
}

function marketFreshness({capturedAt = null, cutoffAt = null, maxAgeHours = 36} = {}) {
  if (!cutoffAt) return {stale: false, reason: null, ageHours: null};
  const capturedMs = Date.parse(capturedAt || '');
  const cutoffMs = Date.parse(cutoffAt || '');
  if (!Number.isFinite(capturedMs) || !Number.isFinite(cutoffMs)) return {stale: true, reason: 'missing-timestamp', ageHours: null};
  const ageHours = round((cutoffMs - capturedMs) / 3_600_000, 2);
  if (ageHours < 0) return {stale: true, reason: 'after-cutoff', ageHours};
  const maxAge = Number(maxAgeHours);
  if (Number.isFinite(maxAge) && maxAge >= 0 && ageHours > maxAge) return {stale: true, reason: 'too-old', ageHours};
  return {stale: false, reason: null, ageHours};
}

function marketEdge({modelProbability, odds, fairImpliedProbability = null, line = null, estimate = null, capturedAt = null, cutoffAt = null, maxAgeHours = 36} = {}) {
  const stale = marketFreshness({capturedAt, cutoffAt, maxAgeHours}).stale;
  const model = finite(modelProbability);
  const price = finite(odds);
  if (stale || model === null || price === null || price <= 1) {
    return {impliedProbability: null, edge: null, expectedValue: null, stale};
  }
  const implied = finite(fairImpliedProbability) ?? (1 / price);
  return {
    impliedProbability: round(implied),
    edge: round(model - implied),
    expectedValue: round(model * price - 1),
    stale,
    line: finite(line),
    estimate: finite(estimate),
  };
}

module.exports = {normalizeTwoWayOdds, marketEdge, marketFreshness};

