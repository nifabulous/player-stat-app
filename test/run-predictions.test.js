'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {runPredictionCycle} = require('../server/run-predictions');

test('prediction runner reports settlement and prior-run evaluation totals', () => {
  const db = openDb(':memory:');
  const output = runPredictionCycle(db, {
    sport: 'basketball',
    season: '2026/27',
    horizon: 2,
    model: 'rolling-form',
    now: '2026-11-25T09:00:00.000Z',
  });
  assert.equal(output.settled, 0);
  assert.equal(output.evaluation.totals.predictions, 0);
  assert.equal(output.evaluation.totals.settled, 0);
  assert.equal(output.evaluation.totals.coverage, 0);
  assert.ok(output.evaluation.metrics.points);
  assert.ok(output.evaluation.metrics.pra);
  db.close();
});
