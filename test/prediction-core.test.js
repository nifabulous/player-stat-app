'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  finite,
  lineValues,
  poissonProbabilityAtLeast,
  poissonOverUnderProbabilities,
  negativeBinomialProbabilityAtLeast,
  negativeBinomialOverUnderProbabilities,
} = require('../server/prediction-core');

test('treats nullish numeric values as missing while preserving genuine zeroes', () => {
  assert.equal(finite(null), null);
  assert.equal(finite(undefined), null);
  assert.equal(finite(''), null);
  assert.equal(finite('   '), null);
  assert.equal(finite(0), 0);
  assert.equal(finite('0'), 0);
  assert.equal(finite('not-a-number'), null);
});

test('derives points plus assists only when both components are present', () => {
  assert.equal(lineValues({points: 18, countsJson: JSON.stringify({ast: 7, reb: 4})}).pointsAssists, 25);
  assert.equal(lineValues({points: 18, countsJson: JSON.stringify({ast: null, reb: 4})}).pointsAssists, null);
});

test('uses a discrete Poisson tail for low-mean count markets', () => {
  assert.equal(poissonProbabilityAtLeast(0, 1), 0);
  assert.equal(poissonProbabilityAtLeast(1, 2), 0.2642);
  assert.equal(poissonProbabilityAtLeast(1, 0), 1);
});

test('separates strict over, strict under, and push probability on integer Poisson lines', () => {
  const half = poissonOverUnderProbabilities(2, 2.5);
  assert.equal(half.pushProbability, 0);
  assert.equal(Number((half.overProbability + half.underProbability).toFixed(4)), 1);

  const integer = poissonOverUnderProbabilities(2, 2);
  assert.equal(integer.overProbability, 0.3233);
  assert.equal(integer.underProbability, 0.406);
  assert.equal(integer.pushProbability, 0.2707);
});

test('matches Poisson when under-dispersed and widens tails when over-dispersed in Negative Binomial', () => {
  assert.equal(
    negativeBinomialProbabilityAtLeast(2, 2, 2),
    poissonProbabilityAtLeast(2, 2),
  );
  const poissonTail = poissonOverUnderProbabilities(2.5, 4.5).overProbability;
  const overdispersed = negativeBinomialOverUnderProbabilities(2.5, 7.5, 4.5);
  assert.ok(overdispersed.overProbability > poissonTail);
  assert.equal(overdispersed.pushProbability, 0);
  assert.equal(Number((overdispersed.overProbability + overdispersed.underProbability).toFixed(4)), 1);

  const integerLine = negativeBinomialOverUnderProbabilities(3, 6, 3);
  assert.ok(integerLine.pushProbability > 0 && integerLine.pushProbability < 0.3);
  assert.ok(
    Math.abs(integerLine.overProbability + integerLine.underProbability + integerLine.pushProbability - 1) <= 0.0002,
  );
});
