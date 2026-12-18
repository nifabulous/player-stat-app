#!/usr/bin/env node
'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {auditPredictionIntegrity} = require('../prediction-integrity');
const {runAgent} = require('./runner');
const {competitionLeague} = require('./sport-adapters');

function integrityInputRevision(db, {runId = null} = {}) {
  if (!runId) return 'no-run';
  const run = db.prepare(`SELECT id, status, season, generated_at AS generatedAt, cutoff_at AS cutoffAt, config_json AS configJson
    FROM prediction_runs WHERE id = ?`).get(runId);
  const forecasts = db.prepare(`SELECT id, game_id AS gameId, player_id AS playerId, generated_at AS generatedAt,
      cutoff_at AS cutoffAt, feature_snapshot_json AS snapshotJson, minutes_json AS minutesJson,
      production_json AS productionJson, probabilities_json AS probabilitiesJson, actual_json AS actualJson,
      actual_recorded_at AS actualRecordedAt, excluded_reason AS excludedReason
    FROM player_predictions WHERE run_id = ? ORDER BY id`).all(runId);
  const selections = db.prepare(`SELECT id, selection_key AS selectionKey, prediction_id AS predictionId, game_id AS gameId,
      player_id AS playerId, provider, quote_captured_at AS quoteCapturedAt, market, side, line, odds,
      model_probability AS modelProbability, edge, expected_value AS expectedValue, snapshot_json AS snapshotJson,
      created_at AS createdAt FROM prediction_selections WHERE run_id = ? ORDER BY id`).all(runId);
  const selectionIds = selections.map(row => row.id);
  const results = selectionIds.length
    ? db.prepare(`SELECT selection_id AS selectionId, revision, status, actual_value AS actualValue, payout, profit,
        graded_at AS gradedAt, source, notes, payload_json AS payloadJson
      FROM prediction_selection_results WHERE selection_id IN (${selectionIds.map(() => '?').join(',')}) ORDER BY selection_id, revision`).all(...selectionIds)
    : [];
  return crypto.createHash('sha256').update(JSON.stringify({run, forecasts, selections, results})).digest('hex');
}

function runDataIntegrityAgent(db, {sport = 'basketball', competition = 'global', season = '2026/27', runId = null, now = new Date().toISOString()} = {}) {
  const league = competitionLeague(competition);
  const runFilter = league ? 'sport = ? AND league = ? AND season = ?' : 'sport = ? AND season = ?';
  const runArgs = league ? [sport, league, season] : [sport, season];
  if (runId && league) {
    const row = db.prepare('SELECT sport, league, season FROM prediction_runs WHERE id = ?').get(runId);
    if (!row || row.sport !== sport || row.season !== season || (league && row.league !== league)) {
      throw new Error('prediction run is outside the requested competition scope');
    }
  }
  const selectedRunId = runId || db.prepare(`SELECT id FROM prediction_runs
    WHERE ${runFilter} ORDER BY generated_at DESC, id DESC LIMIT 1`).get(...runArgs)?.id || null;
  return runAgent(db, {
    agentName: 'data-integrity', agentVersion: '1', sport, competition, season,
    scope: {competition, runId: selectedRunId, dataRevision: integrityInputRevision(db, {runId: selectedRunId})}, now,
    execute: () => {
      const auditRunId = selectedRunId || (league ? '__competition_no_run__' : null);
      const report = auditPredictionIntegrity(db, {sport, season, runId: auditRunId});
      return {status: report.publicationAllowed ? 'completed' : 'blocked', publicationAllowed: report.publicationAllowed, report};
    },
  });
}

function main(argv = process.argv.slice(2), env = process.env) {
  const args = {};
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--season') args.season = argv[++index];
    else if (argv[index] === '--run-id') args.runId = argv[++index];
    else throw new Error(`unknown argument: ${argv[index]}`);
  }
  const db = openDb(env.PSL_DB || path.join(__dirname, '..', '..', 'data', 'app.db'));
  try {
    const season = args.season || readSport(db, 'basketball').meta.season || '2026/27';
    const result = runDataIntegrityAgent(db, {sport: 'basketball', season, runId: args.runId || null});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return ['blocked', 'running'].includes(result.status) ? 5 : result.status === 'failed' ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`Data integrity agent failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {integrityInputRevision, main, runDataIntegrityAgent};
