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

test('latest-scope integrity runs change identity when a new prediction run appears', () => {
  const db = openDb(':memory:');
  const first = runDataIntegrityAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  db.prepare(`INSERT INTO prediction_runs
    (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
    VALUES ('new-run', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, ?, ?, 'succeeded', '{}')`)
    .run('2026-12-18T00:01:00.000Z', '2026-12-18T00:01:00.000Z');
  const second = runDataIntegrityAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T00:01:00.000Z'});
  assert.notEqual(second.id, first.id);
  assert.equal(second.scope.runId, 'new-run');
  db.close();
});

test('agent completion time is recorded after execution', () => {
  const db = openDb(':memory:');
  let clockCalls = 0;
  const result = require('../server/agents/runner').runAgent(db, {
    agentName: 'clock-agent', agentVersion: '1', sport: 'basketball', season: '2026/27', scope: {runId: 'clock'},
    now: '2026-12-18T00:00:00.000Z', clock: () => (++clockCalls === 1 ? '2026-12-18T00:01:00.000Z' : '2026-12-18T00:02:00.000Z'),
    execute: () => ({status: 'completed'}),
  });
  assert.equal(result.startedAt, '2026-12-18T00:00:00.000Z');
  assert.equal(result.completedAt, '2026-12-18T00:01:00.000Z');
  db.close();
});
