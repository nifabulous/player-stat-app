#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {configuredCompetitions, resolveFootballCaptureSeason, runSportyBetFootballImport} = require('./football-market-capture-cycle');
const {fetchSportyBetFootballEvents} = require('./providers/sportybet-football');
const {generateFootballPredictions, settleFootballPredictions} = require('./football-predictions');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function positiveInteger(value, fallback, max = 720) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(max, Math.floor(parsed)) : fallback;
}

function parseArgs(argv = [], env = process.env) {
  const out = {hours: positiveInteger(env.PSL_SPORTYBET_TIMELINE_HOURS, 24), competition: null, season: null, now: null, dryRun: false};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => argv[++index] || null;
    if (arg === '--hours') out.hours = positiveInteger(next(), out.hours);
    else if (arg.startsWith('--hours=')) out.hours = positiveInteger(arg.slice(8), out.hours);
    else if (arg === '--competition' || arg === '--competitions') out.competition = next();
    else if (arg.startsWith('--competition=') || arg.startsWith('--competitions=')) out.competition = arg.slice(arg.indexOf('=') + 1);
    else if (arg === '--season') out.season = next();
    else if (arg.startsWith('--season=')) out.season = arg.slice(9);
    else if (arg === '--now') out.now = next();
    else if (arg.startsWith('--now=')) out.now = arg.slice(6);
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--help' || arg === '-h') return {help: true};
    else throw new Error(`unknown option "${arg}"`);
  }
  if (out.now !== null && !Number.isFinite(Date.parse(out.now))) throw new Error('--now must be an ISO timestamp');
  if (out.season && !/^\d{4}(?:\/\d{2})?$/.test(out.season)) throw new Error('--season must be a start year or season label');
  return out;
}

function scheduledMatchIds(db, {competition, season, now, hours}) {
  const end = new Date(Date.parse(now) + hours * 60 * 60 * 1000).toISOString();
  return db.prepare(`SELECT m.id
      FROM football_matches m JOIN football_seasons s ON s.id = m.season_id
      JOIN football_competitions c ON c.id = s.competition_id
     WHERE c.name = ? AND s.label = ? AND m.status = 'scheduled'
       AND m.kickoff_time >= ? AND m.kickoff_time <= ?
     ORDER BY m.kickoff_time ASC, m.id ASC`).all(competition, season, now, end).map(row => row.id);
}

async function runSportyBetFootballCapture({db, env = process.env, options = {}, fetchImpl = globalThis.fetch} = {}) {
  const now = options.now || new Date().toISOString();
  const competitions = options.competition
    ? options.competition.split(',').map(value => value.trim()).filter(Boolean)
    : configuredCompetitions({db, env});
  const feed = await fetchSportyBetFootballEvents({
    db, fetchImpl, now,
    baseUrl: env.PSL_SPORTYBET_BASE_URL,
    country: env.PSL_SPORTYBET_COUNTRY || 'NG',
    operId: env.PSL_SPORTYBET_OPER_ID || '2',
    timelineHours: options.hours,
    pageSize: env.PSL_SPORTYBET_PAGE_SIZE || 100,
  });
  const captures = [];
  const detailCache = new Map();
  for (const competition of competitions) {
    const season = options.season || resolveFootballCaptureSeason(db, {competition, env});
    const gameIds = scheduledMatchIds(db, {competition, season, now, hours: options.hours});
    const imported = await runSportyBetFootballImport({db, env, now, fetchImpl, feed, detailCache,
      args: {tournament: competition, season, gameIds, dryRun: options.dryRun}});
    let prediction = {status: 'skipped'};
    if (!options.dryRun && imported.written > 0 && gameIds.length) {
      settleFootballPredictions(db, {now});
      const end = new Date(Date.parse(now) + options.hours * 60 * 60 * 1000).toISOString();
      prediction = {status: 'succeeded', generated: generateFootballPredictions(db, {
        competition, season, now, cutoffAt: now, from: now, to: end, horizon: gameIds.length, window: 8,
      })};
    }
    captures.push({competition, season, gameIds: gameIds.length, import: imported, prediction});
  }
  const matched = captures.reduce((sum, item) => sum + Number(item.import?.matched || 0), 0);
  const written = captures.reduce((sum, item) => sum + Number(item.import?.written || 0), 0);
  return {status: matched ? (options.dryRun ? 'dry-run' : 'succeeded') : 'no-matches', sport: 'football', provider: 'sportybet',
    now, hours: options.hours, availableEvents: feed.events.length, requests: feed.requests, cacheHits: feed.cacheHits, matched, written, captures};
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const options = parseArgs(argv, env);
  if (options.help) {
    process.stdout.write('Usage: npm run sportybet-football-capture -- [--hours 24] [--competition NAME[,NAME]] [--season YYYY/YY] [--dry-run]\n');
    return 0;
  }
  const db = openDb(env.PSL_DB || DEFAULT_DB);
  try {
    const result = await runSportyBetFootballCapture({db, env, options, fetchImpl: globalThis.fetch});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return ['succeeded', 'dry-run', 'no-matches'].includes(result.status) ? 0 : 1;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().then(code => { process.exitCode = code; }, error => { process.stderr.write(`SportyBet football capture failed: ${error.message}\n`); process.exitCode = 1; });
}

module.exports = {main, parseArgs, runSportyBetFootballCapture, scheduledMatchIds};
