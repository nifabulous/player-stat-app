#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb} = require('./db');
const {loadDotEnv} = require('./env');
const {ApiClient, DEFAULT_LIMIT} = require('./providers/http');
const {startImportRun, finishImportRun} = require('./canonical-store');
const {settlePredictions} = require('./predictions');
const {settleSelections} = require('./selection-settlement');
const {reconcileUnresolvedPlayerIdentities, reconcileReviewedPlayerAliases} = require('./identity-review');
const {validateNbaBatch, promoteNbaBatch} = require('./promote-nba-batch');
const apiDefault = require('./providers/api-nba-daily');
const flashscoreDefault = require('./providers/flashscore-daily');
const espnDefault = require('./providers/espn-schedule');
const injuryDefault = require('./providers/espn-injuries');
const {importEspnInjuryReport} = require('./injury-reports');
const {rebuildCurrentBasketballDataset} = require('./rebuild-basketball-history');
const {refreshPreferredNames} = require('./player-names');
const {runLearningCycle} = require('./prediction-learning');
const {generatePredictions} = require('./predictions');
const {nextLocalCalendarDate} = require('./prediction-schedule');
const {runAgentShadowWorkflow} = require('./agent-operationalisation');
const {settlePfForecasts} = require('./agents/pf-specialist');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function laterIso(left, right) {
  const leftMs = Date.parse(left || '');
  const rightMs = Date.parse(right || '');
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs)) {
    return new Date(Math.max(leftMs, rightMs)).toISOString();
  }
  if (Number.isFinite(rightMs)) return new Date(rightMs).toISOString();
  if (Number.isFinite(leftMs)) return new Date(leftMs).toISOString();
  return new Date().toISOString();
}

function parseDailyArgs(argv = []) {
  const out = {source: 'espn-schedule', season: null, date: null, dryRun: false, positionsOnly: false, flashscoreCapture: null};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--positions-only') out.positionsOnly = true;
    else if (arg === '--source') out.source = argv[++index];
    else if (arg.startsWith('--source=')) out.source = arg.slice('--source='.length);
    else if (arg === '--season') out.season = argv[++index];
    else if (arg === '--date') out.date = argv[++index];
    else if (arg === '--flashscore-capture') out.flashscoreCapture = argv[++index];
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!['auto', 'api-nba', 'espn-schedule', 'flashscore-web'].includes(out.source)) throw new Error('--source must be auto, api-nba, espn-schedule, or flashscore-web');
  if (out.date && !/^\d{4}-\d{2}-\d{2}$/.test(out.date)) throw new Error('--date must be YYYY-MM-DD');
  if (out.season && !/^\d{4}(?:\/\d{2})?$/.test(out.season)) throw new Error('--season must be a start year or season label');
  return out;
}

function seasonLabel(season) {
  const value = String(season);
  return /^\d{4}$/.test(value) ? `${value}/${String((Number(value) + 1) % 100).padStart(2, '0')}` : value;
}

function selectDailySource({requested = 'auto', apiKey = ''} = {}) {
  if (requested === 'api-nba') return 'api-nba';
  if (requested === 'espn-schedule') return 'espn-schedule';
  if (requested === 'flashscore-web') return 'flashscore-web';
  return String(apiKey || '').trim() ? 'api-nba' : 'flashscore-web';
}

function dailyLimit(env) {
  const value = Number(env.PSL_DAILY_REQUEST_LIMIT || DEFAULT_LIMIT);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULT_LIMIT;
}

function defaultApiAdapter({db, env, now, fetchImpl}) {
  const client = new ApiClient({baseUrl: env.PSL_API_NBA_BASE_URL || 'https://v2.nba.api-sports.io', apiKey: env.PSL_API_NBA_KEY, db, dailyLimit: dailyLimit(env), fetchImpl, now: () => new Date(now), scope: 'basketball'});
  return {client, adapter: apiDefault};
}

function existingGameSources(db, {provider, season} = {}) {
  const rows = db.prepare(`SELECT gs.provider_game_id AS providerGameId, gs.status, gs.payload_hash AS payloadHash
    FROM game_sources gs JOIN games g ON g.id = gs.game_id
    WHERE gs.provider = ? AND g.season = ?`).all(provider, season);
  return new Map(rows.map(row => [String(row.providerGameId), row]));
}

