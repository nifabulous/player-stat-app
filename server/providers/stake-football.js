'use strict';

const {competitionId: lookupCompetitionId, normalizeSeason} = require('../football-normalize');

const MATCH_WINDOW_MS = 6 * 60 * 60 * 1000;

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizedName(value) {
  return String(value || '')
    .replace(/\s*\([a-z]{2,4}\)\s*$/i, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f'`’]/g, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const TEAM_ALIASES = new Map([
  ['man utd', 'manchester united'], ['man united', 'manchester united'],
  ['man city', 'manchester city'], ['nottm forest', 'nottingham forest'],
  ['din zagreb', 'dinamo zagreb'], ['gnk dinamo zagreb', 'dinamo zagreb'],
  ['h beer sheva', 'hapoel beer sheva'], ['hapoel beer sheva fc', 'hapoel beer sheva'],
  ['univ craiova', 'universitatea craiova'], ['cs universitatea craiova', 'universitatea craiova'],
  ['kups', 'kuopion palloseura'],
  ['inter escaldes', 'inter club de escaldes'],
  ['st truidense vv', 'st truiden'], ['st truidense', 'st truiden'], ['sint truidense', 'st truiden'],
  ['shakhtar d', 'shakhtar donetsk'],
  ['bodoe glimt', 'bodo glimt'],
  ['atl madrid', 'atletico madrid'],
  ['ferencvarosi budapest', 'ferencvaros'], ['ferencvarosi', 'ferencvaros'],
  ['union gilloise', 'royale union sg'], ['union sg', 'royale union sg'],
  ['lillestroem sk', 'lillestrom'], ['lillestroem', 'lillestrom'],
  ['heart of midlothian fc', 'hearts'], ['heart of midlothian', 'hearts'],
]);
const GENERIC_TEAM_TOKENS = new Set(['fc', 'afc', 'cf', 'sc', 'ac', 'city', 'united', 'utd', 'town', 'forest', 'club', 'nk', 'gnk', 'fk', 'sk', 'pfc', 'cs', 'rsc', 'nec', 'de']);

function teamTokens(value) {
  const normalized = TEAM_ALIASES.get(normalizedName(value)) || normalizedName(value);
  return new Set(normalized.split(' ').filter(Boolean));
}

