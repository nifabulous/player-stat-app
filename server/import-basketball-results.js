#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {readFlashscoreBasketballCapture} = require('./providers/basketball/flashscore-basketball');
const {fetchEuroLeagueBatch} = require('./providers/basketball/euroleague');
const {importBasketballBatch} = require('./basketball/history-import');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function parseArgs(argv = [], env = process.env) {
  const out = {file: null, provider: 'flashscore', league: null, season: null, date: null, db: env.PSL_DB || DEFAULT_DB, dryRun: false, refreshFinal: false};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => argv[++index] || null;
    if (arg === '--file') out.file = next();
    else if (arg.startsWith('--file=')) out.file = arg.slice(7);
    else if (arg === '--provider') out.provider = next();
    else if (arg.startsWith('--provider=')) out.provider = arg.slice(11);
    else if (arg === '--league' || arg === '--competition') out.league = next();
    else if (arg.startsWith('--league=') || arg.startsWith('--competition=')) out.league = arg.slice(arg.indexOf('=') + 1);
    else if (arg === '--season') out.season = next();
    else if (arg.startsWith('--season=')) out.season = arg.slice(9);
    else if (arg === '--date') out.date = next();
    else if (arg.startsWith('--date=')) out.date = arg.slice(7);
    else if (arg === '--db') out.db = next();
    else if (arg.startsWith('--db=')) out.db = arg.slice(5);
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--refresh-final') out.refreshFinal = true;
    else throw new Error(`unknown option "${arg}"`);
  }
  if (!['flashscore', 'euroleague'].includes(out.provider)) throw new Error('--provider must be flashscore or euroleague');
  if (out.provider === 'flashscore' && !out.file) throw new Error('--file is required for Flashscore imports');
  if (out.season && !/^\d{4}(?:\/\d{2})?$/.test(out.season)) throw new Error('--season must be a start year or season label');
  if (out.date && !/^\d{4}-\d{2}-\d{2}$/.test(out.date)) throw new Error('--date must be YYYY-MM-DD');
  return out;
}

async function run({args, db, now = new Date().toISOString(), fetchImpl = globalThis.fetch} = {}) {
  if (!args || !db) throw new Error('args and db are required');
  const batch = args.provider === 'euroleague'
    ? await fetchEuroLeagueBatch({
      season: args.season || new Date(now).getUTCFullYear().toString(),
      fetchImpl,
      fromDate: args.date ? `${args.date}T00:00:00.000Z` : null,
      toDate: args.date ? `${args.date}T23:59:59.999Z` : null,
    })
    : readFlashscoreBasketballCapture({
      captureFile: args.file,
      expectedLeague: args.league,
      season: args.season,
      requestedDate: args.date,
    });
  return importBasketballBatch(db, batch, {dryRun: args.dryRun, refreshFinal: args.refreshFinal, now});
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv, env);
  const db = openDb(args.db || env.PSL_DB || DEFAULT_DB);
  try {
    const result = await run({args, db, now: new Date().toISOString(), fetchImpl: globalThis.fetch});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().then(code => { process.exitCode = code; }, error => { process.stderr.write(`Basketball results import failed: ${error.message}\n`); process.exitCode = 1; });
}

module.exports = {main, parseArgs, run};
