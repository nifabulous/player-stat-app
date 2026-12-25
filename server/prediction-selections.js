'use strict';

const crypto = require('node:crypto');
const {finite} = require('./prediction-core');
const {closingLineValue, hasStarted, pricedRow} = require('./market-history');
const {playerNames, gameLabels} = require('./selection-names');

const CLV_BATCH = 200; // Groups of selections per query, so the query does not grow with the page.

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

// Compares each selection with the last capture before its tip-off that has a price for both sides. A selection whose game
// has not started by `now` is left out of the result, because its last capture is not final. The entry quote is
// not a closing price, so a selection with no later capture has no closing-line value. A price imported after tip-off is
// ignored, because a backdated capture time could rewrite the result. The query puts the plain player market last, which
// is the row pricedRow() starts from when another segment was captured at the same time.
//
// A player market can have hundreds of captures, so the query never reads the whole history. In the lookup index the
// capture time comes after the team, so `teams` first seeks each team named on the player's rows (NULL is one of them),
// and `newest` then walks back from the latest capture until one qualifies. Walking in text order is safe because
// importMarketLines() stores every capture time as a UTC ISO string.
function selectionClvBatch(db, selections, {now = new Date().toISOString()} = {}) {
  const groups = Map.groupBy(selections.filter(selection => selection.provider && selection.provider !== 'unknown'
    && hasStarted(selection.scheduledAt, now)),
  selection => JSON.stringify([selection.gameId, selection.playerId || null, selection.market, selection.provider, selection.scheduledAt]));
  const keys = [...groups.keys()];
  const query = db.prepare(`WITH RECURSIVE wanted AS (
      SELECT key AS position, json_extract(value, '$[0]') AS gameId, json_extract(value, '$[1]') AS playerId,
        json_extract(value, '$[2]') AS market, json_extract(value, '$[3]') AS provider, json_extract(value, '$[4]') AS tip
      FROM json_each(?)),
    teams AS (
      SELECT DISTINCT gameId, playerId, NULL AS teamId, (SELECT MIN(ml.team_id) FROM market_lines ml
        WHERE ml.game_id = w.gameId AND ml.player_id IS w.playerId) AS nextTeamId
      FROM wanted w
      UNION ALL
      SELECT gameId, playerId, nextTeamId, (SELECT MIN(ml.team_id) FROM market_lines ml
        WHERE ml.game_id = t.gameId AND ml.player_id IS t.playerId AND ml.team_id > t.nextTeamId)
      FROM teams t WHERE nextTeamId IS NOT NULL),
    newest AS (
      SELECT w.*, t.teamId, (SELECT ml.captured_at FROM market_lines ml
        WHERE ml.game_id = w.gameId AND ml.player_id IS w.playerId AND ml.team_id IS t.teamId AND ml.market = w.market
          AND ml.provider = w.provider AND ml.over_odds IS NOT NULL AND ml.under_odds IS NOT NULL AND ml.line IS NOT NULL
          AND julianday(ml.captured_at) <= julianday(w.tip) AND julianday(ml.imported_at) <= julianday(w.tip)
        ORDER BY ml.captured_at DESC LIMIT 1) AS capturedAt
      FROM wanted w JOIN teams t ON t.gameId = w.gameId AND t.playerId IS w.playerId),
    closing AS (SELECT *, MAX(capturedAt) OVER (PARTITION BY position) AS closedAt FROM newest)
    SELECT c.position, ml.captured_at AS capturedAt, ml.team_id AS teamId, ml.selection, ml.line,
      ml.over_odds AS overOdds, ml.under_odds AS underOdds
    FROM closing c CROSS JOIN market_lines ml ON ml.game_id = c.gameId AND ml.player_id IS c.playerId
      AND ml.team_id IS c.teamId AND ml.market = c.market AND ml.captured_at = c.closedAt
    WHERE c.capturedAt = c.closedAt AND ml.provider = c.provider AND julianday(ml.imported_at) <= julianday(c.tip)
      AND ml.over_odds IS NOT NULL AND ml.under_odds IS NOT NULL AND ml.line IS NOT NULL
    ORDER BY c.position, ml.team_id DESC, ml.selection DESC, ml.line`);
  const result = new Map();
  for (let start = 0; start < keys.length; start += CLV_BATCH) {
    const batch = keys.slice(start, start + CLV_BATCH);
    const captures = Map.groupBy(query.all(`[${batch.join(',')}]`), row => row.position);
    batch.forEach((key, position) => {
      const rows = captures.get(position) || [];
      for (const selection of groups.get(key)) {
        const later = rows.filter(row => Date.parse(row.capturedAt) > Date.parse(selection.quoteCapturedAt));
        result.set(selection.id, closingLineValue({recommendation: selection, closing: pricedRow(later, -1, selection.line)}));
      }
    });
  }
  return result;
}

