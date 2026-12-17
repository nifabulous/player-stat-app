'use strict';

const path = require('node:path');

const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {run: runStakeImport} = require('./import-stake');
const {run: runOddsImport} = require('./import-odds-api');
const {runPredictionCycle} = require('./run-predictions');
const {normalizeCaptureWindow} = require('./market-capture');
const injuryDefault = require('./providers/espn-injuries');
const {importEspnInjuryReport} = require('./injury-reports');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');
const DEFAULT_LEAD_TIME_MINUTES = 60;
const DEFAULT_WINDOW_MINUTES = 10;

function finitePositive(value, fallback, {integer = true} = {}) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return integer ? Math.floor(parsed) : parsed;
}

function parseArgs(argv = []) {
  const out = {
    season: process.env.PSL_BASKETBALL_SEASON || '2026/27',
    leadTimeMinutes: DEFAULT_LEAD_TIME_MINUTES,
    windowMinutes: DEFAULT_WINDOW_MINUTES,
    dryRun: false,
    now: null,
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--season') out.season = argv[++index];
    else if (arg === '--lead-time-minutes') out.leadTimeMinutes = argv[++index];
    else if (arg === '--window-minutes') out.windowMinutes = argv[++index];
    else if (arg === '--capture-window') out.captureWindow = argv[++index];
    else if (arg === '--capture-only') out.captureOnly = true;
    else if (arg === '--now') out.now = argv[++index];
    else if (arg === '--dry-run') out.dryRun = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!/^\d{4}(?:\/\d{2})?$/.test(String(out.season || ''))) throw new Error('--season must be a start year or season label');
  out.leadTimeMinutes = finitePositive(out.leadTimeMinutes, DEFAULT_LEAD_TIME_MINUTES);
  out.windowMinutes = finitePositive(out.windowMinutes, DEFAULT_WINDOW_MINUTES);
  if (out.windowMinutes > out.leadTimeMinutes) throw new Error('--window-minutes cannot exceed --lead-time-minutes');
  if (out.captureWindow !== undefined) {
    out.captureWindow = normalizeCaptureWindow(out.captureWindow);
    if (out.captureWindow === 'auto') throw new Error('--capture-window must be t24, t1, t15, or closing');
  }
  if (out.now !== null && !Number.isFinite(Date.parse(out.now))) throw new Error('--now must be an ISO timestamp');
  return out;
}

function seasonLabel(value) {
  const text = String(value || '2026/27');
  return /^\d{4}$/.test(text) ? `${text}/${String((Number(text) + 1) % 100).padStart(2, '0')}` : text;
}

function pregameCycleKey({sport = 'basketball', season = '2026/27', leadTimeMinutes = DEFAULT_LEAD_TIME_MINUTES, windowMinutes = DEFAULT_WINDOW_MINUTES, captureWindow = null, gameIds = []} = {}) {
  const ids = [...new Set((Array.isArray(gameIds) ? gameIds : []).filter(Boolean))].sort();
  return `pregame:${sport}:${seasonLabel(season)}:${leadTimeMinutes}:${windowMinutes}:${captureWindow || 'default'}:${ids.join(',')}`;
}

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function predictionLedgerCoverage(db, {runId} = {}) {
  if (!runId) return {forecasts: 0, selections: 0, status: 'unavailable'};
  const forecasts = Number(db.prepare('SELECT COUNT(*) AS n FROM player_predictions WHERE run_id = ?').get(runId)?.n || 0);
  const selections = Number(db.prepare('SELECT COUNT(*) AS n FROM prediction_selections WHERE run_id = ?').get(runId)?.n || 0);
  return {forecasts, selections, status: forecasts > 0 && selections === 0 ? 'empty' : forecasts > 0 ? 'priced' : 'no-forecasts'};
}

function cycleNeedsRetry(db, existing) {
  if (!existing || existing.status !== 'succeeded') return false;
  const result = parseJson(existing.resultJson, {});
  const runId = result?.prediction?.run?.id;
  const coverage = predictionLedgerCoverage(db, {runId});
  return coverage.status === 'empty';
}

