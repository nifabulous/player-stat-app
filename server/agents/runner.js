'use strict';

const crypto = require('node:crypto');

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function inputHash({agentName, agentVersion, sport, competition = 'global', season, scope}) {
  return crypto.createHash('sha256').update(JSON.stringify({agentName, agentVersion, sport, competition, season, scope})).digest('hex');
}

function mapRun(row, {idempotent = false} = {}) {
  return {...row, scope: parseJson(row.scopeJson, {}), result: parseJson(row.resultJson, null), idempotent};
}

function runAgent(db, {
  agentName, agentVersion = '1', workflowId = null, sport = 'basketball', competition = 'global', season = '2026/27', scope = {},
  provider = 'deterministic', model = 'rules', execute, now = new Date().toISOString(), clock = () => new Date().toISOString(), staleAfterMs = 30 * 60 * 1000,
} = {}) {
  if (!agentName || typeof execute !== 'function') throw new Error('agent name and execute function are required');
  const competitionKey = String(competition || 'global').trim() || 'global';
  const hash = inputHash({agentName, agentVersion, sport, competition: competitionKey, season, scope});
  const startedAt = new Date(now).toISOString();
  const load = () => db.prepare(`SELECT id, agent_name AS agentName, agent_version AS agentVersion, workflow_id AS workflowId,
      sport, competition, season, scope_json AS scopeJson, input_hash AS inputHash, status, provider, model,
      input_tokens AS inputTokens, output_tokens AS outputTokens, cost_usd AS costUsd,
      started_at AS startedAt, completed_at AS completedAt, error_message AS errorMessage, result_json AS resultJson
    FROM agent_runs WHERE agent_name = ? AND agent_version = ? AND input_hash = ?`).get(agentName, agentVersion, hash);
  let id;
  try {
    db.exec('BEGIN IMMEDIATE');
    const existing = load();
    const runningAge = existing?.status === 'running' ? Date.parse(startedAt) - Date.parse(existing.startedAt) : null;
    if (existing && ['completed', 'partial', 'blocked', 'skipped', 'cancelled'].includes(existing.status)) {
      db.exec('COMMIT');
      return mapRun(existing, {idempotent: true});
    }
    if (existing?.status === 'running' && Number.isFinite(runningAge) && runningAge < Number(staleAfterMs)) {
      db.exec('COMMIT');
      return mapRun(existing, {idempotent: true});
    }
    id = existing?.id || crypto.randomUUID();
    if (existing) {
      db.prepare(`UPDATE agent_runs SET workflow_id = ?, sport = ?, competition = ?, season = ?, scope_json = ?, status = 'running',
        provider = ?, model = ?, started_at = ?, completed_at = NULL, error_message = NULL, result_json = NULL WHERE id = ?`)
        .run(workflowId, sport, competitionKey, season, JSON.stringify(scope), provider, model, startedAt, id);
    } else {
      db.prepare(`INSERT INTO agent_runs
        (id, agent_name, agent_version, workflow_id, sport, competition, season, scope_json, input_hash, status, provider, model, started_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)`)
        .run(id, agentName, agentVersion, workflowId, sport, competitionKey, season, JSON.stringify(scope), hash, provider, model, startedAt);
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    const existing = load();
    if (existing) return mapRun(existing, {idempotent: true});
    throw error;
  }
  try {
    const result = execute({db, id, agentName, agentVersion, sport, competition: competitionKey, season, scope, now});
    const status = ['completed', 'partial', 'blocked', 'skipped', 'cancelled'].includes(result?.status) ? result.status : 'completed';
    const completedAt = new Date(clock()).toISOString();
    db.prepare(`UPDATE agent_runs SET status = ?, completed_at = ?, result_json = ? WHERE id = ?`)
      .run(status, completedAt, JSON.stringify(result ?? {}), id);
    return mapRun(db.prepare(`SELECT id, agent_name AS agentName, agent_version AS agentVersion, workflow_id AS workflowId,
      sport, competition, season, scope_json AS scopeJson, input_hash AS inputHash, status, provider, model,
      input_tokens AS inputTokens, output_tokens AS outputTokens, cost_usd AS costUsd,
      started_at AS startedAt, completed_at AS completedAt, error_message AS errorMessage, result_json AS resultJson
      FROM agent_runs WHERE id = ?`).get(id));
  } catch (error) {
    db.prepare('UPDATE agent_runs SET status = \'failed\', completed_at = ?, error_message = ? WHERE id = ?')
      .run(new Date(clock()).toISOString(), error.message, id);
    return mapRun(db.prepare(`SELECT id, agent_name AS agentName, agent_version AS agentVersion, workflow_id AS workflowId,
      sport, competition, season, scope_json AS scopeJson, input_hash AS inputHash, status, provider, model,
      input_tokens AS inputTokens, output_tokens AS outputTokens, cost_usd AS costUsd,
      started_at AS startedAt, completed_at AS completedAt, error_message AS errorMessage, result_json AS resultJson
      FROM agent_runs WHERE id = ?`).get(id));
  }
}

module.exports = {inputHash, runAgent};
