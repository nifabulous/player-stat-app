'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {PERFORMANCE_BUDGETS, checkBudgets} = require('../scripts/performance-smoke');

test('performance budgets accept a healthy smoke result', () => {
  const results = Object.entries(PERFORMANCE_BUDGETS).map(([endpoint, budget]) => ({
    endpoint,
    status: 200,
    milliseconds: Math.max(1, budget.milliseconds - 1),
    wireBytes: Math.max(1, budget.wireBytes - 1),
    decodedBytes: Math.max(1, budget.decodedBytes - 1),
  }));
  assert.deepEqual(checkBudgets(results), []);
});

test('performance budgets report slow and oversized endpoints', () => {
  const endpoint = '/api/status';
  const budget = PERFORMANCE_BUDGETS[endpoint];
  const violations = checkBudgets([{
    endpoint,
    status: 200,
    milliseconds: budget.milliseconds + 1,
    wireBytes: budget.wireBytes + 1,
    decodedBytes: budget.decodedBytes + 1,
  }]);
  assert.equal(violations.length, 3);
  assert.match(violations.join('\n'), /\/api\/status/);
  assert.match(violations.join('\n'), /milliseconds/);
  assert.match(violations.join('\n'), /wireBytes/);
  assert.match(violations.join('\n'), /decodedBytes/);
});
