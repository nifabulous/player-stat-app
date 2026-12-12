'use strict';

const {fetchWithTimeout} = require('./fetch-utils');

const DEFAULT_BASE_URL = 'https://api.the-odds-api.com/v4/sports/basketball_nba/odds';

function decimal(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 1 ? number : null;
}

function toDecimalOdds(value, format = 'decimal') {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  if (String(format).toLowerCase() === 'american') {
    if (number === 0) return null;
    return number > 0 ? 1 + number / 100 : 1 + 100 / Math.abs(number);
  }
  return decimal(number);
}

function validateUrl(value, label = 'baseUrl') {
  let url;
  try { url = new URL(String(value || DEFAULT_BASE_URL)); } catch { throw new Error(`${label} must be a valid HTTPS URL`); }
  if (url.protocol !== 'https:') throw new Error(`${label} must use HTTPS`);
  return url;
}

function normalizedName(value) {
  return String(value || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/^la clippers$/, 'los angeles clippers');
}

function gameRows(db, season) {
  return db.prepare(`SELECT g.id AS gameId, g.scheduled_at AS scheduledAt,
      g.home_team_id AS homeTeamId, home.name AS homeTeamName,
      g.away_team_id AS awayTeamId, away.name AS awayTeamName
    FROM games g JOIN canonical_teams home ON home.id = g.home_team_id
      JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
    ORDER BY g.scheduled_at`).all(season);
}

function matchGame(event, games, {windowMs = 6 * 60 * 60 * 1000} = {}) {
  const home = normalizedName(event?.home_team);
  const away = normalizedName(event?.away_team);
  const start = Date.parse(event?.commence_time);
  if (!home || !away || !Number.isFinite(start)) return null;
  return games.find(game => Math.abs(Date.parse(game.scheduledAt) - start) <= windowMs
    && normalizedName(game.homeTeamName) === home && normalizedName(game.awayTeamName) === away) || null;
}

function firstH2H(event) {
  const books = Array.isArray(event?.bookmakers) ? [...event.bookmakers].sort((a, b) => String(a?.key || '').localeCompare(String(b?.key || ''))) : [];
  for (const bookmaker of books) {
    const market = (bookmaker?.markets || []).find(item => String(item?.key || '').toLowerCase() === 'h2h');
    if (Array.isArray(market?.outcomes) && market.outcomes.length) return market.outcomes;
  }
  return [];
}

function normalizeOddsApiEvents(events, {db, season, capturedAt, provider = 'odds-api'} = {}) {
  if (!db) throw new Error('db is required');
  const games = gameRows(db, season);
  const rows = [];
  let matched = 0;
  let skipped = 0;
  for (const event of Array.isArray(events) ? events : []) {
    const game = matchGame(event, games);
    const outcomes = firstH2H(event);
    if (!game || outcomes.length < 2) { skipped++; continue; }
    const byTeam = new Map([[normalizedName(event.home_team), {teamId: game.homeTeamId, selection: 'home'}],
      [normalizedName(event.away_team), {teamId: game.awayTeamId, selection: 'away'}]]);
    const eventRows = [];
    for (const outcome of outcomes) {
      const team = byTeam.get(normalizedName(outcome?.name));
      const odds = toDecimalOdds(outcome?.price, event?.oddsFormat || 'decimal');
      if (!team || odds === null) continue;
      eventRows.push({gameId: game.gameId, teamId: team.teamId, market: 'moneyline', selection: team.selection,
        line: null, odds, sourceUrl: null});
    }
    if (eventRows.length < 2) { skipped++; continue; }
    matched++;
    rows.push(...eventRows);
  }
  return {provider, capturedAt, rows, matched, skipped};
}

async function fetchOddsApiSnapshot({apiKey, baseUrl = DEFAULT_BASE_URL, fetchImpl = globalThis.fetch, now = new Date().toISOString()} = {}) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('The Odds API key is required');
  const url = validateUrl(baseUrl);
  url.searchParams.set('regions', 'us');
  url.searchParams.set('markets', 'h2h');
  url.searchParams.set('oddsFormat', 'decimal');
  const response = await fetchWithTimeout(fetchImpl, url, {headers: {'x-api-key': key, accept: 'application/json'}});
  if (!response?.ok) throw new Error(`The Odds API returned HTTP ${response?.status || 'error'}`);
  const body = await response.json();
  const remaining = Number(response.headers?.get?.('x-requests-remaining'));
  return {events: Array.isArray(body) ? body : [], capturedAt: new Date(now).toISOString(),
    remaining: Number.isFinite(remaining) ? remaining : null};
}

module.exports = {gameRows, matchGame, DEFAULT_BASE_URL, fetchOddsApiSnapshot, normalizeOddsApiEvents, toDecimalOdds};
