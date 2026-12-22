'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {evaluateValidationCohort} = require('../server/nba-cohort-tracker');
const {buildNbaRecoveryReport} = require('../server/nba-recovery-report');

function makeEntry(day, idx, overrides = {}) {
  return {
    selectionId: `sel-${day}-${idx}`,
    gameId: `g-${day}-${idx}`,
    playerId: `p-${idx}`,
    market: 'points',
    line: 20.5,
    odds: 2.0,
    modelProbability: 0.65,
    marketProbability: 0.50,
    scheduledAt: `2026-11-${String(day).padStart(2, '0')}T23:00:00.000Z`,
    capturedAt: `2026-11-${String(day).padStart(2, '0')}T20:00:00.000Z`,
    generatedAt: `2026-11-${String(day).padStart(2, '0')}T21:00:00.000Z`,
    product: 'standalone',
    result: idx % 3 === 0 ? 'loss' : 'win',
    ...overrides,
  };
}

test('separates standalone, sgm, and unspecified cohorts and excludes quarantined entries', () => {
  const entries = [
    makeEntry(1, 1, {product: 'standalone', result: 'win'}),
    makeEntry(2, 2, {product: 'sgm', result: 'loss'}),
    makeEntry(3, 3, {product: 'unspecified', result: 'win'}),
    makeEntry(4, 4, {product: 'standalone', result: 'win', quarantined: true}),
    makeEntry(5, 5, {selectionId: 'q-5', product: 'standalone', result: 'win'}),
  ];

  const report = evaluateValidationCohort(entries, {
    quarantinedKeys: new Set(['q-5']),
    targetGameDays: 30,
  });

  assert.equal(report.shadowOnly, true);
  assert.equal(report.totalInput, 5);
  assert.equal(report.validCount, 3);
  assert.equal(report.quarantinedExcludedCount, 2);
  assert.equal(report.byProduct.standalone.selections, 1);
  assert.equal(report.byProduct.sgm.selections, 1);
  assert.equal(report.byProduct.unspecified.selections, 1);
  assert.equal(report.standaloneReadyForPromotion, false);
  assert.ok(report.byProduct.standalone.blockingReasons.includes('insufficient-game-days'));
});

test('passes promotion gate only when standalone meets all 30-day criteria', () => {
  const entries = [];
  for (let day = 1; day <= 30; day += 1) {
    entries.push(makeEntry(day, day, {
      product: 'standalone',
      odds: 2.0,
      modelProbability: 0.66,
      marketProbability: 0.50,
      result: day % 3 === 0 ? 'loss' : 'win',
    }));
  }

  const report = evaluateValidationCohort(entries, {targetGameDays: 30, maxCalibrationGapPp: 3});
  const s = report.byProduct.standalone;
  assert.equal(s.validGameDays, 30);
  assert.equal(s.calibrationGameDays, 30);
  assert.equal(s.commonPricedGameDays, 30);
  assert.equal(s.remainingGameDays, 0);
  assert.ok(s.calibrationGapPp < 3, `gap=${s.calibrationGapPp}`);
  assert.ok(s.modelBrier < s.bookmakerBrier);
  assert.ok(s.roiClusteredLower > 0);
  assert.equal(s.readyForPromotion, true);
  assert.equal(report.standaloneReadyForPromotion, true);

  const sgmOnly = evaluateValidationCohort(entries.map(e => ({...e, product: 'sgm'})), {targetGameDays: 30});
  assert.equal(sgmOnly.byProduct.sgm.readyForPromotion, false);
  assert.ok(sgmOnly.byProduct.sgm.blockingReasons.includes('not-verified-standalone'));
});

test('blocks promotion when 30 graded days contain only one calibration/common-priced row', () => {
  const entries = [];
  for (let day = 1; day <= 30; day += 1) {
    entries.push(makeEntry(day, day, {
      line: day === 1 ? 20.5 : 20, // integer lines cannot enter calibration/Brier subset
      marketProbability: day === 1 ? 0.50 : null,
      result: day % 3 === 0 ? 'loss' : 'win',
      modelProbability: 0.66,
    }));
  }

  const report = evaluateValidationCohort(entries, {targetGameDays: 30, maxCalibrationGapPp: 3});
  const s = report.byProduct.standalone;
  assert.equal(s.validGameDays, 30);
  assert.equal(s.calibrationSample, 1);
  assert.equal(s.commonPricedSample, 1);
  assert.equal(s.readyForPromotion, false);
  assert.ok(s.blockingReasons.includes('insufficient-calibration-sample'));
  assert.ok(s.blockingReasons.includes('insufficient-common-priced-sample'));
});

test('excludes missing, invalid, or post-asOf scheduled, prediction, quote, and observed outcomes from cohort metrics', () => {
  const report = evaluateValidationCohort([
    makeEntry(1, 1, {observedAt: '2026-11-02T03:00:00.000Z'}),
    makeEntry(2, 2, {observedAt: '2026-11-15T03:00:00.000Z'}), // observed after asOf
    makeEntry(3, 4), // missing observedAt fails closed when asOf is supplied
    makeEntry(3, 5, {generatedAt: '2026-11-06T00:00:00.000Z', observedAt: '2026-11-04T03:00:00.000Z'}), // generated after asOf
    makeEntry(3, 6, {capturedAt: '2026-11-06T00:00:00.000Z', observedAt: '2026-11-04T03:00:00.000Z'}), // captured after asOf
    makeEntry(10, 3, {observedAt: '2026-11-11T03:00:00.000Z'}), // scheduled after asOf
    makeEntry(4, 7, {capturedAt: '2026-11-04T22:00:00.000Z', generatedAt: '2026-11-04T23:30:00.000Z', scheduledAt: '2026-11-04T23:00:00.000Z', observedAt: '2026-11-04T23:55:00.000Z'}), // post-tipoff prediction
  ], {asOf: '2026-11-05T00:00:00.000Z', targetGameDays: 30});

  assert.equal(report.validCount, 1);
  assert.equal(report.futureExcludedCount, 5);
  assert.equal(report.quarantinedExcludedCount, 1);
});

test('buildNbaRecoveryReport propagates ledger quarantines and asOf into cohort', () => {
  const report = buildNbaRecoveryReport({}, {
    season: '2026/27',
    asOf: '2026-11-05T00:00:00.000Z',
    auditLedgerFn: () => ({
      total: 3,
      valid: 2,
      quarantinedCount: 1,
      lockedAtChecked: false,
      byReason: {'imported-after-cutoff': 1},
      quarantined: [{id: 'q-1', gameId: 'g-1-1', playerId: 'p-1', market: 'points'}],
    }),
    identityReportFn: () => ({
      duplicateTeams: [], duplicateGames: [], quarantinedGames: [], duplicatePlayers: [],
    }),
    zeroMinuteFn: () => ({count: 0, misses: []}),
    loadPerformanceFn: () => ({
      entries: [
        makeEntry(1, 1, {id: 'q-1', selectionId: 'q-1', observedAt: '2026-11-02T03:00:00.000Z'}),
        makeEntry(2, 2, {observedAt: '2026-11-03T03:00:00.000Z'}),
        makeEntry(10, 3, {observedAt: '2026-11-11T03:00:00.000Z'}), // scheduled after asOf
      ],
    }),
  });

  assert.equal(report.ledgerSequence.quarantinedCount, 1);
  assert.equal(report.cohort.quarantinedExcludedCount, 1);
  assert.equal(report.cohort.futureExcludedCount, 1);
  assert.equal(report.cohort.validCount, 1);
});
