'use strict';

// Read-only NBA Recovery Plan readiness report.
// Aggregates ledger timestamp-sequence quarantine counts, basketball identity
// duplicates, zero-minute-played misses, and Phase 5 product-separated paper
// validation cohort readiness without mutating database state.
// Enriches performance entries with `player_predictions.actual_recorded_at`
// as `observedAt` so cohort filtering enforces strict point-in-time bounds.

const {auditSelectionLedgerSequences} = require('./ledger-sequence');
const {buildBasketballIdentityReport} = require('./basketball/identity-reconcile');
const {findZeroMinutePlayedMisses} = require('./availability-states');
const {loadPerformance} = require('./performance-report');
const {buildQuarantinedKeys, evaluateValidationCohort} = require('./nba-cohort-tracker');

const ID_BATCH = 200;

function loadObservedAtMap(db, predictionIds = []) {
  const map = new Map();
  if (!db || typeof db.prepare !== 'function') return map;
  const unique = [...new Set(predictionIds.filter(Boolean))];
  for (let i = 0; i < unique.length; i += ID_BATCH) {
    const batch = unique.slice(i, i + ID_BATCH);
    const marks = batch.map(() => '?').join(',');
    const rows = db.prepare(`SELECT id, actual_recorded_at AS observedAt
      FROM player_predictions WHERE id IN (${marks})`).all(...batch);
    for (const row of rows) {
      if (row.observedAt) map.set(row.id, row.observedAt);
    }
  }
  return map;
}

function buildNbaRecoveryReport(db, {
  season = '2026/27',
  asOf = null,
  targetGameDays = 30,
  minCalibrationSample = targetGameDays,
  maxCalibrationGapPp = 3,
  auditLedgerFn = auditSelectionLedgerSequences,
  identityReportFn = buildBasketballIdentityReport,
  zeroMinuteFn = findZeroMinutePlayedMisses,
  loadPerformanceFn = loadPerformance,
} = {}) {
  const effectiveAsOf = asOf || new Date().toISOString();
  const ledger = auditLedgerFn(db, {season});
  const identity = identityReportFn(db, {league: 'NBA'});
  const zeroMinute = zeroMinuteFn(db, {season, asOf: effectiveAsOf});
  const performance = loadPerformanceFn(db, season);
  const rawEntries = performance.entries || [];
  const observedMap = loadObservedAtMap(db, rawEntries.map(e => e.predictionId));
  const entries = rawEntries.map(e => (e.observedAt ? e : {
    ...e,
    observedAt: e.predictionId ? (observedMap.get(e.predictionId) ?? null) : null,
  }));
  const quarantinedKeys = buildQuarantinedKeys(ledger.quarantined || []);
  const cohort = evaluateValidationCohort(entries, {
    quarantinedKeys,
    asOf: effectiveAsOf,
    targetGameDays,
    minCalibrationSample,
    maxCalibrationGapPp,
  });

  return {
    season,
    asOf: effectiveAsOf,
    ledgerSequence: {
      total: ledger.total,
      valid: ledger.valid,
      quarantinedCount: ledger.quarantinedCount,
      lockedAtChecked: ledger.lockedAtChecked,
      byReason: ledger.byReason,
    },
    identity: {
      duplicateTeams: identity.duplicateTeams.length,
      duplicateGames: identity.duplicateGames.length,
      quarantinedGames: identity.quarantinedGames.length,
      duplicatePlayers: identity.duplicatePlayers.length,
    },
    availability: {
      zeroMinutePlayedMissCount: zeroMinute.count,
    },
    cohort,
  };
}

module.exports = {buildNbaRecoveryReport};
