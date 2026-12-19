#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {runPregameCycle, seasonLabel} = require('./pregame-cycle');
const {CAPTURE_WINDOWS, dueCaptureWindows, captureWindowForGame} = require('./market-capture');

const DEFAULT_TOLERANCE_MINUTES = 10;
const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function parseArgs(argv = []) {
  const out = {season: process.env.PSL_BASKETBALL_SEASON || '2026/27', toleranceMinutes: DEFAULT_TOLERANCE_MINUTES, now: null, dryRun: false};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--season') out.season = argv[++index];
    else if (arg === '--tolerance-minutes') out.toleranceMinutes = argv[++index];
    else if (arg === '--now') out.now = argv[++index];
    else if (arg === '--dry-run') out.dryRun = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!/^\d{4}(?:\/\d{2})?$/.test(String(out.season || ''))) throw new Error('--season must be a start year or season label');
  out.toleranceMinutes = positiveInteger(out.toleranceMinutes, DEFAULT_TOLERANCE_MINUTES);
  if (out.now !== null && !Number.isFinite(Date.parse(out.now))) throw new Error('--now must be an ISO timestamp');
  return out;
}

function selectDueCaptureWindows(db, {
  season = '2026/27',
  sport = 'basketball',
  now = new Date().toISOString(),
  toleranceMinutes = DEFAULT_TOLERANCE_MINUTES,
} = {}) {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('now must be an ISO timestamp');
  const upper = new Date(nowMs + (24 * 60 + toleranceMinutes) * 60000).toISOString();
  const games = db.prepare(`SELECT g.id, g.scheduled_at AS scheduledAt
    FROM games g
    WHERE g.sport = ? AND g.league = 'NBA' AND g.season = ? AND g.status = 'scheduled'
      AND g.scheduled_at >= ? AND g.scheduled_at <= ?
    ORDER BY g.scheduled_at ASC, g.id ASC`).all(sport, seasonLabel(season), now, upper);
  const grouped = new Map();
  for (const game of games) {
    for (const captureWindow of dueCaptureWindows({scheduledAt: game.scheduledAt, now, toleranceMinutes})) {
      if (!grouped.has(captureWindow)) grouped.set(captureWindow, {captureWindow, leadTimeMinutes: CAPTURE_WINDOWS[captureWindow].offsetMinutes, gameIds: [], games: []});
      const entry = grouped.get(captureWindow);
      entry.gameIds.push(game.id);
      entry.games.push(game);
    }
  }
  return [...grouped.values()]
    .sort((left, right) => right.leadTimeMinutes - left.leadTimeMinutes)
    .map(entry => ({...entry, gameIds: [...new Set(entry.gameIds)]}));
}

function coverageTargets(due) {
  return (Array.isArray(due) ? due : []).flatMap(entry =>
    (Array.isArray(entry?.gameIds) ? entry.gameIds : []).map(gameId => ({gameId, captureWindow: entry.captureWindow})));
}

function playerPriceCoverage(db, targets, now) {
  const query = db.prepare(`SELECT DISTINCT captured_at AS capturedAt,
      json_extract(payload_json, '$.product') AS product,
      COALESCE(json_extract(payload_json, '$.isFresh'), 1) AS isFresh,
      COALESCE(json_extract(payload_json, '$.estimated'), 0) AS estimated,
      COALESCE(json_extract(payload_json, '$.observed'), 1) AS observed
    FROM market_lines
    WHERE game_id=? AND scope='player' AND line IS NOT NULL AND over_odds>1 AND under_odds>1
      AND julianday(captured_at)<=julianday(?) AND julianday(captured_at)<julianday(?)`);
  const scheduled = db.prepare('SELECT scheduled_at AS scheduledAt FROM games WHERE id=?');
  const missing = [];
  const byProduct = {
    standalone: {expected: 0, covered: 0},
    sgm: {expected: 0, covered: 0},
    unspecified: {expected: 0, covered: 0},
  };
  let expected = 0;
  for (const {gameId, captureWindow} of targets) {
    expected++;
    byProduct.standalone.expected++;
    byProduct.sgm.expected++;
    byProduct.unspecified.expected++;
    const game = scheduled.get(gameId);
    const scheduledAt = game?.scheduledAt;
    if (!scheduledAt) {
      missing.push({gameId, captureWindow});
      continue;
    }
    const matching = query.all(gameId, now, scheduledAt).filter(row =>
      row.isFresh !== 0 && row.estimated !== 1 && row.observed !== 0
      && captureWindowForGame({scheduledAt, capturedAt: row.capturedAt}) === captureWindow);
    if (!matching.length) {
      missing.push({gameId, captureWindow});
      continue;
    }
    const products = new Set(matching.map(row => row.product === 'sgm' || row.product === 'standalone' ? row.product : 'unspecified'));
    for (const product of products) byProduct[product].covered++;
  }
  return {expected, covered: expected - missing.length, missing, byProduct};
}

async function runMarketCaptureCycle({
  db,
  env = process.env,
  season = env.PSL_BASKETBALL_SEASON || '2026/27',
  sport = 'basketball',
  now = new Date().toISOString(),
  toleranceMinutes = DEFAULT_TOLERANCE_MINUTES,
  dryRun = false,
  pregameRunner = runPregameCycle,
  ...runners
} = {}) {
  const normalizedSeason = seasonLabel(season);
  const due = selectDueCaptureWindows(db, {season: normalizedSeason, sport, now, toleranceMinutes});
  if (!due.length) return {status: 'no-games', season: normalizedSeason, sport, now, toleranceMinutes, captures: []};
  const captures = [];
  for (const window of due) {
    captures.push(await pregameRunner({
      db, env, season: normalizedSeason, sport, now,
      leadTimeMinutes: window.leadTimeMinutes,
      // Keep the matching window tight enough to avoid selecting neighbouring
      // fixtures when a scheduler tick is delayed.
      windowMinutes: Math.min(toleranceMinutes, window.captureWindow === 'closing' ? 5 : 10),
      captureWindow: window.captureWindow,
      captureOnly: !['t1', 't15'].includes(window.captureWindow),
      dryRun,
      ...runners,
      gameIds: window.gameIds,
    }));
  }
  const status = captures.some(result => ['completed-with-warnings', 'failed'].includes(result?.status))
    ? 'completed-with-warnings'
    : 'succeeded';
  // A successful moneyline import can still leave every player prop missing.
  // Report this separately so the scheduler never repeats a paid request for coverage alone.
  const playerPrices = dryRun ? null : playerPriceCoverage(db, coverageTargets(due), now);
  return {status, season: normalizedSeason, sport, now, toleranceMinutes, captures, playerPrices};
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const db = openDb(env.PSL_DB || DEFAULT_DB);
  try {
    const result = await runMarketCaptureCycle({db, env, season: args.season, now: args.now || new Date().toISOString(), toleranceMinutes: args.toleranceMinutes, dryRun: args.dryRun});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return ['succeeded', 'no-games'].includes(result.status) ? 0 : 1;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().then(code => { process.exitCode = code; }, error => { process.stderr.write(`Market capture cycle failed: ${error.message}\n`); process.exitCode = 1; });
}

module.exports = {DEFAULT_TOLERANCE_MINUTES, coverageTargets, parseArgs, playerPriceCoverage, runMarketCaptureCycle, selectDueCaptureWindows};
