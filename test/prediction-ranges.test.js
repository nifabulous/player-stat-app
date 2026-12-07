'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {RANGE_BASES, rangeBasesFor} = require('../server/predictions');

test('every forecast offers the 50% band, the middle half of recent games, and the stored 80% band', () => {
  assert.deepEqual(RANGE_BASES, ['band50', 'middle', 'band80']);
});

test('without recent games, the 50% band uses the stored deviation with the 10-game prediction factor', () => {
  const bands = rangeBasesFor({estimate: 20, lower: 10, upper: 30, deviation: 8}, [], 'points');
  // 0.674 x 8 x 1.1528 = 6.22 either side.
  assert.deepEqual(bands.band50, {lower: 13.78, upper: 26.22});
  // 80%: 1.53 x 8 = 12.23 either side. The stored range (10 to 30) caught only about 70% of next games.
  assert.deepEqual(bands.band80, {lower: 7.77, upper: 32.23});
});

test('the middle half is centred on the estimate and set by the spread of recent games', () => {
  // Sorted: 9 10 12 15 18 20 22 25 28 30. Quartiles 12.75 and 24.25, so half the spread is 5.75,
  // widened by the 1.25 small-sample correction to 7.19.
  const recent = [10, 12, 15, 18, 20, 22, 25, 28, 30, 9];
  const bands = rangeBasesFor({estimate: 20, lower: 10, upper: 30, deviation: 8}, recent, 'points');
  assert.deepEqual(bands.middle, {lower: 12.81, upper: 27.19});
});

test('one unusual night moves the middle half less than it moves the 50% band', () => {
  const steady = [20, 21, 19, 22, 20, 18, 21, 20, 19, 22];
  const withOutlier = [...steady.slice(0, 9), 45];
  const before = rangeBasesFor({estimate: 20, deviation: 1.3}, steady, 'points');
  const after = rangeBasesFor({estimate: 20, deviation: 7.6}, withOutlier, 'points');
  const width = band => band.upper - band.lower;
  assert.ok(width(after.middle) - width(before.middle) < width(after.band50) - width(before.band50));
});

test('ranges never go below zero and keep the model floors', () => {
  const bands = rangeBasesFor({estimate: 1, lower: 0, upper: 2, deviation: 0.5}, [1, 1, 1, 1, 1], 'threes');
  assert.equal(bands.band50.lower >= 0, true);
  // All five games equal, so the spread is zero and the floor (0.674 x 0.5) sets the width.
  assert.deepEqual(bands.middle, {lower: 0.66, upper: 1.34});
  const minutes = rangeBasesFor({estimate: 30, lower: 26, upper: 34}, [30, 30, 30, 30], 'minutes');
  assert.deepEqual(minutes.middle, {lower: 28.65, upper: 31.35}, 'minutes use the 2-minute floor');
});

test('fewer than four recent games gives no middle half, and a missing estimate gives no ranges', () => {
  assert.equal(rangeBasesFor({estimate: 10, deviation: 2}, [8, 12, 9], 'points').middle, null);
  assert.equal(rangeBasesFor({}, [1, 2, 3, 4], 'points'), null);
});

test('the middle half is widened by the 1.25 small-sample correction', () => {
  const recent = [10, 12, 15, 18, 20, 22, 25, 28, 30, 9];
  const bands = rangeBasesFor({estimate: 20, deviation: 8}, recent, 'points');
  const half = (bands.middle.upper - bands.middle.lower) / 2;
  // Raw half spread 5.75 times 1.25.
  assert.ok(Math.abs(half - 7.1875) < 0.01);
});

test('the 50% range uses the textbook prediction-interval factor, wider for fewer games', () => {
  const ten = [14, 16, 18, 19, 20, 20, 21, 22, 24, 26];
  const five = [14, 18, 20, 22, 26];
  const sd = values => { const m = values.reduce((a, b) => a + b, 0) / values.length; return Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / values.length); };
  const half = values => { const b = rangeBasesFor({estimate: 20, deviation: 1}, values, 'points').band50; return (b.upper - b.lower) / 2; };
  assert.ok(Math.abs(half(ten) / (0.674 * sd(ten)) - 1.153) < 0.01, 'ten games: factor 1.15');
  assert.ok(Math.abs(half(five) / (0.674 * sd(five)) - 1.346) < 0.01, 'five games: factor 1.35');
});

test('the 80% range uses the 80% prediction-interval factor, wider for fewer games', () => {
  const ten = [14, 16, 18, 19, 20, 20, 21, 22, 24, 26];
  const five = [14, 18, 20, 22, 26];
  const sd = values => { const m = values.reduce((a, b) => a + b, 0) / values.length; return Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / values.length); };
  const half = values => { const b = rangeBasesFor({estimate: 20, lower: 15, upper: 25, deviation: 1}, values, 'points').band80; return (b.upper - b.lower) / 2; };
  assert.ok(Math.abs(half(ten) / sd(ten) - 1.529) < 0.01, 'ten games: 1.53 x SD');
  assert.ok(Math.abs(half(five) / sd(five) - 1.877) < 0.01, 'five games: 1.88 x SD');
});
