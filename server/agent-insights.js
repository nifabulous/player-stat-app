'use strict';

function getAgentInsights(db, {sport = 'basketball', season = '2026/27', limit = 100} = {}) {
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  const runs = db.prepare(`SELECT id, agent_name AS agentName, agent_version AS agentVersion, status, provider, model,
      started_at AS startedAt, completed_at AS completedAt, error_message AS errorMessage
    FROM agent_runs WHERE sport = ? AND season = ? ORDER BY started_at DESC, id DESC LIMIT ?`).all(sport, season, safeLimit);
  const agents = new Map();
  for (const run of runs) {
    if (!agents.has(run.agentName)) agents.set(run.agentName, {agentName: run.agentName, executions: 0, completed: 0, failed: 0, blocked: 0, partial: 0, lastRun: null});
    const summary = agents.get(run.agentName);
    summary.executions++;
    if (run.status === 'completed') summary.completed++;
    if (run.status === 'failed') summary.failed++;
    if (run.status === 'blocked') summary.blocked++;
    if (run.status === 'partial') summary.partial++;
    if (!summary.lastRun) summary.lastRun = run;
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
    executions: runs.length,
    completed: runs.filter(run => run.status === 'completed').length,
    failed: runs.filter(run => run.status === 'failed').length,
    blocked: runs.filter(run => run.status === 'blocked').length,
    partial: runs.filter(run => run.status === 'partial').length,
    openFindings: findings.filter(row => row.status === 'open').reduce((sum, row) => sum + row.count, 0),
    decisions: decisions.reduce((sum, row) => sum + row.total, 0),
  };
  return {sport, season, generatedAt: new Date().toISOString(), totals, agents: [...agents.values()], findings, decisions};
}

module.exports = {getAgentInsights};
