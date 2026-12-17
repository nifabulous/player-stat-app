'use strict';

const crypto = require('node:crypto');
const {finite} = require('./prediction-core');

function json(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function stableSelectionKey(selection) {
  return [selection.predictionId, selection.runId, selection.gameId, selection.playerId || '', selection.provider,
    selection.quoteCapturedAt, selection.market, selection.side, selection.line, selection.odds].map(value => String(value ?? '')).join('\u001f');
}

function selectionId(selection) {
  return `selection:${crypto.createHash('sha256').update(stableSelectionKey(selection)).digest('hex').slice(0, 32)}`;
}

function normalizeSelection(selection, createdAt) {
  const normalized = {
    ...selection,
    provider: String(selection.provider || 'unknown'),
    quoteCapturedAt: String(selection.quoteCapturedAt || createdAt),
    market: String(selection.market || ''),
    side: String(selection.side || '').toLowerCase(),
    line: finite(selection.line),
    odds: finite(selection.odds),
    modelProbability: finite(selection.modelProbability),
    edge: finite(selection.edge),
    expectedValue: finite(selection.expectedValue),
  };
  if (!normalized.predictionId || !normalized.runId || !normalized.gameId || !normalized.market) throw new Error('selection prediction, run, game, and market are required');
  if (!['over', 'under'].includes(normalized.side)) throw new Error('selection side is invalid');
  if (normalized.line === null || normalized.odds === null || normalized.odds <= 1) throw new Error('selection line and odds are required');
  return {
    ...normalized,
    id: String(selection.id || selectionId(normalized)),
    selectionKey: stableSelectionKey(normalized),
    createdAt: String(selection.createdAt || createdAt),
    snapshot: selection.snapshot && typeof selection.snapshot === 'object' ? selection.snapshot : normalized,
  };
}

function mapSelection(row) {
  return {
    id: row.id,
    selectionKey: row.selectionKey,
    predictionId: row.predictionId,
    runId: row.runId,
    gameId: row.gameId,
    playerId: row.playerId,
    provider: row.provider,
    quoteCapturedAt: row.quoteCapturedAt,
    market: row.market,
    side: row.side,
    line: row.line,
    odds: row.odds,
    modelProbability: row.modelProbability,
    edge: row.edge,
    expectedValue: row.expectedValue,
    snapshot: json(row.snapshotJson, {}),
    createdAt: row.createdAt,
  };
}

function recordPredictionSelections(db, {selections = [], createdAt = new Date().toISOString()} = {}) {
  if (!Array.isArray(selections)) throw new Error('selections must be an array');
  const insert = db.prepare(`INSERT OR IGNORE INTO prediction_selections
    (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds,
     model_probability, edge, expected_value, snapshot_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let inserted = 0;
  const rows = [];
  for (const raw of selections) {
    const selection = normalizeSelection(raw, createdAt);
    const result = insert.run(selection.id, selection.selectionKey, selection.predictionId, selection.runId, selection.gameId,
      selection.playerId || null, selection.provider, selection.quoteCapturedAt, selection.market, selection.side, selection.line,
      selection.odds, selection.modelProbability, selection.edge, selection.expectedValue, JSON.stringify(selection.snapshot), selection.createdAt);
    if (result.changes > 0) inserted++;
    rows.push(selection);
  }
  return {inserted, skipped: rows.length - inserted, selections: rows.map(selection => selection.id)};
}

function listPredictionSelections(db, {runId = null, gameId = null, playerId = null, limit = 500} = {}) {
  const clauses = [];
  const params = [];
  if (runId) { clauses.push('run_id = ?'); params.push(runId); }
  if (gameId) { clauses.push('game_id = ?'); params.push(gameId); }
  if (playerId) { clauses.push('player_id = ?'); params.push(playerId); }
  const boundedLimit = Number.isSafeInteger(Number(limit)) && Number(limit) > 0 ? Math.min(Number(limit), 5000) : 500;
  return db.prepare(`SELECT id, selection_key AS selectionKey, prediction_id AS predictionId, run_id AS runId,
      game_id AS gameId, player_id AS playerId, provider, quote_captured_at AS quoteCapturedAt, market, side, line, odds,
      model_probability AS modelProbability, edge, expected_value AS expectedValue, snapshot_json AS snapshotJson, created_at AS createdAt
    FROM prediction_selections ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
    ORDER BY created_at ASC, id ASC LIMIT ?`).all(...params, boundedLimit).map(mapSelection);
}

function listPredictionLedger(db, {sport = 'basketball', season = '2026/27', runId = null, status = 'all', limit = 500} = {}) {
  const clauses = ['pr.sport = ?', 'pr.season = ?'];
  const params = [sport, season];
  if (runId) { clauses.push('s.run_id = ?'); params.push(runId); }
  const rows = db.prepare(`WITH latest_results AS (
      SELECT r.*, ROW_NUMBER() OVER (PARTITION BY r.selection_id ORDER BY r.revision DESC) AS resultRank
      FROM prediction_selection_results r
    )
    SELECT s.id, s.selection_key AS selectionKey, s.prediction_id AS predictionId, s.run_id AS runId,
      s.game_id AS gameId, s.player_id AS playerId, s.provider, s.quote_captured_at AS quoteCapturedAt,
      s.market, s.side, s.line, s.odds, s.model_probability AS modelProbability, s.edge,
      s.expected_value AS expectedValue, s.snapshot_json AS snapshotJson, s.created_at AS createdAt,
      lr.revision, lr.status AS resultStatus, lr.actual_value AS actualValue, lr.payout, lr.profit,
      lr.graded_at AS gradedAt, lr.source AS resultSource, lr.notes AS resultNotes, lr.payload_json AS resultPayloadJson,
      g.scheduled_at AS scheduledAt, pr.model_name AS modelName, pr.model_version AS modelVersion
    FROM prediction_selections s
    JOIN prediction_runs pr ON pr.id = s.run_id
    JOIN games g ON g.id = s.game_id
    LEFT JOIN latest_results lr ON lr.selection_id = s.id AND lr.resultRank = 1
    WHERE ${clauses.join(' AND ')}
    ORDER BY g.scheduled_at ASC, s.created_at ASC, s.id ASC`).all(...params);
  const allSelections = rows.map(row => ({
    ...mapSelection(row),
    scheduledAt: row.scheduledAt,
    model: {name: row.modelName, version: row.modelVersion},
    latestResult: row.revision ? {
      revision: row.revision, status: row.resultStatus, actualValue: row.actualValue, payout: row.payout,
      profit: row.profit, gradedAt: row.gradedAt, source: row.resultSource, notes: row.resultNotes,
      payload: json(row.resultPayloadJson, {}),
    } : null,
  })).filter(row => status === 'all'
    || (status === 'pending' && !row.latestResult)
    || (status === 'graded' && Boolean(row.latestResult)));
  const totals = {selections: allSelections.length, graded: 0, pending: 0, wins: 0, losses: 0, pushes: 0, voids: 0, stake: 0, profit: 0, roi: null};
  for (const selection of allSelections) {
    const result = selection.latestResult;
    if (!result) { totals.pending++; continue; }
    totals.graded++;
    totals[result.status === 'won' ? 'wins' : result.status === 'lost' ? 'losses' : result.status === 'push' ? 'pushes' : 'voids']++;
    const resultStake = finite(result.payload?.stake) ?? 1;
    if (result.status !== 'void') totals.stake += resultStake;
    totals.profit += finite(result.profit) || 0;
  }
  totals.profit = Math.round(totals.profit * 100) / 100;
  totals.stake = Math.round(totals.stake * 100) / 100;
  totals.roi = totals.stake ? Math.round((totals.profit / totals.stake) * 100) / 100 : null;
  return {totals, selections: allSelections.slice(0, Math.min(5000, Math.max(1, Number(limit) || 500)))};
}

function listBacktestRuns(db, {sport = 'basketball', season = '2026/27', limit = 50} = {}) {
  return db.prepare(`SELECT id, sport, league, season, model_name AS modelName, model_version AS modelVersion,
      status, started_at AS startedAt, completed_at AS completedAt, config_json AS configJson, summary_json AS summaryJson
    FROM backtest_runs WHERE sport = ? AND season = ? ORDER BY started_at DESC, id DESC LIMIT ?`).all(sport, season, Math.min(500, Math.max(1, Number(limit) || 50)))
    .map(row => ({...row, config: json(row.configJson, {}), summary: json(row.summaryJson, null)}));
}

function appendSelectionResult(db, {selectionId: id, status, actualValue = null, payout = null, profit = null, gradedAt = new Date().toISOString(), source = null, notes = null, payload = {}} = {}) {
  if (!id || !db.prepare('SELECT 1 AS found FROM prediction_selections WHERE id = ?').get(id)) throw new Error('selection does not exist');
  if (!['won', 'lost', 'push', 'void'].includes(status)) throw new Error('selection result status is invalid');
  db.exec('BEGIN IMMEDIATE');
  try {
    const revision = (db.prepare('SELECT COALESCE(MAX(revision), 0) AS revision FROM prediction_selection_results WHERE selection_id = ?').get(id).revision || 0) + 1;
    db.prepare(`INSERT INTO prediction_selection_results
      (selection_id, revision, status, actual_value, payout, profit, graded_at, source, notes, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, revision, status, finite(actualValue), finite(payout), finite(profit), gradedAt, source, notes, JSON.stringify(payload || {}));
    db.exec('COMMIT');
    return {selectionId: id, revision, status, actualValue: finite(actualValue), payout: finite(payout), profit: finite(profit), gradedAt, source, notes, payload: payload || {}};
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function listSelectionResults(db, {selectionId = null} = {}) {
  const rows = db.prepare(`SELECT selection_id AS selectionId, revision, status, actual_value AS actualValue, payout, profit,
      graded_at AS gradedAt, source, notes, payload_json AS payloadJson
    FROM prediction_selection_results ${selectionId ? 'WHERE selection_id = ?' : ''}
    ORDER BY selection_id, revision`).all(...(selectionId ? [selectionId] : []));
  return rows.map(row => ({...row, payload: json(row.payloadJson, {})}));
}

function createBacktestRun(db, {id, sport = 'basketball', league = 'NBA', season, modelName, modelVersion, config = {}, startedAt = new Date().toISOString()} = {}) {
  if (!id || !season || !modelName || !modelVersion) throw new Error('backtest run id, season, model, and version are required');
  db.prepare(`INSERT INTO backtest_runs
    (id, sport, league, season, model_name, model_version, status, started_at, completed_at, config_json, summary_json)
    VALUES (?, ?, ?, ?, ?, ?, 'running', ?, NULL, ?, NULL)`).run(id, sport, league, season, modelName, modelVersion, startedAt, JSON.stringify(config || {}));
  return {id, sport, league, season, modelName, modelVersion, status: 'running', startedAt, completedAt: null, config, summary: null};
}

function completeBacktestRun(db, {id, status = 'succeeded', completedAt = new Date().toISOString(), summary = {}} = {}) {
  if (!['succeeded', 'failed'].includes(status)) throw new Error('backtest completion status is invalid');
  const result = db.prepare('UPDATE backtest_runs SET status = ?, completed_at = ?, summary_json = ? WHERE id = ?').run(status, completedAt, JSON.stringify(summary || {}), id);
  if (!result.changes) throw new Error('backtest run does not exist');
  const row = db.prepare(`SELECT id, sport, league, season, model_name AS modelName, model_version AS modelVersion,
      status, started_at AS startedAt, completed_at AS completedAt, config_json AS configJson, summary_json AS summaryJson
    FROM backtest_runs WHERE id = ?`).get(id);
  return {...row, config: json(row.configJson, {}), summary: json(row.summaryJson, {})};
}

module.exports = {
  recordPredictionSelections,
  listPredictionSelections,
  listPredictionLedger,
  listBacktestRuns,
  appendSelectionResult,
  listSelectionResults,
  createBacktestRun,
  completeBacktestRun,
};
