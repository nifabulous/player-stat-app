'use strict';

// Alternate Line Intelligence Engine.
// Evaluates every genuinely offered line on a player's market ladder through
// the shared Prediction Robustness Engine (volatility-adjusted cushion, L5/L10/L20
// hit rates, median, boundary frequency, outlier dependence, probability-based
// 5-scenario stress testing, and both-extremes guards).
// Never invents odds or prices. Never forces a minimum recommendation count.

const {calculatePushAwareEv, evaluatePredictionRobustness} = require('./prediction-robustness');
const {negativeBinomialProbabilityAtLeast} = require('./specialist-distributions');

const DEFAULT_MAX_QUOTE_AGE_HOURS = 24;

function validateQuote(quote, {asOf = null, scheduledAt = null, maxAgeHours = DEFAULT_MAX_QUOTE_AGE_HOURS} = {}) {
  const reasons = [];
  if (!quote || typeof quote !== 'object') return ['invalid-quote'];
  if (quote.stale === true) reasons.push('stale-quote');
  if (quote.suspended === true || quote.active === false || String(quote.status || '').trim().toLowerCase() === 'suspended') {
    reasons.push('suspended-quote');
  }
  if (quote.observed === false || quote.estimated === true) reasons.push('unobserved-quote');
  const line = finite(quote.line);
  if (line === null) reasons.push('missing-line');
  if (!quote.capturedAt) {
    reasons.push('missing-captured-at');
  } else {
    const capMs = Date.parse(quote.capturedAt);
    if (!Number.isFinite(capMs)) {
      reasons.push('invalid-captured-at');
    } else {
      const refMs = asOf ? Date.parse(asOf) : Date.now();
      if (capMs > refMs) reasons.push('future-quote');
      const ageHours = (refMs - capMs) / (60 * 60 * 1000);
      if (ageHours > maxAgeHours) reasons.push('expired-quote');
      if (scheduledAt) {
        const kickMs = Date.parse(scheduledAt);
        if (capMs >= kickMs) reasons.push('post-kickoff-quote');
      }
    }
  }
  return reasons;
}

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

function stripMargin(overOdds, underOdds) {
  const o = finite(overOdds);
  const u = finite(underOdds);
  if (!(o > 1 && u > 1)) return null;
  const invO = 1 / o;
  const invU = 1 / u;
  const sum = invO + invU;
  return {
    overProbability: round(invO / sum, 4),
    underProbability: round(invU / sum, 4),
    overroundPct: round((sum - 1) * 100, 2),
  };
}

function probabilityForLine({projection, line, side, probabilities = null, phi = 0.12}) {
  const target = finite(line);
  const proj = finite(projection);
  if (target === null || proj === null || proj < 0) return {winProb: null, pushProb: 0};
  const isInteger = Number.isInteger(target);
  const overThreshold = Math.floor(target) + 1;
  const directOver = probabilities && finite(probabilities[`p${overThreshold}Plus`]);
  const directPush = isInteger && probabilities && finite(probabilities[`p${target}Plus`]);

  const pOver = directOver !== null
    ? directOver
    : negativeBinomialProbabilityAtLeast(proj, overThreshold, phi);
  const pPush = isInteger
    ? Math.max(0, (directPush !== null ? directPush : negativeBinomialProbabilityAtLeast(proj, target, phi)) - pOver)
    : 0;
  const pUnder = Math.max(0, 1 - pOver - pPush);
  return {
    winProb: round(side === 'over' ? pOver : pUnder, 4),
    pushProb: round(pPush, 4),
  };
}

