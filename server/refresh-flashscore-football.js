#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {importSourceSeason} = require('./football-import');
const {canonicalFlashscoreInput, readFlashscoreExistingMatches, readFlashscoreOverdueSeasons} = require('./football-source-adapters');
const {COMPETITIONS, DEFAULT_COMPETITION_KEYS, fetchFlashscoreFootballCompetition} = require('./providers/flashscore-football');
const {loadDotEnv} = require('./env');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');
const DEFAULT_COMPETITIONS = DEFAULT_COMPETITION_KEYS;

function parseArgs(argv = []) {
  const args = [...argv];
  let competitions = DEFAULT_COMPETITIONS;
  let refreshDays = 3;
  let lineupLeadHours = 4;
  for (let i = 0; i < args.length; i += 1) {
    const value = args[i];
    if (value === '--competition' || value === '-c') {
      const selected = args[++i];
      if (!selected) throw new Error('--competition requires a value');
      competitions = selected.split(',').map(item => item.trim()).filter(Boolean);
    } else if (value.startsWith('--competition=')) {
      competitions = value.slice('--competition='.length).split(',').map(item => item.trim()).filter(Boolean);
    } else if (value === '--days') {
      refreshDays = Number(args[++i]);
    } else if (value.startsWith('--days=')) {
      refreshDays = Number(value.slice('--days='.length));
    } else if (value === '--lineup-hours') {
      lineupLeadHours = Number(args[++i]);
    } else if (value.startsWith('--lineup-hours=')) {
      lineupLeadHours = Number(value.slice('--lineup-hours='.length));
    } else if (value === '--help' || value === '-h') {
      return {help: true};
    } else {
      throw new Error(`unknown option "${value}"`);
    }
  }
  for (const competition of competitions) {
    if (!COMPETITIONS[competition]) throw new Error(`unknown Flashscore football competition "${competition}"`);
  }
  if (!Number.isInteger(refreshDays) || refreshDays < 0 || refreshDays > 30) {
    throw new Error('--days must be an integer between 0 and 30');
  }
  if (!Number.isFinite(lineupLeadHours) || lineupLeadHours < 0 || lineupLeadHours > 24) {
    throw new Error('--lineup-hours must be a number between 0 and 24');
  }
  return {competitions, refreshDays, lineupLeadHours};
}

function dateOnly(value) {
  return new Date(value).toISOString().slice(0, 10);
}

function subtractDays(value, days) {
  const date = new Date(value);
  date.setUTCDate(date.getUTCDate() - days);
  return dateOnly(date);
}

async function main(argv = process.argv.slice(2), env = process.env, log = console.log, dependencies = {}) {
  const options = parseArgs(argv);
  if (options.help) {
    log('Usage: npm run refresh-flashscore-football -- [--competition NAME[,NAME...]] [--days N] [--lineup-hours N]');
    return {help: true};
  }
  const fetchCompetition = dependencies.fetchCompetition || fetchFlashscoreFootballCompetition;
  const importDataset = dependencies.importDataset || ((database, input) => importSourceSeason(database, canonicalFlashscoreInput(input)));
  const openDatabase = dependencies.openDatabase || openDb;
  const readOverdue = dependencies.overdueSeasons || readFlashscoreOverdueSeasons;
  const now = dependencies.now || (() => new Date().toISOString());
  const database = env.PSL_DB || DEFAULT_DB;
  const db = openDatabase(database);
  const refreshed = [];
  const refreshAfter = subtractDays(now(), options.refreshDays);
  const failed = [];
  // One competition's broken page must not leave the rest stale. A refusal from the provider stops everything.
  const note = (competition, season, error) => {
    if (error?.status === 403 || error?.status === 429) throw error;
    failed.push(`${competition}${season ? ` ${season}` : ''}: ${error.message}`);
    log(JSON.stringify({competition, stage: season ? 'overdue-failed' : 'failed', ...(season ? {season} : {}), error: error.message}));
  };
  try {
    for (const competition of options.competitions) {
      const config = COMPETITIONS[competition];
      // With no season the provider reads the current one, whatever this repository last configured.
      const refresh = async season => {
        const input = await fetchCompetition({
          competition,
          ...(season ? {season} : {}),
          existingMatches: label => readFlashscoreExistingMatches(db, {competition: config.label, season: label}),
          refreshAfter,
          includeConfirmedLineups: true,
          lineupLeadMinutes: options.lineupLeadHours * 60,
          now,
          progress: event => {
            if (event.stage === 'events') log(JSON.stringify({competition, stage: event.stage, events: event.events, finished: event.finished, fixtures: event.fixtures}));
            if (event.stage === 'match' && event.completed === event.total) log(JSON.stringify({competition, stage: event.stage, completed: event.completed, total: event.total}));
          },
        });
        const result = importDataset(db, input);
        refreshed.push({...result, fetchedEvents: input.fetchedEvents, scheduledFixtures: input.scheduledFixtures, refreshAfter});
        log(JSON.stringify({database, ...refreshed.at(-1)}));
        return input.season;
      };
      let currentSeason;
      try {
        currentSeason = await refresh(null);
      } catch (error) {
        note(competition, null, error);
        continue;
      }
      for (const season of readOverdue(db, {competition: config.label, currentSeason, today: now()})) {
        try {
          await refresh(season);
        } catch (error) {
          note(competition, season, error);
        }
      }
    }
  } finally {
    db.close();
  }
  if (failed.length) throw new Error(failed.join('; '));
  return {database, refreshAfter, results: refreshed};
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().catch(error => {
    console.error(`Flashscore football refresh failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {DEFAULT_COMPETITIONS, parseArgs, main, subtractDays};
