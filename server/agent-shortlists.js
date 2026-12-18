'use strict';

const crypto = require('node:crypto');

function saveShortlist(db, {agentRunId, predictionRunId = null, capturedAt = new Date().toISOString(), selections = []} = {}) {
  if (!agentRunId || !db.prepare('SELECT 1 AS found FROM agent_runs WHERE id = ?').get(agentRunId)) throw new Error('agent run does not exist');
  const captured = new Date(capturedAt);
  if (!Number.isFinite(captured.getTime())) throw new Error('capturedAt must be a valid timestamp');
  if (!Array.isArray(selections)) throw new Error('selections must be an array');
  const snapshot = selections.map(selection => ({
    id: selection.id, selectionKey: selection.selectionKey, predictionId: selection.predictionId, gameId: selection.gameId,
    playerId: selection.playerId, market: selection.market, side: selection.side, line: selection.line, odds: selection.odds,
    modelProbability: selection.modelProbability, edge: selection.edge, expectedValue: selection.expectedValue,
    quoteCapturedAt: selection.quoteCapturedAt, snapshot: selection.snapshot || null,
  }));
  const serialized = JSON.stringify(snapshot);
  const contentHash = crypto.createHash('sha256').update(serialized).digest('hex');
  const id = `shortlist-${agentRunId}-${captured.toISOString()}`;
  db.prepare(`INSERT OR IGNORE INTO agent_shortlists
    (id, agent_run_id, prediction_run_id, captured_at, selection_count, selection_ids_json, snapshot_json, content_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, agentRunId, predictionRunId, captured.toISOString(), snapshot.length,
    JSON.stringify(snapshot.map(item => item.id)), serialized, contentHash);
  return db.prepare(`SELECT id, agent_run_id AS agentRunId, prediction_run_id AS predictionRunId, captured_at AS capturedAt,
      selection_count AS selectionCount, selection_ids_json AS selectionIdsJson, snapshot_json AS snapshotJson, content_hash AS contentHash
    FROM agent_shortlists WHERE id = ?`).get(id);
}

function latestShortlist(db, {predictionRunId = null} = {}) {
  const row = db.prepare(`SELECT id, agent_run_id AS agentRunId, prediction_run_id AS predictionRunId, captured_at AS capturedAt,
      selection_count AS selectionCount, selection_ids_json AS selectionIdsJson, snapshot_json AS snapshotJson, content_hash AS contentHash
    FROM agent_shortlists ${predictionRunId ? 'WHERE prediction_run_id = ?' : ''}
    ORDER BY captured_at DESC, id DESC LIMIT 1`).get(...(predictionRunId ? [predictionRunId] : []));
  return row ? {...row, selectionIds: JSON.parse(row.selectionIdsJson), snapshot: JSON.parse(row.snapshotJson)} : null;
}

module.exports = {latestShortlist, saveShortlist};
