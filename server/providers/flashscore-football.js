'use strict';

const {fetchWithTimeout} = require('./fetch-utils');
const {parseFlashscorePageSeason, pageShowsSeason} = require('./flashscore-football-season');
const {parseFlashscoreTeamStats} = require('../football-team-stats');

// Flashscore's public tournament pages expose a compact results feed. Finished
// events also have a player-match-stat GraphQL feed. This adapter deliberately
// converts those responses into the app's normalized football schema and never
// stores provider payloads in the database.

const FEED_HOST = process.env.PSL_FLASHSCORE_FEED_HOST || 'https://local-global.flashscore.ninja';
const GRAPHQL_HOST = process.env.PSL_FLASHSCORE_GRAPHQL_HOST || 'https://2.ds.lsapp.eu';
const FEED_SIGN = process.env.PSL_FLASHSCORE_FEED_SIGN || 'SW9D1eZo';
const DEFAULT_HEADERS = {
  'user-agent': 'Mozilla/5.0 (compatible; PlayerStatLab/1.0)',
  accept: '*/*',
  'accept-language': 'en-US,en;q=0.9',
  origin: 'https://www.flashscore.com',
  referer: 'https://www.flashscore.com/',
  'x-fsign': FEED_SIGN,
};

const INTERNATIONAL_COMPETITIONS = Object.freeze([
  {
    key: 'champions-league', label: 'UEFA Champions League', season: '2026/27',
    path: '/football/europe/champions-league/results/', countryId: 6, tournamentId: 'xGrwqq16',
  },
  {
    key: 'europa-league', label: 'UEFA Europa League', season: '2026/27',
    path: '/football/europe/europa-league/results/', countryId: 6, tournamentId: 'ClDjv3V5',
  },
  {
    key: 'conference-league', label: 'UEFA Conference League', season: '2026/27',
    path: '/football/europe/conference-league/results/', countryId: 6, tournamentId: 'GfRbsVWM',
  },
  {
    key: 'nations-league', label: 'UEFA Nations League', season: '2026/27',
    path: '/football/europe/uefa-nations-league/results/', countryId: 6, tournamentId: 'A9yxE9Ke',
  },
]);

// A practical global top-20 set: the major European leagues plus the leading
// leagues from Saudi Arabia, North/South America, and East Asia. This is a
// configurable coverage list, not a claim that one ranking body owns a single
// objective definition of “top 20”.
const TOP_DOMESTIC_COMPETITIONS = Object.freeze([
  {key: 'premier-league', label: 'Premier League', season: '2026/27', path: '/football/england/premier-league/results/', countryId: 198, tournamentId: 'dYlOSQOD'},
  {key: 'la-liga', label: 'La Liga', season: '2026/27', path: '/football/spain/laliga/results/', countryId: 176, tournamentId: 'QVmLl54o'},
  {key: 'serie-a', label: 'Serie A', season: '2026/27', path: '/football/italy/serie-a/results/', countryId: 98, tournamentId: 'COuk57Ci'},
  {key: 'bundesliga', label: 'Bundesliga', season: '2026/27', path: '/football/germany/bundesliga/results/', countryId: 81, tournamentId: 'W6BOzpK2'},
  {key: 'ligue-1', label: 'Ligue 1', season: '2026/27', path: '/football/france/ligue-1/results/', countryId: 77, tournamentId: 'KIShoMk3'},
  {key: 'brasileirao', label: 'Brazilian Serie A', season: '2026', path: '/football/brazil/serie-a/results/', countryId: 39, tournamentId: 'Yq4hUnzQ'},
  {key: 'eredivisie', label: 'Eredivisie', season: '2026/27', path: '/football/netherlands/eredivisie/results/', countryId: 139, tournamentId: 'Or1bBrWD'},
  {key: 'primeira-liga', label: 'Primeira Liga', season: '2026/27', path: '/football/portugal/liga-portugal/results/', countryId: 155, tournamentId: 'UmMRoGzp'},
  {key: 'argentina-liga-profesional', label: 'Argentine Liga Profesional', season: '2026', path: '/football/argentina/liga-profesional/results/', countryId: 22, tournamentId: 'naYhNOaA'},
  {key: 'belgian-pro-league', label: 'Belgian Pro League', season: '2026/27', path: '/football/belgium/jupiler-pro-league/results/', countryId: 32, tournamentId: 'dG2SqPrf'},
  {key: 'turkish-super-lig', label: 'Turkish Super Lig', season: '2026/27', path: '/football/turkey/super-lig/results/', countryId: 191, tournamentId: 'Opdcd08Q'},
  {key: 'saudi-pro-league', label: 'Saudi Pro League', season: '2026/27', path: '/football/saudi-arabia/saudi-professional-league/results/', countryId: 165, tournamentId: 'tUxUbLR2'},
  {key: 'mls', label: 'Major League Soccer (MLS)', season: '2026', path: '/football/usa/mls/results/', countryId: 200, tournamentId: 'CQv5qrFt'},
  {key: 'liga-mx', label: 'Liga MX', season: '2026/27', path: '/football/mexico/liga-mx/results/', countryId: 128, tournamentId: 'bm2Vlsfl'},
  {key: 'j1-league', label: 'J1 League', season: '2026', path: '/football/japan/j1-league/results/', countryId: 100, tournamentId: 'pAq4eRQ9'},
  {key: 'k-league-1', label: 'K League 1', season: '2026', path: '/football/south-korea/k-league-1/results/', countryId: 106, tournamentId: '0IDCJLlH'},
  {key: 'chinese-super-league', label: 'Chinese Super League', season: '2026', path: '/football/china/super-league/results/', countryId: 52, tournamentId: 'nc9yRmcn'},
  {key: 'scottish-premiership', label: 'Scottish Premiership', season: '2026/27', path: '/football/scotland/premiership/results/', countryId: 199, tournamentId: 'tGwiyvJ1'},
  {key: 'austrian-bundesliga', label: 'Austrian Bundesliga', season: '2026/27', path: '/football/austria/bundesliga/results/', countryId: 25, tournamentId: 'rJg7S7Me'},
  {key: 'swiss-super-league', label: 'Swiss Super League', season: '2026/27', path: '/football/switzerland/super-league/results/', countryId: 182, tournamentId: 'KAjTCI1l'},
]);

