'use strict';

const {runHeadAnalyst} = require('./agents/head-analyst');
const {runPostGameAnalyst} = require('./agents/post-game');
const {runThreePmSpecialist} = require('./agents/three-pm-specialist');
const {runThreePmEval} = require('./agents/three-pm-eval');
const {runPfSpecialist} = require('./agents/pf-specialist');
const {runBasketballStatSpecialist} = require('./agents/basketball-stat-specialist');
const {BASKETBALL_STAT_SPECS} = require('./agents/basketball-stat-specs');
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

// Points, rebounds, assists, steals, blocks and turnovers. They follow the Personal Fouls rules: nothing runs when the head
// analyst is blocked, and each run projects only games that have not started. A failure is reported for its own stat, so it
// cannot stop the others or lose the head result that the shortlist is saved from. The answer is a summary, because the
// daily job prints it and the stored run already holds every projection.
function runStatSpecialists(db, adapter, head, options) {
  return Object.fromEntries(Object.values(BASKETBALL_STAT_SPECS).map(({key, agentName}) => {
    if (head.status === 'blocked') return [key, {status: 'skipped', reason: 'head-blocked', agentName}];
    if (!supportsAgent(adapter, key)) return [key, skippedAgentResult(adapter, key)];
    try {
      const run = runBasketballStatSpecialist(db, {stat: key, ...options});
      return [key, {
        status: run.status, agentName, runId: run.id, analyzed: run.result?.analyzed ?? 0,
        ...(run.result?.reason ? {reason: run.result.reason} : {}),
        ...(run.errorMessage ? {error: run.errorMessage} : {}),
      }];
    } catch (error) {
      return [key, {status: 'failed', agentName, error: error.message}];
    }
  }));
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
  // Keep the existing integrity gate's run contract stable.  PF is a shadow
  // child of the healthy basketball workflow and is skipped when the head
  // analyst is blocked before the slate can be trusted.
  const pf = supportsAgent(adapter, 'pf') && head.status !== 'blocked'
    ? runPfSpecialist(db, {sport: adapter.sport, competition: adapter.competition, season, now, horizonHours})
    : head.status === 'blocked'
      ? {status: 'skipped', reason: 'head-blocked', agentName: 'pf-specialist'}
      : skippedAgentResult(adapter, 'pf');
  const stats = runStatSpecialists(db, adapter, head, {sport: adapter.sport, competition: adapter.competition, season, now, horizonHours});
  const status = [head.status, postgame.status, threePm.status, threePmEval.status, pf.status, ...Object.values(stats).map(run => run.status)].includes('failed') ? 'failed'
    : [head.status, postgame.status].includes('blocked') ? 'blocked' : 'completed';
  return {status, head, postgame, threePm, threePmEval, pf, stats, shadowMode: true};
}

module.exports = {latestPredictionRun, runAgentShadowWorkflow};
