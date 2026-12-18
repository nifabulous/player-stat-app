'use strict';

const MAX_INSIGHT_EXECUTIONS = 10000;

function getAgentInsights(db, {sport = 'basketball', season = '2026/27', limit = 100} = {}) {
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  const totalRunCount = Number(db.prepare('SELECT COUNT(*) AS count FROM agent_runs WHERE sport = ? AND season = ?').get(sport, season).count || 0);
  if (totalRunCount > MAX_INSIGHT_EXECUTIONS) throw new Error(`agent insight history exceeds ${MAX_INSIGHT_EXECUTIONS} executions; narrow retention before loading insights`);
  const runs = db.prepare(`SELECT id, agent_name AS agentName, agent_version AS agentVersion, status, provider, model,
      started_at AS startedAt, completed_at AS completedAt
    FROM agent_runs WHERE sport = ? AND season = ? ORDER BY started_at DESC, id DESC LIMIT ?`).all(sport, season, safeLimit);
  const agents = new Map();
  const executionCounts = db.prepare(`SELECT agent_name AS agentName, status, COUNT(*) AS count
    FROM agent_runs WHERE sport = ? AND season = ? GROUP BY agent_name, status`).all(sport, season);
  for (const row of executionCounts) {
    if (!agents.has(row.agentName)) agents.set(row.agentName, {agentName: row.agentName, executions: 0, completed: 0, failed: 0, blocked: 0, partial: 0, lastRun: null});
    const summary = agents.get(row.agentName);
    summary.executions += Number(row.count || 0);
    if (row.status === 'completed') summary.completed += Number(row.count || 0);
    if (row.status === 'failed') summary.failed += Number(row.count || 0);
    if (row.status === 'blocked') summary.blocked += Number(row.count || 0);
    if (row.status === 'partial') summary.partial += Number(row.count || 0);
  }
  for (const run of runs) {
    if (!agents.has(run.agentName)) agents.set(run.agentName, {agentName: run.agentName, executions: 0, completed: 0, failed: 0, blocked: 0, partial: 0, lastRun: null});
    const summary = agents.get(run.agentName);
    if (!summary.lastRun) summary.lastRun = run;
  }
  const latestRuns = db.prepare(`SELECT id, agent_name AS agentName, agent_version AS agentVersion, status, provider, model,
      started_at AS startedAt, completed_at AS completedAt
    FROM (SELECT ar.*, ROW_NUMBER() OVER (PARTITION BY agent_name ORDER BY started_at DESC, id DESC) AS runRank
      FROM agent_runs ar WHERE sport = ? AND season = ?) ranked WHERE runRank = 1`).all(sport, season);
  for (const run of latestRuns) {
    if (!agents.has(run.agentName)) agents.set(run.agentName, {agentName: run.agentName, executions: 0, completed: 0, failed: 0, blocked: 0, partial: 0, lastRun: null});
    agents.get(run.agentName).lastRun = run;
  }
  const findings = db.prepare(`SELECT finding_type AS findingType, severity, f.status AS status, COUNT(*) AS count
    FROM agent_findings f JOIN agent_runs r ON r.id = f.agent_run_id
    WHERE r.sport = ? AND r.season = ? GROUP BY finding_type, severity, f.status ORDER BY count DESC, findingType ASC`).all(sport, season)
    .map(row => ({...row, count: Number(row.count || 0)}));
  const decisions = db.prepare(`WITH latest_results AS (
      SELECT r.selection_id, r.status FROM prediction_selection_results r
      WHERE r.revision = (SELECT MAX(r2.revision) FROM prediction_selection_results r2 WHERE r2.selection_id = r.selection_id)
    ) SELECT d.decision, COUNT(*) AS total,
      SUM(CASE WHEN lr.status = 'won' THEN 1 ELSE 0 END) AS wins,
      SUM(CASE WHEN lr.status = 'lost' THEN 1 ELSE 0 END) AS losses,
      SUM(CASE WHEN lr.status = 'push' THEN 1 ELSE 0 END) AS pushes,
      SUM(CASE WHEN lr.status IS NULL THEN 1 ELSE 0 END) AS pending
    FROM agent_decisions d JOIN agent_runs r ON r.id = d.agent_run_id
    JOIN prediction_selections s ON s.id = d.selection_id
    LEFT JOIN latest_results lr ON lr.selection_id = s.id
    WHERE r.sport = ? AND r.season = ? GROUP BY d.decision ORDER BY d.decision`).all(sport, season)
    .map(row => ({decision: row.decision, total: Number(row.total || 0), wins: Number(row.wins || 0), losses: Number(row.losses || 0), pushes: Number(row.pushes || 0), pending: Number(row.pending || 0)}));
  const totals = {
    executions: totalRunCount,
    completed: executionCounts.filter(row => row.status === 'completed').reduce((sum, row) => sum + Number(row.count || 0), 0),
    failed: executionCounts.filter(row => row.status === 'failed').reduce((sum, row) => sum + Number(row.count || 0), 0),
    blocked: executionCounts.filter(row => row.status === 'blocked').reduce((sum, row) => sum + Number(row.count || 0), 0),
    partial: executionCounts.filter(row => row.status === 'partial').reduce((sum, row) => sum + Number(row.count || 0), 0),
    openFindings: findings.filter(row => row.status === 'open').reduce((sum, row) => sum + row.count, 0),
    decisions: decisions.reduce((sum, row) => sum + row.total, 0),
  };
  return {sport, season, generatedAt: new Date().toISOString(), limit: safeLimit, runs, totals, agents: [...agents.values()], findings, decisions};
}

module.exports = {getAgentInsights};
