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

function timestamp(value, field) {
  const result = new Date(value);
  if (!Number.isFinite(result.getTime())) throw new Error(`${field} must be a valid timestamp`);
  return result.toISOString();
}

function array(value, field) {
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  if (value.some(item => typeof item !== 'string' || !item.trim())) throw new Error(`${field} must contain non-empty strings`);
  return [...value];
}

function requireRun(db, agentRunId) {
  if (!agentRunId || !db.prepare('SELECT 1 AS found FROM agent_runs WHERE id = ?').get(agentRunId)) throw new Error('agent run does not exist');
}

function recordAgentDecisions(db, {agentRunId, decisions = [], now = new Date().toISOString(), decisionVersion = '1'} = {}) {
  requireRun(db, agentRunId);
  if (!Array.isArray(decisions)) throw new Error('decisions must be an array');
  const decidedAt = timestamp(now, 'now');
  const version = text(decisionVersion, 'decisionVersion', {required: true});
  const insert = db.prepare(`INSERT OR IGNORE INTO agent_decisions
    (id, agent_run_id, selection_id, decision, reason_codes_json, supporting_evidence_json, opposing_evidence_json,
      decision_version, supersedes_id, decided_at, fingerprint)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let inserted = 0;
  const ids = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const item of decisions) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('each decision must be an object');
      const selectionId = text(item.selectionId ?? item.selection_id, 'selectionId', {required: true});
      if (!db.prepare('SELECT 1 AS found FROM prediction_selections WHERE id = ?').get(selectionId)) throw new Error('selection does not exist');
      const decision = text(item.decision, 'decision', {required: true});
      if (!['supported', 'uncertain', 'wait', 'unsupported'].includes(decision)) throw new Error('decision is invalid');
      const reasonCodes = array(item.reasonCodes ?? item.reason_codes ?? [], 'reasonCodes');
      const supporting = array(item.supportingEvidence ?? item.supporting_evidence ?? [], 'supportingEvidence');
      const opposing = array(item.opposingEvidence ?? item.opposing_evidence ?? [], 'opposingEvidence');
      const fingerprint = text(item.fingerprint, 'fingerprint') || hash({selectionId, decision, reasonCodes, supporting, opposing, version});
      const id = text(item.id, 'id') || `decision-${hash({agentRunId, fingerprint})}`;
      const result = insert.run(id, agentRunId, selectionId, decision, JSON.stringify(reasonCodes), JSON.stringify(supporting), JSON.stringify(opposing),
        version, text(item.supersedesId ?? item.supersedes_id, 'supersedesId'), decidedAt, fingerprint);
      if (result.changes) inserted++;
      const persistedId = result.changes ? id : db.prepare('SELECT id FROM agent_decisions WHERE agent_run_id = ? AND fingerprint = ?').get(agentRunId, fingerprint)?.id;
      if (!persistedId) throw new Error('decision deduplication did not return a stored record');
      ids.push(persistedId);
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
  return {inserted, skipped: decisions.length - inserted, ids};
}

function listAgentDecisions(db, {agentRunId, selectionId = null, decision = null} = {}) {
  const clauses = ['agent_run_id = ?'];
  const params = [agentRunId];
  if (selectionId) { clauses.push('selection_id = ?'); params.push(selectionId); }
  if (decision) { clauses.push('decision = ?'); params.push(decision); }
  return db.prepare(`SELECT id, agent_run_id AS agentRunId, selection_id AS selectionId, decision,
      reason_codes_json AS reasonCodesJson, supporting_evidence_json AS supportingEvidenceJson,
      opposing_evidence_json AS opposingEvidenceJson, decision_version AS decisionVersion,
      supersedes_id AS supersedesId, decided_at AS decidedAt, fingerprint
    FROM agent_decisions WHERE ${clauses.join(' AND ')} ORDER BY decided_at ASC, id ASC`).all(...params)
    .map(row => ({...row, reasonCodes: JSON.parse(row.reasonCodesJson), supportingEvidence: JSON.parse(row.supportingEvidenceJson), opposingEvidence: JSON.parse(row.opposingEvidenceJson)}));
}

module.exports = {listAgentDecisions, recordAgentDecisions};
