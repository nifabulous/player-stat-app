'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  classifyCushion,
  evaluatePredictionRobustness,
} = require('../server/prediction-robustness');

test('passes Giannis U5.5 assists example as fragile with exact 11/20 (55%) hit rate', () => {
  const giannisL20 = [7, 4, 4, 3, 4, 2, 8, 6, 9, 4, 3, 4, 5, 3, 7, 7, 10, 3, 6, 6];
  const res = evaluatePredictionRobustness({
    side: 'under',
    line: 5.5,
    projection: 5.25,
    history: giannisL20,
    expectedMinutes: 32,
    odds: 1.91,
    modelProbability: 0.55,
    marketProbability: 0.48,
  });
  assert.equal(res.mean, 5.25);
  assert.equal(res.median, 4.5);
  assert.equal(res.hitRates.last20, 0.55);
  assert.equal(res.rawCushion, 0.25);
  assert.equal(res.classification, 'very-fragile');
  assert.equal(res.decision, 'PASS');
  assert.ok(Math.abs(res.breakEvenProb - 0.5236) < 0.001);
});

test('approves strong stress-tested over projection with healthy cushion', () => {
  const history = [7, 8, 6, 7, 9, 8, 7, 6, 8, 7, 7, 8];
  const res = evaluatePredictionRobustness({
    side: 'over',
    line: 5.5,
    projection: 7.4,
    history,
    expectedMinutes: 34,
    odds: 1.95,
    modelProbability: 0.64,
    marketProbability: 0.54,
  });
  assert.ok(res.adjustedCushion >= 0.8);
  assert.equal(res.classification, 'very-strong');
  assert.ok(res.stressTest.survived >= 4);
  assert.equal(res.decision, 'CONSIDER');
});

test('flags RECHECK on large model-vs-market disagreement instead of approving blindly', () => {
  const res = evaluatePredictionRobustness({
    side: 'under',
    line: 7.5,
    projection: 3.8,
    history: [4, 3, 5, 4, 2, 3, 4, 5, 3, 4],
    expectedMinutes: 19,
    odds: 1.78,
    modelProbability: 0.91,
    marketProbability: 0.52,
  });
  assert.equal(res.decision, 'RECHECK');
  assert.ok(res.reasons.some(r => r.includes('disagreement')));
});

test('classifies adjusted cushion bands accurately', () => {
  assert.equal(classifyCushion(0.1).key, 'very-fragile');
  assert.equal(classifyCushion(0.25).key, 'fragile');
  assert.equal(classifyCushion(0.5).key, 'moderate');
  assert.equal(classifyCushion(0.7).key, 'strong');
  assert.equal(classifyCushion(1.0).key, 'very-strong');
});

test('rejects invalid side or non-finite projection/line', () => {
  assert.throws(() => evaluatePredictionRobustness({side: 'draw', line: 2.5, projection: 3}), /side must be/);
  assert.throws(() => evaluatePredictionRobustness({side: 'over', line: null, projection: 3}), /finite numbers/);
});