function teamNamesMatch(left, right) {
  const a = TEAM_ALIASES.get(normalizedName(left)) || normalizedName(left);
  const b = TEAM_ALIASES.get(normalizedName(right)) || normalizedName(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const leftTokens = teamTokens(a);
  const rightTokens = teamTokens(b);
  const leftCore = new Set([...leftTokens].filter(token => !GENERIC_TEAM_TOKENS.has(token)));
  const rightCore = new Set([...rightTokens].filter(token => !GENERIC_TEAM_TOKENS.has(token)));
  if (!leftCore.size || !rightCore.size) return false;
  const subset = (small, large) => [...small].every(token => large.has(token));
  return subset(leftCore, rightCore) || subset(rightCore, leftCore);
}

function matchStart(match) {
  const value = match?.startsAt || match?.startTime || match?.scheduledAt || match?.startDate || match?.commenceTime || match?.date;
  if (typeof value === 'number' || /^\d+$/.test(String(value || ''))) {
    const parsed = Number(value);
    return new Date(parsed < 10 ** 12 ? parsed * 1000 : parsed).toISOString();
  }
  return Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

function competitorPair(match) {
  const competitors = Array.isArray(match?.competitors) ? match.competitors : [];
  let home = competitors.find(item => String(item?.role || item?.homeAway || item?.side || item?.position || '').toLowerCase() === 'home');
  let away = competitors.find(item => String(item?.role || item?.homeAway || item?.side || item?.position || '').toLowerCase() === 'away');
  if (!home || !away) {
    home = home || (match?.homeTeam || match?.home ? {name: match.homeTeam || match.home} : null);
    away = away || (match?.awayTeam || match?.away ? {name: match.awayTeam || match.away} : null);
  }
  if ((!home || !away) && competitors.length >= 2) [home, away] = [competitors[0], competitors[1]];
  const name = item => String(item?.name || item?.team?.name || item?.competitorName || item?.title || '').trim();
  return {home: {...(home || {}), name: name(home)}, away: {...(away || {}), name: name(away)}};
}

function offerList(match) {
  return Array.isArray(match?.offers) ? match.offers : Array.isArray(match?.markets) ? match.markets : [];
}

function selections(offer) {
  return Array.isArray(offer?.selections) ? offer.selections : Array.isArray(offer?.outcomes) ? offer.outcomes : [];
}

function offerName(offer) {
  return normalizedName(offer?.market || offer?.marketName || offer?.name || offer?.type);
}

function selectionName(selection) {
  return normalizedName(selection?.name || selection?.label || selection?.competitorName || selection?.outcome);
}

function selectionOdds(selection) {
  return number(selection?.decimalOdds ?? selection?.odds ?? selection?.price);
}

function lineValue(offer, selection) {
  return number(selection?.line ?? selection?.points ?? selection?.handicap ?? offer?.line ?? offer?.points ?? offer?.handicap);
}

function marketType(name) {
  if (/match winner|game winner|1x2|three way|winner/.test(name)) return '1x2';
  if (/total goals|goals over|match goals|game total|total\b/.test(name)) return 'ou25';
  if (/asian handicap|handicap|spread/.test(name)) return 'ah';
  return null;
}

function canonicalMatches(db, {competition, season}) {
  const competitionKey = lookupCompetitionId(competition);
  const normalized = normalizeSeason({source: 'flashscore', competitionId: competitionKey, label: season});
  return db.prepare(`SELECT m.id AS matchId, m.match_date AS matchDate, m.kickoff_time AS kickoffTime,
      h.name AS homeName, a.name AS awayName
    FROM football_matches m JOIN football_seasons s ON s.id = m.season_id
      JOIN football_teams h ON h.id = m.home_team_id JOIN football_teams a ON a.id = m.away_team_id
    WHERE s.competition_id = ? AND s.label = ?`).all(competitionKey, normalized.label);
}

const SHORT_LEAGUE_OVERRIDES = new Map([
  ['pro league', new Set(['belgian-pro-league', 'saudi-pro-league'])],
  ['premiership', new Set(['scottish-premiership'])],
  ['super league', new Set(['swiss-super-league', 'chinese-super-league'])],
  ['bundesliga', new Set(['bundesliga', 'austrian-bundesliga'])],
  ['serie a', new Set(['serie-a', 'brazilian-serie-a'])],
]);

function safeCompetitionId(name) {
  try {
    return lookupCompetitionId(name);
  } catch {
    return null;
  }
}

function tournamentCompatible(tournamentName, targetCompetition = null) {
  const targetText = String(targetCompetition || '').trim();
  const targetId = targetText ? safeCompetitionId(targetText) : null;
  if (targetText && !targetId) return false;
  const label = String(tournamentName || '').trim();
  if (!label) return true;
  if (/\bsrl\b|simulated|youth|u1[789]|u2[013]|women|feminino|femenino|reserves|amateur/i.test(label)) return false;
  if (!targetId) return true;
  const shared = SHORT_LEAGUE_OVERRIDES.get(normalizedName(label));
  if (shared) return shared.has(targetId);
  const labelId = safeCompetitionId(label);
  return labelId ? labelId === targetId : false;
}

function matchCanonical(match, games, {competition = null} = {}) {
  if (!tournamentCompatible(match?.tournamentName, competition)) return null;
  const startsAt = matchStart(match);
  const {home, away} = competitorPair(match);
  if (!startsAt || !home.name || !away.name) return null;
  const time = Date.parse(startsAt);
  const homeName = normalizedName(home.name);
  const awayName = normalizedName(away.name);
  return games.find(game => Math.abs(Date.parse(game.kickoffTime || `${game.matchDate}T12:00:00.000Z`) - time) <= MATCH_WINDOW_MS
    && teamNamesMatch(game.homeName, homeName) && teamNamesMatch(game.awayName, awayName)) || null;
}

function selectionSide(selection, homeName, awayName) {
  const name = selectionName(selection);
  const explicitSide = normalizedName(selection?.side || selection?.role || selection?.homeAway);
  if (explicitSide === 'home') return 'home';
  if (explicitSide === 'away') return 'away';
  if (/^draw$|^tie$|^x$/.test(name)) return 'draw';
  if (name === 'home') return 'home';
  if (name === 'away') return 'away';
  if (name && (teamNamesMatch(name, homeName) || name.includes(homeName) || homeName.includes(name))) return 'home';
  if (name && (teamNamesMatch(name, awayName) || name.includes(awayName) || awayName.includes(name))) return 'away';
  if (/^over/.test(name)) return 'over';
  if (/^under/.test(name)) return 'under';
  return null;
}

function normalizeStakeFootballMatches(matches, {db, competition = 'Premier League', season = '2026/27', capturedAt, provider = 'stake-sportsbook', bookmaker = 'stake', snapshot = 'pre_close', matchIds = null} = {}) {
  if (!db) throw new Error('db is required');
  if (!Number.isFinite(Date.parse(capturedAt))) throw new Error('capturedAt must be an ISO timestamp');
  if (!['pre_close', 'close'].includes(snapshot)) throw new Error('snapshot must be pre_close or close');
  const games = canonicalMatches(db, {competition, season});
  const wantedMatchIds = Array.isArray(matchIds) && matchIds.length ? new Set(matchIds.map(String)) : null;
  const odds = [];
  let matched = 0;
  let skipped = 0;
  for (const match of Array.isArray(matches) ? matches : []) {
    const game = matchCanonical(match, games, {competition});
    if (!game) { skipped++; continue; }
    if (wantedMatchIds && !wantedMatchIds.has(String(game.matchId))) { skipped++; continue; }
    const {home, away} = competitorPair(match);
    const homeName = normalizedName(home.name);
    const awayName = normalizedName(away.name);
    const byMarket = new Map();
    for (const offer of offerList(match)) {
      const market = marketType(offerName(offer));
      if (!market || String(offer?.status || '').toLowerCase() === 'suspended') continue;
      const line = lineValue(offer, {line: offer?.line});
      const entry = byMarket.get(`${market}|${market === 'ou25' ? (line ?? 2.5) : market === 'ah' ? line ?? '' : ''}`) || {
        matchId: game.matchId, source: provider, bookmaker, market, line: market === 'ou25' ? (line ?? 2.5) : line ?? null,
        priceHome: null, priceDraw: null, priceAway: null, priceOver: null, priceUnder: null,
      };
      for (const selection of selections(offer)) {
        const oddsValue = selectionOdds(selection);
        if (selection?.available === false || oddsValue === null || oddsValue <= 1) continue;
        const side = selectionSide(selection, homeName, awayName);
        if (market === '1x2' && side === 'home') entry.priceHome = oddsValue;
        if (market === '1x2' && side === 'draw') entry.priceDraw = oddsValue;
        if (market === '1x2' && side === 'away') entry.priceAway = oddsValue;
        if (market === 'ou25' && side === 'over') entry.priceOver = oddsValue;
        if (market === 'ou25' && side === 'under') entry.priceUnder = oddsValue;
        if (market === 'ah' && side === 'home') entry.priceHome = oddsValue;
        if (market === 'ah' && side === 'away') entry.priceAway = oddsValue;
      }
      byMarket.set(`${market}|${market === 'ou25' ? (line ?? 2.5) : market === 'ah' ? line ?? '' : ''}`, entry);
    }
    const rows = [...byMarket.values()].filter(row => row.priceHome !== null || row.priceDraw !== null || row.priceAway !== null || row.priceOver !== null || row.priceUnder !== null);
    if (!rows.length) { skipped++; continue; }
    matched++;
    odds.push(...rows);
  }
  return {provider, bookmaker, snapshot, capturedAt: new Date(capturedAt).toISOString(), odds, matched, skipped};
}

function importStakeFootballOdds(db, normalized) {
  const insert = db.prepare(`INSERT INTO football_match_odds
    (match_id, source, bookmaker, market, snapshot, line, price_home, price_draw, price_away, price_over, price_under, captured_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(match_id, source, bookmaker, market, snapshot) DO UPDATE SET line = excluded.line,
      price_home = excluded.price_home, price_draw = excluded.price_draw, price_away = excluded.price_away,
      price_over = excluded.price_over, price_under = excluded.price_under, captured_at = excluded.captured_at`);
  for (const row of normalized.odds) insert.run(row.matchId, row.source, row.bookmaker, row.market, normalized.snapshot,
    row.line, row.priceHome, row.priceDraw, row.priceAway, row.priceOver, row.priceUnder, normalized.capturedAt);
  return normalized.odds.length;
}

module.exports = {canonicalMatches, matchCanonical, normalizeStakeFootballMatches, importStakeFootballOdds, matchStart, competitorPair, teamNamesMatch};
