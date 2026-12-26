'use strict';

const {fetchWithTimeout, configuredTimeoutMs} = require('./fetch-utils');
const {SportyBetRequestError, assertNotPaused, clearPause, isRateLimit, startPause} = require('./sportybet-requests');

const DEFAULT_BASE_URL = 'https://www.sportybet.com/api/ng';
const DEFAULT_COUNTRY = 'NG';
const DEFAULT_OPER_ID = '2';
const DEFAULT_TIMELINE_HOURS = 24;
const DEFAULT_PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 32;
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36';

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function validateBaseUrl(value = DEFAULT_BASE_URL) {
  let url;
  try { url = new URL(String(value || DEFAULT_BASE_URL)); } catch { throw new Error('SportyBet base URL must be valid HTTPS'); }
  if (url.protocol !== 'https:' || !/(^|\.)sportybet\.com$/i.test(url.hostname)) {
    throw new Error('SportyBet base URL must use an HTTPS sportybet.com host');
  }
  return url;
}

function endpoint(baseUrl, query = {}) {
  const url = validateBaseUrl(baseUrl);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/factsCenter/pcUpcomingEvents`;
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  return url;
}

function eventEndpoint(baseUrl, eventId, productId = 3) {
  const url = validateBaseUrl(baseUrl);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/factsCenter/event`;
  url.searchParams.set('eventId', String(eventId));
  url.searchParams.set('productId', String(productId));
  return url;
}

function requestHeaders({country = DEFAULT_COUNTRY, operId = DEFAULT_OPER_ID, userAgent = DEFAULT_USER_AGENT} = {}) {
  const code = String(country || DEFAULT_COUNTRY).toUpperCase();
  const prefix = code.toLowerCase();
  const referer = `https://www.sportybet.com/${prefix}/`;
  return {
    accept: 'application/json, text/plain, */*',
    'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
    origin: 'https://www.sportybet.com',
    referer,
    operid: String(operId || DEFAULT_OPER_ID),
    countrycode: code,
    'current-country': code,
    'sporty-referer': referer,
    'user-agent': String(userAgent || DEFAULT_USER_AGENT),
  };
}

function cacheKeyForUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl));
    parsed.searchParams.delete('_t');
    return parsed.toString();
  } catch {
    return String(rawUrl);
  }
}

function cachedPage(db, url, now, ttlMs = DEFAULT_CACHE_TTL_MS) {
  if (!db) return null;
  const key = cacheKeyForUrl(url);
  const row = db.prepare('SELECT fetched_at AS fetchedAt, body FROM api_cache WHERE url = ? OR url = ? ORDER BY fetched_at DESC LIMIT 1')
    .get(key, String(url));
  if (!row) return null;
  const age = Date.parse(String(now)) - Date.parse(String(row.fetchedAt));
  if (!Number.isFinite(age) || age < 0 || age >= ttlMs) return null;
  try { return JSON.parse(row.body); } catch { return null; }
}

function cachePage(db, url, now, body, ttlMs = DEFAULT_CACHE_TTL_MS) {
  if (!db) return;
  const key = cacheKeyForUrl(url);
  const nowMs = Date.parse(String(now));
  if (Number.isFinite(nowMs) && key.includes('/factsCenter/pcUpcomingEvents')) {
    const cutoff = new Date(nowMs - Math.max(ttlMs * 2, 10 * 60 * 1000)).toISOString();
    db.prepare("DELETE FROM api_cache WHERE url LIKE 'https://%sportybet.com/%/factsCenter/pcUpcomingEvents%' AND fetched_at < ?").run(cutoff);
  }
  db.prepare('INSERT OR REPLACE INTO api_cache (url, fetched_at, body) VALUES (?, ?, ?)')
    .run(key, String(now), JSON.stringify(body));
}

