'use strict';

const {runMarketCaptureCycle} = require('./market-capture-cycle');
const {runSportyBetPredictionRefresh} = require('./sportybet-prediction-refresh');

const DEFAULT_MARKET_CAPTURE_INTERVAL_MS = 5 * 60 * 1000;
const DEFAULT_BASKETBALL_RESULTS_INTERVAL_MS = 6 * 60 * 60 * 1000;

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function marketCaptureCredentialsConfigured(env = process.env) {
  const stake = String(env.PSL_STAKE_API_TOKEN || '').trim() || String(env.PSL_STAKE_API_KEY || '').trim();
  const sportyBet = String(env.PSL_SPORTYBET_CAPTURE_FILE || '').trim() || String(env.PSL_SPORTYBET_CAPTURE_DIR || '').trim();
  const sportyBetDirect = String(env.PSL_SPORTYBET_DIRECT || '').toLowerCase() === 'true'
    || (String(env.PSL_FOOTBALL_ODDS_PROVIDER || '').toLowerCase() === 'sportybet'
      && String(env.PSL_SPORTYBET_DIRECT || 'true').toLowerCase() !== 'false');
  const sportyBetBasketball = String(env.PSL_SPORTYBET_BASKETBALL_DIRECT || '').toLowerCase() === 'true';
  return Boolean(stake || sportyBet || sportyBetDirect || sportyBetBasketball);
}

function credentialsConfigured(env = process.env) {
  const basketballResults = String(env.PSL_BASKETBALL_RESULTS_DIRECT || '').toLowerCase() === 'true';
  return marketCaptureCredentialsConfigured(env) || basketballResults;
}

