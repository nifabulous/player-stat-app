'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {claimAutomationRun, completeAutomationRun, createAutomationScheduler} = require('../server/automation-scheduler');

test('automation claims are idempotent and retry stale runs', () => {
  const db = openDb(':memory:');
  const first = claimAutomationRun(db, {jobKey: 'daily', sport: 'football', competition: 'football:premier-league', season: '2026/27', scheduledFor: '2026-12-19T08:00:00Z', now: '2026-12-19T08:00:00Z'});
  assert.equal(first.claimed, true);
  assert.equal(claimAutomationRun(db, {jobKey: 'daily', sport: 'football', competition: 'football:premier-league', season: '2026/27', scheduledFor: '2026-12-19T08:00:00Z', now: '2026-12-19T08:01:00Z'}).reason, 'in-progress');
  completeAutomationRun(db, {runId: first.runId, status: 'succeeded', result: {ok: true}, now: '2026-12-19T08:02:00Z'});
  assert.equal(claimAutomationRun(db, {jobKey: 'daily', sport: 'football', competition: 'football:premier-league', season: '2026/27', scheduledFor: '2026-12-19T08:00:00Z', now: '2026-12-19T08:03:00Z'}).reason, 'already-succeeded');
  db.close();
});

test('scheduler records successful and failed job outcomes', async () => {
  const db = openDb(':memory:');
  const scheduler = createAutomationScheduler({db, now: () => '2026-12-19T08:00:00Z', jobs: [
    {jobKey: 'ok', sport: 'basketball', competition: 'basketball:nba', season: '2026/27', run: async () => ({status: 'succeeded', count: 2})},
    {jobKey: 'bad', sport: 'football', competition: 'football:premier-league', season: '2026/27', run: async () => { throw new Error('provider unavailable'); }},
  ]});
  const result = await scheduler.tick();
  assert.equal(result.status, 'completed');
  assert.deepEqual(db.prepare('SELECT job_key AS jobKey, status FROM automation_runs ORDER BY job_key').all().map(row => ({...row})), [{jobKey: 'bad', status: 'failed'}, {jobKey: 'ok', status: 'succeeded'}]);
  db.close();
});
