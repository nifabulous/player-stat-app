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
const DEFAULT_MARKET_IDS = ['1', '18', '10', '29'];
const EXTRA_MARKET_IDS = Object.freeze([
  '1', '10', '14', '16', '18', '19', '20', '29', '41', '45', '1191', '136', '139', '162', '165', '166',
  '770', '775', '776', '777', '778', '780', '800063', '800064', '800065', '800289', '800291', '800296',
  '900300', '900301', '900304', '900305', '900622', '900623', '900624',
]);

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

async function fetchPage({fetchImpl = globalThis.fetch, url, headers, db = null, pauseDb = db, now = new Date().toISOString(), cacheTtlMs = DEFAULT_CACHE_TTL_MS} = {}) {
  const cached = cachedPage(db, url, now, cacheTtlMs);
  if (cached) return {body: cached, fromCache: true};
  assertNotPaused(pauseDb);
  const response = await fetchWithTimeout(fetchImpl, url, {headers}, {timeoutMs: configuredTimeoutMs()});
  if (!response?.ok) {
    let errorBody = null;
    try { errorBody = await response.json(); } catch { /* An error page has no SportyBet code to check. */ }
    const rateLimited = isRateLimit(response, errorBody);
    if (rateLimited) startPause(pauseDb);
    throw new SportyBetRequestError(`SportyBet football feed returned HTTP ${response?.status || 'error'}`, {rateLimited});
  }
  let body;
  try { body = await response.json(); } catch { throw new Error('SportyBet football feed did not return JSON'); }
  if (Number(body?.bizCode) !== 10000) {
    const detail = body?.message ? ` (${String(body.message).trim()})` : '';
    const rateLimited = isRateLimit(response, body);
    if (rateLimited) startPause(pauseDb);
    throw new SportyBetRequestError(`SportyBet football feed returned bizCode ${body?.bizCode ?? 'unknown'}${detail}`, {rateLimited});
  }
  clearPause(pauseDb);
  cachePage(db, url, now, body);
  return {body, fromCache: false};
}

function flattenEvents(body) {
  const tournaments = Array.isArray(body?.data?.tournaments) ? body.data.tournaments : [];
  return tournaments.flatMap(tournament => (Array.isArray(tournament?.events) ? tournament.events : []).map(event => ({
    ...event,
    tournamentName: tournament.name || null,
    categoryName: tournament.category?.name || event.sport?.category?.name || null,
    tournamentId: tournament.id || null,
  })));
}