function evaluateSingleLine({
  line,
  side,
  odds,
  otherSideOdds = null,
  isPrimary = false,
  provider = null,
  product = null,
  capturedAt = null,
  projection,
  probabilities = null,
  history = [],
  expectedMinutes = null,
  phi = 0.12,
  options = {},
}) {
  const normalizedSide = String(side || '').trim().toLowerCase();
  if (normalizedSide !== 'over' && normalizedSide !== 'under') {
    throw new Error('side must be "over" or "under"');
  }
  const numericLine = finite(line);
  const numericOdds = finite(odds);
  if (numericLine === null || !(numericOdds > 1)) return null;

  const {winProb, pushProb} = probabilityForLine({projection, line: numericLine, side: normalizedSide, probabilities, phi});
  const nonPushMass = Math.max(0, 1 - pushProb);
  const conditionalProb = nonPushMass > 0 ? winProb / nonPushMass : 0;
  const market = otherSideOdds !== null
    ? stripMargin(normalizedSide === 'over' ? numericOdds : otherSideOdds, normalizedSide === 'under' ? numericOdds : otherSideOdds)
    : null;
  const marketProb = market
    ? (normalizedSide === 'over' ? market.overProbability : market.underProbability)
    : null;

  const robustness = evaluatePredictionRobustness({
    side: normalizedSide,
    line: numericLine,
    projection,
    history,
    expectedMinutes,
    odds: numericOdds,
    modelProbability: conditionalProb,
    marketProbability: marketProb,
    phi,
    options,
  });

  const expectedValue = round(calculatePushAwareEv({conditionalWinProb: conditionalProb, pushProb: pushProb, odds: numericOdds}), 4);
  const edge = marketProb !== null ? round(conditionalProb - marketProb, 4) : null;

  return {
    line: numericLine,
    side: normalizedSide,
    odds: numericOdds,
    isPrimary: Boolean(isPrimary),
    provider: provider ? String(provider).trim().toLowerCase() : null,
    product: product ? String(product).trim().toLowerCase() : null,
    capturedAt: capturedAt || null,
    modelProbability: round(conditionalProb, 4),
    pushProbability: pushProb,
    marketProbability: marketProb,
    overroundPct: market?.overroundPct ?? null,
    edge,
    expectedValue,
    robustness,
    decision: robustness.decision,
  };
}

function annotateStepComparisons(entries) {
  const byGroup = new Map();
  for (const entry of entries) {
    const key = `${entry.side}|${entry.provider || ''}|${entry.product || ''}`;
    if (!byGroup.has(key)) byGroup.set(key, []);
    byGroup.get(key).push(entry);
  }
  for (const group of byGroup.values()) {
    // Stricter -> safer order: Unders ascend (4.5 -> 5.5 -> 6.5); Overs descend (6.5 -> 5.5 -> 4.5).
    const side = group[0].side;
    const ordered = [...group].sort((a, b) => (side === 'under' ? a.line - b.line : b.line - a.line));
    let prev = null;
    for (const entry of ordered) {
      const breakEven = entry.odds > 1 ? 1 / entry.odds : null;
      const probAdv = breakEven !== null && entry.modelProbability !== null
        ? entry.modelProbability - breakEven
        : null;
      entry.stepComparison = {
        breakEvenProbability: round(breakEven, 4),
        probabilityAdvantage: round(probAdv, 4),
        previousLine: prev ? prev.line : null,
        additionalCoverage: prev && entry.modelProbability !== null && prev.modelProbability !== null
          ? round(entry.modelProbability - prev.modelProbability, 4)
          : null,
        breakEvenDelta: prev && breakEven !== null && prev.odds > 1
          ? round(breakEven - 1 / prev.odds, 4)
          : null,
        oddsDelta: prev ? round(entry.odds - prev.odds, 4) : null,
      };
      prev = entry;
    }
  }
}

function rankEvaluatedLines(a, b) {
  const decisionOrder = {CONSIDER: 0, RECHECK: 1, PASS: 2, FORECAST_ONLY: 3};
  const da = decisionOrder[a.decision] ?? 9;
  const db = decisionOrder[b.decision] ?? 9;
  if (da !== db) return da - db;
  if (a.robustness.stressTest.survived !== b.robustness.stressTest.survived) {
    return b.robustness.stressTest.survived - a.robustness.stressTest.survived;
  }
  const ca = a.robustness.adjustedCushion ?? -Infinity;
  const cb = b.robustness.adjustedCushion ?? -Infinity;
  if (ca !== cb) return cb - ca;
  return (b.expectedValue ?? -Infinity) - (a.expectedValue ?? -Infinity);
}