// Competitions found by the F02 coverage work. Each page, tournament id and season was confirmed against Flashscore on
// 2026-12-18 (page title, a finished match with player lines and team statistics), but none has been imported. They
// are selectable by name and deliberately left out of DEFAULT_COMPETITION_KEYS, so the scheduled refresh and import do
// not start fetching them until each has had a reviewed first import. Calendar-year and next-season pages (Copa
// Libertadores and Sudamericana 2027, Euro 2028) have no results yet; pass --season to import an earlier edition.
// Assumptions not provable from the page: the Greek page shows no season text (its feed carries the 2026/27 season id),
// and Flashscore titles the current top-tier AFC competition "AFC Champions League".
const OPT_IN_COMPETITIONS = Object.freeze([
  {key: 'efl-championship', label: 'EFL Championship', season: '2026/27', path: '/football/england/championship/results/', countryId: 198, tournamentId: '2DSCa5fE'},
  {key: '2-bundesliga', label: '2. Bundesliga', season: '2026/27', path: '/football/germany/2-bundesliga/results/', countryId: 81, tournamentId: 'tKH71vSe'},
  {key: 'la-liga-2', label: 'La Liga 2', season: '2026/27', path: '/football/spain/laliga2/results/', countryId: 176, tournamentId: 'vZiPmPJi'},
  {key: 'serie-b', label: 'Serie B', season: '2026/27', path: '/football/italy/serie-b/results/', countryId: 98, tournamentId: '6oug4RRc'},
  {key: 'ligue-2', label: 'Ligue 2', season: '2026/27', path: '/football/france/ligue-2/results/', countryId: 77, tournamentId: 'Y35Jer59'},
  {key: 'danish-superliga', label: 'Danish Superliga', season: '2026/27', path: '/football/denmark/superliga/results/', countryId: 63, tournamentId: 'O6W7GIaF'},
  {key: 'greek-super-league', label: 'Greek Super League', season: '2026/27', path: '/football/greece/super-league/results/', countryId: 83, tournamentId: 'd2pwJFHI'},
  {key: 'norwegian-eliteserien', label: 'Norwegian Eliteserien', season: '2026', path: '/football/norway/eliteserien/results/', countryId: 145, tournamentId: 'GOvB22xg'},
  {key: 'allsvenskan', label: 'Allsvenskan', season: '2026', path: '/football/sweden/allsvenskan/results/', countryId: 181, tournamentId: 'nXxWpLmT'},
  {key: 'polish-ekstraklasa', label: 'Polish Ekstraklasa', season: '2026/27', path: '/football/poland/ekstraklasa/results/', countryId: 154, tournamentId: 'lrMHUHDc'},
  {key: 'copa-libertadores', label: 'Copa Libertadores', season: '2027', path: '/football/south-america/copa-libertadores/results/', countryId: 3, tournamentId: 'zmKRcPKu'},
  {key: 'copa-sudamericana', label: 'Copa Sudamericana', season: '2027', path: '/football/south-america/copa-sudamericana/results/', countryId: 3, tournamentId: 'EwJVdqzn'},
  {key: 'afc-champions-league-elite', label: 'AFC Champions League Elite', season: '2026/27', path: '/football/asia/afc-champions-league/results/', countryId: 5, tournamentId: 'ddxzWOqT'},
  {key: 'caf-champions-league', label: 'CAF Champions League', season: '2026/27', path: '/football/africa/caf-champions-league/results/', countryId: 1, tournamentId: 'EcZwBi3N'},
  {key: 'fifa-club-world-cup', label: 'FIFA Club World Cup', season: '2025', path: '/football/world/fifa-club-world-cup/results/', countryId: 8, tournamentId: 'YoSkIXsp'},
  {key: 'fa-cup', label: 'FA Cup', season: '2026/27', path: '/football/england/fa-cup/results/', countryId: 198, tournamentId: 'lYQtaqPQ'},
  {key: 'efl-cup', label: 'EFL Cup', season: '2026/27', path: '/football/england/efl-cup/results/', countryId: 198, tournamentId: 'OMT80ou8'},
  {key: 'copa-del-rey', label: 'Copa del Rey', season: '2026/27', path: '/football/spain/copa-del-rey/results/', countryId: 176, tournamentId: 'lnb8EJRp'},
  {key: 'coppa-italia', label: 'Coppa Italia', season: '2026/27', path: '/football/italy/coppa-italia/results/', countryId: 98, tournamentId: 'bLyo6mco'},
  {key: 'dfb-pokal', label: 'DFB-Pokal', season: '2026/27', path: '/football/germany/dfb-pokal/results/', countryId: 81, tournamentId: 'MNEDyOlF'},
  {key: 'coupe-de-france', label: 'Coupe de France', season: '2026/27', path: '/football/france/coupe-de-france/results/', countryId: 77, tournamentId: 'AaHxMIcd'},
  {key: 'uefa-euro', label: 'UEFA Euro', season: '2028', path: '/football/europe/euro/results/', countryId: 6, tournamentId: 'KQMVOQ0g'},
  {key: 'fifa-world-cup', label: 'FIFA World Cup', season: '2026', path: '/football/world/world-championship/results/', countryId: 8, tournamentId: 'lvUBR5F8'},
  {key: 'africa-cup-of-nations', label: 'African Cup of Nations', season: '2027', path: '/football/africa/africa-cup-of-nations/results/', countryId: 1, tournamentId: '8bP2bXmH'},
  {key: 'copa-america', label: 'Copa America', season: '2024', path: '/football/south-america/copa-america/results/', countryId: 3, tournamentId: '02x8YFgF'},
  // Expanded daily slate and English U21 competitions (Flashscore IDs verified 2026-12-23).
  {key: 'egypt-premier-league', label: 'Egyptian Premier League', season: '2026/27', path: '/football/egypt/premier-league/results/', countryId: 69, tournamentId: 'xbpjAGxq'},
  {key: 'morocco-botola-pro', label: 'Botola Pro', season: '2026/27', path: '/football/morocco/botola-pro/results/', countryId: 134, tournamentId: 'SWk4muv7'},
  {key: 'saudi-division-1', label: 'Saudi Division 1', season: '2026/27', path: '/football/saudi-arabia/division-1/results/', countryId: 165, tournamentId: '8fhFSggG'},
  {key: 'saudi-super-cup', label: 'Saudi Super Cup', season: '2026/27', path: '/football/saudi-arabia/super-cup/results/', countryId: 165, tournamentId: 'bgKO4YYS'},
  {key: 'turkish-cup', label: 'Turkish Cup', season: '2026/27', path: '/football/turkey/turkish-cup/results/', countryId: 191, tournamentId: 'WbT430Fg'},
  {key: 'greek-cup', label: 'Greek Cup', season: '2026/27', path: '/football/greece/greek-cup/results/', countryId: 83, tournamentId: 'lxsVKym6'},
  {key: 'liga-portugal-2', label: 'Liga Portugal 2', season: '2026/27', path: '/football/portugal/liga-portugal-2/results/', countryId: 155, tournamentId: 'hSUajdSS'},
  {key: 'scottish-championship', label: 'Scottish Championship', season: '2026/27', path: '/football/scotland/championship/results/', countryId: 199, tournamentId: '6uz2cJBL'},
  {key: 'uae-pro-league', label: 'UAE Pro League', season: '2026/27', path: '/football/united-arab-emirates/uae-league/results/', countryId: 196, tournamentId: 'E7jH2KUa'},
  {key: 'iran-persian-gulf-pro-league', label: 'Persian Gulf Pro League', season: '2026/27', path: '/football/iran/persian-gulf-pro-league/results/', countryId: 94, tournamentId: '2HzmcynI'},
  {key: 'english-premier-league-2', label: 'Premier League 2', season: '2026/27', path: '/football/england/premier-league-2/results/', countryId: 198, tournamentId: 'CfcJv4MD'},
  {key: 'english-pdl-u21', label: 'Professional Development League', season: '2026/27', path: '/football/england/professional-development-league/results/', countryId: 198, tournamentId: '8WehgikI'},
  {key: 'english-premier-league-cup', label: 'Premier League Cup', season: '2026/27', path: '/football/england/premier-league-cup/results/', countryId: 198, tournamentId: 'rDtEtaDn'},
]);

