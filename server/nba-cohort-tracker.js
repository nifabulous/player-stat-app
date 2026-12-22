'use strict';

// Phase 5 prospective paper validation cohort tracker.
// Separates standalone, sgm, and unspecified quotes, excludes quarantined
// ledger rows and post-asOf entries, and enforces explicit promotion gates
// (30+ valid game days across graded, calibration, and common-priced cohorts,
// calibration gap < 3pp, Brier better than bookmaker on common subset, and
// positive game-clustered ROI lower bound on verified standalone quotes).

const {clusteredMean} = require('./pick-evidence');
const {parseStrictUtcMs} = require('./ledger-sequence');

const PRODUCTS = Object.freeze(['standalone', 'sgm', 'unspecified']);
const DEFAULT_TARGET_GAME_DAYS = 30;
const DEFAULT_MAX_CALIBRATION_GAP_PP = 3;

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

function mean(values) {
  return values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
}

function returnOf(entry) {
  if (entry.result === 'win') return entry.odds - 1;
  if (entry.result === 'loss') return -1;
  return 0;
}

function normalizeProduct(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'standalone') return 'standalone';
  if (raw === 'sgm') return 'sgm';
  return 'unspecified';
}

function countUniqueGameDays(entries) {
  const days = new Set();
  for (const e of entries) {
    const ms = parseStrictUtcMs(e.scheduledAt);
    if (Number.isFinite(ms)) days.add(new Date(ms).toISOString().slice(0, 10));
  }
  return days.size;
}

function evaluateProductCohort(entries, {
  product,
  targetGameDays = DEFAULT_TARGET_GAME_DAYS,
  minCalibrationSample = targetGameDays,
  maxCalibrationGapPp = DEFAULT_MAX_CALIBRATION_GAP_PP,
} = {}) {
  const graded = entries.filter(e => e.result === 'win' || e.result === 'loss' || e.result === 'push');
  const decided = entries.filter(e => e.result === 'win' || e.result === 'loss');
  const halfPointDecided = decided.filter(e => {
    const line = finite(e.line);
    const p = finite(e.modelProbability);
    return line !== null && !Number.isInteger(line) && p !== null && p >= 0 && p <= 1;
  });
  const commonPriced = halfPointDecided.filter(e => {
    const mp = finite(e.marketProbability);
    return mp !== null && mp >= 0 && mp <= 1;
  });

  const validGameDays = countUniqueGameDays(graded);
  const calibrationGameDays = countUniqueGameDays(halfPointDecided);
  const commonPricedGameDays = countUniqueGameDays(commonPriced);

  const profit = graded.reduce((sum, e) => sum + returnOf(e), 0);
  const roi = graded.length ? profit / graded.length : null;
  const spread = clusteredMean(graded.map(e => ({cluster: e.gameId, value: returnOf(e)})), 1);

  const predictedMean = mean(halfPointDecided.map(e => finite(e.modelProbability)));
  const observedMean = mean(halfPointDecided.map(e => (e.result === 'win' ? 1 : 0)));
  const calibrationGapPp = predictedMean !== null && observedMean !== null
    ? Math.abs(predictedMean - observedMean) * 100
    : null;

  const modelBrier = mean(commonPriced.map(e => (finite(e.modelProbability) - (e.result === 'win' ? 1 : 0)) ** 2));
  const bookmakerBrier = mean(commonPriced.map(e => (finite(e.marketProbability) - (e.result === 'win' ? 1 : 0)) ** 2));

  const blockingReasons = [];
  if (product !== 'standalone') blockingReasons.push('not-verified-standalone');
  if (validGameDays < targetGameDays) blockingReasons.push('insufficient-game-days');
  if (halfPointDecided.length < minCalibrationSample || calibrationGameDays < targetGameDays) {
    blockingReasons.push('insufficient-calibration-sample');
  }
  if (commonPriced.length < minCalibrationSample || commonPricedGameDays < targetGameDays) {
    blockingReasons.push('insufficient-common-priced-sample');
  }
  if (calibrationGapPp === null || calibrationGapPp >= maxCalibrationGapPp) blockingReasons.push('calibration-gap-above-target');
  if (modelBrier === null || bookmakerBrier === null || modelBrier >= bookmakerBrier) blockingReasons.push('brier-not-better-than-bookmaker');
  if (spread.lower === null || spread.lower <= 0) blockingReasons.push('roi-lower-bound-not-positive');

  return {
    product,
    selections: entries.length,
    graded: graded.length,
    decided: decided.length,
    wins: entries.filter(e => e.result === 'win').length,
    losses: entries.filter(e => e.result === 'loss').length,
    pushes: entries.filter(e => e.result === 'push').length,
    validGameDays,
    calibrationGameDays,
    commonPricedGameDays,
    targetGameDays,
    minCalibrationSample,
    remainingGameDays: Math.max(0, targetGameDays - validGameDays),
    profit: round(profit),
    roi: round(roi),
    roiClusteredLower: round(spread.lower),
    calibrationSample: halfPointDecided.length,
    predictedMean: round(predictedMean),
    observedMean: round(observedMean),
    calibrationGapPp: round(calibrationGapPp, 2),
    commonPricedSample: commonPriced.length,
    modelBrier: round(modelBrier),
    bookmakerBrier: round(bookmakerBrier),
    readyForPromotion: blockingReasons.length === 0,
    blockingReasons,
  };
}

