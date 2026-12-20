'use strict';

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function formatSpecialistReport(row, {sport, season, shadowOnly = true} = {}) {
  if (!row) return {
    sport, season, shadowOnly, hasRun: false, status: 'never-run', runId: null,
    startedAt: null, completedAt: null, result: {status: 'never-run', shadowOnly, projections: []},
  };
  return {
    sport: row.sport, season: row.season, shadowOnly, hasRun: true, status: row.status,
    runId: row.id, startedAt: row.startedAt, completedAt: row.completedAt,
    errorMessage: row.errorMessage || null, scope: parseJson(row.scopeJson, {}),
    result: parseJson(row.resultJson, {}),
  };
}

function getLatestSpecialistReport(db, {agentName, sport = 'basketball', season = '2026/27', shadowOnly = true} = {}) {
  const row = db.prepare(`
    SELECT id, sport, season, status, started_at AS startedAt, completed_at AS completedAt,
           error_message AS errorMessage, scope_json AS scopeJson, result_json AS resultJson
    FROM agent_runs WHERE agent_name = ? AND sport = ? AND season = ?
    ORDER BY started_at DESC, id DESC LIMIT 1
  `).get(agentName, sport, season);
  return formatSpecialistReport(row, {sport, season, shadowOnly});
}

function getSpecialistReportByRunId(db, {agentName, runId, sport = 'basketball', season = '2026/27', shadowOnly = true} = {}) {
  const id = String(runId || '').trim();
  if (!id) return null;
  const row = db.prepare(`
    SELECT id, sport, season, status, started_at AS startedAt, completed_at AS completedAt,
           error_message AS errorMessage, scope_json AS scopeJson, result_json AS resultJson
    FROM agent_runs WHERE agent_name = ? AND id = ? AND sport = ? AND season = ? LIMIT 1
  `).get(agentName, id, sport, season);
  return row ? formatSpecialistReport(row, {sport, season, shadowOnly}) : null;
}

module.exports = {formatSpecialistReport, getLatestSpecialistReport, getSpecialistReportByRunId};