// Opt-in competitions that have had a reviewed import into the live database, so the scheduled refresh keeps them
// current. A competition joins this list only after its first import has been reviewed (team linking, held matches,
// data completeness) and run live. The EFL Championship and 2. Bundesliga were imported on 2026-12-19.
const SCHEDULED_OPT_IN_KEYS = Object.freeze(['efl-championship', '2-bundesliga', 'serie-b', 'la-liga-2', 'ligue-2', 'danish-superliga', 'greek-super-league', 'norwegian-eliteserien', 'allsvenskan', 'polish-ekstraklasa',
  // Cups and tournaments still being played. The World Cup, Copa America and Club World Cup are over.
  'fa-cup', 'efl-cup', 'copa-del-rey', 'coppa-italia', 'dfb-pokal', 'coupe-de-france', 'copa-libertadores', 'copa-sudamericana',
  'afc-champions-league-elite', 'caf-champions-league', 'uefa-euro', 'africa-cup-of-nations']);

const DEFAULT_COMPETITION_KEYS = Object.freeze([
  ...[...INTERNATIONAL_COMPETITIONS, ...TOP_DOMESTIC_COMPETITIONS].map(config => config.key),
  ...SCHEDULED_OPT_IN_KEYS,
]);

const COMPETITIONS = Object.freeze(Object.fromEntries(
  [...INTERNATIONAL_COMPETITIONS, ...TOP_DOMESTIC_COMPETITIONS, ...OPT_IN_COMPETITIONS].map(config => [config.key, config]),
));

