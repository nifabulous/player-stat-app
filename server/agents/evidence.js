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

function timestamp(value, field, {required = false} = {}) {
  const result = text(value, field, {required});
  if (result === null) return null;
  const parsed = new Date(result);
  if (!Number.isFinite(parsed.getTime())) throw new Error(`${field} must be a valid timestamp`);
  return parsed.toISOString();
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
  const createdAt = timestamp(now, 'now', {required: true});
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
      const observedAt = timestamp(item.observedAt ?? item.observed_at, 'observedAt', {required: true});
      const payload = item.evidence ?? item.payload ?? {};
      const gameId = text(item.gameId ?? item.game_id, 'gameId');
      const playerId = text(item.playerId ?? item.player_id, 'playerId');
      const contentHash = text(item.contentHash ?? item.content_hash, 'contentHash') || hash({
        gameId, playerId,
        sourceType, sourceUrl: text(item.sourceUrl ?? item.source_url, 'sourceUrl'),
        sourceRecordId: text(item.sourceRecordId ?? item.source_record_id, 'sourceRecordId'), payload,
      });
      const existing = db.prepare(`SELECT id FROM agent_evidence
        WHERE agent_run_id = ? AND game_id IS ? AND player_id IS ? AND content_hash = ?`)
        .get(agentRunId, gameId, playerId, contentHash);
      if (existing?.id) {
        ids.push(existing.id);
        continue;
      }
      const requestedId = text(item.id, 'id') || `evidence-${hash({agentRunId, gameId, playerId, contentHash})}`;
      const owner = db.prepare('SELECT id FROM agent_evidence WHERE id = ?').get(requestedId);
      const id = owner ? `${requestedId}-${hash({agentRunId, gameId, playerId, contentHash}).slice(0, 12)}` : requestedId;
      const result = insert.run(id, agentRunId, gameId, playerId, sourceType,
        text(item.sourceUrl ?? item.source_url, 'sourceUrl'), text(item.sourceRecordId ?? item.source_record_id, 'sourceRecordId'),
        timestamp(item.publishedAt ?? item.published_at, 'publishedAt'), observedAt,
        timestamp(item.expiresAt ?? item.expires_at, 'expiresAt'), contentHash, json(payload, 'evidence'), createdAt);
      if (result.changes) inserted++;
      const persistedId = result.changes ? id : db.prepare(`SELECT id FROM agent_evidence
        WHERE agent_run_id = ? AND game_id IS ? AND player_id IS ? AND content_hash = ?`)
        .get(agentRunId, gameId, playerId, contentHash)?.id;
      if (!persistedId) throw new Error(`agent evidence insert failed (gameId=${gameId || 'null'}, playerId=${playerId || 'null'})`);
      ids.push(persistedId);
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
  const createdAt = timestamp(now, 'now', {required: true});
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
      const rawEvidenceIds = item.evidenceIds ?? item.evidence_ids;
      if (rawEvidenceIds !== undefined && !Array.isArray(rawEvidenceIds)) throw new Error('evidenceIds must be an array');
      const evidenceIds = rawEvidenceIds || [];
      if (evidenceIds.some(id => typeof id !== 'string' || !id.trim()) || new Set(evidenceIds).size !== evidenceIds.length) {
        throw new Error('evidenceIds must contain unique non-empty strings');
      }
      if (evidenceIds.length) {
        const placeholders = evidenceIds.map(() => '?').join(', ');
        const owned = db.prepare(`SELECT COUNT(*) AS count FROM agent_evidence
          WHERE agent_run_id = ? AND id IN (${placeholders})`).get(agentRunId, ...evidenceIds).count;
        if (Number(owned) !== evidenceIds.length) throw new Error('finding references evidence from another run or a missing record');
      }
      const status = text(item.status || 'open', 'status', {required: true});
      if (!['open', 'resolved', 'dismissed'].includes(status)) throw new Error('finding status is invalid');
      const fingerprint = text(item.fingerprint, 'fingerprint') || hash({
        gameId: text(item.gameId ?? item.game_id, 'gameId'), playerId: text(item.playerId ?? item.player_id, 'playerId'),
        findingType, severity, summary, evidenceIds, recommendation: text(item.recommendation, 'recommendation'),
      });
      const id = text(item.id, 'id') || `finding-${hash({agentRunId, fingerprint})}`;
      const result = insert.run(id, agentRunId, text(item.gameId ?? item.game_id, 'gameId'),
        text(item.playerId ?? item.player_id, 'playerId'), findingType, severity, summary, JSON.stringify(evidenceIds),
        text(item.recommendation, 'recommendation'), status, fingerprint, createdAt, createdAt);
      if (result.changes) inserted++;
      const persistedId = result.changes ? id : db.prepare('SELECT id FROM agent_findings WHERE agent_run_id = ? AND fingerprint = ?')
        .get(agentRunId, fingerprint)?.id;
      if (!persistedId) throw new Error('agent finding deduplication did not return a stored record');
      ids.push(persistedId);
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
  return {inserted, skipped: findings.length - inserted, ids};
}

function listAgentEvidence(db, {agentRunId, gameId = null, playerId = null, asOf = null} = {}) {
  const clauses = ['agent_run_id = ?'];
  const params = [agentRunId];
  if (gameId) { clauses.push('game_id = ?'); params.push(gameId); }
  if (playerId) { clauses.push('player_id = ?'); params.push(playerId); }
  if (asOf !== null && asOf !== undefined) {
    const cutoff = timestamp(asOf, 'asOf', {required: true});
    clauses.push('observed_at <= ?', 'created_at <= ?');
    params.push(cutoff, cutoff);
  }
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
