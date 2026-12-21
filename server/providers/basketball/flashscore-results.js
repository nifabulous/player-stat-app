'use strict';

const {fetchWithTimeout} = require('../fetch-utils');
const {
  FEED_HOST,
  buildFlashscoreSeasonPath,
  parseFlashscoreFeed,
  parseFlashscoreFixturesPage,
  parseFlashscorePageFeed,
  parseFlashscoreResultsPage,
  parseFlashscoreTournamentPage,
} = require('../flashscore-football');

const DEFAULT_HEADERS = Object.freeze({
  'user-agent': 'Mozilla/5.0 (compatible; PlayerStatLab/1.0)',
  accept: '*/*',
  'accept-language': 'en-US,en;q=0.9',
  origin: 'https://www.flashscore.com',
  referer: 'https://www.flashscore.com/',
});

function requestHeaders(env = process.env) {
  return {...DEFAULT_HEADERS, 'x-fsign': env.PSL_FLASHSCORE_FEED_SIGN || 'SW9D1eZo'};
}

const COMPETITIONS = Object.freeze({
  euroleague: {key: 'euroleague', league: 'EuroLeague', season: '2026/27', path: '/basketball/europe/euroleague/results/'},
  eurocup: {key: 'eurocup', league: 'EuroCup', season: '2026/27', path: '/basketball/europe/eurocup/results/'},
  ligaAcb: {key: 'liga-acb', league: 'Spanish Liga ACB', season: '2026/27', path: '/basketball/spain/acb/results/'},
  turkishBsl: {key: 'turkish-bsl', league: 'Turkish Basketball Super League', season: '2026/27', path: '/basketball/turkey/super-lig/results/'},
  germanBbl: {key: 'german-bbl', league: 'German Basketball Bundesliga', season: '2026/27', path: '/basketball/germany/bbl/results/'},
  italianLba: {key: 'italian-lba', league: 'Italian Lega Basket Serie A', season: '2026/27', path: '/basketball/italy/lega-a/results/'},
  frenchLnb: {key: 'french-lnb-elite', league: 'French LNB Élite', season: '2026/27', path: '/basketball/france/lnb/results/'},
  greekGbbl: {key: 'greek-gbbl', league: 'Greek Basketball League', season: '2026/27', path: '/basketball/greece/basket-league/results/'},
  australianNbl: {key: 'australian-nbl', league: 'Australian NBL', season: '2026/27', path: '/basketball/australia/nbl/results/'},
  chineseCba: {key: 'chinese-cba', league: 'Chinese Basketball Association', season: '2026/27', path: '/basketball/china/cba/results/'},
  basketballChampionsLeague: {key: 'bcl', league: 'Basketball Champions League', season: '2026/27', path: '/basketball/europe/champions-league/results/'},
  abaLeague: {key: 'aba-league', league: 'ABA League', season: '2026/27', path: '/basketball/europe/admiralbet-aba-league/results/'},
  wnba: {key: 'wnba', league: 'WNBA', season: '2026', path: '/basketball/usa/wnba/results/'},
  ncaa: {key: 'ncaa-d1-men', league: "NCAA Division I Men's Basketball", season: '2026/27', path: '/basketball/usa/ncaa/results/'},
  nba: {key: 'nba', league: 'NBA', season: '2026/27', path: '/basketball/usa/nba/results/'},
});

const DEFAULT_COMPETITION_KEYS = Object.freeze(Object.values(COMPETITIONS)
  .filter(config => config.league !== 'NBA')
  .map(config => config.key));

function configuredCompetition(value) {
  if (value && typeof value === 'object' && value.key) return value;
  const text = String(value || '').trim();
  const direct = Object.values(COMPETITIONS).find(config => config.key === text || config.league === text);
  if (!direct) throw new Error(`unknown Flashscore basketball competition "${value}"`);
  return direct;
}

function feedUrl(config, page, type) {
  return `${FEED_HOST}/2/x/feed/${type}_1_${config.countryId}_${config.tournamentId}_${config.seasonId}_${page}_0_en_1`;
}

function boundedMaxPages(value = 20) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) throw new Error('maxPages must be between 1 and 100');
  return parsed;
}

async function fetchText(url, fetchImpl, env = process.env) {
  const response = await fetchWithTimeout(fetchImpl, url, {headers: requestHeaders(env)});
  if (!response?.ok) {
    const error = new Error(`Flashscore request returned HTTP ${response?.status || 'error'}`);
    error.status = response?.status;
    throw error;
  }
  return response.text();
}

function eventStatus(event) {
  return event.status === 'finished' ? 'final' : 'scheduled';
}

function stableTeamId(config, providerTeamId) {
  return `flashscore-basketball-${config.key}-team-${providerTeamId}`;
}

function stableGameId(config, providerGameId) {
  return `flashscore-basketball-${config.key}-game-${providerGameId}`;
}

function normalizeSeasonForCompetition(requestedSeason, configuredSeason) {
  const requested = String(requestedSeason || configuredSeason).trim();
  const configured = String(configuredSeason || '').trim();
  if (/^\d{4}$/.test(configured) && /^\d{4}\/\d{2}$/.test(requested)) return requested.slice(0, 4);
  if (/^\d{4}\/\d{2}$/.test(configured) && /^\d{4}$/.test(requested)) {
    return `${requested}/${String((Number(requested) + 1) % 100).padStart(2, '0')}`;
  }
  return requested;
}

