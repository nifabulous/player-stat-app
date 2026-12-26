'use strict';

const {runMarketCaptureCycle} = require('./market-capture-cycle');
const {runSportyBetPredictionRefresh} = require('./sportybet-prediction-refresh');
const {runEuroLeagueLinesRefresh} = require('./basketball/euroleague-lines-refresh');

const DEFAULT_MARKET_CAPTURE_INTERVAL_MS = 5 * 60 * 1000;
const DEFAULT_BASKETBALL_RESULTS_INTERVAL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_EUROLEAGUE_LINES_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAX_LOGGED_SPORTYBET_FAILURES = 5;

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

function euroLeagueLinesEnabled(env = process.env) {
  return String(env.PSL_EUROLEAGUE_LINES_DIRECT || '').toLowerCase() === 'true';
}

function credentialsConfigured(env = process.env) {
  const basketballResults = String(env.PSL_BASKETBALL_RESULTS_DIRECT || '').toLowerCase() === 'true';
  return marketCaptureCredentialsConfigured(env) || basketballResults || euroLeagueLinesEnabled(env);
}

// Log lines for the SportyBet games and windows that got no prices, capped because a bad spell can refuse every game.
// Log them with `warnLine`, which replaces the line breaks that SportyBet text can contain and limits the length.
function sportyBetFailureLines({failures = [], notTried = 0, skippedWindows = []} = {}) {
  const lines = failures.slice(0, MAX_LOGGED_SPORTYBET_FAILURES).map(item => {
    const window = item.captureWindow ? ` (${item.captureWindow})` : '';
    return `SportyBet basketball capture${window} ${item.gameId ? `skipped game ${item.gameId}` : 'failed'}: ${item.error}`;
  });
  if (failures.length > lines.length) lines.push(`SportyBet basketball capture had ${failures.length - lines.length} more failures`);
  if (notTried || skippedWindows.length) {
    lines.push(`SportyBet basketball capture stopped early: ${notTried} games`
      + `${skippedWindows.length ? ` and windows ${skippedWindows.join(', ')}` : ''} not tried`);
  }
  return lines;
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
  runEuroLeagueLinesCycle = runEuroLeagueLinesRefresh,
  euroLeagueLinesIntervalMs = positiveInteger(env.PSL_EUROLEAGUE_LINES_INTERVAL_MS, DEFAULT_EUROLEAGUE_LINES_INTERVAL_MS),
  now = () => new Date().toISOString(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  logger = console,
} = {}) {
  let timer = null;
  let started = false;
  let running = false;
  let lastBasketballResultsAt = 0;
  let lastEuroLeagueLinesAt = 0;
  const completedSportyBetKeys = new Set();
  const currentSportyBetGames = new Set();
  const sportyBetAskedAt = new Map();
  let loggedSportyBetPause = null;

  // These lines carry provider text, so keep each warning to one bounded log line.
  const warnLine = text => logger.warn?.(text.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 500));

  async function runEuroLeagueLines() {
    const startedAt = typeof now === 'function' ? now() : now;
    const startedMs = Date.parse(startedAt);
    if (Number.isFinite(startedMs) && lastEuroLeagueLinesAt && startedMs - lastEuroLeagueLinesAt < euroLeagueLinesIntervalMs) return null;
    lastEuroLeagueLinesAt = Number.isFinite(startedMs) ? startedMs : Date.now();
    try {
      const result = await runEuroLeagueLinesCycle({db, env, now: startedAt});
      for (const bad of result.failedGames || []) warnLine(`EuroLeague player-line import skipped ${bad.providerGameId}: ${bad.error}`);
      for (const item of result.playerLineConflicts || []) {
        warnLine(`EuroLeague player lines not added for ${item.providerGameId} (game ${item.gameId}): ${item.reason}, `
          + `stored ${item.stored.homeScore} to ${item.stored.awayScore}, EuroLeague ${item.incoming.homeScore} to ${item.incoming.awayScore}`);
      }
      logger.info?.(`EuroLeague player-line import: ${result.status}, ${result.playerLinesChanged} player lines added`);
      return result;
    } catch (error) {
      warnLine(`EuroLeague player-line import failed: ${error.message}`);
      return {status: 'failed', error: error.message};
    }
  }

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
            db, env, askedAt: sportyBetAskedAt, now: typeof now === 'function' ? now() : now,
            toleranceMinutes: positiveInteger(env.PSL_MARKET_CAPTURE_TOLERANCE_MINUTES, 10),
          });
          for (const line of sportyBetFailureLines(sportyBetBasketball)) warnLine(line);
          const {pausedUntil} = sportyBetBasketball;
          if (pausedUntil && pausedUntil !== loggedSportyBetPause) {
            loggedSportyBetPause = pausedUntil;
            warnLine(`SportyBet rate limit reached: requests for all sports are paused until ${pausedUntil}`);
          }
        } catch (error) {
          sportyBetBasketball = {status: 'failed', error: error.message};
          warnLine(`SportyBet basketball capture failed: ${error.message}`);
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
        for (const item of basketballResults?.results || []) {
          if (item.status === 'failed') warnLine(`Basketball results refresh failed for ${item.league}: ${item.error}`);
          for (const bad of item.gameErrors || []) warnLine(`Basketball results skipped ${bad.providerGameId} (${item.league}): ${bad.error}`);
        }
      }
      // After the results refresh, so a final it just scored gets its lines in the same tick.
      const euroLeagueLines = euroLeagueLinesEnabled(env) ? await runEuroLeagueLines() : null;
      const football = marketCaptureEnabled && typeof runFootballCycle === 'function' ? await runFootballCycle({
        db, env, now: typeof now === 'function' ? now() : now,
        toleranceMinutes: positiveInteger(env.PSL_MARKET_CAPTURE_TOLERANCE_MINUTES, 10),
      }) : null;
      const warning = [sportyBetBasketball, sportyBetRefresh, basketballResults, euroLeagueLines, football].some(item => ['completed-with-warnings', 'failed', 'paused'].includes(item?.status));
      const combinedStatus = warning ? 'completed-with-warnings'
        : (result.status === 'disabled' && (basketballResults || euroLeagueLines) ? 'succeeded' : result.status);
      const combined = (sportyBetBasketball || sportyBetRefresh || basketballResults || euroLeagueLines || football)
        ? {...result, status: combinedStatus, ...(sportyBetBasketball ? {sportyBetBasketball} : {}), ...(sportyBetRefresh ? {sportyBetRefresh} : {}), ...(basketballResults ? {basketballResults} : {}), ...(euroLeagueLines ? {euroLeagueLines} : {}), ...(football ? {football} : {})}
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

module.exports = {DEFAULT_BASKETBALL_RESULTS_INTERVAL_MS, DEFAULT_EUROLEAGUE_LINES_INTERVAL_MS, DEFAULT_MARKET_CAPTURE_INTERVAL_MS, credentialsConfigured, createMarketCaptureScheduler, marketCaptureCredentialsConfigured};
