'use strict';

const {stableSelectionKey} = require('./prediction-selections');

function quoteForRecommendation(snapshot, recommendation) {
  const comparison = snapshot?.markets?.[recommendation.market] || {};
  const alternatives = Array.isArray(comparison.alternatives) ? comparison.alternatives : [];
  return [comparison, ...alternatives].find(option => Number(option?.line) === Number(recommendation.line)) || comparison;
}

function expectedSelections(db, runId, malformedSnapshots = null) {
  const rows = db.prepare(`SELECT p.id AS predictionId, p.game_id AS gameId, p.player_id AS playerId,
      p.generated_at AS generatedAt, p.feature_snapshot_json AS snapshotJson
    FROM player_predictions p WHERE p.run_id = ? ORDER BY p.id`).all(runId);
  const expected = [];
  for (const row of rows) {
    let snapshot;
    try { snapshot = JSON.parse(row.snapshotJson || ''); }
    catch { malformedSnapshots?.push({predictionId: row.predictionId, gameId: row.gameId}); continue; }
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)
      || !Object.prototype.hasOwnProperty.call(snapshot, 'recommendedMarkets') || !Array.isArray(snapshot.recommendedMarkets)) {
      malformedSnapshots?.push({predictionId: row.predictionId, gameId: row.gameId, reason: 'recommendedMarkets is missing or invalid'});
      continue;
    }
    for (const recommendation of snapshot.recommendedMarkets) {
      const numeric = value => value !== null && value !== undefined && typeof value !== 'boolean'
        && !(typeof value === 'string' && value.trim() === '') && Number.isFinite(Number(value));
      if (!recommendation || typeof recommendation !== 'object' || Array.isArray(recommendation)
        || typeof recommendation.market !== 'string' || !['over', 'under'].includes(String(recommendation.side || '').toLowerCase())
        || !numeric(recommendation.line) || !numeric(recommendation.odds)) {
        malformedSnapshots?.push({predictionId: row.predictionId, gameId: row.gameId, reason: 'recommendation entry is malformed'});
        continue;
      }
      const quote = quoteForRecommendation(snapshot, recommendation);
      const selection = {
        predictionId: row.predictionId, runId, gameId: row.gameId, playerId: row.playerId,
        provider: String(quote.provider || 'unknown'), quoteCapturedAt: String(quote.capturedAt || row.generatedAt),
        market: String(recommendation.market || ''), side: String(recommendation.side || '').toLowerCase(),
        line: recommendation.line, odds: recommendation.odds,
      };
      expected.push({...selection, selectionKey: stableSelectionKey(selection)});
    }
  }
  return expected;
}

function integrityFindings(report) {
  const findings = [];
  if (report.run.status !== 'succeeded') {
    findings.push({code: 'RUN_NOT_SUCCESSFUL', severity: 'critical', status: report.run.status, action: 'retry_prediction_run'});
  }
  if (report.malformedSnapshots.count) findings.push({code: 'MALFORMED_PREDICTION_SNAPSHOT', severity: 'high', count: report.malformedSnapshots.count, action: 'repair_or_regenerate'});
  if (report.missingSelectionCount > 0 || report.recommendations !== report.ledgerSelections) {
    findings.push({code: 'LEDGER_COVERAGE_MISMATCH', severity: 'critical', expected: report.recommendations, recorded: report.ledgerSelections, action: 'investigate_persistence'});
  }
  if (report.staleQuotes.count) findings.push({code: 'POST_CUTOFF_QUOTE', severity: 'high', count: report.staleQuotes.count, action: 'exclude_selection'});
  if (report.duplicateSelectionKeys.count) findings.push({code: 'DUPLICATE_SELECTION', severity: 'high', count: report.duplicateSelectionKeys.count, action: 'investigate_persistence'});
  if (report.unresolvedPlayers.count) findings.push({code: 'UNRESOLVED_PLAYER', severity: 'high', count: report.unresolvedPlayers.count, action: 'block_affected_selection'});
  if (report.pendingSettlements.count) findings.push({code: 'MISSING_SETTLEMENT', severity: 'medium', count: report.pendingSettlements.count, action: 'investigate_settlement'});
  return findings;
}

