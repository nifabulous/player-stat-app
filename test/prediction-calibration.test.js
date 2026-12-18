'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {buildResidualCalibrationFromRows, buildVersionedResidualCalibrationFromRows} = require('../server/prediction-calibration');
const {metricForecast} = require('../server/prediction-generation');
const {rangeBasesFor} = require('../server/prediction-core');
const {marketCalibrationForPredictions} = require('../server/prediction-evaluation');

function settledRow(index, {recordedAt = '2026-11-10T12:00:00.000Z', actual = 20, status = 'played'} = {}) {
  return {
    playerId: `player-${index}`,
    gameId: `game-${index}`,
    scheduledAt: `2026-11-${String(index + 1).padStart(2, '0')}T10:00:00.000Z`,
    cutoffAt: `2026-11-${String(index + 1).padStart(2, '0')}T09:00:00.000Z`,
    actualRecordedAt: recordedAt,
    forecast: {minutes: {estimate: 30}, production: {points: {estimate: 20}}},
    actual: {played: status === 'played', status, minutes: 30, points: actual},
  };
}

test('residual calibration is point-in-time, excludes DNPs, and reports empirical widths', () => {
  const rows = [
    settledRow(1, {actual: 22}),
    settledRow(2, {actual: 18}),
    settledRow(3, {actual: 25}),
    settledRow(4, {actual: 40, recordedAt: '2026-11-30T12:00:00.000Z'}),
    settledRow(5, {actual: 0, status: 'did-not-play'}),
  ];
  const calibration = buildResidualCalibrationFromRows(rows, {
    before: '2026-11-20T00:00:00.000Z', minSamples: 3,
  });
  assert.equal(calibration.ready, true);
  assert.equal(calibration.metrics.points.samples, 3);
  assert.equal(calibration.metrics.minutes.samples, 3);
  assert.equal(calibration.metrics.points.band80HalfWidth, 3.8);
  assert.equal(calibration.metrics.points.deviationFloor, 3.04);
  assert.equal(calibration.metrics.points.residualMean, 1.6667);
});

test('ready residual calibration applies a bounded bias correction in the residual direction and exposes the raw estimate', () => {
  const underProjected = metricForecast(20, [18, 20, 22], 10, 'normal', {
    ready: true,
    residualMean: 4,
    deviationFloor: 2,
  });
  assert.equal(underProjected.rawEstimate, 20);
  assert.equal(underProjected.calibrationAdjustment, 3);
  assert.equal(underProjected.estimate, 23);

  const overProjected = metricForecast(20, [18, 20, 22], 10, 'normal', {
    ready: true,
    residualMean: -2.2,
    deviationFloor: 2,
  });
  assert.equal(overProjected.rawEstimate, 20);
  assert.equal(overProjected.calibrationAdjustment, -2.2);
  assert.equal(overProjected.estimate, 17.8);
});

test('residual calibration prefers rawEstimate over calibrated estimate when computing settled residuals', () => {
  const rows = [
    {
      ...settledRow(1, {actual: 18}),
      forecast: {minutes: {estimate: 30}, production: {points: {rawEstimate: 20, estimate: 17}}},
    },
    {
      ...settledRow(2, {actual: 19}),
      forecast: {minutes: {estimate: 30}, production: {points: {rawEstimate: 20, estimate: 17}}},
    },
  ];
  const calibration = buildResidualCalibrationFromRows(rows, {
    before: '2026-11-20T00:00:00.000Z', minSamples: 2,
  });
  assert.equal(calibration.metrics.points.residualMean, -1.5);
});

test('unready residual calibration does not change the estimate', () => {
  const forecast = metricForecast(20, [18, 20, 22], 10, 'normal', {
    ready: false,
    residualMean: 4,
    deviationFloor: 10,
  });
  assert.equal(forecast.rawEstimate, 20);
  assert.equal(forecast.calibrationAdjustment, 0);
  assert.equal(forecast.estimate, 20);
});

test('calibrated residual widths widen the displayed range without replacing the player spread', () => {
  const forecast = {estimate: 20, lower: 15, upper: 25, deviation: 4};
  const uncalibrated = rangeBasesFor(forecast, [18, 20, 22, 21], 'points');
  const calibrated = rangeBasesFor(forecast, [18, 20, 22, 21], 'points', {
    deviationFloor: 8,
    band80HalfWidth: 14,
  });
  assert.ok(calibrated.band80.upper > uncalibrated.band80.upper);
  assert.ok(calibrated.band80.lower < uncalibrated.band80.lower);
});

test('residual widths are ignored until the metric reaches the readiness threshold', () => {
  const forecast = {estimate: 20, lower: 15, upper: 25, deviation: 4};
  const baseline = rangeBasesFor(forecast, [18, 20, 22, 21], 'points');
  const premature = rangeBasesFor(forecast, [18, 20, 22, 21], 'points', {
    samples: 3, ready: false, deviationFloor: 8, band80HalfWidth: 14,
  });
  assert.deepEqual(premature, baseline);
});

test('residual calibration selects one compatible model version instead of mixing versions', () => {
  const rows = [
    {...settledRow(1, {actual: 22}), modelVersion: '3'},
    {...settledRow(2, {actual: 18}), modelVersion: '3'},
    {...settledRow(3, {actual: 40}), modelVersion: '4'},
  ];
  const calibration = buildVersionedResidualCalibrationFromRows(rows, {
    before: '2026-12-01T00:00:00.000Z', minSamples: 2,
  });
  assert.equal(calibration.sourceModelVersion, '3');
  assert.equal(calibration.metrics.points.samples, 2);
  assert.equal(calibration.versionsConsidered[0].version, '4');
});

test('marketCalibrationForPredictions ignores null modelProbability instead of coercing to zero', () => {
  const result = marketCalibrationForPredictions([
    {
      actual: {availabilityStatus: 'played', points: 22, rebounds: null},
      snapshot: {
        markets: {
          points: {
            line: 19.5,
            over: {modelProbability: 0.7},
            under: {modelProbability: null},
          },
          rebounds: {
            line: 5.5,
            over: {modelProbability: 0.6},
            under: {modelProbability: 0.4},
          },
        },
      },
    },
  ]);
  assert.equal(result.count, 1);
  assert.equal(result.buckets.length, 1);
  assert.equal(result.buckets[0].bucket, 7);
});
