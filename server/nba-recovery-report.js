'use strict';

// Read-only NBA Recovery Plan readiness report.
// Aggregates ledger timestamp-sequence quarantine counts, basketball identity
// duplicates, zero-minute-played misses, and Phase 5 product-separated paper
// validation cohort readiness without mutating database state.

const {auditSelectionLedgerSequences} = require('./ledger-sequence');
const {buildBasketballIdentityReport} = require('./basketball/identity-reconcile');
const {findZeroMinutePlayedMisses} = require('./availability-states');
const {loadPerformance} = require('./performance-report');
const {evaluateValidationCohort} = require('./nba-cohort-tracker');

function buildNbaRecoveryReport(db, {
  season = '2026/27',
  asOf = null,
  targetGameDays = 30,
  maxCalibrationGapPp = 3,
} = {}) {
  const effectiveAsOf = asOf || new Date().toISOString();
  const ledger = auditSelectionLedgerSequences(db, {season});
  const identity = buildBasketballIdentityReport(db, {league: 'NBA'});
  const zeroMinute = findZeroMinutePlayedMisses(db, {season, asOf: effectiveAsOf});
  const performance = loadPerformance(db, season);
  const cohort = evaluateValidationCohort(performance.entries || [], {
    targetGameDays,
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
