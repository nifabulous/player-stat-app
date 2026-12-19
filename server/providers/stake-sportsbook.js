'use strict';

const {fetchWithTimeout} = require('./fetch-utils');

const DEFAULT_BASE_URL = 'https://sportsbook-api.stake.com';
const DEFAULT_LANGUAGE = 'en';
const CATALOG_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
const MATCH_CACHE_MS = 2 * 60 * 1000;
const STALE_CACHE_GRACE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 250;
const DEFAULT_RETRY_MAX_MS = 2_000;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60 * 60 * 1000;

function validateUrl(value, label = 'baseUrl') {
  let url;
  try { url = new URL(String(value || DEFAULT_BASE_URL)); } catch { throw new Error(`${label} must be a valid HTTPS URL`); }
  if (url.protocol !== 'https:') throw new Error(`${label} must use HTTPS`);
  return url;
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizedName(value) {
  return String(value || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/^la clippers$/, 'los angeles clippers');
}

function arrayFrom(body, key) {
  if (Array.isArray(body)) return body;
  return Array.isArray(body?.[key]) ? body[key] : Array.isArray(body?.data) ? body.data : [];
}

function chooseNamed(items, names, fallbackPattern) {
  const wanted = names.map(normalizedName);
  return items.find(item => wanted.includes(normalizedName(item?.id)) || wanted.includes(normalizedName(item?.name))
    || fallbackPattern.test(`${item?.id || ''} ${item?.name || ''} ${item?.path || ''}`)) || null;
}

function endpoint(baseUrl, path, query = {}) {
  const url = validateUrl(baseUrl);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/${String(path).replace(/^\//, '')}`;
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  return url;
}

async function getJson({fetchImpl, url, apiKey, accessToken, cache = null, cacheTtlMs = 0, now = new Date().toISOString(),
  maxAttempts = DEFAULT_MAX_ATTEMPTS, retryBaseDelayMs = DEFAULT_RETRY_BASE_MS,
  retryMaxDelayMs = DEFAULT_RETRY_MAX_MS, sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms)),
  rateLimitKey = 'stake-sportsbook', rateLimitCooldownMs = DEFAULT_RATE_LIMIT_COOLDOWN_MS}) {
  const activeCooldown = cache?.getCooldown?.(rateLimitKey, now);
  if (activeCooldown?.until && Date.parse(activeCooldown.until) > Date.parse(now)) {
    const seconds = Math.max(1, Math.ceil((Date.parse(activeCooldown.until) - Date.parse(now)) / 1000));
    throw new Error(`Stake Sportsbook API rate-limit cooldown active; retry after ${seconds} seconds`);
  }
  const cacheKey = String(url);
  const cached = cacheTtlMs > 0 ? cache?.get?.(cacheKey, cacheTtlMs, now) : null;
  if (cached) return {body: cached.body, cacheControl: cached.cacheControl || null, remaining: null, fromCache: true};
  const headers = {'accept': 'application/json'};
  if (String(accessToken || '').trim()) headers['x-access-token'] = String(accessToken).trim();
  else if (String(apiKey || '').trim()) headers['X-API-Key'] = String(apiKey).trim();
  const attempts = Number.isSafeInteger(Number(maxAttempts)) && Number(maxAttempts) > 0 ? Math.min(5, Number(maxAttempts)) : DEFAULT_MAX_ATTEMPTS;
  let response = null;
  let retryAfter = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    response = await fetchWithTimeout(fetchImpl, url, {headers});
    if (response?.ok || response?.status !== 429 || attempt === attempts) break;
    retryAfter = response.headers?.get?.('retry-after') || null;
    const retrySeconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : null;
    const exponentialMs = Number(retryBaseDelayMs) * (2 ** (attempt - 1));
    const waitMs = Math.min(Number(retryMaxDelayMs) > 0 ? Number(retryMaxDelayMs) : DEFAULT_RETRY_MAX_MS,
      retrySeconds === null ? exponentialMs : retrySeconds * 1000);
    await sleepImpl(Math.max(0, waitMs));
  }
  if (!response?.ok) {
    if (response?.status === 429) {
      const retryHeader = response.headers?.get?.('retry-after') || null;
      const resetHeader = response.headers?.get?.('x-ratelimit-reset') || null;
      const nowMs = Date.parse(now);
      const retryMs = retryHeader && /^\d+(?:\.\d+)?$/.test(retryHeader)
        ? Number(retryHeader) * 1000
        : retryHeader && Number.isFinite(Date.parse(retryHeader))
          ? Math.max(0, Date.parse(retryHeader) - nowMs)
          : resetHeader && /^\d+$/.test(resetHeader)
            ? Math.max(0, Number(resetHeader) * 1000 - nowMs)
            : Number(rateLimitCooldownMs) > 0 ? Number(rateLimitCooldownMs) : DEFAULT_RATE_LIMIT_COOLDOWN_MS;
      const cooldownUntil = new Date(nowMs + retryMs).toISOString();
      cache?.setCooldown?.(rateLimitKey, {until: cooldownUntil, retryAfter: retryHeader, reset: resetHeader});
      const stale = cacheTtlMs > 0 ? cache?.get?.(cacheKey, cacheTtlMs + STALE_CACHE_GRACE_MS, now) : null;
      if (stale) return {body: stale.body, cacheControl: stale.cacheControl || null, remaining: null, fromCache: true, stale: true};
      const hint = retryAfter && /^\d+$/.test(retryAfter) ? `; retry after ${retryAfter} seconds` : '';
      throw new Error(`Stake Sportsbook API rate limit reached${hint}`);
    }
    throw new Error(`Stake Sportsbook API returned HTTP ${response?.status || 'error'}`);
  }
  const result = {body: await response.json(), cacheControl: response.headers?.get?.('cache-control') || null,
    remaining: response.headers?.get?.('x-ratelimit-remaining') || null, fromCache: false};
  if (cacheTtlMs > 0) cache?.set?.(cacheKey, {body: result.body, cacheControl: result.cacheControl, fetchedAt: now});
  return result;
}

