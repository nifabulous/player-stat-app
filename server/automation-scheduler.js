'use strict';

const crypto = require('node:crypto');

function stamp(value) {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error('automation timestamp must be valid');
  return parsed.toISOString();
}

function claimAutomationRun(db, {jobKey, sport = 'basketball', competition = 'global', season = '2026/27', scheduledFor, now = new Date().toISOString(), staleAfterMs = 30 * 60 * 1000, dedupeWindowMs = 0} = {}) {
  if (!jobKey) throw new Error('jobKey is required');
  if (!Number.isFinite(Number(staleAfterMs)) || Number(staleAfterMs) < 0) throw new Error('staleAfterMs must be non-negative');
  const startedAt = stamp(now);
  const dueAt = stamp(scheduledFor || now);
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare(`SELECT id, status, started_at AS startedAt, completed_at AS completedAt, result_json AS resultJson, error_message AS errorMessage
      FROM automation_runs WHERE job_key = ? AND sport = ? AND competition = ? AND season = ? AND scheduled_for = ?`)
      .get(jobKey, sport, competition, season, dueAt);
    const recent = db.prepare(`SELECT id, status, started_at AS startedAt, scheduled_for AS scheduledFor
      FROM automation_runs WHERE job_key = ? AND sport = ? AND competition = ? AND season = ? ORDER BY started_at DESC LIMIT 1`)
      .get(jobKey, sport, competition, season);
    const recentAgeMs = recent?.startedAt ? Date.parse(startedAt) - Date.parse(recent.startedAt) : Infinity;
    if (!existing && recent?.status === 'running' && recentAgeMs < Number(staleAfterMs)) {
      db.exec('COMMIT');
      return {claimed: false, reason: 'in-progress', run: recent};
    }
    if (!existing && recent && recent.scheduledFor !== dueAt && Date.parse(startedAt) - Date.parse(recent.startedAt) >= 0
      && Date.parse(startedAt) - Date.parse(recent.startedAt) < dedupeWindowMs) {
      db.exec('COMMIT');
      return {claimed: false, reason: 'duplicate-window', run: recent};
    }
    const ageMs = existing?.startedAt ? Date.parse(startedAt) - Date.parse(existing.startedAt) : Infinity;
    if (existing && existing.status === 'succeeded') {
      db.exec('COMMIT');
      return {claimed: false, reason: 'already-succeeded', run: existing};
    }
    if (existing && existing.status === 'running' && ageMs < staleAfterMs) {
      db.exec('COMMIT');
      return {claimed: false, reason: 'in-progress', run: existing};
    }
    const id = existing?.id || crypto.randomUUID();
    const attemptToken = crypto.randomUUID();
    db.prepare(`INSERT INTO automation_runs
      (id, job_key, sport, competition, season, scheduled_for, attempt_token, started_at, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running')
      ON CONFLICT(job_key, sport, competition, season, scheduled_for) DO UPDATE SET
        attempt_token = excluded.attempt_token, started_at = excluded.started_at, completed_at = NULL, status = 'running', result_json = NULL, error_message = NULL`)
      .run(id, jobKey, sport, competition, season, dueAt, attemptToken, startedAt);
    db.exec('COMMIT');
    return {claimed: true, runId: id, attemptToken, run: {id, jobKey, sport, competition, season, scheduledFor: dueAt, startedAt, attemptToken}};
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

function completeAutomationRun(db, {runId, attemptToken, status = 'succeeded', result = null, error = null, now = new Date().toISOString()} = {}) {
  if (!runId) throw new Error('runId is required');
  if (!attemptToken) throw new Error('attemptToken is required');
  if (!['succeeded', 'failed', 'skipped'].includes(status)) throw new Error('automation status is invalid');
  const completedAt = stamp(now);
  const update = db.prepare('UPDATE automation_runs SET completed_at = ?, status = ?, result_json = ?, error_message = ? WHERE id = ? AND status = \'running\' AND attempt_token = ?')
    .run(completedAt, status, result === null ? null : JSON.stringify(result), error ? String(error) : null, runId, attemptToken);
  if (!update.changes) return null;
  return db.prepare('SELECT id, job_key AS jobKey, sport, competition, season, scheduled_for AS scheduledFor, started_at AS startedAt, completed_at AS completedAt, status, result_json AS resultJson, error_message AS errorMessage FROM automation_runs WHERE id = ?').get(runId);
}

function createAutomationScheduler({db, jobs = [], intervalMs = 60_000, now = () => new Date().toISOString(), setIntervalFn = setInterval, clearIntervalFn = clearInterval, logger = console} = {}) {
  let timer = null;
  let running = false;
  const lastRunMs = new Map();
  const definitions = jobs.map(job => ({...job, intervalMs: Number(job.intervalMs || intervalMs)}));

  async function tick() {
    if (running) return {status: 'skipped', reason: 'automation-in-progress'};
    running = true;
    try {
      const tickCurrent = stamp(typeof now === 'function' ? now() : now);
      const currentMs = Date.parse(tickCurrent);
      const results = [];
      for (const job of definitions) {
        const identity = [job.jobKey, job.sport, job.competition, job.season].join('|');
        const previousRunMs = lastRunMs.get(identity);
        if (previousRunMs !== undefined && currentMs - previousRunMs < job.intervalMs) continue;
        const slotMs = Math.floor(currentMs / job.intervalMs) * job.intervalMs;
        const scheduledFor = new Date(slotMs).toISOString();
        const jobStartedAt = stamp(typeof now === 'function' ? now() : now);
        const claim = claimAutomationRun(db, {jobKey: job.jobKey, sport: job.sport, competition: job.competition, season: job.season, scheduledFor, now: jobStartedAt, dedupeWindowMs: job.intervalMs});
        if (!claim.claimed) { results.push({jobKey: job.jobKey, status: 'skipped', reason: claim.reason}); continue; }
        lastRunMs.set(identity, currentMs);
        try {
          const result = await job.run({db, now: jobStartedAt, jobKey: job.jobKey, sport: job.sport, competition: job.competition, season: job.season});
          const status = result?.status === 'failed' ? 'failed' : result?.status === 'skipped' ? 'skipped' : 'succeeded';
          completeAutomationRun(db, {runId: claim.runId, attemptToken: claim.attemptToken, status, result: result ?? null, now: stamp(typeof now === 'function' ? now() : now)});
          results.push({jobKey: job.jobKey, status});
        } catch (error) {
          completeAutomationRun(db, {runId: claim.runId, attemptToken: claim.attemptToken, status: 'failed', error: error.message, now: stamp(typeof now === 'function' ? now() : now)});
          results.push({jobKey: job.jobKey, status: 'failed', error: error.message});
          logger.error?.(`Automation job ${job.jobKey} failed: ${error.message}`);
        }
      }
      return {status: 'completed', results};
    } catch (error) {
      logger.error?.(`Automation scheduler failed: ${error.message}`);
      return {status: 'failed', error: error.message};
    } finally { running = false; }
  }

  return {
    start() { if (timer !== null) return Promise.resolve({status: 'already-started'}); const immediate = tick(); timer = setIntervalFn(() => { void tick(); }, intervalMs); timer?.unref?.(); return immediate; },
    stop() { if (timer !== null) clearIntervalFn(timer); timer = null; },
    tick,
    get running() { return running; },
  };
}

module.exports = {claimAutomationRun, completeAutomationRun, createAutomationScheduler};
