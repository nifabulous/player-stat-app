'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {evaluateValidationCohort} = require('../server/nba-cohort-tracker');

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
    // 2 wins, 1 loss pattern -> 66.7% hit rate vs 0.65 model probability (1.67pp gap < 3pp)
    // and at odds 2.0, every day has positive expected ROI.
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
  assert.equal(s.remainingGameDays, 0);
  assert.ok(s.calibrationGapPp < 3, `gap=${s.calibrationGapPp}`);
  assert.ok(s.modelBrier < s.bookmakerBrier);
  assert.ok(s.roiClusteredLower > 0);
  assert.equal(s.readyForPromotion, true);
  assert.equal(report.standaloneReadyForPromotion, true);
  // SGM must never be promoted even with identical inputs
  const sgmOnly = evaluateValidationCohort(entries.map(e => ({...e, product: 'sgm'})), {targetGameDays: 30});
  assert.equal(sgmOnly.byProduct.sgm.readyForPromotion, false);
  assert.ok(sgmOnly.byProduct.sgm.blockingReasons.includes('not-verified-standalone'));
});
