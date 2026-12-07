#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb, readSport} = require('./db');
const {loadDotEnv} = require('./env');
const {nextLocalCalendarDate} = require('./prediction-schedule');
const {generateFootballPredictions, settleFootballPredictions, evaluateFootballPredictions} = require('./football-predictions');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function nextDate(value) {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime())) throw new Error('--date must be YYYY-MM-DD');
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function parseArgs(argv = []) {
  const options = {competition: 'Premier League', season: null, date: null, from: null, to: null,
    horizon: 50, window: 8, now: new Date().toISOString(), settleOnly: false};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    const next = () => argv[++index] || null;
    if (value === '--competition') options.competition = next();
    else if (value.startsWith('--competition=')) options.competition = value.slice(14);
    else if (value === '--season') options.season = next();
    else if (value.startsWith('--season=')) options.season = value.slice(9);
    else if (value === '--date') options.date = next();
    else if (value.startsWith('--date=')) options.date = value.slice(7);
    else if (value === '--from') options.from = next();
    else if (value.startsWith('--from=')) options.from = value.slice(7);
    else if (value === '--to') options.to = next();
    else if (value.startsWith('--to=')) options.to = value.slice(5);
    else if (value === '--horizon') options.horizon = Number(next());
    else if (value.startsWith('--horizon=')) options.horizon = Number(value.slice(10));
    else if (value === '--window') options.window = Number(next());
    else if (value.startsWith('--window=')) options.window = Number(value.slice(9));
    else if (value === '--now') options.now = next();
    else if (value.startsWith('--now=')) options.now = value.slice(6);
    else if (value === '--settle-only') options.settleOnly = true;
    else if (value === '--help' || value === '-h') return {help: true};
    else throw new Error(`unknown option "${value}"`);
  }
  if (!options.competition) throw new Error('--competition is required');
  if (!Number.isInteger(options.horizon) || options.horizon < 1 || options.horizon > 2000) throw new Error('--horizon must be positive and no greater than 2000');
  if (!Number.isInteger(options.window) || options.window < 1 || options.window > 50) throw new Error('--window must be positive and no greater than 50');
  if (options.date && (options.from || options.to)) throw new Error('--date cannot be combined with --from or --to');
  if (options.date && !/^\d{4}-\d{2}-\d{2}$/.test(options.date)) throw new Error('--date must be YYYY-MM-DD');
  if (options.from && !/^\d{4}-\d{2}-\d{2}$/.test(options.from)) throw new Error('--from must be YYYY-MM-DD');
  if (options.to && !/^\d{4}-\d{2}-\d{2}$/.test(options.to)) throw new Error('--to must be YYYY-MM-DD');
  return options;
}

function main(argv = process.argv.slice(2), env = process.env, log = console.log, dependencies = {}) {
  const options = parseArgs(argv);
  if (options.help) { log('Usage: npm run predict-football -- [--competition NAME] [--season YYYY/YY] [--date YYYY-MM-DD] [--horizon N] [--window N] [--settle-only]'); return {help: true}; }
  const openDatabase = dependencies.openDatabase || openDb;
  const database = env.PSL_DB || DEFAULT_DB;
  const now = options.now || new Date().toISOString();
  const db = openDatabase(database);
  try {
    const season = options.season || readSport(db, 'football').meta.season || '2026/27';
    const settled = settleFootballPredictions(db, {now});
    if (options.settleOnly) {
      const evaluation = evaluateFootballPredictions(db, {competition: options.competition, season});
      const output = {database, settled, evaluation};
      log(JSON.stringify(output));
      return output;
    }
    const date = options.date || nextLocalCalendarDate(now, env.PSL_TIMEZONE || 'Africa/Lagos');
    const from = options.from || `${date}T00:00:00.000Z`;
    const to = options.to ? `${options.to}T23:59:59.999Z` : `${nextDate(date)}T00:00:00.000Z`;
    const generated = generateFootballPredictions(db, {competition: options.competition, season, now, cutoffAt: now,
      from, to, horizon: options.horizon, window: options.window});
    const evaluation = evaluateFootballPredictions(db, {competition: options.competition, season});
    const output = {database, settled, generated, evaluation};
    log(JSON.stringify(output));
    return output;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  try { main(); } catch (error) { console.error(`Football prediction run failed: ${error.message}`); process.exitCode = 1; }
}

module.exports = {parseArgs, main, nextDate};
