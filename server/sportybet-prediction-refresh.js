'use strict';

// Triggers basketball prediction refreshes independently whenever SportyBet
// writes eligible pregame prices into market_lines, so a failed or disabled
// Stake capture never blocks valid SportyBet games from getting predictions.

const {runPredictionCycle} = require('./run-predictions');
const {seasonLabel} = require('./pregame-cycle');

const PREDICTION_WINDOWS = new Set(['t24', 't1', 't15']);
// A rebuild stores a few hundred predictions. Prices move on almost every five minute capture, so each game waits this
// long between rebuilds, counted separately for each capture window.
const REFRESH_WAIT_MS = 6 * 3_600_000;

function flattenCaptures(sportyBetResult) {
  if (!sportyBetResult || typeof sportyBetResult !== 'object') return [];
  const out = [];
  for (const item of Array.isArray(sportyBetResult.captures) ? sportyBetResult.captures : []) {
    if (!item || typeof item !== 'object') continue;
    // runSportyBetBasketballCaptureCycle nests per-window capture results.
    if (Array.isArray(item.captures)) {
      const parentWindow = item.captureWindow || null;
      const parentNow = item.now || sportyBetResult.now || null;
      for (const child of item.captures) {
        if (!child || typeof child !== 'object') continue;
        out.push({
          ...child,
          captureWindow: child.captureWindow || parentWindow,
          snapshotAt: child.snapshotAt || parentNow,
        });
      }
    } else {
      out.push({
        ...item,
        captureWindow: item.captureWindow || sportyBetResult.captureWindow || null,
        snapshotAt: item.snapshotAt || sportyBetResult.now || null,
      });
    }
  }
  return out;
}