const STAT_TYPES = Object.freeze({
  minutes: 'MATCH_MINUTES_PLAYED', shots: 'SHOTS_TOTAL', onTarget: 'SHOTS_ON_TARGET',
  outsideBox: 'SHOTS_BOX_OUT', goals: 'GOALS', assists: 'ASSISTS_GOAL', keyPasses: 'KEY_PASSES',
  passes: 'PASSES_TOTAL', accuratePasses: 'PASSES_ACCURATE', tackles: 'TACKLES_TOTAL',
  interceptions: 'INTERCEPTIONS', aerialTotal: 'DUELS_AERIAL_TOTAL', aerialWon: 'DUELS_AERIAL_WON',
  fouls: 'FOULS_COMMITTED', offsides: 'OFFSIDES', yellow: 'CARDS_YELLOW', red: 'CARDS_RED',
  expectedGoals: 'EXPECTED_GOALS', expectedAssists: 'EXPECTED_ASSISTS',
  expectedGoalsOnTargetFaced: 'EXPECTED_GOALS_ON_TARGET_FACED', saves: 'SAVES_TOTAL',
});

const FOOTBALL_KEYS = [
  'apps', 'min', 'sh', 'sot', 'sob', 'g', 'a', 'kp', 'pa', 'pcomp', 'tk', 'ic',
  'awatt', 'awon', 'fo', 'off', 'yc', 'rc', 'xgT', 'xaT', 'sotf', 'sv',
];

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const normalized = String(value).trim().replace(/%$/, '');
  if (!normalized || normalized === '-') return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function countValue(values, typeId) {
  const value = values.get(typeId);
  const number = numberOrNull(value);
  return number === null ? 0 : number;
}

function optionalValue(values, typeId) {
  return numberOrNull(values.get(typeId));
}

function scaledOrNull(value) {
  const number = numberOrNull(value);
  return number === null ? null : Number((number * 10).toFixed(6));
}

function stablePlayerId(id) {
  return `flashscore-football-player-${id}`;
}

function stableTeamId(id) {
  return `flashscore-football-team-${id}`;
}

function buildFlashscoreSeasonPath(basePath, season, currentSeason) {
  const path = String(basePath || '');
  const requested = String(season || '').trim();
  if (!requested || (currentSeason && requested === String(currentSeason).trim())) return path;
  const crossYear = requested.match(/^(\d{4})\/(\d{2}|\d{4})$/);
  const seasonSlug = crossYear
    ? `${crossYear[1]}-${crossYear[2].length === 2 ? Number(crossYear[1]) + 1 : crossYear[2]}`
    : requested.match(/^\d{4}$/) ? requested : requested.replaceAll('/', '-');
  return path.replace(/\/results\/$/, `-${seasonSlug}/results/`);
}

function positionOf(position = {}) {
  if (position.isGoalkeeper || /goalkeeper/i.test(position.name || '')) return 'GK';
  const name = String(position.name || '').toLowerCase();
  if (/forward|striker|attacker|winger/.test(name)) return 'FW';
  if (/midfield/.test(name)) return 'MF';
  return 'DF';
}

function findEvent(payload) {
  if (!payload || typeof payload !== 'object') return null;
  return payload.findEventPMSById || payload.data?.findEventPMSById || null;
}

