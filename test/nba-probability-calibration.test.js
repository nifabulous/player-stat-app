'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  applyCalibrationTriplet,
  evaluateCalibrators,
  fitIsotonicCalibrator,
  splitChronologically,
} = require('../server/nba-probability-calibration');

test('splits chronologically and blocks training outcomes observed after test start', () => {
  const rows = [
    {atMs: Date.parse('2026-12-01T00:00:00.000Z'), obsMs: Date.parse('2026-12-01T03:00:00.000Z'), p: 0.6, won: 1},
    {atMs: Date.parse('2026-12-02T00:00:00.000Z'), obsMs: Date.parse('2026-12-10T00:00:00.000Z'), p: 0.6, won: 0}, // leaks past test start
    {atMs: Date.parse('2026-12-03T00:00:00.000Z'), obsMs: Date.parse('2026-12-03T03:00:00.000Z'), p: 0.6, won: 1},
    {atMs: Date.parse('2026-12-04T00:00:00.000Z'), obsMs: Date.parse('2026-12-04T03:00:00.000Z'), p: 0.6, won: 0},
    {atMs: Date.parse('2026-12-05T00:00:00.000Z'), obsMs: Date.parse('2026-12-05T03:00:00.000Z'), p: 0.6, won: 1},
  ];
  const split = splitChronologically(rows, {trainRatio: 0.6, valRatio: 0.2});
  assert.equal(split.train.length, 2, 'training row observed after test start must be excluded');
  assert.equal(split.validation.length, 1);
  assert.equal(split.test.length, 1);
});

test('evaluates logistic, isotonic, and shrinkage calibrators against overconfident predictions', () => {
  // Synthetic overconfident series: predicts 0.65 when true rate is ~0.50.
  const observations = [];
  for (let i = 0; i < 100; i += 1) {
    const day = new Date(Date.parse('2026-10-01T00:00:00.000Z') + i * 86400000).toISOString();
    const obsDay = new Date(Date.parse(day) + 3 * 3600000).toISOString();
    observations.push({
      at: day,
      observedAt: obsDay,
      probability: 0.65,
      won: i % 2 === 0,
      market: 'points',
      side: 'over',
    });
  }
  // Push and missing observedAt must both be excluded.
  observations.push({
    at: '2026-12-20T00:00:00.000Z',
    observedAt: '2026-12-20T03:00:00.000Z',
    probability: 0.65,
    won: false,
    push: true,
    market: 'points',
    side: 'over',
  });
  observations.push({
    at: '2026-12-20T00:00:00.000Z',
    probability: 0.65,
    won: true,
    market: 'points',
    side: 'over',
  });

  const report = evaluateCalibrators(observations, {market: 'points', side: 'over'});
  assert.equal(report.counts.total, 100);
  assert.ok(report.selectedByValidationLogLoss !== null);
  assert.equal(report.bestByTestLogLoss, undefined, 'test set must never select the calibrator');
  assert.ok(report.scores.logistic.test.calibrationGap < report.scores.raw.test.calibrationGap);
  assert.ok(report.scores.shrinkage.test.calibrationGap < report.scores.raw.test.calibrationGap);
  assert.ok(report.scores.isotonic.test.logLoss < report.scores.raw.test.logLoss);

  const triplet = applyCalibrationTriplet({
    rawProbability: 0.65,
    marketProbability: 0.50,
    modelWeight: 0.3,
    calibrator: report.calibrators.shrinkage,
  });
  assert.equal(triplet.raw, 0.65);
  assert.ok(triplet.calibrated < triplet.raw);
  assert.ok(triplet.marketAdjusted !== null && triplet.marketAdjusted >= 0.49 && triplet.marketAdjusted <= 0.65);
});

test('isotonic calibrator produces monotonic non-decreasing predictions and pools ties', () => {
  const cal = fitIsotonicCalibrator([
    {p: 0.2, won: 1},
    {p: 0.4, won: 0},
    {p: 0.6, won: 0},
    {p: 0.8, won: 1},
  ]);
  const preds = [0.1, 0.2, 0.4, 0.6, 0.8, 0.9].map(p => cal.predict(p));
  for (let i = 1; i < preds.length; i += 1) {
    assert.ok(preds[i] >= preds[i - 1], 'isotonic predictions must be non-decreasing');
  }

  const tied = fitIsotonicCalibrator([
    {p: 0.5, won: 0},
    {p: 0.5, won: 1},
    {p: 0.5, won: 1},
  ]);
  assert.ok(Math.abs(tied.predict(0.5) - (2 / 3)) < 0.001, `expected pooled rate 0.667, got ${tied.predict(0.5)}`);
});
