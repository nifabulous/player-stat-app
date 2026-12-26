'use strict';

// SportyBet limits requests per client, not per sport, and warns that asking again while limited makes the limit last
// longer. The basketball and football clients therefore share one pause, stored in the database so that a restart or a
// separate command keeps to it.

const PAUSE_KEY = 'sportybet-rate-limit';
const FIRST_PAUSE_MS = 15 * 60 * 1000;
const MAX_PAUSE_MS = 60 * 60 * 1000;
const RATE_LIMIT_BIZ_CODE = 19411;

// A failed SportyBet request. `unanswered` marks an outage or a block, where asking again straight away is pointless.
// `rateLimited` marks a request that SportyBet limited, or one that was not sent because of the pause.
class SportyBetRequestError extends Error {
  constructor(message, {unanswered = false, rateLimited = false, cause} = {}) {
    super(message, {cause});
    this.name = 'SportyBetRequestError';
    this.unanswered = unanswered;
    this.rateLimited = rateLimited;
    this.answeredBefore = 0; // Pages of the same list that SportyBet did answer.
  }
}

function storedPause(db) {
  if (!db) return null;
  const row = db.prepare('SELECT body FROM api_cache WHERE url = ?').get(PAUSE_KEY);
  if (!row) return null;
  try {
    const {until, pauseMs} = JSON.parse(row.body);
    const remaining = Date.parse(until) - Date.now();
    // A pause further away than the longest one comes from a wrong clock, so it is ignored.
    return Number.isFinite(remaining) && pauseMs > 0 && remaining <= MAX_PAUSE_MS ? {until, pauseMs, active: remaining > 0} : null;
  } catch { return null; }
}

// The time until which no SportyBet request may be sent, or null.
function sportyBetPausedUntil(db) {
  const pause = storedPause(db);
  return pause?.active ? pause.until : null;
}

function assertNotPaused(db) {
  const until = sportyBetPausedUntil(db);
  if (until) throw new SportyBetRequestError(`SportyBet requests are paused until ${until} after a rate limit`, {rateLimited: true});
}

const isRateLimit = (response, body) => Number(response?.status) === 429 || Number(body?.bizCode) === RATE_LIMIT_BIZ_CODE;

// Each limit in a row doubles the pause. An answer from SportyBet ends the streak.
function startPause(db) {
  if (!db) return;
  const previous = storedPause(db);
  const pauseMs = previous ? Math.min(previous.pauseMs * 2, MAX_PAUSE_MS) : FIRST_PAUSE_MS;
  const now = Date.now();
  db.prepare('INSERT OR REPLACE INTO api_cache (url, fetched_at, body) VALUES (?, ?, ?)')
    .run(PAUSE_KEY, new Date(now).toISOString(), JSON.stringify({until: new Date(now + pauseMs).toISOString(), pauseMs}));
}

function clearPause(db) {
  if (storedPause(db)) db.prepare('DELETE FROM api_cache WHERE url = ?').run(PAUSE_KEY);
}

module.exports = {SportyBetRequestError, assertNotPaused, clearPause, isRateLimit, sportyBetPausedUntil, startPause};