// When a match is decided on penalties (AC 11), the feed's score (AG, AH) credits the shootout winner with one extra goal
// and reports the shootout itself in RPA and RPB. That goal was never scored, and markets and ratings settle on the match
// score, so it is removed. Extra-time goals stay. AT and AU are not used: on two-legged ties they do not hold the score.
function withoutShootout(status, homeScore, awayScore, homePenalties, awayPenalties) {
  const home = numberOrNull(homePenalties);
  const away = numberOrNull(awayPenalties);
  if (status !== '11' || homeScore === null || awayScore === null || home === null || away === null || home === away) return [homeScore, awayScore];
  return home > away ? [homeScore - 1, awayScore] : [homeScore, awayScore - 1];
}

function parseFlashscoreFeed(feed = '') {
  const output = [];
  const seen = new Set();
  for (const block of String(feed).split('¬~AA÷').slice(1)) {
    const field = key => {
      const match = block.match(new RegExp(`(?:^|¬)${key}÷([^¬]*)`));
      return match ? match[1] : null;
    };
    const id = block.match(/^([^¬]+)/)?.[1] || field('AA');
    const homeId = field('PX');
    const awayId = field('PY');
    const homeName = field('AE');
    const awayName = field('AF');
    if (!id || !homeId || !awayId || !homeName || !awayName || seen.has(id)) continue;
    seen.add(id);
    const timestamp = numberOrNull(field('AD'));
    const date = timestamp === null ? null : new Date(timestamp * 1000).toISOString().slice(0, 10);
    const kickoffTime = timestamp === null ? null : new Date(timestamp * 1000).toISOString();
    const statusCode = field('AB');
    const [homeScore, awayScore] = withoutShootout(field('AC'), numberOrNull(field('AG')), numberOrNull(field('AH')), field('RPA'), field('RPB'));
    const finished = statusCode === '3' || (homeScore !== null && awayScore !== null);
    output.push({
      id,
      date,
      kickoffTime,
      status: finished ? 'finished' : 'scheduled',
      ...(field('ER') ? {round: field('ER')} : {}),
      teams: [{id: homeId, name: homeName}, {id: awayId, name: awayName}],
      ...(finished && homeScore !== null && awayScore !== null ? {score: {home: homeScore, away: awayScore}} : {}),
    });
  }
  return output;
}

function parseFlashscorePageFeed(html, feedName) {
  const match = String(html).match(new RegExp(`initialFeeds\\[['"]${feedName}['"]\\]\\s*=\\s*\\{\\s*data:\\s*\`([\\s\\S]*?)\`,\\s*allEventsCount:\\s*(\\d+)[\\s\\S]*?seasonId:\\s*(\\d+)`));
  if (!match) throw new Error(`Flashscore page did not contain a ${feedName} feed`);
  return {feed: match[1], allEventsCount: Number(match[2]), seasonId: Number(match[3])};
}

function parseFlashscoreResultsPage(html = '') {
  return parseFlashscorePageFeed(html, 'results');
}

function parseFlashscoreFixturesPage(html = '') {
  const parsed = parseFlashscorePageFeed(html, 'fixtures');
  return parsed;
}

