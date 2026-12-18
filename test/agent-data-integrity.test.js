'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {runDataIntegrityAgent} = require('../server/agents/data-integrity');

test('runs the deterministic data integrity agent and stores an idempotent execution', () => {
  const db = openDb(':memory:');
  const first = runDataIntegrityAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(first.status, 'blocked');
  assert.equal(first.result.publicationAllowed, false);
  assert.equal(first.result.report.findings[0].code, 'NO_PREDICTION_RUN');
  const second = runDataIntegrityAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T00:01:00.000Z'});
  assert.equal(second.id, first.id);
  assert.equal(second.idempotent, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_runs').get().n, 1);
  db.close();
});

test('agent executions can be retried after a failed run without duplicating history', () => {
  const db = openDb(':memory:');
  const {runAgent} = require('../server/agents/runner');
  let attempts = 0;
  const execute = () => {
    attempts++;
    if (attempts === 1) throw new Error('temporary failure');
    return {status: 'completed', value: 42};
  };
  const first = runAgent(db, {agentName: 'test-agent', agentVersion: '1', sport: 'basketball', season: '2026/27', scope: {runId: 'run-1'}, execute, now: '2026-12-18T00:00:00.000Z'});
  assert.equal(first.status, 'failed');
  const second = runAgent(db, {agentName: 'test-agent', agentVersion: '1', sport: 'basketball', season: '2026/27', scope: {runId: 'run-1'}, execute, now: '2026-12-18T00:01:00.000Z'});
  assert.equal(second.status, 'completed');
  assert.equal(second.result.value, 42);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_runs').get().n, 1);
  db.close();
});
