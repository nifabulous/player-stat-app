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

// Which row of one capture stands for the market. A capture holds many alternate lines in no useful order, so take the
// line of the pick while it is still offered, and otherwise the main line, which is the one priced closest to even.
// Rows without a line and a price for both sides are skipped: a one-sided ladder price carries a larger margin than
// the two-way price of the same line, so comparing the two would look like a price move.
function closingQuote(rows, line = null) {
  const priced = rows.filter(row => Number.isFinite(row.line))
    .map(row => ({row, fair: normalizeTwoWayOdds(row.overOdds, row.underOdds)})).filter(quote => quote.fair);
  const distance = quote => Math.abs(quote.fair.overProbability - 0.5);
  return priced.find(quote => quote.row.line === line)
    ?? priced.sort((a, b) => distance(a) - distance(b) || a.row.line - b.row.line)[0] ?? null;
}

function normalizeThreeWayOdds(homeOdds, drawOdds, awayOdds) {
  const home = decimalProbability(homeOdds);
  const draw = decimalProbability(drawOdds);
  const away = decimalProbability(awayOdds);
  if (home === null || draw === null || away === null) return null;
  const total = home + draw + away;
  if (!(total > 0)) return null;
  return {
    homeProbability: round(home / total),
    drawProbability: round(draw / total),
    awayProbability: round(away / total),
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

function marketEdge({modelProbability, pushProbability = 0, odds, fairImpliedProbability = null, line = null, estimate = null, capturedAt = null, cutoffAt = null, maxAgeHours = 36} = {}) {
  const stale = marketFreshness({capturedAt, cutoffAt, maxAgeHours}).stale;
  const model = finite(modelProbability);
  const push = Math.min(0.9999, Math.max(0, finite(pushProbability) || 0));
  const price = finite(odds);
  if (stale || model === null || price === null || price <= 1) {
    return {impliedProbability: null, edge: null, expectedValue: null, stale};
  }
  const decisionProbability = push > 0 ? model / (1 - push) : model;
  const implied = finite(fairImpliedProbability) ?? (1 / price);
  return {
    impliedProbability: round(implied),
    edge: round(decisionProbability - implied),
    expectedValue: round(model * price + push - 1),
    stale,
    line: finite(line),
    estimate: finite(estimate),
  };
}

module.exports = {closingQuote, normalizeTwoWayOdds, normalizeThreeWayOdds, marketEdge, marketFreshness};