function responseMeta(result) {
  return {cacheControl: result.cacheControl || null, remaining: result.remaining === null ? null : Number(result.remaining)};
}

async function fetchStakeMatches({apiKey = '', accessToken = '', baseUrl = DEFAULT_BASE_URL, language = DEFAULT_LANGUAGE, sport = 'basketball', sportId = null,
  freshMatchPrices = false, tournamentId = null, tournamentName = null, fetchImpl = globalThis.fetch, limit = 30, offset = 0, cache = null, now = new Date().toISOString(),
  maxAttempts = DEFAULT_MAX_ATTEMPTS, retryBaseDelayMs = DEFAULT_RETRY_BASE_MS,
  retryMaxDelayMs = DEFAULT_RETRY_MAX_MS, sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms)),
  rateLimitKey = 'stake-sportsbook', rateLimitCooldownMs = DEFAULT_RATE_LIMIT_COOLDOWN_MS} = {}) {
  const safeLimit = Math.max(1, Math.min(30, Math.floor(Number(limit) || 30)));
  if (safeLimit !== Number(limit) && Number(limit)) throw new Error('Stake match limit must be between 1 and 30');
  let requests = 0;
  let cacheHits = 0;
  const request = async (url, cacheTtlMs) => {
    const result = await getJson({fetchImpl, apiKey, accessToken, url, cache, cacheTtlMs, now, maxAttempts, retryBaseDelayMs, retryMaxDelayMs, sleepImpl, rateLimitKey, rateLimitCooldownMs});
    if (result.fromCache) cacheHits++;
    else requests++;
    return result;
  };
  const sportsResult = await request(endpoint(baseUrl, `/${language}/sports`, {limit: 30, offset: 0}), CATALOG_CACHE_MS);
  const sports = arrayFrom(sportsResult.body, 'data');
  const sportKind = String(sport || 'basketball').toLowerCase();
  const sportNames = sportKind === 'football' || sportKind === 'soccer' ? ['football', 'soccer'] : ['basketball', 'basketball-nba'];
  const sportPattern = sportKind === 'football' || sportKind === 'soccer' ? /football|soccer/i : /basketball/i;
  const selectedSport = sportId ? sports.find(item => String(item?.id) === String(sportId)) : chooseNamed(sports, sportNames, sportPattern);
  if (!selectedSport?.id) throw new Error(`Stake Sportsbook API did not return a ${sportKind} sport`);
  const tournamentsResult = await request(endpoint(baseUrl, `/${language}/sports/${encodeURIComponent(selectedSport.id)}/tournaments`, {limit: 30, offset: 0}), CATALOG_CACHE_MS);
  const tournaments = arrayFrom(tournamentsResult.body, 'data');
  const defaultTournamentNames = sportKind === 'football' || sportKind === 'soccer' ? ['premier league', 'english premier league', 'epl'] : ['nba', 'national basketball association'];
  const defaultTournamentPattern = sportKind === 'football' || sportKind === 'soccer' ? /premier league|\bepl\b/i : /(^|[^a-z])nba([^a-z]|$)|national basketball association/i;
  const tournament = tournamentId
    ? tournaments.find(item => String(item?.id) === String(tournamentId))
    : chooseNamed(tournaments, tournamentName ? [tournamentName] : defaultTournamentNames, tournamentName ? new RegExp(String(tournamentName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : defaultTournamentPattern);
  if (!tournament?.id) throw new Error(`Stake Sportsbook API did not return a ${sportKind} tournament`);
  const matchesResult = await request(endpoint(baseUrl, `/${language}/sports/${encodeURIComponent(selectedSport.id)}/tournaments/${encodeURIComponent(tournament.id)}/matches`, {limit: safeLimit, offset}), freshMatchPrices ? 0 : MATCH_CACHE_MS);
  return {sport: selectedSport, tournament, matches: arrayFrom(matchesResult.body, 'data'), pagination: matchesResult.body?.pagination || null,
    meta: {requests, cacheHits, ...responseMeta(matchesResult)}};
}

function competitorPair(match) {
  const competitors = Array.isArray(match?.competitors) ? match.competitors : [];
  let home = competitors.find(item => String(item?.role || item?.homeAway || item?.side || item?.position || '').toLowerCase() === 'home');
  let away = competitors.find(item => String(item?.role || item?.homeAway || item?.side || item?.position || '').toLowerCase() === 'away');
  if (!home || !away) {
    const names = [match?.homeTeam, match?.awayTeam, match?.home, match?.away];
    home = home || (names[0] ? {name: names[0]} : null);
    away = away || (names[1] ? {name: names[1]} : null);
  }
  if ((!home || !away) && competitors.length >= 2) [home, away] = [competitors[0], competitors[1]];
  const name = item => String(item?.name || item?.team?.name || item?.competitorName || item?.title || '').trim();
  return {home: {...(home || {}), name: name(home)}, away: {...(away || {}), name: name(away)}};
}

function matchStart(match) {
  const value = match?.startsAt || match?.startTime || match?.scheduledAt || match?.startDate || match?.commenceTime || match?.date;
  if (typeof value === 'number' || /^\d+$/.test(String(value || ''))) {
    const numberValue = Number(value);
    return new Date(numberValue < 10 ** 12 ? numberValue * 1000 : numberValue).toISOString();
  }
  return Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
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

function matchGame(match, games, {windowMs = 6 * 60 * 60 * 1000} = {}) {
  const {home, away} = competitorPair(match);
  const scheduledAt = matchStart(match);
  const homeName = normalizedName(home.name);
  const awayName = normalizedName(away.name);
  if (!scheduledAt || !homeName || !awayName) return null;
  const start = Date.parse(scheduledAt);
  return games.find(game => Math.abs(Date.parse(game.scheduledAt) - start) <= windowMs
    && normalizedName(game.homeTeamName) === homeName && normalizedName(game.awayTeamName) === awayName) || null;
}

function offerList(match) {
  return Array.isArray(match?.offers) ? match.offers : Array.isArray(match?.markets) ? match.markets : [];
}

function offerName(offer) { return String(offer?.market || offer?.marketName || offer?.name || offer?.type || '').trim(); }
function selections(offer) { return Array.isArray(offer?.selections) ? offer.selections : Array.isArray(offer?.outcomes) ? offer.outcomes : []; }

function selectionOdds(selection) {
  return number(selection?.decimalOdds ?? selection?.odds ?? selection?.price);
}

function normalizedMarket(name) {
  const key = normalizedName(name);
  const hasPoints = /point/.test(key);
  const hasRebounds = /rebound/.test(key);
  const hasAssists = /assist/.test(key);
  if (/moneyline|match winner|game winner|winner/.test(key)) return 'moneyline';
  if (/spread|handicap|asian handicap/.test(key)) return 'spread';
  if (/team total|total team/.test(key)) return 'points';
  if (/game total|match total|total points|\btotal\b/.test(key)) return 'points';
  if ((hasPoints && hasRebounds && hasAssists) || /\bpra\b/.test(key)) return 'pra';
  if (hasPoints && hasRebounds) return 'pointsRebounds';
  if (hasPoints && hasAssists) return 'pointsAssists';
  if (hasAssists && hasRebounds) return 'assistsRebounds';
  if (/steals.*blocks|blocks.*steals/.test(key)) return 'stealsBlocks';
  if (/first quarter.*points|1st quarter.*points|quarter.*points/.test(key)) return 'firstQuarterPoints';
  if (/personal fouls|player fouls|fouls/.test(key)) return 'personalFouls';
  if (/three|3 pointer|3 pointers|threes/.test(key)) return 'threes';
  if (/rebound/.test(key)) return 'rebounds';
  if (/assist/.test(key)) return 'assists';
  if (/turnover/.test(key)) return 'turnovers';
  if (/block/.test(key)) return 'blocks';
  if (/steal/.test(key)) return 'steals';
  if (/point/.test(key)) return 'points';
  return null;
}

function playerCatalog(db) {
  const preferred = db.prepare('PRAGMA table_info(canonical_players)').all().some(column => column.name === 'preferred_name');
  return db.prepare(`SELECT id, display_name AS displayName${preferred ? ', preferred_name AS preferredName' : ''}
    FROM canonical_players WHERE sport = 'basketball'`).all();
}

function resolvePlayer(value, players) {
  const text = normalizedName(typeof value === 'object' ? value?.name : value);
  if (!text) return null;
  const exact = players.find(player => [player.displayName, player.preferredName].some(name => normalizedName(name) === text));
  if (exact) return exact;
  return players
    .filter(player => [player.displayName, player.preferredName].some(name => {
      const candidate = normalizedName(name);
      return candidate && (text.includes(candidate) || candidate.includes(text));
    }))
    .sort((left, right) => Math.max(normalizedName(right.displayName).length, normalizedName(right.preferredName).length || 0)
      - Math.max(normalizedName(left.displayName).length, normalizedName(left.preferredName).length || 0))[0] || null;
}

function resolveTeam(value, teamByName) {
  const text = normalizedName(typeof value === 'object' ? value?.name : value);
  if (!text) return null;
  if (teamByName.has(text)) return teamByName.get(text);
  for (const [name, team] of teamByName) if (text.includes(name) || name.includes(text)) return team;
  return null;
}

function selectionSide(selection) {
  return normalizedName(selection?.side || selection?.outcome || selection?.label || selection?.name || '');
}

function lineValue(offer, selection) {
  return number(selection?.line ?? selection?.points ?? selection?.handicap ?? offer?.line ?? offer?.points ?? offer?.handicap);
}

// Browser/API exports of Stake's Same Game Multi pages: {capturedAt, games: [{title|fixture, url, scheduled, rows: [...]}]}
// where each row is one player prop with both default-line sides.
function isSingleBoard(payload) {
  return Boolean(payload?.fixture && payload?.scheduled && Array.isArray(payload.rows)
    && !payload.games && !payload.matches);
}

function isStakeSgmCapture(payload) {
  if (isSingleBoard(payload)) return true;
  return Boolean(payload) && !Array.isArray(payload) && Array.isArray(payload.games)
    && payload.games.some(game => Array.isArray(game?.rows) || Array.isArray(game?.players));
}

function sgmSkipMarket(name) {
  const key = normalizedName(name);
  if (/first scorer|last scorer|first basket|anytime/.test(key)) return true;
  // normalizedMarket() would store "First Quarter Rebounds" as full-game rebounds, so only first-quarter points is allowed.
  return /quarter|half/.test(key) && !/^(first|1st) quarter points$/.test(key);
}

function sgmTeams(game) {
  const text = String(game?.title || game?.fixture || '')
    .replace(/^Basketball\s*-\s*NBA:\s*/i, '')
    .replace(/\s*(?:\|\s*Sports Betting|-\s*Stake\.com)\s*$/i, '')
    .trim();
  const parts = text.split(/\s+(?:vs\.?|-)\s+/i).map(part => part.trim()).filter(Boolean);
  return parts.length === 2 ? parts : null;
}

function sgmStart(game) {
  const epoch = String(game?.url || '').match(/\/(\d{12,13})-/);
  if (epoch) return new Date(Number(epoch[1])).toISOString();
  // "2026-12-09 01:00" carries no zone; read as UTC. The 6h game-match window absorbs a local-time offset.
  const scheduled = String(game?.scheduled || '').trim().replace(' ', 'T');
  const timezoneLess = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(scheduled);
  const parsed = Date.parse(timezoneLess ? `${scheduled}Z` : scheduled);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function sgmOffer(row) {
  const over = row?.over;
  const under = row?.under;
  if (row?.line == null || !String(row.line).trim()) return null;
  const line = number(row?.line);
  const usable = leg => leg && leg.disabled !== true && number(leg.odds) !== null && number(leg.odds) > 1;
  if (!row?.market || !row?.player || line === null || !usable(over) || !usable(under)) return null;
  const playerName = String(row.player).replace(/\s*\([A-Z]{1,2}(?:\/[A-Z]{1,2})?\)\s*$/, '').trim();
  // A blank name would no longer read as a player prop downstream and could become a game-total row.
  if (!playerName) return null;
  return {market: String(row.market), playerName, line, selections: [
    {side: 'Over', odds: number(over.odds), line}, {side: 'Under', odds: number(under.odds), line}]};
}

function sgmRowsForGame(game) {
  if (Array.isArray(game?.rows)) return game.rows;
  if (!Array.isArray(game?.players)) return [];
  const rows = [];
  for (const entry of game.players) {
    const player = entry?.player;
    const markets = Array.isArray(entry?.markets) ? entry.markets : Array.isArray(entry?.props) ? entry.props : [];
    for (const market of markets) {
      const sides = Array.isArray(market?.sides) ? market.sides : [];
      const over = sides.find(s => String(s?.side || '').toLowerCase() === 'over') || market?.over || null;
      const under = sides.find(s => String(s?.side || '').toLowerCase() === 'under') || market?.under || null;
      const normalizeSide = (side, name) => side ? {...side, side: name, disabled: side.disabled === true || side.suspended === true} : null;
      rows.push({player, market: market?.market, line: market?.line, over: normalizeSide(over, 'Over'), under: normalizeSide(under, 'Under')});
    }
  }
  return rows;
}

function sgmMatch(game) {
  const teams = sgmTeams(game);
  const startsAt = sgmStart(game);
  if (!teams || !startsAt) return null;
  const offers = [];
  let skippedRows = 0;
  for (const row of sgmRowsForGame(game)) {
    const offer = sgmSkipMarket(row?.market) ? null : sgmOffer(row);
    if (offer) offers.push(offer); else skippedRows++;
  }
  const product = game.product === 'standalone' ? 'standalone' : 'sgm';
  return {id: game.url || game.title || game.fixture, startsAt, sourceUrl: game.url || null, product,
    competitors: [{name: teams[0], role: 'home'}, {name: teams[1], role: 'away'}], offers, skippedRows};
}

function stakeMatchesFromPayload(payload) {
  if (isSingleBoard(payload)) {
    const match = sgmMatch({...payload, url: payload.sourceUrl || payload.url});
    return match ? [{...match, singleBoard: true}] : [];
  }
  if (isStakeSgmCapture(payload)) return payload.games.map(sgmMatch).filter(Boolean);
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.matches)) return payload.matches;
  if (Array.isArray(payload?.data?.matches)) return payload.data.matches;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function normalizeStakeMatches(matches, {db, season, capturedAt, provider = 'stake-sportsbook'} = {}) {
  if (!db) throw new Error('db is required');
  const games = gameRows(db, season);
  const players = playerCatalog(db);
  const rows = [];
  const unresolvedPlayers = new Set();
  let matched = 0;
  let skipped = 0;
  let skippedRows = 0;
  for (const match of Array.isArray(matches) ? matches : []) {
    skippedRows += Number(match?.skippedRows) || 0;
    const game = matchGame(match, games);
    const {home, away} = competitorPair(match);
    if (!game) { skipped++; continue; }
    if (match.singleBoard && !(Date.parse(capturedAt) < Math.min(Date.parse(game.scheduledAt), Date.parse(match.startsAt)))) {
      throw new Error('The player board capture must precede tipoff');
    }
    const roster = match.singleBoard ? db.prepare(`SELECT id, display_name AS displayName, preferred_name AS preferredName
      FROM canonical_players WHERE id IN (SELECT player_id FROM player_game_lines WHERE game_id=?
        UNION SELECT player_id FROM player_predictions WHERE game_id=?)`).all(game.gameId, game.gameId) : null;
    const teamByName = new Map([[normalizedName(home.name), {teamId: game.homeTeamId, selection: 'home'}], [normalizedName(away.name), {teamId: game.awayTeamId, selection: 'away'}]]);
    const eventRows = [];
    const pairRows = new Map();
    const sourceUrl = match?.sourceUrl || match?.url || null;
    const product = match?.product === 'sgm' || match?.product === 'standalone'
      ? match.product
      : (sourceUrl && /\/sgm(?:\/|$|\?)/i.test(sourceUrl) ? 'sgm' : 'standalone');
    for (const offer of offerList(match)) {
      const name = offerName(offer);
      const market = normalizedMarket(name);
      if (!market || String(offer?.status || '').toLowerCase() === 'suspended') {
        if (match.singleBoard) skippedRows++;
        continue;
      }
      const offerTeam = resolveTeam(offer?.teamName || offer?.team?.name || offer?.competitorName || name, teamByName);
      const exact = roster?.filter(p => [p.displayName, p.preferredName].some(n => normalizedName(n) === normalizedName(offer.playerName)));
      if (exact && exact.length !== 1) {
        unresolvedPlayers.add(offer.playerName);
        skippedRows++;
        continue;
      }
      const offerPlayer = exact?.[0] || resolvePlayer(offer?.playerName || offer?.player || offer?.athlete || name, players);
      for (const selection of selections(offer)) {
        const selectionText = selection?.name || selection?.label || selection?.competitorName;
        const team = resolveTeam(selection?.teamName || selection?.team?.name || selectionText, teamByName) || offerTeam;
        const selectionPlayerValue = selection?.playerName || selection?.player || selection?.athlete;
        let player = offerPlayer;
        if (match.singleBoard && selectionPlayerValue) {
          const selectionName = typeof selectionPlayerValue === 'object' ? selectionPlayerValue.name : selectionPlayerValue;
          const selectionExact = roster.filter(p => [p.displayName, p.preferredName]
            .some(n => normalizedName(n) === normalizedName(selectionName)));
          if (selectionExact.length !== 1 || !offerPlayer || selectionExact[0].id !== offerPlayer.id) {
            unresolvedPlayers.add(String(selectionName || offer.playerName || 'unknown player'));
            skippedRows++;
            continue;
          }
        } else if (!match.singleBoard) {
          player = resolvePlayer(selectionPlayerValue || selectionText, players) || offerPlayer;
        }
        const odds = selectionOdds(selection);
        if (selection?.available === false || odds === null || odds <= 1) continue;
        const side = selectionSide(selection);
        const line = lineValue(offer, selection);
        const isOverUnder = /^(over|under)$/.test(side) || /\b(over|under)\b/.test(side);
        // An offer that names a player but did not resolve must never fall through to a game-total row.
        const namesPlayer = Boolean(offer?.playerName || offer?.player || offer?.athlete);
        const entityKey = player?.id ? `player:${player.id}` : team?.teamId ? `team:${team.teamId}` : market === 'points' && !offerTeam && !offerPlayer && !namesPlayer ? 'match' : null;
        if (isOverUnder && !entityKey && namesPlayer) unresolvedPlayers.add(String(offer.playerName || offer.player?.name || offer.player || offer.athlete?.name || offer.athlete));
        if (isOverUnder && entityKey) {
          const key = `${market}|${entityKey}|${line ?? ''}`;
          const current = pairRows.get(key) || {gameId: game.gameId, playerId: player?.id || null, teamId: team?.teamId || null,
            market, selection: entityKey === 'match' ? 'match' : null, line, odds: null, overOdds: null, underOdds: null, sourceUrl, product, observed: true};
          if (/^over/.test(side)) current.overOdds = odds;
          if (/^under/.test(side)) current.underOdds = odds;
          pairRows.set(key, current);
          continue;
        }
        if (market === 'moneyline' || market === 'spread') {
          if (!team) continue;
          eventRows.push({gameId: game.gameId, teamId: team.teamId, market, selection: team.selection, line, odds, sourceUrl, product, observed: true});
        }
      }
    }
    for (const row of pairRows.values()) if (row.overOdds !== null || row.underOdds !== null) eventRows.push(row);
    if (!eventRows.length) { skipped++; continue; }
    matched++;
    rows.push(...eventRows);
  }
  return {provider, capturedAt: new Date(capturedAt).toISOString(), rows, matched, skipped, skippedRows, unresolvedPlayers: [...unresolvedPlayers].sort()};
}

module.exports = {DEFAULT_BASE_URL, fetchStakeMatches, normalizeStakeMatches, matchStart, competitorPair, stakeMatchesFromPayload, isStakeSgmCapture};
