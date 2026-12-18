#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {importSourceSeason} = require('./football-import');
const {canonicalFlashscoreInput} = require('./football-source-adapters');
const {
  COMPETITIONS,
  DEFAULT_COMPETITION_KEYS,
  fetchFlashscoreFootballCompetition,
} = require('./providers/flashscore-football');
const {loadDotEnv} = require('./env');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');
const DEFAULT_COMPETITIONS = DEFAULT_COMPETITION_KEYS;

function parseArgs(argv = []) {
  const args = [...argv];
  let competitions = DEFAULT_COMPETITIONS;
  let maxMatches;
  let includePlayerStats = true;
  let migrate = true;
  for (let i = 0; i < args.length; i += 1) {
    const value = args[i];
    if (value === '--no-player-stats') {
      includePlayerStats = false;
    } else if (value === '--no-migrate') {
      migrate = false;
    } else if (value === '--competition' || value === '-c') {
      const selected = args[++i];
      if (!selected) throw new Error('--competition requires a value');
      competitions = selected.split(',').map(item => item.trim()).filter(Boolean);
    } else if (value.startsWith('--competition=')) {
      competitions = value.slice('--competition='.length).split(',').map(item => item.trim()).filter(Boolean);
    } else if (value === '--max-matches') {
      maxMatches = Number(args[++i]);
    } else if (value.startsWith('--max-matches=')) {
      maxMatches = Number(value.slice('--max-matches='.length));
    } else if (value === '--help' || value === '-h') {
      return {help: true};
    } else {
      throw new Error(`unknown option "${value}"`);
    }
  }
  for (const competition of competitions) {
    if (!COMPETITIONS[competition]) throw new Error(`unknown Flashscore football competition "${competition}"`);
  }
  if (maxMatches !== undefined && (!Number.isInteger(maxMatches) || maxMatches < 0)) {
    throw new Error('--max-matches must be a non-negative integer');
  }
  return {competitions, maxMatches, includePlayerStats, migrate};
}

function printHelp(log = console.log) {
  log('Usage: npm run import-flashscore-football -- [--competition NAME[,NAME...]] [--max-matches N] [--no-player-stats] [--no-migrate]');
  log('--no-migrate opens the database without applying pending schema migrations, for importing into a live database that another workstream migrates.');
  log(`Competitions: ${DEFAULT_COMPETITIONS.join(', ')}`);
}

async function main(argv = process.argv.slice(2), env = process.env, log = console.log, dependencies = {}) {
  const options = parseArgs(argv);
  if (options.help) {
    printHelp(log);
    return {help: true};
  }
  const fetchCompetition = dependencies.fetchCompetition || fetchFlashscoreFootballCompetition;
  const importDataset = dependencies.importDataset || ((database, input) => importSourceSeason(database, canonicalFlashscoreInput(input)));
  const openDatabase = dependencies.openDatabase || (file => openDb(file, {migrate: options.migrate}));
  const database = env.PSL_DB || DEFAULT_DB;
  const db = openDatabase(database);
  const results = [];
  try {
    for (const competition of options.competitions) {
      const input = await fetchCompetition({
        competition,
        maxMatches: options.maxMatches,
        includePlayerStats: options.includePlayerStats,
        progress: event => {
          if (event.stage === 'events') log(JSON.stringify({competition, stage: event.stage, events: event.events, total: event.total}));
          if (event.stage === 'match' && (event.completed === event.total || event.completed % 25 === 0)) {
            log(JSON.stringify({competition, stage: event.stage, completed: event.completed, total: event.total}));
          }
        },
      });
      const result = importDataset(db, input);
      results.push({...result, fetchedEvents: input.fetchedEvents, scheduledFixtures: input.scheduledFixtures, totalEvents: input.totalEvents});
      log(JSON.stringify({database, ...results.at(-1)}));
    }
  } finally {
    db.close();
  }
  return {database, results};
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().catch(error => {
    console.error(`Flashscore football import failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {DEFAULT_COMPETITIONS, parseArgs, main};