function parseFlashscoreTournamentPage(html = '') {
  const text = String(html);
  const countryId = numberOrNull(text.match(/country_id\s*=\s*["']?(\d+)/)?.[1]
    || text.match(/countryId["']?\s*:\s*["']?(\d+)/)?.[1]);
  const tournamentId = text.match(/tournament_id\s*=\s*["']([^"']+)["']/)?.[1]
    || text.match(/tournament_id["']?\s*:\s*["']([^"']+)["']/)?.[1];
  return {
    ...(countryId === null ? {} : {countryId}),
    ...(tournamentId ? {tournamentId} : {}),
  };
}

function parseFlashscorePlayerStats(settingsPayload, statsPayload) {
  const settings = findEvent(settingsPayload);
  const stats = findEvent(statsPayload);
  if (!settings || !stats) return [];
  const entriesByPlayer = new Map();
  const presentTypes = new Set();
  for (const entry of stats.stats?.entries || []) {
    if (!entry.playerId) continue;
    presentTypes.add(entry.typeId);
    if (!entriesByPlayer.has(entry.playerId)) entriesByPlayer.set(entry.playerId, new Map());
    entriesByPlayer.get(entry.playerId).set(entry.typeId, entry.value ?? entry.rawValue);
  }
  const ratings = new Map((stats.ratings || []).map(rating => [rating.participantId, numberOrNull(rating.value)]));
  const lines = [];
  for (const player of settings.players || []) {
    const participant = player.participant || {};
    const values = entriesByPlayer.get(participant.id);
    if (!participant.id || !player.teamId || !values) continue;
    const countForMatch = typeId => presentTypes.has(typeId) ? countValue(values, typeId) : null;
    const optionalForMatch = typeId => presentTypes.has(typeId) ? optionalValue(values, typeId) : null;
    const minutes = countValue(values, STAT_TYPES.minutes);
    // A lineup can include unused substitutes; only players with minutes count
    // as a match appearance in the historical snapshot.
    if (minutes <= 0) continue;
    const xg = optionalForMatch(STAT_TYPES.expectedGoals);
    const xa = optionalForMatch(STAT_TYPES.expectedAssists);
    const aerialTotal = optionalForMatch(STAT_TYPES.aerialTotal);
    const aerialWon = optionalForMatch(STAT_TYPES.aerialWon);
    const counts = {
      apps: 1,
      min: minutes,
      sh: countForMatch(STAT_TYPES.shots),
      sot: countForMatch(STAT_TYPES.onTarget),
      sob: optionalForMatch(STAT_TYPES.outsideBox),
      g: countForMatch(STAT_TYPES.goals),
      a: countForMatch(STAT_TYPES.assists),
      kp: countForMatch(STAT_TYPES.keyPasses),
      pa: countForMatch(STAT_TYPES.passes),
      pcomp: countForMatch(STAT_TYPES.accuratePasses),
      tk: countForMatch(STAT_TYPES.tackles),
      ic: countForMatch(STAT_TYPES.interceptions),
      awatt: aerialTotal,
      awon: aerialWon,
      fo: countForMatch(STAT_TYPES.fouls),
      off: countForMatch(STAT_TYPES.offsides),
      yc: countForMatch(STAT_TYPES.yellow),
      rc: countForMatch(STAT_TYPES.red),
      xgT: scaledOrNull(xg),
      xaT: scaledOrNull(xa),
      sotf: player.position?.isGoalkeeper ? optionalForMatch(STAT_TYPES.expectedGoalsOnTargetFaced) : null,
      sv: player.position?.isGoalkeeper ? optionalForMatch(STAT_TYPES.saves) : null,
    };
    // Keep this assertion close to the provider boundary so future key changes
    // fail loudly instead of silently producing partial historical data.
    if (Object.keys(counts).some(key => !FOOTBALL_KEYS.includes(key))) throw new Error('invalid Flashscore football count key');
    lines.push({
      playerId: stablePlayerId(participant.id),
      name: String(participant.name || participant.shortDisplayName || '').trim(),
      teamId: stableTeamId(player.teamId),
      pos: positionOf(player.position),
      rating: ratings.get(participant.id) ?? null,
      counts,
    });
  }
  return lines;
}

function explicitLineupRole(player) {
  const boolean = (...keys) => keys.some(key => player[key] === true);
  if (player.inBaseLineup === true) return 'starter';
  if (player.inBaseLineup === false) return 'sub_unused';
  if (boolean('starter', 'isStarter', 'starting', 'isStarting', 'firstEleven', 'isFirstEleven')) return 'starter';
  const roleText = [player.role, player.status, player.type, player.lineupStatus, player.selection]
    .filter(value => typeof value === 'string').join(' ').toLowerCase();
  if (/starter|starting|first[ -]?eleven|first11/.test(roleText)) return 'starter';
  if (/sub[ _-]?used|used substitute|entered|came on/.test(roleText)) return 'sub_used';
  if (boolean('substitute', 'isSubstitute', 'bench', 'isBench', 'unused', 'isUnused')
      || /substitute|bench|unused/.test(roleText)) return 'sub_unused';
  return null;
}

function parseFlashscoreLineups(settingsPayload) {
  const settings = findEvent(settingsPayload);
  if (!settings) return [];
  const candidates = [];
  if (Array.isArray(settings.players)) candidates.push(...settings.players);
  if (Array.isArray(settings.lineups)) candidates.push(...settings.lineups);
  for (const team of settings.teams || []) {
    if (Array.isArray(team.players)) candidates.push(...team.players.map(player => ({...player, teamId: player.teamId || team.id})));
  }
  const seen = new Set();
  const lineups = [];
  for (const player of candidates) {
    const participant = player.participant || player.player || player;
    const sourcePlayerId = participant.id || player.playerId || player.participantId;
    const sourceTeamId = player.teamId || player.team?.id || participant.teamId;
    const role = explicitLineupRole(player);
    if (!sourcePlayerId || !sourceTeamId || !role || seen.has(String(sourcePlayerId))) continue;
    seen.add(String(sourcePlayerId));
    lineups.push({
      sourcePlayerId: stablePlayerId(sourcePlayerId),
      sourceTeamId: stableTeamId(sourceTeamId),
      name: String(participant.name || participant.shortDisplayName || player.name || '').trim(),
      role,
    });
  }
  return lineups;
}

async function fetchText(url, fetchImpl) {
  let response;
  try {
    response = await fetchWithTimeout(fetchImpl, url, {headers: DEFAULT_HEADERS});
  } catch (error) {
    throw new Error(`Flashscore request failed for ${url}: ${error.message}`);
  }
  if (!response.ok) {
    const error = new Error(`Flashscore request returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.text();
}

async function fetchJson(url, fetchImpl) {
  const text = await fetchText(url, fetchImpl);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Flashscore response was not valid JSON');
  }
}

async function mapWithConcurrency(items, limit, mapper) {
  const output = [];
  let cursor = 0;
  let stopped = false;
  async function worker() {
    while (!stopped && cursor < items.length) {
      const index = cursor++;
      try {
        output[index] = await mapper(items[index], index);
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, worker));
  return output;
}

function feedUrl(config, page, type = 'tr') {
  return `${FEED_HOST}/2/x/feed/${type}_1_${config.countryId}_${config.tournamentId}_${config.seasonId}_${page}_0_en_1`;
}

async function fetchFlashscoreFootballCompetition({
  competition,
  season,
  fetchImpl = globalThis.fetch,
  maxMatches,
  includePlayerStats = true,
  matchConcurrency = 4,
  maxPages = 20,
  existingMatches = [],
  refreshAfter,
  includeConfirmedLineups = false,
  lineupLeadMinutes = 180,
  now = () => new Date().toISOString(),
  progress = () => {},
} = {}) {
  const configured = typeof competition === 'string' ? COMPETITIONS[competition] : competition;
  if (!configured) throw new Error(`unknown Flashscore football competition "${competition}"`);
  if (typeof fetchImpl !== 'function') throw new Error('fetchImpl is required');
  // Omitting the season means "whatever is being played now"; naming one means that season and no other.
  const wanted = season ? String(season) : null;
  let pagePath = buildFlashscoreSeasonPath(configured.path, wanted, configured.season);
  let pageHtml = await fetchText(`https://www.flashscore.com${pagePath}`, fetchImpl);
  let shown = parseFlashscorePageSeason(pageHtml);
  if (wanted && !pageShowsSeason(shown, wanted) && pagePath === configured.path) {
    pagePath = buildFlashscoreSeasonPath(configured.path, wanted, shown);
    pageHtml = await fetchText(`https://www.flashscore.com${pagePath}`, fetchImpl);
    shown = parseFlashscorePageSeason(pageHtml);
  }
  if (wanted && !pageShowsSeason(shown, wanted)) throw new Error(`Flashscore page for ${configured.key} season ${wanted} shows ${shown || 'no season'}`);
  // No fallback to the configured season: it goes stale at rollover, and a guess would file matches under the wrong year.
  if (!wanted && !shown) throw new Error(`Flashscore page for ${configured.key} does not say which season it shows`);
  const requestedSeason = wanted || shown;
  const initial = parseFlashscoreResultsPage(pageHtml);
  const pageConfig = parseFlashscoreTournamentPage(pageHtml);
  const config = {...configured, ...pageConfig, season: requestedSeason, seasonId: initial.seasonId};
  let feed = initial.feed;
  for (let page = 1; page <= maxPages; page += 1) {
    const next = await fetchText(feedUrl(config, page, 'tr'), fetchImpl);
    if (!next) break;
    feed += `¬${next}`;
  }
  let fixtureFeed = '';
  let fixtureInitial = null;
  try {
    fixtureInitial = parseFlashscoreFixturesPage(pageHtml);
    fixtureFeed = fixtureInitial.feed;
    for (let page = 1; page <= maxPages; page += 1) {
      const next = await fetchText(feedUrl(config, page, 'tf'), fetchImpl);
      if (!next) break;
      fixtureFeed += `¬${next}`;
    }
  } catch {
    // Some competitions have no upcoming fixtures. Results remain importable.
    fixtureInitial = null;
  }
  let finishedEvents = parseFlashscoreFeed(feed).filter(event => event.status === 'finished' && event.date);
  const finishedById = new Map(finishedEvents.map(event => [event.id, event]));
  finishedEvents = [...finishedById.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id.localeCompare(b.id));
  if (Number.isInteger(maxMatches) && maxMatches >= 0) finishedEvents = finishedEvents.slice(-maxMatches);
  let fixtureEvents = parseFlashscoreFeed(fixtureFeed).filter(event => event.status === 'scheduled' && event.date);
  fixtureEvents = [...new Map(fixtureEvents.map(event => [event.id, event])).values()]
    .filter(event => !finishedById.has(event.id))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id.localeCompare(b.id));
  if (Number.isInteger(maxMatches) && maxMatches >= 0) fixtureEvents = fixtureEvents.slice(0, maxMatches);
  const events = [...finishedEvents, ...fixtureEvents]
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id.localeCompare(b.id));
  const stored = typeof existingMatches === 'function' ? existingMatches(requestedSeason) : existingMatches;
  const existingByEventId = new Map((stored || []).map(match => [
    String(match.id || '').replace(/^flashscore-football-match-/, ''), match,
  ]));
  const observedAt = typeof now === 'function' ? now() : now;
  const observedMs = Date.parse(observedAt);
  if (!Number.isFinite(observedMs)) throw new Error('now must be an ISO timestamp');
  progress({stage: 'events', competition: config.key, events: events.length, finished: finishedEvents.length, fixtures: fixtureEvents.length,
    total: initial.allEventsCount + (fixtureInitial?.allEventsCount || 0)});

  const teamsById = new Map();
  for (const event of events) for (const team of event.teams) teamsById.set(stableTeamId(team.id), {id: stableTeamId(team.id), name: team.name});
  const matches = await mapWithConcurrency(events, matchConcurrency, async (event, index) => {
    let lines = [];
    let teamStats;
    let lineups;
    let lineupsObservedAt;
    if (includePlayerStats && event.status === 'finished') {
      const existing = existingByEventId.get(event.id);
      const reusable = existing?.lines?.length > 0 && (!refreshAfter || String(event.date) < String(refreshAfter));
      if (reusable) {
        lines = existing.lines;
        teamStats = existing.teamStats;
      } else {
        const settingsUrl = `${GRAPHQL_HOST}/pq_graphql?_hash=epmsse&eventId=${encodeURIComponent(event.id)}&projectId=2`;
        const statsUrl = `${GRAPHQL_HOST}/pq_graphql?_hash=epmsd&eventId=${encodeURIComponent(event.id)}&providerId=7`;
        const teamStatsUrl = `${FEED_HOST}/2/x/feed/df_st_1_${encodeURIComponent(event.id)}`;
        try {
          const [settings, stats, rawTeamStats] = await Promise.all([
            fetchJson(settingsUrl, fetchImpl),
            fetchJson(statsUrl, fetchImpl),
            fetchText(teamStatsUrl, fetchImpl).catch(err => {
              if (err?.status === 403 || err?.status === 429) throw err;
              return null;
            }),
          ]);
          lines = parseFlashscorePlayerStats(settings, stats);
          teamStats = rawTeamStats ? parseFlashscoreTeamStats(rawTeamStats) : undefined;
        } catch (error) {
          if (error?.status === 403 || error?.status === 429) throw error;
          // Keep the score and fixture even if a provider has not published its
          // lineup/statistics feed yet. The raw provider payload is not retained.
          lines = [];
        }
      }
    }
    const kickoffMs = Date.parse(event.kickoffTime || '');
    const untilKickoff = kickoffMs - observedMs;
    const nearKickoff = event.status === 'scheduled' && includeConfirmedLineups
      && Number.isFinite(kickoffMs) && untilKickoff <= Number(lineupLeadMinutes) * 60000 && untilKickoff >= -30 * 60000;
    if (nearKickoff) {
      const settingsUrl = `${GRAPHQL_HOST}/pq_graphql?_hash=epmsse&eventId=${encodeURIComponent(event.id)}&projectId=2`;
      try {
        const settings = await fetchJson(settingsUrl, fetchImpl);
        const parsed = parseFlashscoreLineups(settings);
        if (parsed.length) {
          lineups = parsed;
          lineupsObservedAt = new Date(observedMs).toISOString();
        }
      } catch (error) {
        if (error?.status === 403 || error?.status === 429) throw error;
      }
    }
    progress({stage: 'match', competition: config.key, completed: index + 1, total: events.length});
    return {
      id: `flashscore-football-match-${event.id}`,
      date: event.date,
      kickoffTime: event.kickoffTime,
      teams: event.teams.map(team => stableTeamId(team.id)),
      lines,
      ...(teamStats ? {teamStats} : {}),
      ...(lineups ? {lineups, lineupsObservedAt} : {}),
      ...(event.status === 'finished' ? {resultObservedAt: new Date(observedMs).toISOString()} : {}),
      status: event.status,
      score: event.score,
      // Flashscore redirects the compact event-id URL to its canonical slug;
      // unlike the old ?mid form, this link is directly usable by the UI.
      sourceUrl: `https://www.flashscore.com/match/${encodeURIComponent(event.id)}/`,
    };
  });
  return {
    sport: 'football',
    source: 'flashscore-football',
    competition: config.label,
    season: config.season,
    teams: [...teamsById.values()],
    matches,
    ages: {},
    finishedMatches: finishedEvents.length,
    fetchedEvents: matches.length,
    scheduledFixtures: fixtureEvents.length,
    totalEvents: initial.allEventsCount + (fixtureInitial?.allEventsCount || 0),
  };
}

module.exports = {
  COMPETITIONS,
  INTERNATIONAL_COMPETITIONS,
  TOP_DOMESTIC_COMPETITIONS,
  OPT_IN_COMPETITIONS,
  SCHEDULED_OPT_IN_KEYS,
  DEFAULT_COMPETITION_KEYS,
  buildFlashscoreSeasonPath,
  FEED_HOST,
  GRAPHQL_HOST,
  parseFlashscoreFeed,
  parseFlashscorePlayerStats,
  parseFlashscoreLineups,
  parseFlashscoreResultsPage,
  parseFlashscoreFixturesPage,
  parseFlashscoreTournamentPage,
  fetchFlashscoreFootballCompetition,
};
