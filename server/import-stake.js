#!/usr/bin/env node
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {importMarketLines} = require('./market-lines');
const {normalizeCaptureWindow} = require('./market-capture');
const {fetchStakeMatches, normalizeStakeMatches, DEFAULT_BASE_URL, matchStart, stakeMatchesFromPayload, isStakeSgmCapture} = require('./providers/stake-sportsbook');
const {normalizeStakeFootballMatches, importStakeFootballOdds} = require('./providers/stake-football');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');
const STAKE_COOLDOWN_PREFIX = 'stake-rate-limit:';

function parseArgs(argv = []) {
  const out = {season: process.env.PSL_BASKETBALL_SEASON || '2026/27', date: null, language: 'en', dryRun: false};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--season') out.season = argv[++index];
    else if (arg === '--date') out.date = argv[++index];
    else if (arg === '--language') out.language = argv[++index];
    else if (arg === '--sport') out.sport = argv[++index];
    else if (arg === '--tournament' || arg === '--competition') out.tournament = argv[++index];
    else if (arg === '--provider') out.provider = argv[++index];
    else if (arg === '--bookmaker') out.bookmaker = argv[++index];
    else if (arg === '--file') out.file = argv[++index];
    else if (arg === '--capture-window') out.captureWindow = argv[++index];
    else if (arg === '--captured-at') out.capturedAt = argv[++index];
    else if (arg === '--dry-run') out.dryRun = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!/^\d{4}(?:\/\d{2})?$/.test(String(out.season || ''))) throw new Error('--season must be a start year or season label');
  if (out.date && !/^\d{4}-\d{2}-\d{2}$/.test(out.date)) throw new Error('--date must be YYYY-MM-DD');
  if (!/^[a-z]{2}$/.test(String(out.language || ''))) throw new Error('--language must be a two-letter code');
  if (out.sport !== undefined && !['basketball', 'football'].includes(String(out.sport))) throw new Error('--sport must be basketball or football');
  if (out.provider !== undefined && !/^[a-z0-9][a-z0-9-]{1,40}$/.test(String(out.provider))) throw new Error('--provider is invalid');
  if (out.bookmaker !== undefined && !/^[a-z0-9][a-z0-9-]{1,40}$/.test(String(out.bookmaker))) throw new Error('--bookmaker is invalid');
  if (out.captureWindow !== undefined) {
    out.captureWindow = normalizeCaptureWindow(out.captureWindow);
    if (out.captureWindow === 'auto') throw new Error('--capture-window must be t24, t1, t15, or closing');
  }
  if (out.capturedAt !== undefined && !Number.isFinite(Date.parse(out.capturedAt))) throw new Error('--captured-at must be an ISO timestamp');
  return out;
}

function seasonLabel(value) {
  const text = String(value);
  return /^\d{4}$/.test(text) ? `${text}/${String((Number(text) + 1) % 100).padStart(2, '0')}` : text;
}

function filterDate(matches, date) {
  return date ? matches.filter(match => matchStart(match)?.slice(0, 10) === date) : matches;
}

function filterGameRows(normalized, gameIds) {
  if (!Array.isArray(gameIds) || !gameIds.length) return normalized;
  const wanted = new Set(gameIds.map(String));
  const rows = normalized.rows.filter(row => wanted.has(String(row.gameId)));
  return {...normalized, rows, matched: rows.length ? new Set(rows.map(row => row.gameId)).size : 0,
    skipped: normalized.skipped + (normalized.rows.length ? new Set(normalized.rows.map(row => row.gameId)).size - new Set(rows.map(row => row.gameId)).size : 0)};
}

function marketCache(db, {write = true} = {}) {
  return {
    get(url, ttlMs, now) {
      const row = db.prepare('SELECT fetched_at AS fetchedAt, body FROM api_cache WHERE url = ?').get(String(url));
      if (!row) return null;
      const age = Date.parse(String(now)) - Date.parse(row.fetchedAt);
      if (!Number.isFinite(age) || age < 0 || age >= Number(ttlMs)) return null;
      try { return {body: JSON.parse(row.body), fetchedAt: row.fetchedAt}; } catch { return null; }
    },
    set(url, value) {
      if (!write) return;
      db.prepare('INSERT OR REPLACE INTO api_cache (url, fetched_at, body) VALUES (?, ?, ?)')
        .run(String(url), value.fetchedAt, JSON.stringify(value.body));
    },
    getCooldown(key, now) {
      const row = db.prepare('SELECT body FROM api_cache WHERE url = ?').get(`${STAKE_COOLDOWN_PREFIX}${String(key)}`);
      if (!row) return null;
      try {
        const value = JSON.parse(row.body);
        return value?.until && Date.parse(value.until) > Date.parse(String(now)) ? value : null;
      } catch { return null; }
    },
    setCooldown(key, value) {
      if (!write || !value?.until || !Number.isFinite(Date.parse(value.until))) return;
      const body = {until: new Date(value.until).toISOString()};
      if (value.retryAfter !== null && value.retryAfter !== undefined) body.retryAfter = String(value.retryAfter);
      if (value.reset !== null && value.reset !== undefined) body.reset = String(value.reset);
      db.prepare('INSERT OR REPLACE INTO api_cache (url, fetched_at, body) VALUES (?, ?, ?)')
        .run(`${STAKE_COOLDOWN_PREFIX}${String(key)}`, body.until, JSON.stringify(body));
    },
  };
}

