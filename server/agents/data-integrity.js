#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {auditPredictionIntegrity} = require('../prediction-integrity');
const {runAgent} = require('./runner');

function runDataIntegrityAgent(db, {sport = 'basketball', season = '2026/27', runId = null, now = new Date().toISOString()} = {}) {
  const selectedRunId = runId || db.prepare(`SELECT id FROM prediction_runs
    WHERE sport = ? AND season = ? ORDER BY generated_at DESC, id DESC LIMIT 1`).get(sport, season)?.id || null;
  return runAgent(db, {
    agentName: 'data-integrity', agentVersion: '1', sport, season,
    scope: {runId: selectedRunId}, now,
    execute: () => {
      const report = auditPredictionIntegrity(db, {sport, season, runId: selectedRunId});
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
    return result.status === 'blocked' ? 5 : result.status === 'failed' ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`Data integrity agent failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {main, runDataIntegrityAgent};
