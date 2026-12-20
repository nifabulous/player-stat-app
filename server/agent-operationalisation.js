'use strict';

const {runHeadAnalyst} = require('./agents/head-analyst');
const {runPostGameAnalyst} = require('./agents/post-game');
const {runThreePmSpecialist} = require('./agents/three-pm-specialist');
const {runThreePmEval} = require('./agents/three-pm-eval');
const {competitionLeague, resolveAgentAdapter, skippedAgentResult, supportsAgent} = require('./agents/sport-adapters');

function latestPredictionRun(db, {sport = 'basketball', competition = 'global', season = '2026/27', now} = {}) {
  const league = competitionLeague(competition);
  const filter = league ? 'sport = ? AND league = ? AND season = ?' : 'sport = ? AND season = ?';
  const args = league ? [sport, league, season, now, now] : [sport, season, now, now];
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('now must be a valid timestamp');
  const row = db.prepare(`SELECT id, status, generated_at AS generatedAt, cutoff_at AS cutoffAt FROM prediction_runs
    WHERE ${filter} AND status = 'succeeded' AND generated_at <= ? AND cutoff_at <= ? AND cutoff_at <= generated_at
    ORDER BY generated_at DESC, id DESC LIMIT 1`).get(...args);
  return row && Number.isFinite(Date.parse(row.generatedAt)) && Number.isFinite(Date.parse(row.cutoffAt))
    && Date.parse(row.cutoffAt) <= Date.parse(row.generatedAt) && Date.parse(row.generatedAt) <= nowMs && Date.parse(row.cutoffAt) <= nowMs
    ? row.id : null;
}

function runAgentShadowWorkflow(db, {sport = 'basketball', competition = 'global', season = '2026/27', now = new Date().toISOString(), horizonHours = 24} = {}) {
  const adapter = resolveAgentAdapter({sport, competition});
  const head = supportsAgent(adapter, 'head')
    ? runHeadAnalyst(db, {sport: adapter.sport, competition: adapter.competition, season, now, horizonHours})
    : skippedAgentResult(adapter, 'head');
  const runId = latestPredictionRun(db, {sport: adapter.sport, competition: adapter.competition, season, now});
  const postgame = runId
    ? runPostGameAnalyst(db, {sport: adapter.sport, competition: adapter.competition, season, runId, now})
    : {status: 'skipped', reason: 'no-prediction-run'};
  const threePm = supportsAgent(adapter, 'three-pm')
    ? runThreePmSpecialist(db, {sport: adapter.sport, competition: adapter.competition, season, now, horizonHours})
    : skippedAgentResult(adapter, 'three-pm');
  const threePmEval = supportsAgent(adapter, 'three-pm')
    ? runThreePmEval(db, {sport: adapter.sport, competition: adapter.competition, season, now})
    : skippedAgentResult(adapter, 'three-pm-eval');
  const status = [head.status, postgame.status, threePm.status, threePmEval.status].includes('failed') ? 'failed'
    : [head.status, postgame.status].includes('blocked') ? 'blocked' : 'completed';
  return {status, head, postgame, threePm, threePmEval, shadowMode: true};
}

module.exports = {latestPredictionRun, runAgentShadowWorkflow};
