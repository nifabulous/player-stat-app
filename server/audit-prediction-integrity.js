#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb, readSport} = require('./db');
const {loadDotEnv} = require('./env');
const {auditPredictionIntegrity} = require('./prediction-integrity');

function parseArgs(argv = []) {
  const out = {season: null, runId: null, limit: 100};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--season') out.season = argv[++index];
    else if (arg === '--run-id') out.runId = argv[++index];
    else if (arg === '--limit') out.limit = Number(argv[++index]);
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.season !== null && !/^\d{4}\/\d{2}$/.test(out.season)) throw new Error('--season must be YYYY/YY');
  if (out.runId !== null && !/^[A-Za-z0-9._~-]+$/.test(out.runId)) throw new Error('--run-id is invalid');
  if (!Number.isSafeInteger(out.limit) || out.limit < 1 || out.limit > 1000) throw new Error('--limit must be between 1 and 1000');
  return out;
}

function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const db = openDb(env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db'));
  try {
    const season = args.season || readSport(db, 'basketball').meta.season || '2026/27';
    const report = auditPredictionIntegrity(db, {sport: 'basketball', season, runId: args.runId, detailLimit: args.limit});
    process.stdout.write(`${JSON.stringify(report)}\n`);
    return report.publicationAllowed ? 0 : 5;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`Prediction integrity audit failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {main, parseArgs};
