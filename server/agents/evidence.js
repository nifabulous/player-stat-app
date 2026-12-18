'use strict';

const crypto = require('node:crypto');

function hash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function text(value, field, {required = false} = {}) {
  if (value === null || value === undefined) {
    if (required) throw new Error(`${field} is required`);
    return null;
  }
  const result = String(value).trim();
  if (required && !result) throw new Error(`${field} is required`);
  return result || null;
}

function json(value, field) {
  try {
    const serialized = JSON.stringify(value ?? {});
    if (serialized === undefined) throw new Error('undefined');
    return serialized;
  } catch { throw new Error(`${field} must be serializable`); }
}

function requireAgentRun(db, agentRunId) {
  if (!agentRunId || !db.prepare('SELECT 1 AS found FROM agent_runs WHERE id = ?').get(agentRunId)) {
    throw new Error('agent run does not exist');
  }
}

function recordAgentEvidence(db, {agentRunId, evidence = [], now = new Date().toISOString()} = {}) {
  requireAgentRun(db, agentRunId);
  if (!Array.isArray(evidence)) throw new Error('evidence must be an array');
  const insert = db.prepare(`INSERT OR IGNORE INTO agent_evidence
    (id, agent_run_id, game_id, player_id, source_type, source_url, source_record_id, published_at,
      observed_at, expires_at, content_hash, evidence_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let inserted = 0;
  const ids = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const item of evidence) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('each evidence item must be an object');
      const sourceType = text(item.sourceType ?? item.source_type, 'sourceType', {required: true});
      const observedAt = text(item.observedAt ?? item.observed_at, 'observedAt', {required: true});
      const payload = item.evidence ?? item.payload ?? {};
      const contentHash = text(item.contentHash ?? item.content_hash, 'contentHash') || hash({
        sourceType, sourceUrl: text(item.sourceUrl ?? item.source_url, 'sourceUrl'),
        sourceRecordId: text(item.sourceRecordId ?? item.source_record_id, 'sourceRecordId'), payload,
      });
      const id = text(item.id, 'id') || `evidence-${hash({agentRunId, contentHash})}`;
      const result = insert.run(id, agentRunId, text(item.gameId ?? item.game_id, 'gameId'),
        text(item.playerId ?? item.player_id, 'playerId'), sourceType,
        text(item.sourceUrl ?? item.source_url, 'sourceUrl'), text(item.sourceRecordId ?? item.source_record_id, 'sourceRecordId'),
        text(item.publishedAt ?? item.published_at, 'publishedAt'), observedAt,
        text(item.expiresAt ?? item.expires_at, 'expiresAt'), contentHash, json(payload, 'evidence'), now);
      if (result.changes) inserted++;
      ids.push(id);
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
  return {inserted, skipped: evidence.length - inserted, ids};
}

function recordAgentFindings(db, {agentRunId, findings = [], now = new Date().toISOString()} = {}) {
  requireAgentRun(db, agentRunId);
  if (!Array.isArray(findings)) throw new Error('findings must be an array');
  const insert = db.prepare(`INSERT OR IGNORE INTO agent_findings
    (id, agent_run_id, game_id, player_id, finding_type, severity, summary, evidence_ids_json,
      recommendation, status, fingerprint, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let inserted = 0;
  const ids = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const item of findings) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('each finding must be an object');
      const findingType = text(item.findingType ?? item.finding_type ?? item.type, 'findingType', {required: true});
      const severity = text(item.severity || 'informational', 'severity', {required: true});
      if (!['informational', 'low', 'medium', 'high', 'critical'].includes(severity)) throw new Error('finding severity is invalid');
      const summary = text(item.summary, 'summary', {required: true});
      const evidenceIds = Array.isArray(item.evidenceIds ?? item.evidence_ids) ? (item.evidenceIds ?? item.evidence_ids) : [];
      const status = text(item.status || 'open', 'status', {required: true});
      if (!['open', 'resolved', 'dismissed'].includes(status)) throw new Error('finding status is invalid');
      const fingerprint = text(item.fingerprint, 'fingerprint') || hash({
        gameId: text(item.gameId ?? item.game_id, 'gameId'), playerId: text(item.playerId ?? item.player_id, 'playerId'),
        findingType, severity, summary, evidenceIds, recommendation: text(item.recommendation, 'recommendation'),
      });
      const id = text(item.id, 'id') || `finding-${hash({agentRunId, fingerprint})}`;
      const result = insert.run(id, agentRunId, text(item.gameId ?? item.game_id, 'gameId'),
        text(item.playerId ?? item.player_id, 'playerId'), findingType, severity, summary, JSON.stringify(evidenceIds),
        text(item.recommendation, 'recommendation'), status, fingerprint, now, now);
      if (result.changes) inserted++;
      ids.push(id);
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
  return {inserted, skipped: findings.length - inserted, ids};
}

function listAgentEvidence(db, {agentRunId, gameId = null, playerId = null} = {}) {
  const clauses = ['agent_run_id = ?'];
  const params = [agentRunId];
  if (gameId) { clauses.push('game_id = ?'); params.push(gameId); }
  if (playerId) { clauses.push('player_id = ?'); params.push(playerId); }
  return db.prepare(`SELECT id, agent_run_id AS agentRunId, game_id AS gameId, player_id AS playerId,
      source_type AS sourceType, source_url AS sourceUrl, source_record_id AS sourceRecordId,
      published_at AS publishedAt, observed_at AS observedAt, expires_at AS expiresAt,
      content_hash AS contentHash, evidence_json AS evidenceJson, created_at AS createdAt
    FROM agent_evidence WHERE ${clauses.join(' AND ')} ORDER BY observed_at ASC, id ASC`).all(...params)
    .map(row => ({...row, evidence: JSON.parse(row.evidenceJson)}));
}

function listAgentFindings(db, {agentRunId, gameId = null, playerId = null, status = null} = {}) {
  const clauses = ['agent_run_id = ?'];
  const params = [agentRunId];
  if (gameId) { clauses.push('game_id = ?'); params.push(gameId); }
  if (playerId) { clauses.push('player_id = ?'); params.push(playerId); }
  if (status) { clauses.push('status = ?'); params.push(status); }
  return db.prepare(`SELECT id, agent_run_id AS agentRunId, game_id AS gameId, player_id AS playerId,
      finding_type AS findingType, severity, summary, evidence_ids_json AS evidenceIdsJson,
      recommendation, status, fingerprint, created_at AS createdAt, updated_at AS updatedAt
    FROM agent_findings WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC, id ASC`).all(...params)
    .map(row => ({...row, evidenceIds: JSON.parse(row.evidenceIdsJson)}));
}

module.exports = {listAgentEvidence, listAgentFindings, recordAgentEvidence, recordAgentFindings};
