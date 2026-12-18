'use strict';

const {runHeadAnalyst} = require('./agents/head-analyst');
const {runPostGameAnalyst} = require('./agents/post-game');
const {competitionLeague, resolveAgentAdapter, skippedAgentResult, supportsAgent} = require('./agents/sport-adapters');

function latestPredictionRun(db, {sport = 'basketball', competition = 'global', season = '2026/27', now} = {}) {
  const league = competitionLeague(competition);
  const filter = league ? 'sport = ? AND league = ? AND season = ?' : 'sport = ? AND season = ?';
  const args = league ? [sport, league, season, now] : [sport, season, now];
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('now must be a valid timestamp');
  return db.prepare(`SELECT id, status, generated_at AS generatedAt, cutoff_at AS cutoffAt FROM prediction_runs
    WHERE ${filter}`).all(...args.slice(0, -1))
    .filter(row => row.status === 'succeeded'
      && Number.isFinite(Date.parse(row.generatedAt)) && Number.isFinite(Date.parse(row.cutoffAt))
      && Date.parse(row.cutoffAt) <= Date.parse(row.generatedAt)
      && Date.parse(row.generatedAt) <= nowMs && Date.parse(row.cutoffAt) <= nowMs)
    .sort((left, right) => Date.parse(right.generatedAt) - Date.parse(left.generatedAt) || String(right.id).localeCompare(String(left.id)))[0]?.id || null;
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
  const status = [head.status, postgame.status].includes('failed') ? 'failed'
    : [head.status, postgame.status].includes('blocked') ? 'blocked' : 'completed';
  return {status, head, postgame, shadowMode: true};
}

module.exports = {latestPredictionRun, runAgentShadowWorkflow};