function collectEligibleSportyBetRefreshTargets(db, sportyBetResult, {now}) {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('now must be a valid ISO timestamp');

  const raw = flattenCaptures(sportyBetResult);
  const byWindow = new Map();
  const skipped = [];
  const seen = new Set();

  const gameStmt = db.prepare(`SELECT id, league, scheduled_at AS scheduledAt, status
    FROM games WHERE id = ? AND sport = 'basketball'`);

  for (const entry of raw) {
    const gameId = entry.gameId ? String(entry.gameId) : null;
    if (!gameId) continue;
    const captureWindow = entry.captureWindow ? String(entry.captureWindow) : null;
    const snapshotAt = entry.snapshotAt || now;
    const dedupeKey = `${captureWindow || 'bootstrap'}|${gameId}|${snapshotAt}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    if (!(Number(entry.rows) > 0)) {
      skipped.push({gameId, captureWindow, reason: 'no-rows-written'});
      continue;
    }
    if (captureWindow === 'closing') {
      skipped.push({gameId, captureWindow, reason: 'capture-only-window'});
      continue;
    }
    if (captureWindow && !PREDICTION_WINDOWS.has(captureWindow)) {
      skipped.push({gameId, captureWindow, reason: 'unsupported-window'});
      continue;
    }
    const game = gameStmt.get(gameId);
    if (!game || game.status !== 'scheduled') {
      skipped.push({gameId, captureWindow, reason: 'game-not-scheduled'});
      continue;
    }
    const tipMs = Date.parse(game.scheduledAt);
    if (!Number.isFinite(tipMs) || tipMs <= nowMs) {
      skipped.push({gameId, captureWindow, reason: 'game-started-or-missing'});
      continue;
    }
    if (String(game.league || '').toUpperCase() !== 'NBA') {
      skipped.push({gameId, captureWindow, reason: 'league-not-nba'});
      continue;
    }
    const groupKey = `${captureWindow || 'bootstrap'}|${snapshotAt}`;
    if (!byWindow.has(groupKey)) {
      byWindow.set(groupKey, {captureWindow: captureWindow || 'bootstrap', snapshotAt, gameIds: []});
    }
    byWindow.get(groupKey).gameIds.push(gameId);
  }

  return {
    groups: [...byWindow.values()].map(group => ({
      ...group,
      gameIds: [...new Set(group.gameIds)].sort(),
    })),
    skipped,
  };
}

function alreadyRefreshedInDb(db, season, cycleKey) {
  try {
    const row = db.prepare(`SELECT 1 AS found FROM prediction_runs
      WHERE sport = 'basketball' AND season = ? AND json_extract(config_json, '$.cycleKey') = ?
      LIMIT 1`).get(season, cycleKey);
    return Boolean(row);
  } catch {
    return false;
  }
}

function lastRefresh(db, season, gameId, window = null) {
  // A cycle key ends in its comma separated game ids, so the id is matched between separators, never inside another.
  return db.prepare(`SELECT MAX(generated_at) AS at FROM prediction_runs
    WHERE sport = 'basketball' AND season = ? AND status = 'succeeded' AND cycle_key LIKE ?
      AND instr(replace(cycle_key, ':', ',') || ',', ',' || ? || ',') > 0`)
    .get(season, `sportybet-refresh:${season}:${window || '%'}:%`, gameId).at;
}

const currentKey = (gameId, window) => `${gameId}|${window}`;

// Why a game is left alone for now, or null when it is due. `currentGames` holds each game and capture window rebuilt
// since the last price change. A restart empties it, so a change that was held back is never forgotten.
// A price belongs to the game, not to the window that happened to capture it: a move seen in any window makes the
// predictions of every window stale. A held change needs no queue: the game's next capture, under any window, finds it
// not current. Each window has its own wait, so the hour-before and fifteen-minute captures always rebuild.
function holdReason(db, season, gameId, window, nowMs, currentGames) {
  if (currentGames.has(currentKey(gameId, window))) return 'no-price-change';
  const last = Date.parse(lastRefresh(db, season, gameId, window));
  return nowMs - last < REFRESH_WAIT_MS ? 'refreshed-recently' : null;
}

function runSportyBetPredictionRefresh({
  db,
  season = '2026/27',
  sportyBetResult,
  now = new Date().toISOString(),
  refreshNow = null,
  refreshPredictions = runPredictionCycle,
  completedKeys = new Set(),
  currentGames = new Set(),
} = {}) {
  if (!db) return {status: 'skipped', reason: 'db-missing', refreshed: [], skipped: []};
  if (!sportyBetResult || !['succeeded', 'completed-with-warnings'].includes(sportyBetResult.status)) {
    return {status: 'skipped', reason: sportyBetResult?.status || 'no-sportybet-result', refreshed: [], skipped: []};
  }

  const label = seasonLabel(season);
  for (const entry of flattenCaptures(sportyBetResult)) {
    if (entry.changed === 0 || !entry.gameId) continue;
    for (const key of currentGames) if (key.startsWith(`${entry.gameId}|`)) currentGames.delete(key);
  }
  const {groups, skipped} = collectEligibleSportyBetRefreshTargets(db, sportyBetResult, {now});
  if (!groups.length) {
    return {status: 'no-eligible-games', refreshed: [], skipped};
  }

  const refreshed = [];
  const failures = [];
  for (const group of groups) {
    const effectiveNow = refreshNow || now;
    const keyFor = gameIds => `sportybet-refresh:${label}:${group.captureWindow}:${group.snapshotAt}:${gameIds.join(',')}`;
    let cycleKey = keyFor(group.gameIds);
    if (completedKeys.has(cycleKey) || alreadyRefreshedInDb(db, label, cycleKey)) {
      for (const gameId of group.gameIds) {
        skipped.push({gameId, captureWindow: group.captureWindow, reason: 'already-refreshed-for-snapshot'});
      }
      continue;
    }
    const gameIds = group.gameIds.filter(gameId => {
      const reason = holdReason(db, label, gameId, group.captureWindow, Date.parse(effectiveNow), currentGames);
      if (reason) skipped.push({gameId, captureWindow: group.captureWindow, reason});
      return !reason;
    });
    if (!gameIds.length) continue;
    cycleKey = keyFor(gameIds);
    try {
      const cycleResult = refreshPredictions(db, {
        sport: 'basketball',
        season: label,
        now: effectiveNow,
        affectedGameIds: gameIds,
        cycleKey,
      });
      // runPredictionCycle reports its outcome on the stored run.
      const cycleStatus = cycleResult?.status || cycleResult?.run?.status || null;
      if (cycleStatus !== 'succeeded') {
        failures.push({
          captureWindow: group.captureWindow,
          gameIds,
          status: cycleStatus || 'unknown',
          error: cycleResult?.error || `prediction refresh returned ${cycleStatus || 'unknown'}`,
        });
        continue;
      }
      completedKeys.add(cycleKey);
      refreshed.push({
        captureWindow: group.captureWindow,
        snapshotAt: group.snapshotAt,
        gameIds,
        cycleKey,
        status: cycleStatus,
      });
    } catch (error) {
      failures.push({captureWindow: group.captureWindow, gameIds, error: error.message});
    }
  }

  for (const item of refreshed) {
    for (const gameId of item.gameIds) currentGames.add(currentKey(gameId, item.captureWindow));
  }

  const status = failures.length ? 'completed-with-warnings'
    : refreshed.length ? 'succeeded'
      : 'skipped';
  return {status, refreshed, skipped, ...(failures.length ? {failures} : {})};
}

module.exports = {
  collectEligibleSportyBetRefreshTargets,
  flattenCaptures,
  runSportyBetPredictionRefresh,
};
