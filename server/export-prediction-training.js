#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb, readSport} = require('./db');
const {loadDotEnv} = require('./env');
const {getPredictionTrainingReadiness, writePredictionTrainingExport} = require('./prediction-training');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function parseTrainingArgs(argv = []) {
  const out = {sport: 'basketball', season: '2026/27', runId: null, format: 'jsonl', outputPath: null};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--sport') out.sport = argv[++index];
    else if (arg === '--season') out.season = argv[++index];
    else if (arg === '--run-id') out.runId = argv[++index];
    else if (arg === '--format') out.format = argv[++index];
    else if (arg === '--output') out.outputPath = argv[++index];
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.sport !== 'basketball') throw new Error('--sport must be basketball');
  if (!/^\d{4}\/\d{2}$/.test(out.season)) throw new Error('--season must be YYYY/YY');
  if (!['jsonl', 'csv'].includes(out.format)) throw new Error('--format must be jsonl or csv');
  const defaultName = `prediction-training-${out.season.replace('/', '-')}.${out.format}`;
  out.outputPath = path.resolve(out.outputPath || path.join('data', 'exports', defaultName));
  return out;
}

function main(argv = process.argv.slice(2), env = process.env, log = message => process.stdout.write(`${message}\n`)) {
  const args = parseTrainingArgs(argv);
  const database = env.PSL_DB || DEFAULT_DB;
  const db = openDb(database);
  try {
    const season = args.season || readSport(db, args.sport).meta.season || '2026/27';
    const result = writePredictionTrainingExport(db, {...args, season});
    const readiness = getPredictionTrainingReadiness(db, {sport: args.sport, season, runId: args.runId});
    log(JSON.stringify({database, ...result, sport: args.sport, season, runId: args.runId, readiness}));
    return result;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  try { main(); } catch (error) { process.stderr.write(`Prediction training export failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {parseTrainingArgs, main};