function runRow(db, row, {detailLimit = 100} = {}) {
  const malformedSnapshots = [];
  const expected = expectedSelections(db, row.id, malformedSnapshots);
  const recorded = db.prepare('SELECT id, selection_key AS selectionKey FROM prediction_selections WHERE run_id = ? ORDER BY id').all(row.id);
  const recordedKeys = new Set(recorded.map(item => item.selectionKey));
  const missing = expected.filter(item => !recordedKeys.has(item.selectionKey));
  const missingSelections = missing.slice(0, detailLimit)
    .map(item => ({predictionId: item.predictionId, gameId: item.gameId, playerId: item.playerId, market: item.market, side: item.side, line: item.line, odds: item.odds, selectionKey: item.selectionKey}));
  const staleCount = db.prepare(`SELECT COUNT(*) AS n FROM prediction_selections s
    JOIN prediction_runs r ON r.id = s.run_id JOIN games g ON g.id = s.game_id
    WHERE s.run_id = ? AND (s.quote_captured_at > r.cutoff_at OR s.quote_captured_at >= g.scheduled_at)`).get(row.id).n;
  const staleRows = db.prepare(`SELECT s.id AS selectionId, s.quote_captured_at AS quoteCapturedAt,
      r.cutoff_at AS cutoffAt, g.scheduled_at AS scheduledAt
    FROM prediction_selections s JOIN prediction_runs r ON r.id = s.run_id JOIN games g ON g.id = s.game_id
    WHERE s.run_id = ? AND (s.quote_captured_at > r.cutoff_at OR s.quote_captured_at >= g.scheduled_at)
    ORDER BY s.id LIMIT ?`).all(row.id, detailLimit);
  const duplicateCount = db.prepare(`SELECT COUNT(*) AS n FROM (SELECT selection_key
    FROM prediction_selections WHERE run_id = ? GROUP BY selection_key HAVING COUNT(*) > 1)`).get(row.id).n;
  const duplicateRows = db.prepare(`SELECT selection_key AS selectionKey, COUNT(*) AS count
    FROM prediction_selections WHERE run_id = ? GROUP BY selection_key HAVING COUNT(*) > 1 ORDER BY selectionKey LIMIT ?`).all(row.id, detailLimit);
  const unresolvedCount = db.prepare(`SELECT COUNT(*) AS n FROM prediction_selections s
    LEFT JOIN canonical_players p ON p.id = s.player_id
    WHERE s.run_id = ? AND s.player_id IS NOT NULL AND p.id IS NULL`).get(row.id).n;
  const unresolvedRows = db.prepare(`SELECT s.id AS selectionId, s.player_id AS playerId
    FROM prediction_selections s LEFT JOIN canonical_players p ON p.id = s.player_id
    WHERE s.run_id = ? AND s.player_id IS NOT NULL AND p.id IS NULL ORDER BY s.id LIMIT ?`).all(row.id, detailLimit);
  const pendingCount = db.prepare(`SELECT COUNT(*) AS n FROM prediction_selections s JOIN games g ON g.id = s.game_id
    WHERE s.run_id = ? AND g.status = 'final'
      AND NOT EXISTS (SELECT 1 FROM prediction_selection_results r WHERE r.selection_id = s.id)`).get(row.id).n;
  const pendingRows = db.prepare(`SELECT s.id AS selectionId, s.game_id AS gameId
    FROM prediction_selections s JOIN games g ON g.id = s.game_id
    WHERE s.run_id = ? AND g.status = 'final'
      AND NOT EXISTS (SELECT 1 FROM prediction_selection_results r WHERE r.selection_id = s.id)
    ORDER BY s.id LIMIT ?`).all(row.id, detailLimit);
  const report = {
    run: {id: row.id, modelName: row.modelName, modelVersion: row.modelVersion, status: row.status, generatedAt: row.generatedAt, cutoffAt: row.cutoffAt},
    forecasts: db.prepare('SELECT COUNT(*) AS n FROM player_predictions WHERE run_id = ?').get(row.id).n,
    recommendations: expected.length,
    ledgerSelections: recorded.length,
    malformedSnapshots: {count: malformedSnapshots.length, rows: malformedSnapshots.slice(0, detailLimit)},
    missingSelectionCount: missing.length,
    missingSelections,
    staleQuotes: {count: Number(staleCount || 0), rows: staleRows},
    duplicateSelectionKeys: {count: Number(duplicateCount || 0), rows: duplicateRows},
    unresolvedPlayers: {count: Number(unresolvedCount || 0), rows: unresolvedRows},
    pendingSettlements: {count: Number(pendingCount || 0), rows: pendingRows},
  };
  report.findings = integrityFindings(report);
  report.publicationAllowed = report.findings.length === 0;
  return report;
}

function auditPredictionIntegrity(db, {sport = 'basketball', season = '2026/27', runId = null, detailLimit = 100} = {}) {
  const runClause = runId ? ' AND id = ?' : '';
  const row = db.prepare(`SELECT id, model_name AS modelName, model_version AS modelVersion,
      generated_at AS generatedAt, cutoff_at AS cutoffAt, status
    FROM prediction_runs WHERE sport = ? AND season = ?${runClause}
    ORDER BY generated_at DESC, id DESC LIMIT 1`).get(...(runId ? [sport, season, runId] : [sport, season]));
  if (!row) return {sport, season, run: null, forecasts: 0, recommendations: 0, ledgerSelections: 0, missingSelections: [], staleQuotes: {count: 0, rows: []}, duplicateSelectionKeys: {count: 0, rows: []}, unresolvedPlayers: {count: 0, rows: []}, pendingSettlements: {count: 0, rows: []}, findings: [{code: 'NO_PREDICTION_RUN', severity: 'critical', action: 'generate_predictions'}], publicationAllowed: false};
  return {sport, season, ...runRow(db, row, {detailLimit})};
}

module.exports = {auditPredictionIntegrity, expectedSelections, integrityFindings, quoteForRecommendation};