async function run({db, env = process.env, args = {}, fetchImpl = globalThis.fetch, now = new Date().toISOString()} = {}) {
  const sport = args.sport || 'basketball';
  const season = seasonLabel(args.season || (sport === 'football' ? env.PSL_FOOTBALL_SEASON : env.PSL_BASKETBALL_SEASON) || '2026/27');
  const captureWindow = args.captureWindow === null || args.captureWindow === undefined ? null : normalizeCaptureWindow(args.captureWindow);
  if (captureWindow === 'auto') throw new Error('captureWindow must be t24, t1, or closing');
  let capturedAt = args.capturedAt || now;
  if (!Number.isFinite(Date.parse(capturedAt))) throw new Error('capturedAt must be an ISO timestamp');
  let matches;
  let meta = {requests: 0, cacheHits: 0, remaining: null};
  if (args.file) {
    const filePath = path.resolve(String(args.file));
    let payload;
    try { payload = JSON.parse(fs.readFileSync(filePath, 'utf8')); }
    catch (error) { throw new Error(`Stake capture file could not be read: ${error.message}`); }
    matches = stakeMatchesFromPayload(payload);
    if (!matches.length) throw new Error('Stake capture file did not contain any matches');
    // SGM captures record when they were taken; other files keep using the run time unless --captured-at is given.
    if (!args.capturedAt && isStakeSgmCapture(payload)) {
      if (!Number.isFinite(Date.parse(payload.capturedAt))) throw new Error('Stake SGM capture is missing a valid capturedAt');
      capturedAt = payload.capturedAt;
    }
  } else {
    if (sport === 'football' && args.provider && args.provider !== 'stake-sportsbook') throw new Error('non-Stake football imports require --file');
    // The catalogue can be cached, but a closing price must come from a new response.
    const catalog = await fetchStakeMatches({freshMatchPrices: captureWindow === 'closing',
      apiKey: env.PSL_STAKE_API_KEY || '', accessToken: env.PSL_STAKE_API_TOKEN || '', baseUrl: env.PSL_STAKE_API_BASE_URL || DEFAULT_BASE_URL,
      language: args.language || 'en', sport, tournamentName: sport === 'football' ? (args.tournament || 'Premier League') : null,
      fetchImpl, cache: marketCache(db, {write: !args.dryRun}), now});
    matches = catalog.matches;
    meta = catalog.meta;
  }
  matches = filterDate(matches, args.date || null);
  if (sport === 'football') {
    const normalized = normalizeStakeFootballMatches(matches, {
      db, competition: args.tournament || 'Premier League', season, capturedAt,
      snapshot: captureWindow === 'closing' ? 'close' : 'pre_close', provider: args.provider || 'stake-sportsbook', bookmaker: args.bookmaker || (args.provider === 'sportybet' ? 'sportybet' : 'stake'),
      matchIds: args.gameIds,
    });
    const written = !args.dryRun ? importStakeFootballOdds(db, normalized) : 0;
    return {status: args.dryRun ? 'dry-run' : 'succeeded', sport, provider: normalized.provider, bookmaker: normalized.bookmaker,
      competition: args.tournament || 'Premier League', season, date: args.date || null, captureWindow, capturedAt: normalized.capturedAt,
      requests: meta.requests, cacheHits: meta.cacheHits, matched: normalized.matched, skipped: normalized.skipped,
      rows: normalized.odds.length, written, rateLimitRemaining: meta.remaining};
  }
  const normalized = filterGameRows(normalizeStakeMatches(matches, {db, season, capturedAt, provider: 'stake-sportsbook'}), args.gameIds);
  if (!args.dryRun && normalized.rows.length) importMarketLines(db, {provider: normalized.provider, captureWindow, capturedAt: normalized.capturedAt, rows: normalized.rows, now});
  return {status: args.dryRun ? 'dry-run' : 'succeeded', provider: normalized.provider, season, date: args.date || null,
    captureWindow, capturedAt: normalized.capturedAt,
    requests: meta.requests, cacheHits: meta.cacheHits, matched: normalized.matched, skipped: normalized.skipped, rows: normalized.rows.length,
    playerRows: normalized.rows.filter(row => row.playerId !== null && row.playerId !== undefined).length,
    skippedRows: normalized.skippedRows, unresolvedPlayers: normalized.unresolvedPlayers,
    rateLimitRemaining: meta.remaining};
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const db = openDb(env.PSL_DB || DEFAULT_DB);
  try { process.stdout.write(`${JSON.stringify(await run({db, env, args, now: new Date().toISOString()}))}\n`); return 0; }
  catch (error) { process.stderr.write(`Stake market import failed: ${error.message}\n`); return 1; }
  finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().then(code => { process.exitCode = code; }, error => { process.stderr.write(`${error.message}\n`); process.exitCode = 2; });
}

module.exports = {filterDate, filterGameRows, marketCache, parseArgs, run, seasonLabel};