// `values` holds the closing-line value of every selection that `totals` counts, not only of the returned page.
function clvSummary(values) {
  const available = values.filter(value => value.available);
  const average = field => (available.length
    ? Math.round(available.reduce((sum, value) => sum + Number(value[field] || 0), 0) / available.length * 100) / 100 : null);
  return {
    scope: 'full-filtered-ledger',
    available: available.length,
    favorableRate: average('favorable'),
    averageLineValue: average('lineValue'),
    averagePriceValue: average('priceValue'),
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

// The tip-off times, in milliseconds, of the games with a recorded selection.
function ledgerTipoffs(db, {sport, season}) {
  return db.prepare(`SELECT DISTINCT g.scheduled_at AS scheduledAt FROM prediction_selections s
    JOIN prediction_runs pr ON pr.id = s.run_id JOIN games g ON g.id = s.game_id
    WHERE pr.sport = ? AND pr.season = ?`).all(sport, season).map(row => Date.parse(row.scheduledAt));
}

function listPredictionLedger(db, {sport = 'basketball', season = '2026/27', runId = null, status = 'all', limit = 500,
  now = new Date().toISOString()} = {}) {
  const clauses = ['pr.sport = ?', 'pr.season = ?'];
  const params = [sport, season];
  if (runId) { clauses.push('s.run_id = ?'); params.push(runId); }
  const statusClause = status === 'pending' ? 'lr.revision IS NULL' : status === 'graded' ? 'lr.revision IS NOT NULL' : '1 = 1';
  const scopedCte = `WITH scoped_selections AS (
      SELECT s.id, s.selection_key AS selectionKey, s.prediction_id AS predictionId, s.run_id AS runId,
        s.game_id AS gameId, s.player_id AS playerId, s.provider, s.quote_captured_at AS quoteCapturedAt,
        s.market, s.side, s.line, s.odds, s.model_probability AS modelProbability, s.edge,
        s.expected_value AS expectedValue, s.snapshot_json AS snapshotJson, s.created_at AS createdAt,
        g.scheduled_at AS scheduledAt, pr.model_name AS modelName, pr.model_version AS modelVersion
      FROM prediction_selections s JOIN prediction_runs pr ON pr.id = s.run_id JOIN games g ON g.id = s.game_id
      WHERE ${clauses.join(' AND ')}
    ), latest_results AS (
      SELECT r.*, ROW_NUMBER() OVER (PARTITION BY r.selection_id ORDER BY r.revision DESC) AS resultRank
      FROM prediction_selection_results r JOIN scoped_selections ss ON ss.id = r.selection_id
    )`;
  const totalsRow = db.prepare(`${scopedCte}
    SELECT COUNT(*) AS selections,
      SUM(CASE WHEN lr.revision IS NULL THEN 0 ELSE 1 END) AS graded,
      SUM(CASE WHEN lr.revision IS NULL THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN lr.status = 'won' THEN 1 ELSE 0 END) AS wins,
      SUM(CASE WHEN lr.status = 'lost' THEN 1 ELSE 0 END) AS losses,
      SUM(CASE WHEN lr.status = 'push' THEN 1 ELSE 0 END) AS pushes,
      SUM(CASE WHEN lr.status = 'void' THEN 1 ELSE 0 END) AS voids,
      COALESCE(SUM(CASE WHEN lr.revision IS NULL THEN 0 ELSE COALESCE(lr.profit, 0) END), 0) AS profit,
      COALESCE(SUM(CASE WHEN lr.revision IS NULL OR lr.status = 'void' THEN 0 ELSE COALESCE(json_extract(lr.payload_json, '$.stake'), 1) END), 0) AS stake
    FROM scoped_selections ss LEFT JOIN latest_results lr ON lr.selection_id = ss.id AND lr.resultRank = 1
    WHERE ${statusClause}`).get(...params);
  const rows = db.prepare(`${scopedCte}
    SELECT ss.*, lr.revision, lr.status AS resultStatus, lr.actual_value AS actualValue, lr.payout, lr.profit,
      lr.graded_at AS gradedAt, lr.source AS resultSource, lr.notes AS resultNotes, lr.payload_json AS resultPayloadJson
    FROM scoped_selections ss LEFT JOIN latest_results lr ON lr.selection_id = ss.id AND lr.resultRank = 1
    WHERE ${statusClause}
    ORDER BY ss.scheduledAt DESC, ss.createdAt DESC, ss.id DESC LIMIT ?`).all(...params, Math.min(5000, Math.max(1, Number(limit) || 500)));
  const players = playerNames(db, rows.map(row => row.playerId));
  const games = gameLabels(db, rows.map(row => row.gameId));
  const selections = rows.map(row => ({
    ...mapSelection(row),
    player: players.get(row.playerId) ?? null,
    game: games.get(row.gameId) ?? null,
    scheduledAt: row.scheduledAt,
    model: {name: row.modelName, version: row.modelVersion},
    latestResult: row.revision ? {
      revision: row.revision, status: row.resultStatus, actualValue: row.actualValue, payout: row.payout,
      profit: row.profit, gradedAt: row.gradedAt, source: row.resultSource, notes: row.resultNotes,
      payload: json(row.resultPayloadJson, {}),
    } : null,
  }));
  // Reads only the columns the closing-line rule needs, so the summary can cover the ledger without loading every snapshot.
  const priced = db.prepare(`${scopedCte}
    SELECT ss.id, ss.gameId, ss.playerId, ss.provider, ss.quoteCapturedAt, ss.market, ss.side, ss.line, ss.odds, ss.scheduledAt
    FROM scoped_selections ss LEFT JOIN latest_results lr ON lr.selection_id = ss.id AND lr.resultRank = 1
    WHERE ${statusClause}`).all(...params);
  const clvBySelection = selectionClvBatch(db, priced, {now});
  selections.forEach(selection => { selection.clv = clvBySelection.get(selection.id) || {available: false, lineValue: null, priceValue: null, favorable: null}; });
  const clv = clvSummary([...clvBySelection.values()]);
  const totals = {
    selections: Number(totalsRow.selections || 0), graded: Number(totalsRow.graded || 0), pending: Number(totalsRow.pending || 0),
    wins: Number(totalsRow.wins || 0), losses: Number(totalsRow.losses || 0), pushes: Number(totalsRow.pushes || 0),
    voids: Number(totalsRow.voids || 0), stake: Math.round(Number(totalsRow.stake || 0) * 100) / 100,
    profit: Math.round(Number(totalsRow.profit || 0) * 100) / 100, roi: null,
  };
  totals.roi = totals.stake ? Math.round((totals.profit / totals.stake) * 100) / 100 : null;
  return {totals, clv, selections};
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
  selectionClvBatch,
  ledgerTipoffs,
  stableSelectionKey,
};
