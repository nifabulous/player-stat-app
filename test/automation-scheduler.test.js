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
  completeAutomationRun(db, {runId: first.runId, attemptToken: first.attemptToken, status: 'succeeded', result: {ok: true}, now: '2026-12-19T08:02:00Z'});
  assert.equal(claimAutomationRun(db, {jobKey: 'daily', sport: 'football', competition: 'football:premier-league', season: '2026/27', scheduledFor: '2026-12-19T08:00:00Z', now: '2026-12-19T08:03:00Z'}).reason, 'already-succeeded');
  db.close();
});

test('stale attempts cannot complete over a reclaimed run', () => {
  const db = openDb(':memory:');
  const first = claimAutomationRun(db, {jobKey: 'retry', scheduledFor: '2026-12-19T08:00:00Z', now: '2026-12-19T08:00:00Z'});
  const second = claimAutomationRun(db, {jobKey: 'retry', scheduledFor: '2026-12-19T08:00:00Z', now: '2026-12-19T09:00:00Z', staleAfterMs: 1});
  assert.equal(second.claimed, true);
  assert.equal(completeAutomationRun(db, {runId: first.runId, attemptToken: first.attemptToken, status: 'succeeded', now: '2026-12-19T09:01:00Z'}), null);
  assert.equal(completeAutomationRun(db, {runId: second.runId, attemptToken: second.attemptToken, status: 'succeeded', now: '2026-12-19T09:02:00Z'}).status, 'succeeded');
  db.close();
});

test('a backward clock does not reclaim an active run', () => {
  const db = openDb(':memory:');
  const first = claimAutomationRun(db, {jobKey: 'clock', now: '2026-12-19T08:00:00Z', scheduledFor: '2026-12-19T08:00:00Z'});
  const second = claimAutomationRun(db, {jobKey: 'clock', now: '2026-12-19T07:59:00Z', scheduledFor: '2026-12-19T08:01:00Z'});
  assert.equal(second.claimed, false);
  assert.equal(second.reason, 'in-progress');
  assert.equal(second.run.id, first.runId);
  db.close();
});

test('scheduler records successful and failed job outcomes', async () => {
  const db = openDb(':memory:');
  const scheduler = createAutomationScheduler({db, now: () => '2026-12-19T08:00:00Z', jobs: [
    {jobKey: 'ok', sport: 'basketball', competition: 'basketball:nba', season: '2026/27', run: async () => ({status: 'succeeded', count: 2})},
    {jobKey: 'bad', sport: 'football', competition: 'football:premier-league', season: '2026/27', run: async () => { throw new Error('provider unavailable'); }},
    {jobKey: 'returned-failure', sport: 'basketball', competition: 'basketball:nba', season: '2026/27', run: async () => ({status: 'failed', reason: 'upstream'})},
  ]});
  const result = await scheduler.tick();
  assert.equal(result.status, 'completed');
  assert.deepEqual(db.prepare('SELECT job_key AS jobKey, status FROM automation_runs ORDER BY job_key').all().map(row => ({...row})), [{jobKey: 'bad', status: 'failed'}, {jobKey: 'ok', status: 'succeeded'}, {jobKey: 'returned-failure', status: 'failed'}]);
  db.close();
});

test('different scheduler instances share the same interval slot', async () => {
  const db = openDb(':memory:');
  const job = {jobKey: 'slot', sport: 'basketball', competition: 'basketball:nba', season: '2026/27', intervalMs: 60_000, run: async () => ({status: 'succeeded'})};
  await createAutomationScheduler({db, jobs: [job], now: () => '2026-12-19T08:00:01Z'}).tick();
  const second = await createAutomationScheduler({db, jobs: [job], now: () => '2026-12-19T08:00:59Z'}).tick();
  assert.equal(second.results[0].reason, 'already-succeeded');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM automation_runs WHERE job_key = 'slot'").get().n, 1);
  db.close();
});

test('delayed ticks across a slot boundary stay within one dedupe window', async () => {
  const db = openDb(':memory:');
  const job = {jobKey: 'boundary', intervalMs: 60_000, run: async () => ({status: 'succeeded'})};
  await createAutomationScheduler({db, jobs: [job], now: () => '2026-12-19T08:00:59Z'}).tick();
  const second = await createAutomationScheduler({db, jobs: [job], now: () => '2026-12-19T08:01:01Z'}).tick();
  assert.equal(second.results[0].reason, 'duplicate-window');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM automation_runs WHERE job_key = 'boundary'").get().n, 1);
  db.close();
});

test('same job key in separate scopes keeps independent cadence', async () => {
  const db = openDb(':memory:');
  const scheduler = createAutomationScheduler({db, now: () => '2026-12-19T08:00:00Z', jobs: [
    {jobKey: 'shared', sport: 'basketball', competition: 'basketball:nba', season: '2026/27', run: async () => ({status: 'succeeded'})},
    {jobKey: 'shared', sport: 'basketball', competition: 'basketball:wnba', season: '2026/27', run: async () => ({status: 'succeeded'})},
  ]});
  const result = await scheduler.tick();
  assert.equal(result.results.length, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM automation_runs WHERE job_key = 'shared'").get().n, 2);
  db.close();
});

test('per-job intervals do not starve on a faster scheduler tick', async () => {
  const db = openDb(':memory:');
  let current = '2026-12-19T08:00:00Z';
  let calls = 0;
  const scheduler = createAutomationScheduler({db, now: () => current, jobs: [{jobKey: 'slow', intervalMs: 300_000, run: async () => { calls++; return {status: 'succeeded'}; }}]});
  await scheduler.tick(); current = '2026-12-19T08:01:00Z'; await scheduler.tick(); current = '2026-12-19T08:05:00Z'; await scheduler.tick();
  assert.equal(calls, 2);
  db.close();
});

test('an invalid clock does not permanently lock the scheduler', async () => {
  const db = openDb(':memory:');
  const scheduler = createAutomationScheduler({db, now: () => 'not-a-time', jobs: []});
  const first = await scheduler.tick();
  assert.equal(first.status, 'failed');
  assert.equal(scheduler.running, false);
  db.close();
});
