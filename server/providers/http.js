'use strict';
// Client for the API-Sports family (API-Football and API-NBA). Every successful response is stored in the database,
// so a re-run does not spend requests on data already fetched. Requests are counted per UTC day against a limit.

const DEFAULT_LIMIT = 90;      // free plans allow 100 requests a day; keep a margin for manual checks
const RATE_LIMIT_RETRIES = 2;
const DEFAULT_RATE_WAIT_MS = 60000;
const {fetchWithTimeout, configuredTimeoutMs} = require('./fetch-utils');

class ApiError extends Error {
  constructor(message) { super(message); this.name = 'ApiError'; }
}

// Raised when the daily limit is reached. Sync stops cleanly and keeps what it has.
class BudgetError extends Error {
  constructor(message) { super(message); this.name = 'BudgetError'; }
}

// API-Sports reports failures inside a 200 response, as a non-empty errors object or array.
function hasErrors(body) {
  const e = body && body.errors;
  if (Array.isArray(e)) return e.length > 0;
  return Boolean(e) && typeof e === 'object' && Object.keys(e).length > 0;
}

function isRequestLimit(body) {
  const e = body && body.errors;
  return Boolean(e) && typeof e === 'object' && !Array.isArray(e) && 'requests' in e;
}

// Missing or non-numeric counts become 0. Callers that need "not reported" set null themselves.
function toCount(v) {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}

const utcDay = d => d.toISOString().slice(0, 10);

class ApiClient {
  constructor({baseUrl, apiKey, db, dailyLimit = DEFAULT_LIMIT, fetchImpl = globalThis.fetch,
    now = () => new Date(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), scope = null, log = () => {}}) {
    Object.assign(this, {baseUrl, apiKey, db, dailyLimit, fetchImpl, now, sleep, scope, log});
    this.rateResetAt = 0;
  }

  counterKey() {
    return `api.requests.${this.scope ? `${this.scope}.` : ''}${utcDay(this.now())}`;
  }

  usedToday() {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(this.counterKey());
    return row ? Number(row.value) : 0;
  }

  countRequest() {
    this.db.prepare(`INSERT INTO meta (key, value) VALUES (?, '1')
      ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`).run(this.counterKey());
  }

  async waitForRateLimit() {
    const wait = this.rateResetAt - this.now().getTime();
    if (wait > 0) {
      await this.sleep(wait);
      this.rateResetAt = 0;
    }
  }

  noteRateLimit(res) {
    const remaining = Number(res.headers?.get?.('x-ratelimit-remaining'));
    if (Number.isFinite(remaining) && remaining <= 0) {
      this.rateResetAt = this.now().getTime() + DEFAULT_RATE_WAIT_MS;
    }
  }

  retryDelay(res) {
    const seconds = Number(res.headers?.get?.('retry-after'));
    return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : DEFAULT_RATE_WAIT_MS;
  }

  cached(url, ttlHours) {
    const row = this.db.prepare('SELECT fetched_at, body FROM api_cache WHERE url = ?').get(url);
    if (!row) return null;
    const ageHours = (this.now() - new Date(row.fetched_at)) / 3600000;
    return ageHours < ttlHours ? JSON.parse(row.body) : null;
  }

  // The key travels in a header only. It never goes into the URL, the cache or an error message.
  async get(endpoint, params = {}, {ttlHours = Infinity} = {}) {
    const url = new URL(endpoint, this.baseUrl);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    const key = url.toString();

    const hit = this.cached(key, ttlHours);
    if (hit) return hit;

    for (let attempt = 0; attempt <= RATE_LIMIT_RETRIES; attempt++) {
      await this.waitForRateLimit();
      if (this.usedToday() >= this.dailyLimit) {
        throw new BudgetError(`Daily request limit of ${this.dailyLimit} reached. Progress is saved; run sync again tomorrow.`);
      }
      this.countRequest();

      let res;
      try {
        res = await fetchWithTimeout(this.fetchImpl, key, {
          headers: {'x-apisports-key': this.apiKey, accept: 'application/json'},
        }, {timeoutMs: configuredTimeoutMs()});
      } catch (err) {
        throw new ApiError(`Network error calling ${endpoint}: ${err.message}`);
      }
      this.noteRateLimit(res);
      if (res.status === 429 && attempt < RATE_LIMIT_RETRIES) {
        const delay = this.retryDelay(res);
        this.rateResetAt = 0;
        await this.sleep(delay);
        continue;
      }
      if (!res.ok) throw new ApiError(`HTTP ${res.status} from ${endpoint}`);

      let body;
      try {
        body = await res.json();
      } catch {
        throw new ApiError(`${endpoint} did not return JSON`);
      }
      if (isRequestLimit(body)) throw new BudgetError(`The provider's request limit is reached: ${JSON.stringify(body.errors)}`);
      if (hasErrors(body)) throw new ApiError(`${endpoint} returned errors: ${JSON.stringify(body.errors)}`);

      // An empty result is not cached, so it is asked again on the next run (stats can appear after a match ends).
      if (body.results !== 0) {
        this.db.prepare('INSERT OR REPLACE INTO api_cache (url, fetched_at, body) VALUES (?, ?, ?)')
          .run(key, this.now().toISOString(), JSON.stringify(body));
      }
      return body;
    }
    throw new ApiError(`HTTP 429 from ${endpoint}`);
  }
}

module.exports = {ApiClient, ApiError, BudgetError, DEFAULT_LIMIT, hasErrors, isRequestLimit, toCount};