function createMarketCaptureScheduler({
  db,
  env = process.env,
  intervalMs = positiveInteger(env.PSL_MARKET_CAPTURE_INTERVAL_MS, DEFAULT_MARKET_CAPTURE_INTERVAL_MS),
  runCycle = runMarketCaptureCycle,
  runFootballCycle = null,
  runSportyBetBasketballCycle = null,
  runSportyBetRefresh = runSportyBetPredictionRefresh,
  runBasketballResultsCycle = null,
  basketballResultsIntervalMs = positiveInteger(env.PSL_BASKETBALL_RESULTS_INTERVAL_MS, DEFAULT_BASKETBALL_RESULTS_INTERVAL_MS),
  now = () => new Date().toISOString(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  logger = console,
} = {}) {
  let timer = null;
  let started = false;
  let running = false;
  let lastBasketballResultsAt = 0;
  const completedSportyBetKeys = new Set();
  const currentSportyBetGames = new Set();

  async function tick() {
    if (running) return {status: 'skipped', reason: 'capture-in-progress'};
    if (!credentialsConfigured(env)) {
      const result = {status: 'disabled', reason: 'stake-credentials-missing'};
      logger.warn?.('Market capture disabled: configure Stake credentials or enable SportyBet direct capture');
      return result;
    }
    running = true;
    try {
      const marketCaptureEnabled = marketCaptureCredentialsConfigured(env);
      let result;
      if (marketCaptureEnabled) {
        try {
          result = await runCycle({
            db,
            env,
            season: env.PSL_BASKETBALL_SEASON || '2026/27',
            now: typeof now === 'function' ? now() : now,
            toleranceMinutes: positiveInteger(env.PSL_MARKET_CAPTURE_TOLERANCE_MINUTES, 10),
          });
        } catch (error) {
          result = {status: 'failed', error: error.message};
          logger.warn?.(`Stake market capture failed: ${error.message}`);
        }
      } else {
        result = {status: 'disabled', reason: 'market-capture-credentials-missing'};
      }
      let sportyBetBasketball = null;
      let sportyBetRefresh = null;
      if (typeof runSportyBetBasketballCycle === 'function'
        && String(env.PSL_SPORTYBET_BASKETBALL_DIRECT || '').toLowerCase() === 'true') {
        try {
          sportyBetBasketball = await runSportyBetBasketballCycle({
            db, env, now: typeof now === 'function' ? now() : now,
            toleranceMinutes: positiveInteger(env.PSL_MARKET_CAPTURE_TOLERANCE_MINUTES, 10),
          });
        } catch (error) {
          sportyBetBasketball = {status: 'failed', error: error.message};
          logger.warn?.(`SportyBet basketball capture failed: ${error.message}`);
        }
        // Trigger prediction refreshes independently of Stake capture status whenever
        // SportyBet writes eligible pregame NBA prices.
        if (db && typeof runSportyBetRefresh === 'function'
          && ['succeeded', 'completed-with-warnings'].includes(sportyBetBasketball?.status)) {
          try {
            sportyBetRefresh = runSportyBetRefresh({
              db,
              season: env.PSL_BASKETBALL_SEASON || '2026/27',
              sportyBetResult: sportyBetBasketball,
              now: typeof now === 'function' ? now() : now,
              completedKeys: completedSportyBetKeys,
              currentGames: currentSportyBetGames,
            });
          } catch (error) {
            sportyBetRefresh = {status: 'failed', error: error.message};
            logger.warn?.(`SportyBet prediction refresh failed: ${error.message}`);
          }
        }
      }
      let basketballResults = null;
      const resultsEnabled = String(env.PSL_BASKETBALL_RESULTS_DIRECT || '').toLowerCase() === 'true';
      const resultsNow = Date.parse(typeof now === 'function' ? now() : now);
      const resultsDue = !Number.isFinite(resultsNow) || !lastBasketballResultsAt
        || resultsNow - lastBasketballResultsAt >= basketballResultsIntervalMs;
      if (typeof runBasketballResultsCycle === 'function' && resultsEnabled && resultsDue) {
        lastBasketballResultsAt = Number.isFinite(resultsNow) ? resultsNow : Date.now();
        try {
          basketballResults = await runBasketballResultsCycle({db, env, now: typeof now === 'function' ? now() : now});
        } catch (error) {
          basketballResults = {status: 'failed', error: error.message};
          logger.warn?.(`Basketball results refresh failed: ${error.message}`);
        }
        // These lines carry provider text, so keep each warning to one bounded log line.
        const warnLine = text => logger.warn?.(text.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 500));
        for (const item of basketballResults?.results || []) {
          if (item.status === 'failed') warnLine(`Basketball results refresh failed for ${item.league}: ${item.error}`);
          for (const bad of item.gameErrors || []) warnLine(`Basketball results skipped ${bad.providerGameId} (${item.league}): ${bad.error}`);
        }
      }
      const football = marketCaptureEnabled && typeof runFootballCycle === 'function' ? await runFootballCycle({
        db, env, now: typeof now === 'function' ? now() : now,
        toleranceMinutes: positiveInteger(env.PSL_MARKET_CAPTURE_TOLERANCE_MINUTES, 10),
      }) : null;
      const warning = [sportyBetBasketball, sportyBetRefresh, basketballResults, football].some(item => item?.status === 'completed-with-warnings' || item?.status === 'failed');
      const combinedStatus = warning ? 'completed-with-warnings'
        : (result.status === 'disabled' && basketballResults ? 'succeeded' : result.status);
      const combined = (sportyBetBasketball || sportyBetRefresh || basketballResults || football)
        ? {...result, status: combinedStatus, ...(sportyBetBasketball ? {sportyBetBasketball} : {}), ...(sportyBetRefresh ? {sportyBetRefresh} : {}), ...(basketballResults ? {basketballResults} : {}), ...(football ? {football} : {})}
        : result;
      if (result.playerPrices?.missing.length) {
        const gaps = result.playerPrices.missing.map(item => item.gameId + ' (' + item.captureWindow + ')');
        logger.warn?.('Missing two-sided NBA player prices for ' + gaps.join(', '));
      }
      logger.info?.(`Stake market capture: ${combined.status}`);
      return combined;
    } catch (error) {
      const result = {status: 'failed', error: error.message};
      logger.error?.(`Stake market capture failed: ${error.message}`);
      return result;
    } finally {
      running = false;
    }
  }

  return {
    start() {
      if (started) return Promise.resolve({status: 'already-started'});
      started = true;
      const immediate = tick();
      timer = setIntervalFn(() => { void tick(); }, intervalMs);
      timer?.unref?.();
      return immediate;
    },
    stop() {
      if (timer !== null) clearIntervalFn(timer);
      timer = null;
      started = false;
    },
    tick,
    get running() { return running; },
    get started() { return started; },
  };
}

module.exports = {DEFAULT_BASKETBALL_RESULTS_INTERVAL_MS, DEFAULT_MARKET_CAPTURE_INTERVAL_MS, credentialsConfigured, createMarketCaptureScheduler, marketCaptureCredentialsConfigured};