function normalizeEvents(config, events) {
  const validEvents = events.filter(event => event.teams?.length === 2 && event.teams[0].id !== event.teams[1].id);
  const teams = new Map();
  const games = validEvents.map(event => {
    const home = event.teams[0];
    const away = event.teams[1];
    const homeProviderTeamId = stableTeamId(config, home.id);
    const awayProviderTeamId = stableTeamId(config, away.id);
    teams.set(homeProviderTeamId, {providerTeamId: homeProviderTeamId, name: home.name, sourceUrl: null});
    teams.set(awayProviderTeamId, {providerTeamId: awayProviderTeamId, name: away.name, sourceUrl: null});
    return {
      providerGameId: stableGameId(config, event.id),
      scheduledAt: event.kickoffTime,
      status: eventStatus(event),
      homeProviderTeamId,
      awayProviderTeamId,
      homeScore: event.score?.home ?? null,
      awayScore: event.score?.away ?? null,
      sourceUrl: `https://www.flashscore.com/match/${encodeURIComponent(event.id)}/`,
      payload: event,
      playerLines: [],
    };
  });
  return {teams: [...teams.values()], games, skippedGames: events.length - validEvents.length};
}

async function fetchFlashscoreBasketballCompetition({
  competition,
  season,
  fetchImpl = globalThis.fetch,
  maxPages = 20,
  includeFixtures = true,
  now = new Date().toISOString(),
  env = process.env,
} = {}) {
  const configured = configuredCompetition(competition);
  const requestedSeason = normalizeSeasonForCompetition(season || configured.season, configured.season);
  const pagePath = buildFlashscoreSeasonPath(configured.path, requestedSeason, configured.season);
  const pageUrl = `https://www.flashscore.com${pagePath}`;
  const pageHtml = await fetchText(pageUrl, fetchImpl, env);
  const initial = parseFlashscoreResultsPage(pageHtml);
  const pageConfig = parseFlashscoreTournamentPage(pageHtml);
  const config = {...configured, ...pageConfig, season: requestedSeason, seasonId: initial.seasonId};
  const pageLimit = boundedMaxPages(maxPages);

  let resultsFeed = initial.feed;
  for (let page = 1; page <= pageLimit; page += 1) {
    const next = await fetchText(feedUrl(config, page, 'tr'), fetchImpl, env);
    if (!next) break;
    resultsFeed += `¬${next}`;
  }
  let fixtureFeed = '';
  if (includeFixtures) {
    const fixturePagePath = pagePath.replace(/\/results\/$/, '/fixtures/');
    const fixturePageHtml = await fetchText(`https://www.flashscore.com${fixturePagePath}`, fetchImpl, env);
    const fixturePageConfig = parseFlashscoreTournamentPage(fixturePageHtml);
    const fixtureConfig = {...config, ...fixturePageConfig};
    let initialFixtures;
    try {
      initialFixtures = parseFlashscoreFixturesPage(fixturePageHtml);
    } catch (error) {
      if (!/did not contain a fixtures feed/i.test(error.message)) throw error;
    }
    if (initialFixtures) {
      fixtureFeed = initialFixtures.feed;
      for (let page = 1; page <= pageLimit; page += 1) {
        const next = await fetchText(feedUrl(fixtureConfig, page, 'tf'), fetchImpl, env);
        if (!next) break;
        fixtureFeed += `¬${next}`;
      }
    }
  }

  const finished = parseFlashscoreFeed(resultsFeed).filter(event => event.status === 'finished' && event.kickoffTime
    && Number.isFinite(event.score?.home) && Number.isFinite(event.score?.away));
  const finishedIds = new Set(finished.map(event => event.id));
  const scheduled = parseFlashscoreFeed(fixtureFeed).filter(event => event.status === 'scheduled' && event.kickoffTime)
    .filter(event => !finishedIds.has(event.id));
  const events = [...new Map([...finished, ...scheduled].map(event => [event.id, event])).values()]
    .sort((left, right) => String(left.kickoffTime).localeCompare(String(right.kickoffTime)) || left.id.localeCompare(right.id));
  const normalized = normalizeEvents(config, events);
  const fetchedAt = typeof now === 'function' ? now() : now;
  if (!Number.isFinite(Date.parse(fetchedAt))) throw new Error('now must be an ISO timestamp');
  return {
    sport: 'basketball',
    league: config.league,
    competitionId: config.key,
    season: requestedSeason,
    provider: 'flashscore-web',
    fetchedAt: new Date(fetchedAt).toISOString(),
    teams: normalized.teams,
    games: normalized.games,
    skippedGames: normalized.skippedGames,
    finishedGames: finished.length,
    scheduledGames: scheduled.length,
    fetchedEvents: events.length,
    totalEvents: initial.allEventsCount,
  };
}

async function fetchFlashscoreBasketballResults(options = {}) {
  return fetchFlashscoreBasketballCompetition({...options, includeFixtures: false});
}

module.exports = {
  COMPETITIONS,
  DEFAULT_COMPETITION_KEYS,
  DEFAULT_HEADERS,
  fetchFlashscoreBasketballCompetition,
  fetchFlashscoreBasketballResults,
  normalizeEvents,
  boundedMaxPages,
  normalizeSeasonForCompetition,
  parseFlashscorePageFeed,
  requestHeaders,
};
