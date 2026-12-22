'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {buildBenchmarkForecasts, evaluateBenchmarks, marketOverProbability} = require('../server/nba-benchmarks');

test('builds B0-B4 benchmark forecasts strictly from pre-cutoff history', () => {
  const history = Array.from({length: 10}, (_, i) => ({
    value: i < 5 ? 4 : 8,
    minutes: 30,
    scheduledAt: `2026-12-${String(i + 1).padStart(2, '0')}T01:00:00.000Z`,
    observedAt: `2026-12-${String(i + 1).padStart(2, '0')}T04:00:00.000Z`,
  }));
  // Pre-cutoff schedule but post-cutoff observation must be excluded.
  history.push({
    value: 50,
    minutes: 30,
    scheduledAt: '2026-12-19T23:00:00.000Z',
    observedAt: '2026-12-20T02:00:00.000Z',
  });
  // Post-cutoff outlier must be excluded.
  history.push({
    value: 99,
    minutes: 30,
    scheduledAt: '2026-12-22T01:00:00.000Z',
    observedAt: '2026-12-22T04:00:00.000Z',
  });

  const out = buildBenchmarkForecasts({
    history,
    line: 5.5,
    expectedMinutes: 35,
    expectedMinutesObservedAt: '2026-12-19T23:00:00.000Z',
    overOdds: 1.9,
    underOdds: 1.9,
    marketCapturedAt: '2026-12-19T23:00:00.000Z',
    phi: 0.12,
    asOf: '2026-12-20T00:00:00.000Z',
  });

  assert.equal(out.sampleGames, 10);
  assert.equal(out.b0_season.mean, 6);
  assert.equal(out.b1_last5.mean, 8);
  assert.equal(out.b2_last10.mean, 6);
  assert.equal(out.b3_minutesAdjusted.mean, 7);
  assert.equal(out.b4_market.overProbability, 0.5);
  assert.ok(out.b1_last5.overProbability > out.b0_season.overProbability);
  assert.throws(() => buildBenchmarkForecasts({history, line: 5.5}), /valid ISO timestamp/);

  // Post-cutoff minutes or market quotes must be excluded from B3/B4.
  const lateAux = buildBenchmarkForecasts({
    history,
    line: 5.5,
    expectedMinutes: 35,
    expectedMinutesObservedAt: '2026-12-20T01:00:00.000Z',
    overOdds: 1.9,
    underOdds: 1.9,
    marketCapturedAt: '2026-12-20T01:00:00.000Z',
    asOf: '2026-12-20T00:00:00.000Z',
  });
  assert.equal(lateAux.b3_minutesAdjusted.mean, null);
  assert.equal(lateAux.b4_market.overProbability, null);

  // Reject timezone-free cutoffs and accept explicit non-UTC offsets.
  assert.throws(() => buildBenchmarkForecasts({history, line: 5.5, asOf: '2026-12-20T00:00:00'}), /valid ISO timestamp/);
  const withOffset = buildBenchmarkForecasts({history, line: 5.5, asOf: '2026-12-20T01:00:00+01:00'});
  assert.equal(withOffset.sampleGames, 10);
});

test('evaluateBenchmarks scores all models strictly on identical common observations', () => {
  const observations = [
    {
      won: true,
      actualValue: 10,
      models: {
        b0_season: {probability: 0.5, mean: 6},
        b4_market: {probability: 0.7, mean: null},
        b6_challenger: {probability: 0.8, mean: 9},
      },
    },
    {
      won: false,
      actualValue: 3,
      models: {
        b0_season: {probability: 0.5, mean: 6},
        b4_market: {probability: 0.3, mean: null},
        b6_challenger: {probability: 0.2, mean: 4},
      },
    },
    // Incomplete observation missing b4_market must be excluded from ALL models.
    {
      won: true,
      actualValue: 12,
      models: {
        b0_season: {probability: 0.99, mean: 12},
        b6_challenger: {probability: 0.01, mean: 1},
      },
    },
    // Push on integer line must be excluded rather than scored as a loss.
    {
      won: false,
      line: 6,
      actualValue: 6,
      models: {
        b0_season: {probability: 0.8, mean: 8},
        b4_market: {probability: 0.5, mean: null},
        b6_challenger: {probability: 0.7, mean: 7},
      },
    },
  ];

  const report = evaluateBenchmarks(observations, ['b0_season', 'b4_market', 'b6_challenger']);
  assert.equal(report.totalObservations, 4);
  assert.equal(report.pushesExcluded, 1);
  assert.equal(report.commonObservations, 2);
  assert.equal(report.excludedObservations, 1);
  assert.deepEqual(report.rankedByLogLoss, ['b6_challenger', 'b4_market', 'b0_season']);
  assert.equal(report.models.b6_challenger.mae, 1);
  assert.equal(report.models.b6_challenger.calibrationGap, 0);
  assert.equal(marketOverProbability(1.0, 1.9), null);
});
