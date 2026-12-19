#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {recordAgentDecisions} = require('./decisions');
const {runAgent} = require('./runner');
const {assertGlobalCompetition} = require('./sport-adapters');

const DEFAULT_HORIZON_HOURS = 24;
const MAX_HORIZON_HOURS = 72;

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function number(value) {
  if (value === null || value === undefined || value === '') return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function timestamp(value, field) {
  const result = new Date(value);
  if (!Number.isFinite(result.getTime())) throw new Error(`${field} must be a valid timestamp`);
  return result.toISOString();
}

function horizon(value) {
  const result = Number(value ?? DEFAULT_HORIZON_HOURS);
  if (!Number.isFinite(result) || result < 1 || result > MAX_HORIZON_HOURS) throw new Error(`hours must be between 1 and ${MAX_HORIZON_HOURS}`);
  return result;
}

function pendingSelections(db, {season = '2026/27', gameId = null, now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS} = {}) {
  const asOf = timestamp(now, 'now');
  const end = new Date(Date.parse(asOf) + horizon(horizonHours) * 60 * 60 * 1000).toISOString();
  const clauses = [
    'pr.sport = \'basketball\'', 'pr.season = ?', "g.status = 'scheduled'", 'g.scheduled_at >= ?', 'g.scheduled_at < ?',
    'g.updated_at <= ?', 's.created_at <= ?', 's.quote_captured_at <= ?', 'pr.generated_at <= ?',
    'pp.generated_at <= ?', 'pp.cutoff_at <= ?', 'r.selection_id IS NULL',
  ];
  const args = [season, asOf, end, asOf, asOf, asOf, asOf, asOf, asOf];
  if (gameId) { clauses.push('s.game_id = ?'); args.push(gameId); }
  return db.prepare(`SELECT s.id AS selectionId, s.game_id AS gameId, s.player_id AS playerId, s.market, s.side, s.line, s.odds,
      s.model_probability AS modelProbability, s.edge, s.expected_value AS expectedValue, s.quote_captured_at AS quoteCapturedAt,
      s.snapshot_json AS selectionSnapshotJson, pp.production_json AS productionJson, pp.minutes_json AS minutesJson,
      pp.feature_snapshot_json AS featureSnapshotJson, g.scheduled_at AS scheduledAt,
      COALESCE(p.preferred_name, p.display_name) AS playerName
    FROM prediction_selections s
    JOIN prediction_runs pr ON pr.id = s.run_id
    JOIN player_predictions pp ON pp.id = s.prediction_id
    JOIN games g ON g.id = s.game_id
    JOIN canonical_players p ON p.id = s.player_id
    LEFT JOIN prediction_selection_results r ON r.selection_id = s.id AND r.graded_at <= ?
      AND r.revision = (SELECT MAX(r2.revision) FROM prediction_selection_results r2
        WHERE r2.selection_id = s.id AND r2.graded_at <= ?)
    WHERE ${clauses.join(' AND ')} ORDER BY g.scheduled_at ASC, s.id ASC`).all(asOf, asOf, ...args)
    .map(row => ({...row, selectionSnapshot: parseJson(row.selectionSnapshotJson, {}), production: parseJson(row.productionJson, {}),
      minutes: parseJson(row.minutesJson, {}), featureSnapshot: parseJson(row.featureSnapshotJson, {})}));
}

function analyze(row, asOf) {
  const availability = row.featureSnapshot?.availability || {};
  const availabilityObservedAt = availability.observedAt ? new Date(availability.observedAt) : null;
  const futureAvailability = availabilityObservedAt && Number.isFinite(availabilityObservedAt.getTime()) && availabilityObservedAt > new Date(asOf);
  const status = futureAvailability ? 'unknown' : availability.effectiveStatus || availability.status || 'unknown';
  const probability = number(row.modelProbability);
  const edge = number(row.edge);
  const expectedValue = number(row.expectedValue);
  const reasons = [];
  const supporting = [];
  const opposing = [];
  if (probability === null) reasons.push('MISSING_MODEL_PROBABILITY');
  else if (probability >= 0.65) { supporting.push('MODEL_PROBABILITY_HIGH'); } else opposing.push('MODEL_PROBABILITY_BELOW_SUPPORT_THRESHOLD');
  if (edge === null) reasons.push('MISSING_EDGE');
  else if (edge > 0.05) supporting.push('POSITIVE_MODEL_EDGE'); else opposing.push('EDGE_NOT_ABOVE_5_PERCENT');
  if (expectedValue === null) reasons.push('MISSING_EXPECTED_VALUE');
  else if (expectedValue <= 0) reasons.push('NON_POSITIVE_EXPECTED_VALUE');
  else supporting.push('POSITIVE_EXPECTED_VALUE');
  if (status === 'out') { opposing.push('PLAYER_OUT'); reasons.push('AVAILABILITY_BLOCKS_SELECTION'); }
  else if (status === 'questionable') { opposing.push('PLAYER_QUESTIONABLE'); reasons.push('AVAILABILITY_REQUIRES_REVIEW'); }
  const pendingAvailability = !futureAvailability && ['awaiting_report', 'needs_review', 'not_listed'].includes(availability.assessment);
  if (pendingAvailability) {
    const code = availability.assessment === 'awaiting_report' ? 'AWAITING_TEAM_REPORT' : 'AVAILABILITY_UNCONFIRMED';
    reasons.push(code);
    opposing.push(code);
  }
  const quoteAgeHours = Math.max(0, (Date.parse(asOf) - Date.parse(row.quoteCapturedAt)) / 3600000);
  if (!Number.isFinite(quoteAgeHours) || quoteAgeHours > 36) { reasons.push('STALE_QUOTE'); opposing.push('STALE_QUOTE'); }
  let decision = 'uncertain';
  if (status === 'out') decision = 'unsupported';
  else if (reasons.includes('STALE_QUOTE')) decision = 'wait';
  else if (status === 'questionable' || pendingAvailability || probability === null || edge === null) decision = 'uncertain';
  else if (probability >= 0.65 && edge > 0.05 && expectedValue !== null && expectedValue > 0) decision = 'supported';
  return {
    selectionId: row.selectionId, gameId: row.gameId, playerId: row.playerId, playerName: row.playerName,
    decision, reasonCodes: [...new Set(reasons)], supportingEvidence: [...new Set(supporting)], opposingEvidence: [...new Set(opposing)],
    observed: {market: row.market, side: row.side, line: row.line, odds: row.odds, modelProbability: probability, edge, expectedValue,
      availability: futureAvailability ? 'unknown' : availability.assessment || status, availabilityObservedAt: futureAvailability ? null : availability.observedAt || null,
      quoteCapturedAt: row.quoteCapturedAt, quoteAgeHours: Number.isFinite(quoteAgeHours) ? Math.round(quoteAgeHours * 100) / 100 : null},
  };
}

function diagnosePendingSelections(db, {season = '2026/27', gameId = null, now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS} = {}) {
  const asOf = timestamp(now, 'now');
  const hours = horizon(horizonHours);
  const end = new Date(Date.parse(asOf) + hours * 60 * 60 * 1000).toISOString();
  const gameArgs = [season, asOf, end];
  const gameFilter = gameId ? ' AND g.id = ?' : '';
  if (gameId) gameArgs.push(gameId);

  const upcomingGames = Number(db.prepare(`SELECT COUNT(*) AS c FROM games g
    WHERE g.sport = 'basketball' AND g.season = ? AND g.status = 'scheduled'
      AND g.scheduled_at >= ? AND g.scheduled_at < ?${gameFilter}`).get(...gameArgs)?.c || 0);
  const upcomingMarketQuotes = upcomingGames ? Number(db.prepare(`SELECT COUNT(*) AS c FROM market_lines ml
    JOIN games g ON g.id = ml.game_id
    WHERE g.sport = 'basketball' AND g.season = ? AND g.status = 'scheduled'
      AND g.scheduled_at >= ? AND g.scheduled_at < ?${gameFilter}
      AND ml.captured_at <= ?`).get(...gameArgs, asOf)?.c || 0) : 0;
  const upcomingSelections = upcomingGames ? Number(db.prepare(`SELECT COUNT(*) AS c FROM prediction_selections s
    JOIN prediction_runs pr ON pr.id = s.run_id
    JOIN player_predictions pp ON pp.id = s.prediction_id
    JOIN games g ON g.id = s.game_id
    WHERE pr.sport = 'basketball' AND pr.season = ? AND g.status = 'scheduled'
      AND g.scheduled_at >= ? AND g.scheduled_at < ?${gameFilter}
      AND s.created_at <= ? AND s.quote_captured_at <= ?
      AND pr.generated_at <= ? AND pp.generated_at <= ? AND pp.cutoff_at <= ?`).get(...gameArgs, asOf, asOf, asOf, asOf, asOf)?.c || 0) : 0;

  const shortlistTablePresent = Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_shortlists'`).get());
  const shortlistCount = shortlistTablePresent && upcomingGames
    ? Number(db.prepare(`SELECT COUNT(*) AS c FROM agent_shortlists sl
        JOIN agent_runs ar ON ar.id = sl.agent_run_id
        WHERE ar.sport = 'basketball' AND ar.season = ? AND sl.captured_at <= ?`).get(season, asOf)?.c || 0)
    : 0;

  let skipReason = 'NO_PENDING_SELECTIONS';
  let reason = `Skipped: all ${upcomingSelections} selection(s) in window are settled or post-cutoff`;
  if (upcomingGames === 0) {
    skipReason = 'NO_UPCOMING_GAMES';
    reason = `Skipped: 0 scheduled games in the next ${hours}h window`;
  } else if (upcomingSelections === 0 && upcomingMarketQuotes === 0) {
    skipReason = 'MISSING_MARKET_QUOTES';
    reason = `Skipped: ${upcomingGames} scheduled game(s) have 0 captured market quotes`;
  } else if (upcomingSelections === 0) {
    skipReason = 'NO_ELIGIBLE_SELECTIONS';
    reason = `Skipped: ${upcomingGames} scheduled game(s) and ${upcomingMarketQuotes} market quote(s) produced 0 eligible selections`;
  }
  return {
    skipReason,
    reason,
    diagnostics: {
      upcomingGames,
      upcomingMarketQuotes,
      upcomingSelections,
      shortlistCount,
      seasonShortlistCount: shortlistCount,
      shortlistScope: 'season',
      shortlistTablePresent,
    },
  };
}

function runPredictionAnalyst(db, {sport = 'basketball', competition = 'global', season = '2026/27', gameId = null, now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS} = {}) {
  if (sport !== 'basketball') throw new Error('prediction analyst currently supports basketball only');
  assertGlobalCompetition(competition, 'prediction analyst');
  const asOf = timestamp(now, 'now');
  const rows = pendingSelections(db, {season, gameId, now: asOf, horizonHours});
  const analyses = rows.map(row => analyze(row, asOf));
  const skipDiag = analyses.length ? null : diagnosePendingSelections(db, {season, gameId, now: asOf, horizonHours});
  const inputRevision = crypto.createHash('sha256').update(JSON.stringify({analyses, skipDiag})).digest('hex');
  return runAgent(db, {
    agentName: 'prediction-analyst', agentVersion: '1', sport, competition, season,
    scope: {competition, gameId, horizonHours: horizon(horizonHours), asOf, inputRevision}, now,
    execute: ({id}) => {
      const stored = recordAgentDecisions(db, {agentRunId: id, decisions: analyses.map(item => ({
        selectionId: item.selectionId, decision: item.decision, reasonCodes: item.reasonCodes,
        supportingEvidence: item.supportingEvidence, opposingEvidence: item.opposingEvidence,
      })), now: asOf});
      return {status: analyses.length ? 'completed' : 'skipped', asOf, horizonHours: horizon(horizonHours), analyzed: analyses.length,
        decisions: stored.inserted, analyses, ...(skipDiag || {})};
    },
  });
}

function main(argv = process.argv.slice(2), env = process.env) {
  const args = {};
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--season') args.season = argv[++index];
    else if (argv[index] === '--game-id') args.gameId = argv[++index];
    else if (argv[index] === '--hours') args.horizonHours = Number(argv[++index]);
    else throw new Error(`unknown argument: ${argv[index]}`);
  }
  const db = openDb(env.PSL_DB || path.join(__dirname, '..', '..', 'data', 'app.db'));
  try {
    const season = args.season || readSport(db, 'basketball').meta.season || '2026/27';
    const result = runPredictionAnalyst(db, {season, gameId: args.gameId || null, horizonHours: args.horizonHours});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.status === 'failed' ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`Prediction analyst failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {analyze, diagnosePendingSelections, horizon, main, pendingSelections, runPredictionAnalyst};