async function fetchSportyBetFootballEvents({
  fetchImpl = globalThis.fetch,
  baseUrl = DEFAULT_BASE_URL,
  country = DEFAULT_COUNTRY,
  operId = DEFAULT_OPER_ID,
  userAgent = DEFAULT_USER_AGENT,
  timelineHours = DEFAULT_TIMELINE_HOURS,
  pageSize = DEFAULT_PAGE_SIZE,
  maxPages = DEFAULT_MAX_PAGES,
  marketIds = DEFAULT_MARKET_IDS,
  now = new Date().toISOString(),
  db = null,
} = {}) {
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
      sportId: 'sr:sport:1', marketId: Array.isArray(marketIds) ? marketIds.join(',') : String(marketIds || DEFAULT_MARKET_IDS.join(',')),
      pageSize: safePageSize, pageNum, timeline, _t: cacheBust,
    });
    const result = await fetchPage({fetchImpl, url, headers, db, now});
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
  cacheDetails = false,
} = {}) {
  if (!eventId) throw new Error('SportyBet eventId is required');
  const url = eventEndpoint(baseUrl, eventId, productId);
  // Event-detail payloads contain every player/market outcome and can be much
  // larger than the compact upcoming-events feed. Keep them out of api_cache
  // by default; callers can still share them within one capture via detailCache.
  const result = await fetchPage({fetchImpl, url, headers: requestHeaders({country, operId, userAgent}), db: cacheDetails ? db : null, pauseDb: db, now});
  return {event: result.body?.data || null, requests: result.fromCache ? 0 : 1, cacheHits: result.fromCache ? 1 : 0};
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function marketLine(market) {
  const specifier = String(market?.specifier || '');
  const match = specifier.match(/(?:^|&)total=([^&]+)/i);
  return match ? number(decodeURIComponent(match[1])) : null;
}

function normalizeSportyBetEvents(events, {totalLine = 2.5} = {}) {
  const line = number(totalLine);
  return (Array.isArray(events) ? events : []).map(event => ({
    eventId: event.eventId,
    startsAt: event.estimateStartTime,
    homeTeam: event.homeTeamName,
    awayTeam: event.awayTeamName,
    tournamentName: event.tournamentName || null,
    categoryName: event.categoryName || null,
    markets: (Array.isArray(event.markets) ? event.markets : [])
      .filter(market => String(market?.id) === '1' || (String(market?.id) === '18' && marketLine(market) !== null && Math.abs(marketLine(market) - line) < 0.001))
      .map(market => ({
        name: String(market?.id) === '1' ? '1X2' : 'Total Goals',
        line: String(market?.id) === '18' ? marketLine(market) : null,
        status: market?.status,
        outcomes: (Array.isArray(market?.outcomes) ? market.outcomes : []).map(outcome => ({
          ...outcome,
          name: outcome?.name || outcome?.desc || outcome?.label || null,
        })),
      })),
  }));
}

function parseSpecifierNumber(specifier, key) {
  const match = String(specifier || '').match(new RegExp(`(?:^|&)${key}=([^&]+)`, 'i'));
  if (!match) return null;
  const parsed = Number(decodeURIComponent(match[1]));
  return Number.isFinite(parsed) ? parsed : null;
}

const EXTRA_MARKET_NAMES = Object.freeze({
  '1': 'result', '10': 'double_chance', '14': 'handicap_3way', '16': 'handicap', '18': 'total_goals', '19': 'home_goals_total',
  '20': 'away_goals_total', '29': 'btts', '41': 'correct_score', '45': 'correct_score',
  '1191': 'player_carded', '136': 'cards_result', '139': 'cards_total', '162': 'corners_result', '165': 'corners_handicap', '166': 'corners_total',
  '770': 'player_assists', '775': 'player_goals', '776': 'player_shots', '777': 'player_shots_on_goal', '778': 'player_passes', '780': 'player_tackles',
  '800063': 'cards_total', '800064': 'cards_first_half', '800065': 'cards_second_half', '800289': 'player_score_or_assist',
  '800291': 'player_fouls', '800296': 'player_carded', '900300': 'home_corners_total', '900301': 'away_corners_total',
  '900304': 'home_cards_total', '900305': 'away_cards_total',
  // Goal kicks over/under, quoted by SportyBet at match and team level only (no player market exists).
  '900622': 'goal_kicks_total', '900623': 'home_goal_kicks_total', '900624': 'away_goal_kicks_total',
});

function playerKey(outcome, market) {
  const source = `${outcome?.id || ''}|${market?.specifier || ''}`;
  const match = source.match(/playerprops:\d+:(\d+)/i);
  return match ? match[1] : '';
}

function quoteEntity(market, outcome, event) {
  const marketId = String(market?.id || '');
  const isPlayer = EXTRA_MARKET_NAMES[marketId]?.startsWith('player_');
  if (isPlayer) return {entityType: 'player', entityKey: playerKey(outcome, market), entityName: outcome?.playerName || null};
  if (marketId === '900300' || marketId === '900304' || marketId === '900623') return {entityType: 'team', entityKey: 'home', entityName: event?.homeTeamName || null};
  if (marketId === '900301' || marketId === '900305' || marketId === '900624') return {entityType: 'team', entityKey: 'away', entityName: event?.awayTeamName || null};
  return {entityType: 'match', entityKey: '', entityName: null};
}

function outcomeLine(outcome, selection) {
  for (const value of [outcome?.line, outcome?.points, outcome?.threshold, outcome?.playerScore]) {
    const direct = number(value);
    if (direct !== null) return direct;
    const match = String(value || '').trim().match(/^(\d+(?:\.\d+)?)\+?$/);
    if (match) return number(match[1]);
  }
  const match = String(selection || '').match(/(?:^|\s)(\d+(?:\.\d+)?)\+?$/);
  return match ? number(match[1]) : null;
}

function normalizeSportyBetMarketQuotes(event, {marketIds = EXTRA_MARKET_IDS} = {}) {
  const wanted = new Set((Array.isArray(marketIds) ? marketIds : EXTRA_MARKET_IDS).map(String));
  const quotes = [];
  for (const market of Array.isArray(event?.markets) ? event.markets : []) {
    const marketId = String(market?.id || '');
    const marketName = EXTRA_MARKET_NAMES[marketId];
    if (!marketName || !wanted.has(marketId)) continue;
    const entityFallback = quoteEntity(market, null, event);
    for (const outcome of Array.isArray(market?.outcomes) ? market.outcomes : []) {
      const odds = number(outcome?.odds ?? outcome?.price);
      if (outcome?.isActive === 0 || odds === null || odds <= 1) continue;
      const entity = quoteEntity(market, outcome, event);
      const selection = String(outcome?.desc || outcome?.name || outcome?.label || outcome?.playerScore || '').trim();
      const line = parseSpecifierNumber(market?.specifier, 'total')
        ?? parseSpecifierNumber(market?.specifier, 'hcp')
        ?? parseSpecifierNumber(market?.specifier, 'handicap')
        ?? outcomeLine(outcome, selection);
      const quoteKey = [marketId, market?.specifier || '', entity.entityType, entity.entityKey, selection, outcome?.id || ''].join('|');
      quotes.push({
        market: marketName, line, selection, odds, entityType: entity.entityType || entityFallback.entityType,
        entityKey: entity.entityKey || entityFallback.entityKey, entityName: entity.entityName || entityFallback.entityName,
        specifier: market?.specifier || null, sourceMarketId: marketId, sourceOutcomeId: String(outcome?.id || ''),
        sourceEventId: event?.eventId || null, quoteKey, payload: outcome,
      });
    }
  }
  return quotes;
}

module.exports = {DEFAULT_BASE_URL, DEFAULT_CACHE_TTL_MS, DEFAULT_COUNTRY, DEFAULT_MARKET_IDS, DEFAULT_MAX_PAGES,
  DEFAULT_OPER_ID, DEFAULT_PAGE_SIZE, DEFAULT_TIMELINE_HOURS, DEFAULT_USER_AGENT, EXTRA_MARKET_IDS, endpoint, eventEndpoint,
  fetchSportyBetEventMarkets, fetchSportyBetFootballEvents, flattenEvents, marketLine, normalizeSportyBetEvents,
  normalizeSportyBetMarketQuotes, requestHeaders, validateBaseUrl};