function providerMessage(body) {
  const text = String(body?.message ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return text ? ` (${text})` : '';
}

function noAnswer(label, error) {
  const code = error?.cause?.code ? ` (${error.cause.code})` : '';
  return new SportyBetRequestError(`SportyBet ${label} request failed: ${error?.message || error}${code}`, {unanswered: true, cause: error});
}

async function httpError(label, response, pauseDb) {
  let body = null;
  try { body = await response.json(); } catch { /* An error page has no SportyBet code to report. */ }
  const status = Number(response?.status) || 0;
  const rateLimited = isRateLimit(response, body);
  if (rateLimited) startPause(pauseDb);
  const bizCode = body?.bizCode === undefined ? '' : `, bizCode ${body.bizCode}`;
  return new SportyBetRequestError(`SportyBet ${label} returned HTTP ${status || 'error'}${bizCode}${providerMessage(body)}`,
    {rateLimited, unanswered: !status || status === 403 || status >= 500});
}

// `label` names the request in errors, such as "event sr:match:1" or "games list page 2". `pauseDb` holds the rate limit
// pause, separately from `db`, which is left out for replies that are too large to cache.
async function fetchPage({label, fetchImpl = globalThis.fetch, url, headers, db = null, pauseDb = db, now = new Date().toISOString(), cacheTtlMs = DEFAULT_CACHE_TTL_MS} = {}) {
  const cached = cachedPage(db, url, now, cacheTtlMs);
  if (cached) return {body: cached, fromCache: true};
  assertNotPaused(pauseDb);
  let response;
  try {
    response = await fetchWithTimeout(fetchImpl, url, {headers}, {timeoutMs: configuredTimeoutMs()});
  } catch (error) { throw noAnswer(label, error); }
  if (!response?.ok) throw await httpError(label, response, pauseDb);
  let body;
  try { body = await response.json(); } catch (error) {
    if (error instanceof SyntaxError) throw new SportyBetRequestError(`SportyBet ${label} did not return JSON`, {cause: error});
    throw noAnswer(label, error);
  }
  if (Number(body?.bizCode) !== 10000) {
    const rateLimited = isRateLimit(response, body);
    if (rateLimited) startPause(pauseDb);
    throw new SportyBetRequestError(`SportyBet ${label} returned bizCode ${body?.bizCode ?? 'unknown'}${providerMessage(body)}`, {rateLimited});
  }
  clearPause(pauseDb);
  cachePage(db, url, now, body, cacheTtlMs);
  return {body, fromCache: false};
}

function flattenEvents(body) {
  const tournaments = Array.isArray(body?.data?.tournaments) ? body.data.tournaments : [];
  return tournaments.flatMap(tournament => (Array.isArray(tournament?.events) ? tournament.events : []).map(event => ({
    ...event,
    tournamentName: tournament.name || null,
    categoryName: tournament.category?.name || null,
    tournamentId: tournament.id || null,
  })));
}

async function fetchSportyBetEvents({
  fetchImpl = globalThis.fetch,
  baseUrl = DEFAULT_BASE_URL,
  sportId,
  marketIds = [],
  country = DEFAULT_COUNTRY,
  operId = DEFAULT_OPER_ID,
  userAgent = DEFAULT_USER_AGENT,
  timelineHours = DEFAULT_TIMELINE_HOURS,
  pageSize = DEFAULT_PAGE_SIZE,
  maxPages = DEFAULT_MAX_PAGES,
  now = new Date().toISOString(),
  db = null,
} = {}) {
  if (!sportId) throw new Error('SportyBet sportId is required');
  const safePageSize = Math.min(100, positiveInteger(pageSize, DEFAULT_PAGE_SIZE));
  const safeMaxPages = Math.min(DEFAULT_MAX_PAGES, positiveInteger(maxPages, DEFAULT_MAX_PAGES));
  const timeline = Math.min(720, positiveInteger(timelineHours, DEFAULT_TIMELINE_HOURS));
  const headers = requestHeaders({country, operId, userAgent});
  const nowMs = Date.parse(now);
  const cacheBust = db && Number.isFinite(nowMs) ? Math.floor(nowMs / DEFAULT_CACHE_TTL_MS) * DEFAULT_CACHE_TTL_MS : Date.now();
  const events = [];
  let total = null;
  let requests = 0;
  let cacheHits = 0;
  for (let pageNum = 1; pageNum <= safeMaxPages; pageNum += 1) {
    const url = endpoint(baseUrl, {
      sportId,
      marketId: Array.isArray(marketIds) && marketIds.length ? marketIds.join(',') : undefined,
      pageSize: safePageSize,
      pageNum,
      timeline,
      _t: cacheBust,
    });
    let result;
    try {
      result = await fetchPage({label: `games list page ${pageNum}`, fetchImpl, url, headers, db, now});
    } catch (error) {
      if (error instanceof SportyBetRequestError) error.answeredBefore = requests;
      throw error;
    }
    if (result.fromCache) cacheHits += 1; else requests += 1;
    const pageEvents = flattenEvents(result.body);
    events.push(...pageEvents);
    const reported = Number(result.body?.data?.totalNum);
    if (Number.isFinite(reported)) total = reported;
    if (!pageEvents.length || (total !== null && events.length >= total)) break;
  }
  return {events, total: total ?? events.length, requests, cacheHits, timelineHours: timeline, pageSize: safePageSize};
}

async function fetchSportyBetEventMarkets({
  fetchImpl = globalThis.fetch,
  baseUrl = DEFAULT_BASE_URL,
  eventId,
  productId = 3,
  country = DEFAULT_COUNTRY,
  operId = DEFAULT_OPER_ID,
  userAgent = DEFAULT_USER_AGENT,
  now = new Date().toISOString(),
  db = null,
} = {}) {
  if (!eventId) throw new Error('SportyBet eventId is required');
  const url = eventEndpoint(baseUrl, eventId, productId);
  const result = await fetchPage({label: `event ${eventId}`, fetchImpl, url, headers: requestHeaders({country, operId, userAgent}), db: null, pauseDb: db, now});
  return {event: result.body?.data || null, requests: result.fromCache ? 0 : 1, cacheHits: result.fromCache ? 1 : 0};
}

module.exports = {
  DEFAULT_BASE_URL,
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_COUNTRY,
  DEFAULT_MAX_PAGES,
  DEFAULT_OPER_ID,
  DEFAULT_PAGE_SIZE,
  DEFAULT_TIMELINE_HOURS,
  DEFAULT_USER_AGENT,
  SportyBetRequestError,
  cacheKeyForUrl,
  endpoint,
  eventEndpoint,
  fetchSportyBetEventMarkets,
  fetchSportyBetEvents,
  flattenEvents,
  requestHeaders,
  validateBaseUrl,
};
