#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const stake = require('./import-stake');
const {runPredictionCycle} = require('./run-predictions');
const {runAgentShadowWorkflow} = require('./agent-operationalisation');
const {saveShortlist} = require('./agent-shortlists');

function latestPredictionRun(db, {season, now}) {
  return db.prepare(`SELECT id FROM prediction_runs WHERE sport = 'basketball' AND season = ? AND generated_at <= ?
    ORDER BY generated_at DESC, id DESC LIMIT 1`).get(season, now)?.id || null;
}

function selectionsForRun(db, runId) {
  if (!runId) return [];
  return db.prepare(`SELECT id, selection_key AS selectionKey, prediction_id AS predictionId, game_id AS gameId, player_id AS playerId,
      market, side, line, odds, model_probability AS modelProbability, edge, expected_value AS expectedValue,
      quote_captured_at AS quoteCapturedAt, snapshot_json AS snapshotJson
    FROM prediction_selections WHERE run_id = ? ORDER BY created_at ASC, id ASC`).all(runId)
    .map(row => ({...row, snapshot: JSON.parse(row.snapshotJson || '{}')}));
}

async function runStakeAgentJob({db, env = process.env, args = {}, now = new Date().toISOString(), fetchImpl = globalThis.fetch,
  stakeRunner = stake.run, predictionRunner = runPredictionCycle, shadowRunner = runAgentShadowWorkflow} = {}) {
  const imported = await stakeRunner({db, env, args, now, fetchImpl});
  if (imported.status === 'dry-run' || args.dryRun) return {status: 'dry-run', imported, prediction: {status: 'skipped'}, shadow: {status: 'skipped'}, shortlist: null};
  const season = String(args.season || env.PSL_BASKETBALL_SEASON || imported.season || '2026/27').replace(/^\d{4}$/, value => `${value}/${String((Number(value) + 1) % 100).padStart(2, '0')}`);
  const prediction = Number(imported.playerRows || imported.rows || 0) > 0
    ? await predictionRunner(db, {sport: 'basketball', season, horizon: 2, now, affectedGameIds: args.gameIds || null, targetDate: null, cycleKey: `stake-agent:${season}:${imported.capturedAt || now}`})
    : {status: 'skipped', reason: 'stake-import-no-player-rows'};
  const shadow = await shadowRunner(db, {sport: 'basketball', season, now, horizonHours: Number(env.PSL_AGENTS_HORIZON_HOURS || 24)});
  const predictionRunId = prediction.run?.id || latestPredictionRun(db, {season, now});
  const selections = selectionsForRun(db, predictionRunId);
  const shortlist = shadow.head?.id
    ? saveShortlist(db, {agentRunId: shadow.head.id, predictionRunId, capturedAt: now, selections})
    : null;
  return {status: shadow.status === 'failed' ? 'failed' : 'completed', imported, prediction, shadow, shortlist};
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = stake.parseArgs(argv);
  const db = openDb(env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db'));
  try { process.stdout.write(`${JSON.stringify(await runStakeAgentJob({db, env, args, now: new Date().toISOString()}))}\n`); return 0; }
  catch (error) { process.stderr.write(`Stake agent job failed: ${error.message}\n`); return 1; }
  finally { db.close(); }
}

if (require.main === module) { loadDotEnv(path.join(__dirname, '..', '.env')); main().then(code => { process.exitCode = code; }); }

module.exports = {latestPredictionRun, main, runStakeAgentJob, selectionsForRun};
