'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {runAgentShadowWorkflow} = require('../server/agent-operationalisation');

test('agent shadow workflow records head and skips postgame when no prediction run exists', () => {
  const db = openDb(':memory:');
  const result = runAgentShadowWorkflow(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.status, 'blocked');
  assert.equal(result.head.status, 'blocked');
  assert.equal(result.postgame.status, 'skipped');
  assert.equal(result.threePm.status, 'skipped');
  assert.equal(result.threePmEval.status, 'completed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_runs').get().n, 4);
  db.close();
});

test('agent shadow workflow accepts the database as its first argument', () => {
  const db = openDb(':memory:');
  assert.doesNotThrow(() => runAgentShadowWorkflow(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'}));
  db.close();
});

test('agent shadow workflow uses the football adapter without invoking basketball-only head analysis', () => {
  const db = openDb(':memory:');
  const result = runAgentShadowWorkflow(db, {sport: 'football', competition: 'Premier League', season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.status, 'completed');
  assert.equal(result.head.status, 'skipped');
  assert.equal(result.head.reason, 'agent-not-scoped-to-competition');
  assert.equal(result.postgame.reason, 'no-prediction-run');
  db.close();
});