function buildQuarantinedKeys(quarantinedRows = []) {
  const keys = new Set();
  for (const row of Array.isArray(quarantinedRows) ? quarantinedRows : []) {
    if (!row) continue;
    if (row.id) keys.add(row.id);
    if (row.selectionId) keys.add(row.selectionId);
    if (row.gameId && row.playerId && row.market) {
      keys.add(`${row.gameId}|${row.playerId}|${row.market}`);
    }
  }
  return keys;
}

function evaluateValidationCohort(entries = [], {
  quarantinedKeys = new Set(),
  asOf = null,
  targetGameDays = DEFAULT_TARGET_GAME_DAYS,
  minCalibrationSample = targetGameDays,
  maxCalibrationGapPp = DEFAULT_MAX_CALIBRATION_GAP_PP,
} = {}) {
  const cutoffMs = asOf === null || asOf === undefined ? null : parseStrictUtcMs(asOf);
  if (cutoffMs !== null && !Number.isFinite(cutoffMs)) {
    throw new Error('asOf must be a valid ISO timestamp');
  }

  const excluded = [];
  const valid = [];
  let futureExcludedCount = 0;
  const quarantinedSet = quarantinedKeys instanceof Set ? quarantinedKeys : new Set(quarantinedKeys || []);

  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry) continue;
    const compositeKey = `${entry.gameId}|${entry.playerId ?? ''}|${entry.market}`;
    const key = entry.selectionId || entry.id || compositeKey;
    if (
      entry.quarantined === true
      || quarantinedSet.has(key)
      || (entry.selectionId && quarantinedSet.has(entry.selectionId))
      || (entry.id && quarantinedSet.has(entry.id))
      || quarantinedSet.has(compositeKey)
    ) {
      excluded.push({key, reason: 'ledger-quarantined'});
      continue;
    }
    if (cutoffMs !== null) {
      const scheduledMs = parseStrictUtcMs(entry.scheduledAt);
      if (!Number.isFinite(scheduledMs) || scheduledMs > cutoffMs) {
        futureExcludedCount += 1;
        excluded.push({key, reason: 'after-asOf-scheduled'});
        continue;
      }
      const generatedMs = parseStrictUtcMs(entry.generatedAt);
      if (!Number.isFinite(generatedMs) || generatedMs > cutoffMs) {
        futureExcludedCount += 1;
        excluded.push({key, reason: Number.isFinite(generatedMs) ? 'after-asOf-generated' : 'missing-or-invalid-generatedAt'});
        continue;
      }
      const capturedMs = parseStrictUtcMs(entry.capturedAt);
      if (!Number.isFinite(capturedMs) || capturedMs > cutoffMs) {
        futureExcludedCount += 1;
        excluded.push({key, reason: Number.isFinite(capturedMs) ? 'after-asOf-captured' : 'missing-or-invalid-capturedAt'});
        continue;
      }
      const observedMs = parseStrictUtcMs(entry.observedAt);
      if (!Number.isFinite(observedMs) || observedMs > cutoffMs) {
        futureExcludedCount += 1;
        excluded.push({key, reason: Number.isFinite(observedMs) ? 'after-asOf-observed' : 'missing-or-invalid-observedAt'});
        continue;
      }
      if (capturedMs > generatedMs || generatedMs >= scheduledMs || capturedMs >= scheduledMs) {
        excluded.push({key, reason: 'ledger-quarantined'});
        continue;
      }
    }
    const odds = finite(entry.odds);
    if (odds === null || odds <= 1) {
      excluded.push({key, reason: 'invalid-odds'});
      continue;
    }
    valid.push({
      ...entry,
      odds,
      product: normalizeProduct(entry.product),
    });
  }

  const byProduct = {};
  for (const product of PRODUCTS) {
    byProduct[product] = evaluateProductCohort(
      valid.filter(e => e.product === product),
      {product, targetGameDays, minCalibrationSample, maxCalibrationGapPp},
    );
  }

  return {
    shadowOnly: true,
    asOf: cutoffMs !== null ? new Date(cutoffMs).toISOString() : null,
    totalInput: Array.isArray(entries) ? entries.length : 0,
    validCount: valid.length,
    quarantinedExcludedCount: excluded.filter(e => e.reason === 'ledger-quarantined').length,
    futureExcludedCount,
    targetGameDays,
    minCalibrationSample,
    maxCalibrationGapPp,
    byProduct,
    standaloneReadyForPromotion: byProduct.standalone.readyForPromotion,
  };
}

module.exports = {
  DEFAULT_MAX_CALIBRATION_GAP_PP,
  DEFAULT_TARGET_GAME_DAYS,
  PRODUCTS,
  buildQuarantinedKeys,
  evaluateProductCohort,
  evaluateValidationCohort,
};
