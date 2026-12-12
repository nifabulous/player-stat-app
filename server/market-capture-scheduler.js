'use strict';

const {runMarketCaptureCycle} = require('./market-capture-cycle');

const DEFAULT_MARKET_CAPTURE_INTERVAL_MS = 5 * 60 * 1000;

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function credentialsConfigured(env = process.env) {
  const stake = String(env.PSL_STAKE_API_TOKEN || '').trim() || String(env.PSL_STAKE_API_KEY || '').trim();
  const sportyBet = String(env.PSL_SPORTYBET_CAPTURE_FILE || '').trim() || String(env.PSL_SPORTYBET_CAPTURE_DIR || '').trim();
  const sportyBetDirect = String(env.PSL_SPORTYBET_DIRECT || '').toLowerCase() === 'true'
    || (String(env.PSL_FOOTBALL_ODDS_PROVIDER || '').toLowerCase() === 'sportybet'
      && String(env.PSL_SPORTYBET_DIRECT || 'true').toLowerCase() !== 'false');
  return Boolean(stake || sportyBet || sportyBetDirect);
}

function createMarketCaptureScheduler({
  db,
  env = process.env,
  intervalMs = positiveInteger(env.PSL_MARKET_CAPTURE_INTERVAL_MS, DEFAULT_MARKET_CAPTURE_INTERVAL_MS),
  runCycle = runMarketCaptureCycle,
  runFootballCycle = null,
  now = () => new Date().toISOString(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  logger = console,
} = {}) {
  let timer = null;
  let started = false;
  let running = false;

  async function tick() {
    if (running) return {status: 'skipped', reason: 'capture-in-progress'};
    if (!credentialsConfigured(env)) {
      const result = {status: 'disabled', reason: 'stake-credentials-missing'};
      logger.warn?.('Market capture disabled: configure Stake credentials or enable SportyBet direct capture');
      return result;
    }
    running = true;
    try {
      const result = await runCycle({
        db,
        env,
        season: env.PSL_BASKETBALL_SEASON || '2026/27',
        now: typeof now === 'function' ? now() : now,
        toleranceMinutes: positiveInteger(env.PSL_MARKET_CAPTURE_TOLERANCE_MINUTES, 10),
      });
      const football = typeof runFootballCycle === 'function' ? await runFootballCycle({
        db, env, now: typeof now === 'function' ? now() : now,
        toleranceMinutes: positiveInteger(env.PSL_MARKET_CAPTURE_TOLERANCE_MINUTES, 10),
      }) : null;
      const combined = football ? {...result, status: football.status === 'completed-with-warnings' ? 'completed-with-warnings' : result.status, football} : result;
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

module.exports = {DEFAULT_MARKET_CAPTURE_INTERVAL_MS, credentialsConfigured, createMarketCaptureScheduler};
