'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {poissonProbabilityAtLeast} = require('../server/prediction-core');

test('uses a discrete Poisson tail for low-mean count markets', () => {
  assert.equal(poissonProbabilityAtLeast(0, 1), 0);
  assert.equal(poissonProbabilityAtLeast(1, 2), 0.2642);
  assert.equal(poissonProbabilityAtLeast(1, 0), 1);
});
