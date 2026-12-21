'use strict';

const common = require('./sportybet-common');

const SPORT_ID = 'sr:sport:2';
const DEFAULT_MARKET_IDS = Object.freeze(['1', '18', '219']);
const VERIFIED_FULL_GAME_TOTAL_IDS = new Set(['18', '225']);
const EXCLUDED_GAME_TOTAL_TEXT = /highest|lowest|quarter|half|race|margin|consecutive|odd\s*\/\s*even|home|away|team|player|3-?point|three|assist|rebound|steal|block|turnover|foul/i;

function number(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseSpecifierNumber(specifier, key) {
  const match = String(specifier || '').match(new RegExp(`(?:^|&)${key}=([^&]+)`, 'i'));
  if (!match) return null;
  const parsed = Number(decodeURIComponent(match[1]));
  return Number.isFinite(parsed) ? parsed : null;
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

function periodForMarket(market) {
  const text = `${market?.name || ''} ${market?.desc || ''} ${market?.marketName || ''} ${market?.specifier || ''}`.toLowerCase();
  if (/1st\s*(?:half|h)|first\s*half/.test(text)) return 'h1';
  if (/2nd\s*(?:half|h)|second\s*half/.test(text)) return 'h2';
  for (let quarter = 1; quarter <= 4; quarter += 1) {
    const ordinal = quarter === 1 ? '1st' : quarter === 2 ? '2nd' : quarter === 3 ? '3rd' : '4th';
    if (new RegExp(`${ordinal}\\s*quarter|q${quarter}\\b`).test(text)) return `q${quarter}`;
  }
  if (/regular\s*time|regulation/.test(text)) return 'ft_regulation';
  return 'ft';
}

function includesOvertime(market, period = null) {
  const text = `${market?.name || ''} ${market?.desc || ''} ${market?.marketName || ''}`.toLowerCase();
  if (/incl(?:uding)?\.?\s*(?:overtime|ot)|overtime\s*included/.test(text)) return true;
  if (/regular\s*time|regulation/.test(text) || period === 'ft_regulation') return false;
  if (period === 'h1' || /^q[1-4]$/.test(String(period || ''))) return false;
  return null;
}

function teamSide(market, event) {
  const text = `${market?.name || ''} ${market?.desc || ''} ${market?.marketName || ''}`.toLowerCase();
  const home = String(event?.homeTeamName || '').toLowerCase();
  const away = String(event?.awayTeamName || '').toLowerCase();
  if (/home\s*(?:team)?\s*(?:over|under|total)|\bhome\b/.test(text) || (home && text.includes(home))) return 'home';
  if (/away\s*(?:team)?\s*(?:over|under|total)|\baway\b/.test(text) || (away && text.includes(away))) return 'away';
  return null;
}

function marketKey(period, overtime, side) {
  const base = side ? 'team_points' : 'points';
  if (period === 'ft') return overtime === false ? `${base}_regulation` : base;
  if (period === 'ft_regulation') return `${base}_regulation`;
  return `${base}_${period}${overtime ? '_ot' : ''}`;
}

function selectionSide(outcome) {
  const text = String(outcome?.desc || outcome?.name || outcome?.label || '').trim().toLowerCase();
  if (text.startsWith('over') || text === 'o') return 'over';
  if (text.startsWith('under') || text === 'u') return 'under';
  return null;
}

function inactiveOutcome(outcome) {
  if (outcome?.isActive === false || outcome?.isActive === 0) return true;
  const status = String(outcome?.isActive ?? outcome?.status ?? '').trim().toLowerCase();
  return ['0', 'false', 'inactive', 'closed', 'suspended'].includes(status);
}

function normalizeSportyBetBasketballMarketQuotes(event) {
  const quotes = [];
  for (const market of Array.isArray(event?.markets) ? event.markets : []) {
    const marketId = String(market?.id || '').trim();
    const text = `${market?.name || ''} ${market?.desc || ''} ${market?.marketName || ''}`.toLowerCase();
    const looksLikeTotal = VERIFIED_FULL_GAME_TOTAL_IDS.has(marketId)
      || /over\s*\/\s*under|over.?under|total\s*points/.test(text);
    if (!looksLikeTotal) continue;
    const period = periodForMarket(market);
    const overtime = includesOvertime(market, period);
    const side = teamSide(market, event);
    // Reject unverified full-game total market IDs and special/sub-period
    // totals so they can never pollute `points` (full-game total).
    if (!side && period === 'ft' && !VERIFIED_FULL_GAME_TOTAL_IDS.has(marketId)) {
      if (EXCLUDED_GAME_TOTAL_TEXT.test(text) || marketId !== '') continue;
    }
    const entityType = side ? 'team' : 'match';
    const entityKey = side || '';
    const marketKeyValue = marketKey(period, overtime, side);
    for (const outcome of Array.isArray(market?.outcomes) ? market.outcomes : []) {
      const odds = number(outcome?.odds ?? outcome?.price);
      const selection = selectionSide(outcome);
      if (inactiveOutcome(outcome) || odds === null || odds <= 1 || !selection) continue;
      const label = String(outcome?.desc || outcome?.name || outcome?.label || '').trim();
      const line = parseSpecifierNumber(market?.specifier, 'total') ?? outcomeLine(outcome, label);
      if (line === null) continue;
      const quoteKey = [market?.id || '', market?.specifier || '', marketKeyValue, entityKey, line, selection, outcome?.id || ''].join('|');
      quotes.push({
        market: marketKeyValue,
        period,
        includesOvertime: overtime,
        selection,
        line,
        odds,
        entityType,
        entityKey,
        entityName: side === 'home' ? event?.homeTeamName || null : side === 'away' ? event?.awayTeamName || null : null,
        specifier: market?.specifier || null,
        sourceMarketId: String(market?.id || ''),
        sourceOutcomeId: String(outcome?.id || ''),
        sourceEventId: event?.eventId || null,
        quoteKey,
        payload: outcome,
      });
    }
  }
  return quotes;
}

async function fetchSportyBetBasketballEvents(options = {}) {
  return common.fetchSportyBetEvents({
    ...options,
    sportId: SPORT_ID,
    marketIds: options.marketIds || DEFAULT_MARKET_IDS,
    baseUrl: options.baseUrl || common.DEFAULT_BASE_URL,
    country: options.country || common.DEFAULT_COUNTRY,
    operId: options.operId || common.DEFAULT_OPER_ID,
  });
}

async function fetchSportyBetBasketballEventMarkets(options = {}) {
  return common.fetchSportyBetEventMarkets({
    ...options,
    baseUrl: options.baseUrl || common.DEFAULT_BASE_URL,
    country: options.country || common.DEFAULT_COUNTRY,
    operId: options.operId || common.DEFAULT_OPER_ID,
  });
}

module.exports = {
  DEFAULT_BASE_URL: common.DEFAULT_BASE_URL,
  DEFAULT_MARKET_IDS,
  VERIFIED_FULL_GAME_TOTAL_IDS,
  SPORT_ID,
  fetchSportyBetBasketballEventMarkets,
  fetchSportyBetBasketballEvents,
  includesOvertime,
  inactiveOutcome,
  marketKey,
  normalizeSportyBetBasketballMarketQuotes,
  outcomeLine,
  periodForMarket,
  requestHeaders: common.requestHeaders,
  teamSide,
  validateBaseUrl: common.validateBaseUrl,
};
