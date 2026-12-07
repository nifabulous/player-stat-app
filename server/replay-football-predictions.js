#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {writeFootballReplayExport} = require('./football-prediction-replay');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function parseReplayArgs(argv = []) {
  const out = {
    competition: null, season: null, fromSeason: 2020, toSeason: null, from: null, to: null,
    leadTimeMinutes: 60, rollingWindow: 5, outputPath: null, replaceExisting: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => argv[++index];
    if (arg === '--competition') out.competition = next();
    else if (arg.startsWith('--competition=')) out.competition = arg.slice(14);
    else if (arg === '--season') out.season = next();
    else if (arg.startsWith('--season=')) out.season = arg.slice(9);
    else if (arg === '--from-season') out.fromSeason = Number(next());
    else if (arg.startsWith('--from-season=')) out.fromSeason = Number(arg.slice(14));
    else if (arg === '--to-season') out.toSeason = Number(next());
    else if (arg.startsWith('--to-season=')) out.toSeason = Number(arg.slice(12));
    else if (arg === '--from') out.from = next();
    else if (arg.startsWith('--from=')) out.from = arg.slice(7);
    else if (arg === '--to') out.to = next();
    else if (arg.startsWith('--to=')) out.to = arg.slice(5);
    else if (arg === '--lead-time-minutes') out.leadTimeMinutes = Number(next());
    else if (arg.startsWith('--lead-time-minutes=')) out.leadTimeMinutes = Number(arg.slice(20));
    else if (arg === '--rolling-window') out.rollingWindow = Number(next());
    else if (arg.startsWith('--rolling-window=')) out.rollingWindow = Number(arg.slice(17));
    else if (arg === '--output') out.outputPath = next();
    else if (arg.startsWith('--output=')) out.outputPath = arg.slice(9);
    else if (arg === '--replace') out.replaceExisting = true;
    else if (arg === '--help' || arg === '-h') return {help: true};
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.season && !/^\d{4}(?:\/\d{2})?$/.test(String(out.season))) throw new Error('--season must be YYYY or YYYY/YY');
  for (const [name, value] of [['from-season', out.fromSeason], ['to-season', out.toSeason]]) {
    if (value !== null && (!Number.isInteger(value) || value < 1900 || value > 2100)) throw new Error(`--${name} must be a year between 1900 and 2100`);
  }
  if (out.toSeason !== null && out.fromSeason !== null && out.toSeason < out.fromSeason) throw new Error('--to-season must not be earlier than --from-season');
  if (!Number.isSafeInteger(out.leadTimeMinutes) || out.leadTimeMinutes < 0) throw new Error('--lead-time-minutes must be a non-negative integer');
  if (!Number.isSafeInteger(out.rollingWindow) || out.rollingWindow < 1) throw new Error('--rolling-window must be a positive integer');
  if (out.from && !Number.isFinite(Date.parse(out.from))) throw new Error('--from must be an ISO date or timestamp');
  if (out.to && !Number.isFinite(Date.parse(out.to))) throw new Error('--to must be an ISO date or timestamp');
  out.outputPath = path.resolve(out.outputPath || path.join('data', 'exports', 'football-prediction-replay.jsonl'));
  return out;
}

function main(argv = process.argv.slice(2), env = process.env, log = message => process.stdout.write(`${message}\n`)) {
  const args = parseReplayArgs(argv);
  if (args.help) {
    log('Usage: npm run replay-football -- [--competition NAME] [--season YYYY/YY] [--from-season YYYY] [--to-season YYYY] [--from ISO] [--to ISO] [--output FILE] [--replace]');
    return {help: true};
  }
  const database = env.PSL_DB || DEFAULT_DB;
  const db = openDb(database);
  try {
    const result = writeFootballReplayExport(db, {
      competition: args.competition,
      season: args.season,
      fromSeason: args.fromSeason,
      toSeason: args.toSeason,
      from: args.from,
      to: args.to,
      leadTimeMs: args.leadTimeMinutes * 60 * 1000,
      rollingWindow: args.rollingWindow,
      outputPath: args.outputPath,
      replaceExisting: args.replaceExisting,
    });
    const summary = {database, ...result, competition: args.competition, season: args.season, fromSeason: args.fromSeason, toSeason: args.toSeason};
    log(JSON.stringify(summary));
    return summary;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  try { main(); } catch (error) { process.stderr.write(`Football prediction replay failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {parseReplayArgs, main};
