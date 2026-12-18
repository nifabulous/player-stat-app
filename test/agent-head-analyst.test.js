'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {aggregateStatus, main, runHeadAnalyst} = require('../server/agents/head-analyst');

test('head analyst blocks downstream work when data integrity is not publishable', () => {
  const db = openDb(':memory:');
  const result = runHeadAnalyst(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.status, 'blocked');
  assert.deepEqual(result.result.blockedBy, ['data-integrity']);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE agent_name = 'head-analyst'").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE agent_name IN ('nba-research', 'playing-minutes', 'prediction-analyst', 'prediction-critic')").get().n, 0);
  const again = runHeadAnalyst(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(again.id, result.id);
  assert.equal(again.idempotent, true);
  db.close();
});

test('head analyst rejects unsupported sports and horizons', () => {
  const db = openDb(':memory:');
  assert.throws(() => runHeadAnalyst(db, {sport: 'football', now: '2026-12-18T00:00:00.000Z'}), /supports basketball/);
  assert.throws(() => runHeadAnalyst(db, {season: '2026/27', horizonHours: 0.5, now: '2026-12-18T00:00:00.000Z'}), /between 1 and 72/);
  db.close();
});

test('head analyst aggregates failed child statuses as partial', () => {
  assert.deepEqual(aggregateStatus({research: {status: 'completed'}, critic: {status: 'failed'}}), {status: 'partial', failedAgents: ['critic']});
  assert.deepEqual(aggregateStatus({research: {status: 'skipped'}, critic: {status: 'completed'}}), {status: 'completed', failedAgents: []});
});

test('head analyst CLI exits nonzero when the workflow is blocked', () => {
  assert.equal(main([], {PSL_DB: ':memory:'}), 1);
});
