'use strict';

// Read-only NBA Recovery Plan readiness report.
// Aggregates ledger timestamp-sequence quarantine counts, basketball identity
// duplicates, zero-minute-played misses, and Phase 5 product-separated paper
// validation cohort readiness without mutating database state.
// Note: `loadPerformance` entries do not persist a separate outcome `observedAt`
// timestamp, so cohort point-in-time filtering bounds entries by `scheduledAt <= asOf`
// (and `observedAt <= asOf` when present).

const {auditSelectionLedgerSequences} = require('./ledger-sequence');
const {buildBasketballIdentityReport} = require('./basketball/identity-reconcile');
const {findZeroMinutePlayedMisses} = require('./availability-states');
const {loadPerformance} = require('./performance-report');
const {buildQuarantinedKeys, evaluateValidationCohort} = require('./nba-cohort-tracker');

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
  const quarantinedKeys = buildQuarantinedKeys(ledger.quarantined || []);
  const cohort = evaluateValidationCohort(performance.entries || [], {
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
