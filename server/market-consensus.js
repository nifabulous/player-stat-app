'use strict';

// Multi-bookmaker consensus engine (shadow-mode reference pricing).
// Removes each reference bookmaker's margin independently, computes the median
// fair probability while excluding the bookmaker being evaluated, measures
// cross-book disagreement, and compares both the target price and our model
// probability against that independent consensus.

const {calculatePushAwareEv} = require('./prediction-robustness');

const DEFAULT_MIN_REFERENCE_BOOKS = 3;
const DEFAULT_MAX_QUOTE_AGE_HOURS = 24;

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

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function stdDev(values) {
  if (values.length < 2) return null;
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function removeTwoWayMargin(overOdds, underOdds) {
  const o = finite(overOdds);
  const u = finite(underOdds);
  if (!(o > 1 && u > 1)) return null;
  const invO = 1 / o;
  const invU = 1 / u;
  const sum = invO + invU;
  return {
    overProbability: invO / sum,
    underProbability: invU / sum,
    overroundPct: (sum - 1) * 100,
  };
}

const STRICT_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

function parseStrictIsoUtcMs(value) {
  if (typeof value !== 'string') return NaN;
  const trimmed = value.trim();
  const match = STRICT_ISO_RE.exec(trimmed);
  if (!match) return NaN;
  const [, y, m, d, hh, mm, ss] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  const hour = Number(hh);
  const minute = Number(mm);
  const second = Number(ss);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return NaN;
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return NaN;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : NaN;
}

function isQuoteEligible({stale, suspended, observed} = {}) {
  return stale !== true && suspended !== true && observed !== false;
}

function normalizeProvider(name) {
  return String(name || '').trim().toLowerCase();
}

function computeMarketConsensus({
  quotes = [],
  side = 'over',
  line = null,
  pushProbability = null,
  targetProvider = null,
  targetOdds = null,
  targetCapturedAt = null,
  targetStale = false,
  targetSuspended = false,
  targetObserved = true,
  modelProbability = null,
  asOf = null,
  maxAgeHours = DEFAULT_MAX_QUOTE_AGE_HOURS,
  minReferenceBooks = DEFAULT_MIN_REFERENCE_BOOKS,
} = {}) {
  const normalizedSide = String(side ?? '').trim().toLowerCase();
  if (normalizedSide !== 'over' && normalizedSide !== 'under') {
    throw new Error('side must be "over" or "under"');
  }
  const exclude = normalizeProvider(targetProvider);
  const numericMaxAge = finite(maxAgeHours);
  if (numericMaxAge === null || numericMaxAge <= 0 || numericMaxAge > 168) {
    throw new Error('maxAgeHours must be between 1 and 168');
  }
  const maxAgeMs = numericMaxAge * 60 * 60 * 1000;
  const numericLine = finite(line);
  const isIntegerLine = numericLine !== null && Number.isInteger(numericLine);
  const rawPush = finite(pushProbability);
  if (rawPush !== null && (rawPush < 0 || rawPush >= 1)) {
    throw new Error('pushProbability must be between 0 (inclusive) and 1 (exclusive)');
  }
  const effectivePush = rawPush !== null
    ? rawPush
    : (numericLine !== null && !isIntegerLine ? 0 : null);
  const cutoffMs = parseStrictIsoUtcMs(asOf);
  if (!Number.isFinite(cutoffMs)) throw new Error('asOf must be a valid ISO timestamp');
  const byProvider = new Map();

  for (const quote of Array.isArray(quotes) ? quotes : []) {
    const provider = normalizeProvider(quote?.provider);
    if (!provider) continue;
    if (exclude && provider === exclude) continue;
    if (!isQuoteEligible(quote)) continue;
    const ts = parseStrictIsoUtcMs(quote?.capturedAt);
    if (!Number.isFinite(ts)) continue;
    if (ts > cutoffMs || cutoffMs - ts > maxAgeMs) continue;
    const fair = removeTwoWayMargin(quote?.overOdds, quote?.underOdds);
    if (!fair) continue;
    const fairProbability = normalizedSide === 'over' ? fair.overProbability : fair.underProbability;
    const existing = byProvider.get(provider);
    // Keep the newest valid quote per reference bookmaker.
    if (!existing || ts >= existing.capturedMs) {
      byProvider.set(provider, {
        provider,
        overOdds: finite(quote.overOdds),
        underOdds: finite(quote.underOdds),
        fairProbability: round(fairProbability, 4),
        rawFairProbability: fairProbability,
        overroundPct: round(fair.overroundPct, 2),
        capturedAt: new Date(ts).toISOString(),
        capturedMs: ts,
      });
    }
  }

  const references = [...byProvider.values()].sort((a, b) => a.provider.localeCompare(b.provider));
  const probs = references.map(r => r.rawFairProbability);
  const rawConsensus = median(probs);
  const consensusProbability = round(rawConsensus, 4);
  const minProbability = probs.length ? round(Math.min(...probs), 4) : null;
  const maxProbability = probs.length ? round(Math.max(...probs), 4) : null;
  const disagreementSpread = probs.length >= 2 ? round(Math.max(...probs) - Math.min(...probs), 4) : null;
  const disagreementStdDev = round(stdDev(probs), 4);
  const meetsMinBooks = references.length >= minReferenceBooks;

  const rawTargetPrice = finite(targetOdds);
  if (rawTargetPrice !== null && !exclude) {
    throw new Error('targetProvider is required when evaluating targetOdds');
  }
  const targetTs = parseStrictIsoUtcMs(targetCapturedAt);
  const targetEligible = isQuoteEligible({stale: targetStale, suspended: targetSuspended, observed: targetObserved});
  const targetValid = targetEligible && rawTargetPrice !== null && rawTargetPrice > 1
    && Number.isFinite(targetTs) && targetTs <= cutoffMs && cutoffMs - targetTs <= maxAgeMs;
  const targetPrice = targetValid ? rawTargetPrice : null;
  const breakEvenProbability = targetPrice !== null ? round(1 / targetPrice, 4) : null;
  const consensusEv = targetPrice !== null && rawConsensus !== null && effectivePush !== null
    ? round(calculatePushAwareEv({conditionalWinProb: rawConsensus, pushProb: effectivePush, odds: targetPrice}), 4)
    : null;
  const modelProb = finite(modelProbability);
  const modelVsConsensus = modelProb !== null && rawConsensus !== null
    ? round(modelProb - rawConsensus, 4)
    : null;

  return {
    shadowOnly: true,
    side: normalizedSide,
    line: numericLine,
    pushProbability: effectivePush,
    pushAware: effectivePush !== null,
    excludedProvider: exclude || null,
    referenceCount: references.length,
    minReferenceBooks,
    meetsMinBooks,
    consensusProbability,
    minProbability,
    maxProbability,
    disagreementSpread,
    disagreementStdDev,
    breakEvenProbability,
    consensusEv,
    modelVsConsensus,
    references: references.map(({rawFairProbability, capturedMs, ...rest}) => rest),
  };
}

module.exports = {
  DEFAULT_MIN_REFERENCE_BOOKS,
  computeMarketConsensus,
  removeTwoWayMargin,
};
