'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {buildMinutesDistribution, integrateStatProbabilityAcrossMinutes} = require('../server/nba-minutes-distribution');

test('builds ordered low/expected/high minutes scenarios with risk penalties', () => {
  const dist = buildMinutesDistribution({
    expectedMinutes: 29,
    historyMinutes: [22, 26, 29, 31, 34, 35],
    isBackToBack: true,
    blowoutRisk: 0.5,
    foulTroubleRisk: 0.5,
    starter: true,
  });

  assert.equal(dist.expectedMinutes, 28);
  assert.equal(dist.scenarios.length, 3);
  const [low, mid, high] = dist.scenarios;
  assert.ok(low.minutes < mid.minutes && mid.minutes < high.minutes, 'scenarios must be strictly ordered');
  const weightedMean = dist.scenarios.reduce((sum, s) => sum + s.minutes * s.weight, 0);
  assert.ok(Math.abs(weightedMean - dist.expectedMinutes) < 0.05, `mixture mean ${weightedMean} must preserve expectedMinutes ${dist.expectedMinutes}`);
  assert.ok(dist.adjustments.blowoutLowPenalty > 0);
  assert.ok(dist.adjustments.foulLowPenalty > 0);

  const zero = buildMinutesDistribution({expectedMinutes: 0});
  assert.deepEqual(zero.scenarios.map(s => s.minutes), [0, 0, 0]);

  const heavyStarter = buildMinutesDistribution({expectedMinutes: 44, starter: true});
  assert.equal(heavyStarter.expectedMinutes, 44, 'starter projection above 40 must not be clipped below regulation');
});

test('integrates stat threshold probability across low/expected/high minutes scenarios', () => {
  const dist = buildMinutesDistribution({
    expectedMinutes: 29,
    historyMinutes: [20, 24, 29, 32, 35, 36],
  });
  const integrated = integrateStatProbabilityAcrossMinutes({
    distribution: dist,
    ratePerMinute: 0.35,
    opponentFactor: 1.0,
    line: 9.5,
    side: 'over',
    phi: 0.14,
  });

  assert.equal(integrated.scenarios.length, 3);
  assert.ok(integrated.scenarios[0].probability < integrated.scenarios[1].probability);
  assert.ok(integrated.scenarios[1].probability < integrated.scenarios[2].probability);
  assert.equal(integrated.pushProbability, 0);
  assert.ok(integrated.winProbability > 0 && integrated.winProbability < 1);
  assert.throws(() => integrateStatProbabilityAcrossMinutes({
    distribution: dist, ratePerMinute: 0.3, line: 9.5, side: 'invalid',
  }), /side must be/);
});
