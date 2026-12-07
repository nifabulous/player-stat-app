#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {importSourceSeason} = require('./football-import');
const {canonicalFlashscoreInput} = require('./football-source-adapters');
const {
  COMPETITIONS,
  TOP_DOMESTIC_COMPETITIONS,
  fetchFlashscoreFootballCompetition,
} = require('./providers/flashscore-football');
const {loadDotEnv} = require('./env');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');
const DEFAULT_COMPETITIONS = TOP_DOMESTIC_COMPETITIONS.map(config => config.key);

function historicalSeasons(config, count = 5) {
  const current = String(config.season || '');
  const crossYear = current.match(/^(\d{4})\/(\d{2}|\d{4})$/);
  if (crossYear) {
    const start = Number(crossYear[1]);
    return Array.from({length: count}, (_, index) => {
      const year = start - index - 1;
      return `${year}/${String((year + 1) % 100).padStart(2, '0')}`;
    });
  }
  const start = Number(current.match(/^\d{4}$/)?.[0]);
  if (!Number.isInteger(start)) throw new Error(`cannot derive historical seasons from "${current}"`);
  return Array.from({length: count}, (_, index) => String(start - index - 1));
}

function parseArgs(argv = []) {
  const args = [...argv];
  let competitions = DEFAULT_COMPETITIONS;
  let seasons;
  let count = 5;
  let includePlayerStats = false;
  for (let i = 0; i < args.length; i += 1) {
    const value = args[i];
    if (value === '--player-stats') includePlayerStats = true;
    else if (value === '--no-player-stats') includePlayerStats = false;
    else if (value === '--competition' || value === '-c') {
      const selected = args[++i];
      if (!selected) throw new Error('--competition requires a value');
      competitions = selected.split(',').map(item => item.trim()).filter(Boolean);
    } else if (value.startsWith('--competition=')) {
      competitions = value.slice('--competition='.length).split(',').map(item => item.trim()).filter(Boolean);
    } else if (value === '--seasons') {
      seasons = String(args[++i] || '').split(',').map(item => item.trim()).filter(Boolean);
    } else if (value.startsWith('--seasons=')) {
      seasons = value.slice('--seasons='.length).split(',').map(item => item.trim()).filter(Boolean);
    } else if (value === '--count') {
      count = Number(args[++i]);
    } else if (value.startsWith('--count=')) {
      count = Number(value.slice('--count='.length));
    } else if (value === '--help' || value === '-h') return {help: true};
    else throw new Error(`unknown option "${value}"`);
  }
  for (const competition of competitions) {
    if (!COMPETITIONS[competition]) throw new Error(`unknown Flashscore football competition "${competition}"`);
  }
  if (!Number.isInteger(count) || count < 1 || count > 10) throw new Error('--count must be an integer between 1 and 10');
  if (seasons && (seasons.length < 1 || seasons.length > 10)) throw new Error('--seasons must contain between 1 and 10 seasons');
  return {competitions, seasons, count, includePlayerStats};
}

async function main(argv = process.argv.slice(2), env = process.env, log = console.log, dependencies = {}) {
  const options = parseArgs(argv);
  if (options.help) {
    log('Usage: npm run backfill-flashscore-football -- [--competition NAME[,NAME...]] [--count 5] [--seasons LIST] [--player-stats]');
    log(`Domestic competitions: ${DEFAULT_COMPETITIONS.join(', ')}`);
    return {help: true};
  }
  const fetchCompetition = dependencies.fetchCompetition || fetchFlashscoreFootballCompetition;
  const importDataset = dependencies.importDataset || ((database, input) => importSourceSeason(database, canonicalFlashscoreInput(input)));
  const openDatabase = dependencies.openDatabase || openDb;
  const database = env.PSL_DB || DEFAULT_DB;
  const db = openDatabase(database);
  const results = [];
  try {
    for (const competition of options.competitions) {
      const config = COMPETITIONS[competition];
      const seasons = options.seasons || historicalSeasons(config, options.count);
      for (const season of seasons) {
        const input = await fetchCompetition({
          competition,
          season,
          includePlayerStats: options.includePlayerStats,
          // Historical bulk runs are deliberately serialized to avoid provider bursts and to
          // make a 403/429 stop point deterministic.
          matchConcurrency: 1,
          progress: event => {
            if (event.stage === 'events') log(JSON.stringify({competition, season, stage: event.stage, events: event.events, finished: event.finished, fixtures: event.fixtures}));
            if (event.stage === 'match' && event.completed === event.total) log(JSON.stringify({competition, season, stage: event.stage, completed: event.completed, total: event.total}));
          },
        });
        const result = importDataset(db, input);
        results.push({...result, fetchedEvents: input.fetchedEvents, scheduledFixtures: input.scheduledFixtures, includePlayerStats: options.includePlayerStats});
        log(JSON.stringify({database, ...results.at(-1)}));
      }
    }
  } finally {
    db.close();
  }
  return {database, results};
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().catch(error => {
    console.error(`Flashscore football backfill failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {DEFAULT_COMPETITIONS, historicalSeasons, parseArgs, main};