function claimPregameCycle(db, {cycleKey, sport, season, gameIds, now}) {
  const startedAt = new Date(now).toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare('SELECT cycle_key AS cycleKey, status, started_at AS startedAt, completed_at AS completedAt, result_json AS resultJson FROM pregame_cycles WHERE cycle_key = ?').get(cycleKey);
    const ageMs = existing ? Date.parse(startedAt) - Date.parse(existing.startedAt) : Infinity;
    const retryable = cycleNeedsRetry(db, existing);
    if ((existing?.status === 'succeeded' && !retryable) || (existing?.status === 'running' && ageMs >= 0 && ageMs < 30 * 60 * 1000)) {
      db.exec('COMMIT');
      return {claimed: false, existing};
    }
    db.prepare(`INSERT INTO pregame_cycles (cycle_key, sport, season, game_ids_json, started_at, completed_at, status, result_json)
      VALUES (?, ?, ?, ?, ?, NULL, 'running', NULL)
      ON CONFLICT(cycle_key) DO UPDATE SET sport = excluded.sport, season = excluded.season,
        game_ids_json = excluded.game_ids_json, started_at = excluded.started_at, completed_at = NULL,
        status = 'running', result_json = NULL`).run(cycleKey, sport, season, JSON.stringify(gameIds), startedAt);
    db.exec('COMMIT');
    return {claimed: true, existing};
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function completePregameCycle(db, {cycleKey, status, result, now}) {
  db.prepare(`UPDATE pregame_cycles SET completed_at = ?, status = ?, result_json = ? WHERE cycle_key = ?`)
    .run(new Date(now).toISOString(), status, JSON.stringify(result), cycleKey);
}

function pregameExitCode(status) {
  return ['succeeded', 'no-games', 'already-processed'].includes(status) ? 0 : 1;
}

function selectPregameGames(db, {
  sport = 'basketball',
  season = '2026/27',
  now = new Date().toISOString(),
  leadTimeMinutes = DEFAULT_LEAD_TIME_MINUTES,
  windowMinutes = DEFAULT_WINDOW_MINUTES,
  gameIds = null,
} = {}) {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('now must be an ISO timestamp');
  const leadMs = finitePositive(leadTimeMinutes, DEFAULT_LEAD_TIME_MINUTES) * 60000;
  const windowMs = finitePositive(windowMinutes, DEFAULT_WINDOW_MINUTES) * 60000;
  const lower = new Date(nowMs + leadMs - windowMs).toISOString();
  const upper = new Date(nowMs + leadMs + windowMs).toISOString();
  const selected = db.prepare(`SELECT g.id, g.scheduled_at AS scheduledAt,
      g.home_team_id AS homeTeamId, home.name AS homeTeamName,
      g.away_team_id AS awayTeamId, away.name AS awayTeamName
    FROM games g
    JOIN canonical_teams home ON home.id = g.home_team_id
    JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE g.sport = ? AND g.league = 'NBA' AND g.season = ? AND g.status = 'scheduled'
      AND g.scheduled_at >= ? AND g.scheduled_at <= ?
    ORDER BY g.scheduled_at ASC, g.id ASC`).all(sport, seasonLabel(season), lower, upper)
    .map(game => ({...game, minutesToTipoff: Math.round((Date.parse(game.scheduledAt) - nowMs) / 60000)}));
  if (!Array.isArray(gameIds) || !gameIds.length) return selected;
  const wanted = new Set(gameIds.map(String));
  return selected.filter(game => wanted.has(String(game.id)));
}

async function refreshPregameAvailability({db, env = process.env, season, now, fetchImpl = globalThis.fetch} = {}) {
  const report = await injuryDefault.fetchEspnInjuryReport({
    fetchImpl,
    baseUrl: env.PSL_ESPN_INJURIES_URL || injuryDefault.DEFAULT_INJURIES_URL,
    season,
    now,
  });
  return {status: 'succeeded', ...importEspnInjuryReport(db, report, {season, now})};
}

async function invokeOptional(label, runner, options, warnings) {
  if (typeof runner !== 'function') return {status: 'skipped'};
  try {
    return await runner(options);
  } catch (error) {
    warnings.push({stage: label, message: error.message});
    return {status: 'failed', error: error.message};
  }
}

function defaultPredictionRunner(options) {
  return runPredictionCycle(options.db, options);
}

async function runPregameCycle({
  db,
  env = process.env,
  now = new Date().toISOString(),
  season = env.PSL_BASKETBALL_SEASON || '2026/27',
  sport = 'basketball',
  leadTimeMinutes = DEFAULT_LEAD_TIME_MINUTES,
  windowMinutes = DEFAULT_WINDOW_MINUTES,
  captureWindow = null,
  captureOnly = false,
  gameIds = null,
  dryRun = false,
  fetchImpl = globalThis.fetch,
  stakeRunner = runStakeImport,
  oddsRunner = null,
  availabilityRunner = refreshPregameAvailability,
  lineupRunner = null,
  predictionRunner = defaultPredictionRunner,
} = {}) {
  const normalizedSeason = seasonLabel(season);
  const normalizedCaptureWindow = captureWindow === null || captureWindow === undefined ? null : normalizeCaptureWindow(captureWindow);
  if (normalizedCaptureWindow === 'auto') throw new Error('captureWindow must be t24, t1, t15, or closing');
  const selectedGames = selectPregameGames(db, {sport, season: normalizedSeason, now, leadTimeMinutes, windowMinutes, gameIds});
  const base = {season: normalizedSeason, sport, now, leadTimeMinutes, windowMinutes, captureWindow: normalizedCaptureWindow, captureOnly: Boolean(captureOnly), selectedGames, warnings: []};
  if (!selectedGames.length) return {status: 'no-games', ...base, odds: {status: 'skipped'}, availability: {status: 'skipped'}, lineup: {status: 'skipped'}, prediction: {status: 'skipped'}};
  const selectedGameIds = selectedGames.map(game => game.id);
  const cycleKey = pregameCycleKey({sport, season: normalizedSeason, leadTimeMinutes, windowMinutes, captureWindow: normalizedCaptureWindow, gameIds: selectedGameIds});
  if (!dryRun) {
    const claim = claimPregameCycle(db, {cycleKey, sport, season: normalizedSeason, gameIds: selectedGameIds, now});
    if (!claim.claimed) return {status: 'already-processed', ...base, cycleKey, cycle: claim.existing, odds: {status: 'skipped'}, availability: {status: 'skipped'}, lineup: {status: 'skipped'}, prediction: {status: 'skipped'}};
  }
  const args = {season: normalizedSeason, dryRun, gameIds: selectedGameIds};
  if (normalizedCaptureWindow) args.captureWindow = normalizedCaptureWindow;
  const stake = await invokeOptional('stake', stakeRunner, {db, env, args, fetchImpl, now}, base.warnings);
  const odds = await invokeOptional('odds-api', oddsRunner || (env.PSL_ODDS_API_KEY ? runOddsImport : null), {db, env, args, fetchImpl, now}, base.warnings);
  const playerRows = result => Number.isFinite(Number(result?.playerRows)) ? Number(result.playerRows) : Number(result?.rows || 0);
  const importedRows = playerRows(stake) + playerRows(odds);
  const missingPlayerLines = !dryRun && importedRows <= 0;
  if (missingPlayerLines) {
    base.warnings.push({stage: 'player-prices', code: 'missing-player-lines', message: 'Stake/odds capture imported no player lines; predictions were not regenerated'});
  }
  const skipReason = dryRun ? 'dry-run' : 'capture-only';
  const availability = dryRun || captureOnly
    ? {status: 'skipped', reason: skipReason}
    : await invokeOptional('availability', availabilityRunner, {db, env, season: normalizedSeason, now, fetchImpl}, base.warnings);
  const lineup = dryRun || captureOnly
    ? {status: 'skipped', reason: skipReason}
    : typeof lineupRunner === 'function'
      ? await invokeOptional('lineups', lineupRunner, {db, env, season: normalizedSeason, gameIds: selectedGameIds, now, fetchImpl}, base.warnings)
      : {status: 'unavailable', reason: 'no confirmed NBA lineup provider is configured'};
  let prediction = dryRun || captureOnly
    ? {status: 'skipped', reason: skipReason}
    : missingPlayerLines
      ? {status: 'skipped', reason: 'missing-player-lines', ledger: {forecasts: 0, selections: 0, status: 'not-run'}}
    : await invokeOptional('predictions', predictionRunner, {
      db,
    env,
    sport,
    season: normalizedSeason,
    now,
    affectedGameIds: selectedGameIds,
    cycleKey,
    targetDate: null,
    horizon: 2,
    model: 'rolling-form',
    }, base.warnings);
  if (prediction?.run?.id) {
    const ledger = predictionLedgerCoverage(db, {runId: prediction.run.id});
    prediction = {...prediction, ledger};
    if (ledger.status === 'empty') {
      base.warnings.push({stage: 'predictions', code: 'no-priced-recommendations', message: 'Prediction forecasts were generated but no priced recommendations were recorded in the selection ledger'});
    }
  }
  const status = base.warnings.length ? 'completed-with-warnings' : 'succeeded';
  const result = {status, ...base, cycleKey, playerLines: {rows: importedRows, status: missingPlayerLines ? 'missing' : 'available'}, odds: {stake, oddsApi: odds}, availability, lineup, prediction};
  if (!dryRun) completePregameCycle(db, {cycleKey, status, result, now});
  return result;
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const db = openDb(env.PSL_DB || DEFAULT_DB);
  try {
    const now = args.now || new Date().toISOString();
    const result = await runPregameCycle({db, env, now, season: args.season, leadTimeMinutes: args.leadTimeMinutes, windowMinutes: args.windowMinutes,
      captureWindow: args.captureWindow, captureOnly: args.captureOnly, dryRun: args.dryRun, fetchImpl: globalThis.fetch});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return pregameExitCode(result.status);
  } finally {
    db.close();
  }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().then(code => { process.exitCode = code; }, error => { process.stderr.write(`Pregame cycle failed: ${error.message}\n`); process.exitCode = 1; });
}

module.exports = {DEFAULT_LEAD_TIME_MINUTES, DEFAULT_WINDOW_MINUTES, claimPregameCycle, completePregameCycle, cycleNeedsRetry, parseArgs, predictionLedgerCoverage, pregameCycleKey, pregameExitCode, refreshPregameAvailability, runPregameCycle, seasonLabel, selectPregameGames};
