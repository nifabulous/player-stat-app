#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {importMarketLines} = require('./market-lines');
const {fetchOddsApiSnapshot, normalizeOddsApiEvents, DEFAULT_BASE_URL} = require('./providers/odds-api');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function parseArgs(argv = []) {
  const out = {season: process.env.PSL_BASKETBALL_SEASON || '2026/27', dryRun: false};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--season') out.season = argv[++index];
    else if (arg === '--dry-run') out.dryRun = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!/^\d{4}(?:\/\d{2})?$/.test(String(out.season || ''))) throw new Error('--season must be a start year or season label');
  return out;
}

function filterGameRows(normalized, gameIds) {
  if (!Array.isArray(gameIds) || !gameIds.length) return normalized;
  const wanted = new Set(gameIds.map(String));
  const rows = normalized.rows.filter(row => wanted.has(String(row.gameId)));
  return {...normalized, rows, matched: rows.length ? new Set(rows.map(row => row.gameId)).size : 0};
}

async function run({db, env = process.env, args = {}, fetchImpl = globalThis.fetch, now = new Date().toISOString()} = {}) {
  const season = String(args.season || env.PSL_BASKETBALL_SEASON || '2026/27');
  const snapshot = await fetchOddsApiSnapshot({apiKey: env.PSL_ODDS_API_KEY, baseUrl: env.PSL_ODDS_API_BASE_URL || DEFAULT_BASE_URL, fetchImpl, now});
  const normalized = filterGameRows(normalizeOddsApiEvents(snapshot.events, {db, season, capturedAt: snapshot.capturedAt, provider: 'odds-api'}), args.gameIds);
  if (!args.dryRun && normalized.rows.length) importMarketLines(db, {provider: normalized.provider, capturedAt: normalized.capturedAt, rows: normalized.rows, now});
  return {status: args.dryRun ? 'dry-run' : 'succeeded', provider: normalized.provider, season,
    matched: normalized.matched, skipped: normalized.skipped, rows: normalized.rows.length,
    playerRows: normalized.rows.filter(row => row.playerId !== null && row.playerId !== undefined).length, requestsRemaining: snapshot.remaining};
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const db = openDb(env.PSL_DB || DEFAULT_DB);
  try { process.stdout.write(`${JSON.stringify(await run({db, env, args, now: new Date().toISOString()}))}\n`); return 0; }
  catch (error) { process.stderr.write(`Odds import failed: ${error.message}\n`); return 1; }
  finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().then(code => { process.exitCode = code; }, error => { process.stderr.write(`${error.message}\n`); process.exitCode = 2; });
}

module.exports = {filterGameRows, parseArgs, run};
