'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {periodActualValue, periodMarketDefinition} = require('../server/basketball/settlement');

const regulation = [
  {periodKey: 'q1', homePoints: 20, awayPoints: 18},
  {periodKey: 'q2', homePoints: 21, awayPoints: 20},
  {periodKey: 'q3', homePoints: 22, awayPoints: 19},
  {periodKey: 'q4', homePoints: 21, awayPoints: 21},
];

test('settles second-half overtime-inclusive totals when regulation ended without overtime', () => {
  assert.equal(periodActualValue(regulation, {period: 'h2_ot', finalHome: 84, finalAway: 78}), 83);
  assert.equal(periodActualValue(regulation, {period: 'h2_ot', finalHome: 86, finalAway: 78}), null);
});

test('recognizes period-scoped match and team market keys', () => {
  assert.deepEqual(periodMarketDefinition('points_q1'), {team: false, period: 'q1'});
  assert.deepEqual(periodMarketDefinition('team_points_h2_ot'), {team: true, period: 'h2_ot'});
  assert.equal(periodMarketDefinition('moneyline'), null);
});

test('does not settle period markets when a stored period score is missing', () => {
  assert.equal(periodActualValue([
    {periodKey: 'q1', homePoints: 20, awayPoints: 18},
    {periodKey: 'q2', homePoints: 21, awayPoints: 20},
    {periodKey: 'q3', homePoints: null, awayPoints: 19},
    {periodKey: 'q4', homePoints: 21, awayPoints: 21},
  ], {period: 'h2', finalHome: 84, finalAway: 78}), null);
});

test('rejects incomplete overtime scores that do not reconcile to the final score', () => {
  const scores = [
    {periodKey: 'q1', homePoints: 20, awayPoints: 18},
    {periodKey: 'q2', homePoints: 21, awayPoints: 20},
    {periodKey: 'q3', homePoints: 22, awayPoints: 19},
    {periodKey: 'q4', homePoints: 21, awayPoints: 21},
    {periodKey: 'ot1', homePoints: 5, awayPoints: 4},
  ];
  assert.equal(periodActualValue(scores, {period: 'h2_ot', finalHome: 90, finalAway: 83}), null);
  assert.equal(periodActualValue(scores, {period: 'h2_ot', finalHome: 89, finalAway: 82}), 92);
});