async function runDailyImport({db, env = process.env, source = env.PSL_BASKETBALL_DAILY_SOURCE || env.PSL_BASKETBALL_SOURCE || 'auto', season = env.PSL_BASKETBALL_SEASON || '2026', date = null, dryRun = false, positionsOnly = false, flashscoreCapture = env.PSL_FLASHSCORE_CAPTURE || null, now = new Date().toISOString(), fetchImpl = globalThis.fetch, apiAdapter = null, espnAdapter = null, flashscoreAdapter = null, injuryAdapter = null, learningCycleRunner = null, predictionRunner = null, agentRunner = null, afterPromotion = null, log = () => {}} = {}) {
  const selected = selectDailySource({requested: source, apiKey: env.PSL_API_NBA_KEY});
  const normalizedSeason = seasonLabel(season);
  const api = apiAdapter
    ? (apiAdapter.adapter ? apiAdapter : {adapter: apiAdapter, client: apiAdapter.client})
    : defaultApiAdapter({db, env, now, fetchImpl});
  const flashscore = flashscoreAdapter || flashscoreDefault;
  const espn = espnAdapter
    ? (espnAdapter.fetchEspnScheduleBatch ? espnAdapter : {fetchEspnScheduleBatch: espnAdapter})
    : {fetchEspnScheduleBatch: espnDefault.fetchEspnScheduleBatch};
  const injuries = injuryAdapter
    ? (injuryAdapter.fetchEspnInjuryReport ? injuryAdapter : {fetchEspnInjuryReport: injuryAdapter})
    : {fetchEspnInjuryReport: injuryDefault.fetchEspnInjuryReport};
  const shouldFetchInjuries = Boolean(injuryAdapter || (!apiAdapter && !espnAdapter && !flashscoreAdapter)) && !positionsOnly;
  const runProvider = async (provider, fallbackFromRunId = null) => {
    const run = startImportRun(db, {season: normalizedSeason, requestedSource: source, selectedSource: provider, fallbackFromRunId, now});
    let canonicalCommitted = false;
    let promotedResult = null;
    try {
      let batch;
      if (provider === 'api-nba') {
        await api.adapter.probeApiNba({client: api.client, league: env.PSL_BASKETBALL_LEAGUE || 'standard'});
        batch = await api.adapter.fetchApiNbaBatch({client: api.client, league: env.PSL_BASKETBALL_LEAGUE || 'standard', season: String(season).slice(0, 4), requestedDate: date, positionsOnly, now, existingGameSources: existingGameSources(db, {provider: 'api-nba', season: normalizedSeason})});
      } else if (provider === 'espn-schedule') {
        batch = await espn.fetchEspnScheduleBatch({
          fetchImpl,
          baseUrl: env.PSL_ESPN_NBA_BASE_URL || espnDefault.DEFAULT_BASE_URL,
          summaryBaseUrl: env.PSL_ESPN_NBA_SUMMARY_BASE_URL || espnDefault.DEFAULT_SUMMARY_BASE_URL,
          rosterBaseUrl: env.PSL_ESPN_NBA_ROSTER_BASE_URL || espnDefault.DEFAULT_ROSTER_BASE_URL,
          season: String(season).slice(0, 4),
          startDate: date,
          days: date ? 1 : Number(env.PSL_ESPN_SCHEDULE_DAYS || 14),
          lookbackDays: Number(env.PSL_ESPN_LOOKBACK_DAYS || 3),
          includePositionEvidence: env.PSL_ESPN_ROSTER_ENRICH !== '0',
          now,
        });
      } else {
        batch = await flashscore.readFlashscoreCapture({captureFile: flashscoreCapture, season: normalizedSeason, requestedDate: date});
      }
      if (dryRun) {
        const result = validateNbaBatch(batch);
        finishImportRun(db, run.id, {status: 'succeeded', finishedAt: now, counters: result.counters, summary: {dryRun: true, warnings: result.warnings}});
        return {status: 'dry-run', selectedSource: provider, fallback: Boolean(fallbackFromRunId), counters: result.counters, warnings: result.warnings, settledPredictions: 0, learning: {status: 'skipped'}, prediction: {status: 'skipped'}, runId: run.id};
      }
      const result = promoteNbaBatch(db, batch, {importRunId: run.id, now, positionsOnly});
      promotedResult = result;
      canonicalCommitted = true;
      if (typeof afterPromotion === 'function') await afterPromotion({db, runId: run.id, provider, result});
      let injuryReport = {status: 'skipped', rows: 0, availabilityEvidence: 0};
      const injuryWarnings = [];
      if (shouldFetchInjuries) {
        try {
          const report = await injuries.fetchEspnInjuryReport({fetchImpl, baseUrl: env.PSL_ESPN_INJURIES_URL || injuryDefault.DEFAULT_INJURIES_URL, season: normalizedSeason, now});
          const imported = importEspnInjuryReport(db, report, {season: normalizedSeason, now});
          injuryReport = {status: 'succeeded', ...imported};
        } catch (error) {
          injuryReport = {status: 'failed', rows: 0, availabilityEvidence: 0, error: error.message};
          injuryWarnings.push({type: 'injury-report', message: error.message});
          log(`ESPN injury report failed; continuing results import: ${error.message}`);
        }
      }
      const reviewedAliasReconciliation = reconcileReviewedPlayerAliases(db, {provider, season: normalizedSeason});
      const identityReconciliation = reconcileUnresolvedPlayerIdentities(db, {provider, season: normalizedSeason});
      // New ESPN aliases bring public names; rebuild the read model when any name changed.
      const preferredNamesChanged = refreshPreferredNames(db, {season: normalizedSeason});
      if (reviewedAliasReconciliation.merged || preferredNamesChanged) rebuildCurrentBasketballDataset(db, {season: normalizedSeason, now});
      // ESPN's live feed timestamp can land seconds after process startup; keep
      // the prediction cutoff at least as recent as the imported injury snapshot
      // so fresh OUT/questionable statuses take effect immediately.
      const effectiveNow = injuryReport?.status === 'succeeded' ? laterIso(now, injuryReport.observedAt) : now;
      const settledPredictions = settlePredictions(db, {now: effectiveNow});
      const settledPfForecasts = settlePfForecasts(db, {season: normalizedSeason, now: effectiveNow});
      const selectionSettlement = settleSelections(db, {now: effectiveNow, sport: 'basketball', season: normalizedSeason});
      const selectionSettlementSummary = {
        settled: selectionSettlement.settled,
        failedCount: selectionSettlement.failedCount || 0,
        failures: Array.isArray(selectionSettlement.failures) ? selectionSettlement.failures.slice(0, 10) : [],
      };
      if (selectionSettlementSummary.failedCount > 0) {
        log(`Selection settlement completed with ${selectionSettlementSummary.failedCount} failure(s)`);
      }
      let learning = {status: 'skipped'};
      if (learningCycleRunner) {
        try {
          learning = await learningCycleRunner({db, sport: 'basketball', season: normalizedSeason, now: effectiveNow, settledPredictions, importRunId: run.id, selectedSource: provider});
          if (learning?.status === 'failed') log(`Daily learning cycle failed; import remains successful: ${learning.error}`);
        } catch (error) {
          learning = {status: 'failed', error: error.message};
          log(`Daily learning cycle failed; import remains successful: ${error.message}`);
        }
      }
      let prediction = {status: 'skipped'};
      if (predictionRunner) {
        try {
          prediction = await predictionRunner({db, env, sport: 'basketball', season: normalizedSeason, now: effectiveNow, date, settledPredictions, importRunId: run.id, selectedSource: provider});
          if (prediction?.status === 'failed') log(`Daily prediction cycle failed; import remains successful: ${prediction.error}`);
        } catch (error) {
          prediction = {status: 'failed', error: error.message};
          log(`Daily prediction cycle failed; import remains successful: ${error.message}`);
        }
      }
      let agents = {status: 'skipped', reason: positionsOnly ? 'positions-only' : 'disabled'};
      const shadowEnabled = !positionsOnly && !dryRun && env.PSL_AGENTS_SHADOW_MODE !== '0';
      if (shadowEnabled || typeof agentRunner === 'function') {
        try {
          const options = {sport: 'basketball', season: normalizedSeason, now: effectiveNow, horizonHours: Number(env.PSL_AGENTS_HORIZON_HOURS || 24), settledPredictions, prediction};
          agents = typeof agentRunner === 'function'
            ? await agentRunner({db, ...options})
            : runAgentShadowWorkflow(db, options);
        } catch (error) {
          agents = {status: 'failed', error: error.message};
          log(`Agent shadow workflow failed; import remains successful: ${error.message}`);
        }
      }
      return {
        status: result.status,
        selectedSource: provider,
        fallback: Boolean(fallbackFromRunId),
        counters: {...result.counters, unresolvedIdentities: identityReconciliation.remaining},
        warnings: [...result.warnings, ...injuryWarnings],
        settledPredictions,
        settledPfForecasts,
        selectionSettlement: selectionSettlementSummary,
        learning,
        prediction,
        agents,
        injuryReport,
        identityReconciliation: {...identityReconciliation, nearNameReconciliation: {merged: 0, skipped: 0, reviewedOnly: true}, reviewedAliases: reviewedAliasReconciliation, promotionUnresolvedIdentities: result.counters.unresolvedIdentities},
        runId: run.id,
      };
    } catch (error) {
      if (canonicalCommitted) {
        const warning = {type: 'post-promotion', message: error.message};
        try {
          finishImportRun(db, run.id, {
            status: 'succeeded',
            finishedAt: now,
            counters: promotedResult?.counters || {},
            summary: {warnings: [...(promotedResult?.warnings || []), warning], postPromotionError: error.message},
          });
        } catch {}
        return {
          status: promotedResult?.status || 'succeeded',
          selectedSource: provider,
          fallback: false,
          counters: promotedResult?.counters || {},
          warnings: [...(promotedResult?.warnings || []), warning],
          settledPredictions: 0,
          learning: {status: 'skipped'},
          prediction: {status: 'skipped'},
          runId: run.id,
          postPromotionError: error.message,
        };
      }
      try { finishImportRun(db, run.id, {status: 'failed', finishedAt: now, summary: {error: error.message}}); } catch {}
      throw Object.assign(error, {runId: run.id});
    }
  };

  if (selected === 'api-nba') {
    try {
      return await runProvider('api-nba');
    } catch (error) {
      if (source !== 'auto') throw error;
      log(`API-NBA failed; starting ESPN schedule fallback: ${error.message}`);
      try {
        const fallback = await runProvider('espn-schedule', error.runId || null);
        return {...fallback, fallback: true, primaryError: error.message};
      } catch (scheduleError) {
        log(`ESPN schedule failed; starting Flashscore fallback: ${scheduleError.message}`);
        const fallback = await runProvider('flashscore-web', scheduleError.runId || error.runId || null);
        return {...fallback, fallback: true, primaryError: error.message, scheduleError: scheduleError.message};
      }
    }
  }
  if (selected === 'espn-schedule') return runProvider('espn-schedule');
  return runProvider('flashscore-web');
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseDailyArgs(argv);
  const explicitSource = argv.some(arg => arg === '--source' || arg.startsWith('--source='));
  const source = explicitSource ? args.source : (env.PSL_BASKETBALL_DAILY_SOURCE || args.source);
  const db = openDb(env.PSL_DB || DEFAULT_DB);
  try {
    const result = await runDailyImport({db, env, source, season: args.season || env.PSL_BASKETBALL_SEASON || '2026', date: args.date, dryRun: args.dryRun, positionsOnly: args.positionsOnly, flashscoreCapture: args.flashscoreCapture || env.PSL_FLASHSCORE_CAPTURE || null, now: new Date().toISOString(), learningCycleRunner: args.positionsOnly ? null : defaultLearningCycleRunner, predictionRunner: args.positionsOnly || args.dryRun ? null : defaultPredictionRunner, log: message => process.stderr.write(`${message}\n`)});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`NBA daily import failed: ${error.message}\n`);
    return 1;
  } finally {
    db.close();
  }
}

async function defaultLearningCycleRunner(options = {}) {
  const {db, ...learningOptions} = options;
  return runLearningCycle(db, learningOptions);
}

function defaultPredictionRunner({db, env = process.env, sport = 'basketball', season, now, date = null} = {}) {
  const targetDate = date || nextLocalCalendarDate(now, env.PSL_TIMEZONE || 'Africa/Lagos');
  const result = generatePredictions(db, {sport, season, now, targetDate, horizon: 2});
  return {status: 'succeeded', targetDate, runId: result.run.id, predictions: result.predictions.length};
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().then(code => { process.exitCode = code; }, error => { process.stderr.write(`${error.message}\n`); process.exitCode = 2; });
}

module.exports = {parseDailyArgs, selectDailySource, runDailyImport, defaultLearningCycleRunner, defaultPredictionRunner, main};
