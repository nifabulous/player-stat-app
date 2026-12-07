#!/usr/bin/env node
'use strict';
// Pulls each sport's data from its configured source into the database. Run with `npm run sync`.
// Pass a sport to sync just one: `npm run sync -- football`.
const path = require('node:path');
const {openDb, replaceSport} = require('./db');
const {settingsFor, requireLive, ConfigError} = require('./providers');
const {syncSample} = require('./providers/sample');
const {ApiClient, BudgetError, DEFAULT_LIMIT} = require('./providers/http');
const {buildLiveDataset} = require('./aggregate');
const {SPORTS} = require('./keys');
const {loadDotEnv} = require('./env');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function dailyLimit(env) {
  const n = Number(env.PSL_DAILY_REQUEST_LIMIT || DEFAULT_LIMIT);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_LIMIT;
}

// Returns the replaceSport result, or null when nothing was stored (the existing data is kept).
async function syncSport(db, sport, {env = process.env, fetchImpl = globalThis.fetch, log = console.log, now = new Date()} = {}) {
  const s = settingsFor(sport, env, now);
  if (s.source === 'sample') {
    const r = syncSample(db, sport);
    log(`${sport}: sample data, ${r.teams} teams, ${r.players} players.`);
    return r;
  }

  requireLive(s);
  const client = new ApiClient({baseUrl: s.baseUrl, apiKey: s.key, db, dailyLimit: dailyLimit(env), fetchImpl, log, scope: sport});
  const raw = await s.provider.fetchSeason({client, league: s.league, season: s.season});
  const data = buildLiveDataset({
    sport,
    source: s.site,
    season: raw.season,
    teams: raw.teams,
    matches: raw.matches,
    ages: raw.ages,
    finishedMatches: raw.finishedMatches,
    syncedAt: new Date().toISOString(),
  });

  if (data.coverage.matches === 0) {
    const why = raw.stopped ? 'the daily request limit was reached first' : 'no finished match has player statistics yet';
    log(`${sport}: nothing stored, ${why}. Existing data is kept.`);
    return null;
  }

  const r = replaceSport(db, sport, data);
  log(`${sport}: ${s.site} ${data.season}, ${data.coverage.matches} of ${data.coverage.finished} finished matches, `
    + `${r.teams} teams, ${r.players} players.`
    + (raw.stopped ? ' Stopped at the daily request limit; run sync again tomorrow to continue.' : ''));
  return {...r, coverage: data.coverage, stopped: raw.stopped};
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const named = argv.filter(a => !a.startsWith('-'));
  const unknown = named.filter(s => !SPORTS.includes(s));
  if (unknown.length) {
    console.error(`Unknown sport: ${unknown.join(', ')}. Use football or basketball.`);
    return 2;
  }
  const sports = named.length ? named : SPORTS;
  const db = openDb(env.PSL_DB || DEFAULT_DB);
  let failed = 0;
  try {
    for (const sport of sports) {
      try {
        await syncSport(db, sport, {env});
      } catch (err) {
        failed++;
        if (err instanceof ConfigError) console.error(`${sport}: ${err.message}`);
        else if (err instanceof BudgetError) console.error(`${sport}: ${err.message}`);
        else console.error(`${sport}: sync failed. ${err.message}`);
      }
    }
  } finally {
    db.close();
  }
  return failed ? 1 : 0;
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().then(code => { process.exitCode = code; }, err => {
    console.error(err);
    process.exitCode = 1;
  });
}

module.exports = {syncSport, main, dailyLimit};
