#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {importBasketballBatch} = require('./basketball/history-import');
const {
  COMPETITIONS,
  DEFAULT_COMPETITION_KEYS,
  boundedMaxPages,
  fetchFlashscoreBasketballCompetition,
} = require('./providers/basketball/flashscore-results');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function parseArgs(argv = [], env = process.env) {
  const out = {
    competitions: env.PSL_BASKETBALL_RESULTS_COMPETITIONS
      ? env.PSL_BASKETBALL_RESULTS_COMPETITIONS.split(',').map(item => item.trim()).filter(Boolean)
      : DEFAULT_COMPETITION_KEYS,
    season: env.PSL_BASKETBALL_RESULTS_SEASON || null,
    maxPages: boundedMaxPages(Number(env.PSL_BASKETBALL_RESULTS_MAX_PAGES) || 20),
    db: env.PSL_DB || DEFAULT_DB,
    dryRun: false,
    refreshFinal: false,
    noFixtures: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => argv[++index] || null;
    if (arg === '--competition' || arg === '--competitions') out.competitions = String(next()).split(',').map(item => item.trim()).filter(Boolean);
    else if (arg.startsWith('--competition=') || arg.startsWith('--competitions=')) out.competitions = arg.slice(arg.indexOf('=') + 1).split(',').map(item => item.trim()).filter(Boolean);
    else if (arg === '--season') out.season = next();
    else if (arg.startsWith('--season=')) out.season = arg.slice(9);
    else if (arg === '--max-pages') out.maxPages = Number(next());
    else if (arg.startsWith('--max-pages=')) out.maxPages = Number(arg.slice(12));
    else if (arg === '--db') out.db = next();
    else if (arg.startsWith('--db=')) out.db = arg.slice(5);
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--refresh-final') out.refreshFinal = true;
    else if (arg === '--no-fixtures') out.noFixtures = true;
    else if (arg === '--help' || arg === '-h') return {help: true};
    else throw new Error(`unknown option "${arg}"`);
  }
  for (const competition of out.competitions) {
    if (!Object.values(COMPETITIONS).some(config => config.key === competition || config.league === competition)) {
      throw new Error(`unknown Flashscore basketball competition "${competition}"`);
    }
  }
  if (out.season && !/^\d{4}(?:\/\d{2})?$/.test(out.season)) throw new Error('--season must be a start year or season label');
  out.maxPages = boundedMaxPages(out.maxPages);
  return out;
}

function resolveCompetition(value) {
  return Object.values(COMPETITIONS).find(config => config.key === value || config.league === value);
}

async function runBasketballResultsRefresh({
  db,
  args = null,
  env = process.env,
  now = new Date().toISOString(),
  fetchImpl = globalThis.fetch,
  log = () => {},
} = {}) {
  if (!db) throw new Error('db is required');
  const options = args && Object.keys(args).length > 0 ? args : {
    competitions: env.PSL_BASKETBALL_RESULTS_COMPETITIONS
      ? env.PSL_BASKETBALL_RESULTS_COMPETITIONS.split(',').map(item => item.trim()).filter(Boolean)
      : DEFAULT_COMPETITION_KEYS,
    season: env.PSL_BASKETBALL_RESULTS_SEASON || null,
    maxPages: boundedMaxPages(Number(env.PSL_BASKETBALL_RESULTS_MAX_PAGES) || 20),
    dryRun: false,
    refreshFinal: false,
    noFixtures: false,
  };
  options.maxPages = boundedMaxPages(options.maxPages || 20);
  const competitions = options.competitions || DEFAULT_COMPETITION_KEYS;
  const results = [];
  let failures = 0;
  for (const requested of competitions) {
    const config = resolveCompetition(requested);
    if (!config) throw new Error(`unknown Flashscore basketball competition "${requested}"`);
    try {
      const batch = await fetchFlashscoreBasketballCompetition({
        competition: config,
        season: options.season || config.season,
        maxPages: options.maxPages || 20,
        includeFixtures: !options.noFixtures,
        now,
        env,
        fetchImpl,
      });
      const imported = importBasketballBatch(db, batch, {
        dryRun: options.dryRun === true,
        refreshFinal: options.refreshFinal === true,
        now,
        isolateGameErrors: true,
      });
      const result = {...imported, fetchedEvents: batch.fetchedEvents, finishedGames: batch.finishedGames, scheduledGames: batch.scheduledGames, skippedGames: batch.skippedGames || 0, skippedIdentityGames: imported.skippedIdentityGames || 0, quarantinedIdentityGames: imported.quarantinedIdentityGames || 0};
      results.push(result);
      log(result);
    } catch (error) {
      failures += 1;
      const result = {status: 'failed', league: config.league, competitionId: config.key, error: error.message};
      results.push(result);
      log(result);
    }
  }
  const clean = failures === 0 && !results.some(item => item.failedGames > 0);
  return {dryRun: options.dryRun === true, status: clean ? 'succeeded' : (results.length > failures ? 'completed-with-warnings' : 'failed'), results};
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv, env);
  if (args.help) {
    process.stdout.write('Usage: npm run refresh-basketball-results -- [--competition KEY[,KEY...]] [--season YYYY/YY] [--max-pages N] [--dry-run] [--refresh-final] [--no-fixtures]\n');
    return 0;
  }
  const db = openDb(args.db || DEFAULT_DB);
  try {
    const result = await runBasketballResultsRefresh({db, args, now: new Date().toISOString(), fetchImpl: globalThis.fetch, log: item => process.stdout.write(`${JSON.stringify(item)}\n`)});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.status === 'succeeded' ? 0 : 1;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().then(code => { process.exitCode = code; }, error => { process.stderr.write(`Basketball results refresh failed: ${error.message}\n`); process.exitCode = 1; });
}

module.exports = {DEFAULT_COMPETITION_KEYS, main, parseArgs, runBasketballResultsRefresh};