function evaluateAlternateLineLadder({
  playerId = null,
  playerName = null,
  market,
  projection,
  probabilities = null,
  history = [],
  expectedMinutes = null,
  phi = 0.12,
  quotes = [],
  asOf = null,
  scheduledAt = null,
  maxAgeHours = DEFAULT_MAX_QUOTE_AGE_HOURS,
  options = {},
} = {}) {
  const numericMaxAge = finite(maxAgeHours);
  if (numericMaxAge === null || numericMaxAge <= 0 || numericMaxAge > 168) {
    throw new Error('maxAgeHours must be between 1 and 168');
  }
  const proj = finite(projection);
  if (proj === null || proj < 0) {
    throw new Error('projection must be a non-negative finite number');
  }
  if (asOf !== null && !Number.isFinite(Date.parse(asOf))) {
    throw new Error('asOf must be a valid timestamp');
  }
  if (scheduledAt !== null && !Number.isFinite(Date.parse(scheduledAt))) {
    throw new Error('scheduledAt must be a valid timestamp');
  }
  const evaluated = [];
  const rejectedQuotes = [];
  for (const quote of Array.isArray(quotes) ? quotes : []) {
    if (!quote || typeof quote !== 'object') continue;
    const quoteIssues = validateQuote(quote, {asOf, scheduledAt, maxAgeHours: numericMaxAge});
    if (quoteIssues.length) {
      rejectedQuotes.push({line: finite(quote.line), provider: quote.provider || null, product: quote.product || null, capturedAt: quote.capturedAt || null, reasons: quoteIssues});
      continue;
    }
    const line = finite(quote.line);
    if (line === null) continue;
    const overOdds = finite(quote.overOdds);
    const underOdds = finite(quote.underOdds);
    if (overOdds !== null && overOdds > 1) {
      const entry = evaluateSingleLine({
        line,
        side: 'over',
        odds: overOdds,
        otherSideOdds: underOdds,
        isPrimary: quote.isPrimary,
        provider: quote.provider,
        product: quote.product,
        capturedAt: quote.capturedAt,
        projection: proj,
        probabilities,
        history,
        expectedMinutes,
        phi,
        options,
      });
      if (entry) evaluated.push(entry);
    }
    if (underOdds !== null && underOdds > 1) {
      const entry = evaluateSingleLine({
        line,
        side: 'under',
        odds: underOdds,
        otherSideOdds: overOdds,
        isPrimary: quote.isPrimary,
        provider: quote.provider,
        product: quote.product,
        capturedAt: quote.capturedAt,
        projection: proj,
        probabilities,
        history,
        expectedMinutes,
        phi,
        options,
      });
      if (entry) evaluated.push(entry);
    }
  }

  annotateStepComparisons(evaluated);
  evaluated.sort(rankEvaluatedLines);
  const qualifying = evaluated.filter(e => e.decision === 'CONSIDER');
  const rechecks = evaluated.filter(e => e.decision === 'RECHECK');

  return {
    playerId,
    playerName,
    market: market || null,
    projection: round(proj, 2),
    expectedMinutes: round(expectedMinutes, 2),
    totalLinesEvaluated: evaluated.length,
    qualifyingCount: qualifying.length,
    recheckCount: rechecks.length,
    rejectedQuoteCount: rejectedQuotes.length,
    rejectedQuotes,
    // Zero forced recommendations: best is null when nothing passes robustness.
    bestCandidate: qualifying.length ? qualifying[0] : null,
    qualifying,
    rechecks,
    allLines: evaluated,
  };
}

module.exports = {
  evaluateAlternateLineLadder,
  evaluateSingleLine,
  probabilityForLine,
  stripMargin,
};
