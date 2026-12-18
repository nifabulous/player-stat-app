'use strict';

const {runHeadAnalyst} = require('./agents/head-analyst');
const {runPostGameAnalyst} = require('./agents/post-game');
const {resolveAgentAdapter, skippedAgentResult, supportsAgent} = require('./agents/sport-adapters');

function latestPredictionRun(db, {sport = 'basketball', season = '2026/27', now} = {}) {
  return db.prepare(`SELECT id FROM prediction_runs
    WHERE sport = ? AND season = ? AND generated_at <= ? ORDER BY generated_at DESC, id DESC LIMIT 1`).get(sport, season, now)?.id || null;
}

function runAgentShadowWorkflow(db, {sport = 'basketball', competition = 'global', season = '2026/27', now = new Date().toISOString(), horizonHours = 24} = {}) {
  const adapter = resolveAgentAdapter({sport, competition});
  const head = supportsAgent(adapter, 'head')
    ? runHeadAnalyst(db, {sport, competition: adapter.competition, season, now, horizonHours})
    : skippedAgentResult(adapter, 'head');
  const runId = latestPredictionRun(db, {sport, season, now});
  const postgame = runId
    ? runPostGameAnalyst(db, {sport, competition: adapter.competition, season, runId, now})
    : {status: 'skipped', reason: 'no-prediction-run'};
  const status = [head.status, postgame.status].includes('failed') ? 'failed'
    : [head.status, postgame.status].includes('blocked') ? 'blocked' : 'completed';
  return {status, head, postgame, shadowMode: true};
}

module.exports = {latestPredictionRun, runAgentShadowWorkflow};
