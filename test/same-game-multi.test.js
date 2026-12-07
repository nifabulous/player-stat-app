'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {simulateSameGameMulti} = require('../server/same-game-multi');

test('simulates a deterministic joint probability for correlated legs', () => {
  const legs = [
    {id: 'points-over', probability: 0.6, correlation: 0.5},
    {id: 'rebounds-over', probability: 0.55, correlation: 0.5},
  ];
  const first = simulateSameGameMulti(legs, {iterations: 2000, seed: 42});
  const second = simulateSameGameMulti(legs, {iterations: 2000, seed: 42});
  assert.deepEqual(first, second);
  assert.ok(first.jointProbability > 0 && first.jointProbability < 1);
  assert.equal(first.fairOdds, 1 / first.jointProbability);
  assert.equal(first.legs.length, 2);
});

test('rejects malformed or empty Same Game Multi legs', () => {
  assert.throws(() => simulateSameGameMulti([], {iterations: 100}), /at least one leg/);
  assert.throws(() => simulateSameGameMulti([{id: 'bad', probability: 1.2}], {iterations: 100}), /probability/);
  assert.throws(() => simulateSameGameMulti([{id: 'same', probability: 0.5}, {id: 'same', probability: 0.5}], {iterations: 100}), /unique/);
});

test('quality gate rejects marginal same-game multis when recommendation mode is enabled', () => {
  assert.throws(() => simulateSameGameMulti([
    {id: 'winner', probability: 0.51},
    {id: 'player', probability: 0.52},
  ], {iterations: 2000, seed: 7, requireQuality: true}), /quality gate/);
});

test('quality gate accepts coherent high-probability same-game legs', () => {
  const result = simulateSameGameMulti([
    {id: 'winner', probability: 0.64},
    {id: 'team-total', probability: 0.62},
  ], {iterations: 2000, seed: 7, requireQuality: true});
  assert.equal(result.qualityGate.eligible, true);
  assert.equal(result.qualityGate.minLegProbability, 0.55);
  assert.ok(result.jointProbability >= 0.25);
});

