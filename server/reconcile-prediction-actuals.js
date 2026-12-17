#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {backupDatabase} = require('./migrations');
const {auditPredictionActuals, applyPredictionActualCorrections} = require('./prediction-reconciliation');
const {loadDotEnv} = require('./env');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function parseArgs(argv = []) {
  const out = {sport: 'basketball', season: '2026/27', apply: false, db: null};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--sport') out.sport = argv[++index];
    else if (arg === '--season') out.season = argv[++index];
    else if (arg === '--db') out.db = argv[++index];
    else if (arg === '--apply') out.apply = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.sport !== 'basketball') throw new Error('--sport must be basketball');
  if (!/^\d{4}\/\d{2}$/.test(out.season)) throw new Error('--season must be YYYY/YY');
  return out;
}

function main(argv = process.argv.slice(2), env = process.env, log = message => process.stdout.write(`${message}\n`)) {
  const args = parseArgs(argv);
  const database = args.db || env.PSL_DB || DEFAULT_DB;
  const db = openDb(database);
  try {
    const audit = auditPredictionActuals(db, {sport: args.sport, season: args.season});
    const backup = args.apply ? backupDatabase(database) : null;
    const result = applyPredictionActualCorrections(db, {audit, dryRun: !args.apply});
    log(JSON.stringify({database, backup, ...result}));
    return result;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  try { main(); } catch (error) { process.stderr.write(`Prediction actual reconciliation failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {parseArgs, main};
