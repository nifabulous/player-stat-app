'use strict';

const {runHeadAnalyst} = require('./agents/head-analyst');
const {runPostGameAnalyst} = require('./agents/post-game');

function latestPredictionRun(db, {sport = 'basketball', season = '2026/27', now} = {}) {
  return db.prepare(`SELECT id FROM prediction_runs
    WHERE sport = ? AND season = ? AND generated_at <= ? ORDER BY generated_at DESC, id DESC LIMIT 1`).get(sport, season, now)?.id || null;
}

function runAgentShadowWorkflow(db, {sport = 'basketball', season = '2026/27', now = new Date().toISOString(), horizonHours = 24} = {}) {
  const head = runHeadAnalyst(db, {sport, season, now, horizonHours});
  const runId = latestPredictionRun(db, {sport, season, now});
  const postgame = runId
    ? runPostGameAnalyst(db, {sport, season, runId, now})
    : {status: 'skipped', reason: 'no-prediction-run'};
  const status = [head.status, postgame.status].includes('failed') ? 'failed'
    : [head.status, postgame.status].includes('blocked') ? 'blocked' : 'completed';
  return {status, head, postgame, shadowMode: true};
}

module.exports = {latestPredictionRun, runAgentShadowWorkflow};
