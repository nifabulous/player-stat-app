'use strict';

const DEFAULT_BASKETBALL_LEAGUE = 'NBA';

/**
 * Configuration for the 15 P1 basketball competitions.
 * NBA remains the backward-compatible default when competition/league is omitted.
 */
const BASKETBALL_COMPETITIONS = Object.freeze([
  {
    id: 'nba',
    league: 'NBA',
    name: 'NBA',
    country: 'USA',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'America/New_York',
    regulationMinutes: 48,
    periodCount: 4,
    periodMinutes: 12,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 6,
    teamTotalMinutes: 240,
    defaultLeagueScoringAverage: 112,
    starterRoleMinutesBenchmark: 36,
    aliases: ['nba', 'national basketball association'],
  },
  {
    id: 'euroleague',
    league: 'EuroLeague',
    name: 'EuroLeague',
    country: 'Europe',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'Europe/Berlin',
    regulationMinutes: 40,
    periodCount: 4,
    periodMinutes: 10,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 5,
    teamTotalMinutes: 200,
    defaultLeagueScoringAverage: 82,
    starterRoleMinutesBenchmark: 30,
    aliases: ['euroleague', 'euro league', 'turkish airlines euroleague'],
  },
  {
    id: 'eurocup',
    league: 'EuroCup',
    name: 'EuroCup',
    country: 'Europe',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'Europe/Berlin',
    regulationMinutes: 40,
    periodCount: 4,
    periodMinutes: 10,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 5,
    teamTotalMinutes: 200,
    defaultLeagueScoringAverage: 81,
    starterRoleMinutesBenchmark: 30,
    aliases: ['eurocup', 'euro cup', 'bkt eurocup'],
  },
  {
    id: 'wnba',
    league: 'WNBA',
    name: 'WNBA',
    country: 'USA',
    priority: 'P1',
    seasonFormat: 'calendar',
    timezone: 'America/New_York',
    regulationMinutes: 40,
    periodCount: 4,
    periodMinutes: 10,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 6,
    teamTotalMinutes: 200,
    defaultLeagueScoringAverage: 82,
    starterRoleMinutesBenchmark: 30,
    aliases: ['wnba'],
  },
  {
    id: 'liga-acb',
    league: 'Spanish Liga ACB',
    name: 'Spanish Liga ACB',
    country: 'Spain',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'Europe/Madrid',
    regulationMinutes: 40,
    periodCount: 4,
    periodMinutes: 10,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 5,
    teamTotalMinutes: 200,
    defaultLeagueScoringAverage: 82,
    starterRoleMinutesBenchmark: 30,
    aliases: ['acb', 'liga acb', 'spanish liga acb', 'liga endesa'],
  },
  {
    id: 'turkish-bsl',
    league: 'Turkish Basketball Super League',
    name: 'Turkish Basketball Super League',
    country: 'Turkey',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'Europe/Istanbul',
    regulationMinutes: 40,
    periodCount: 4,
    periodMinutes: 10,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 5,
    teamTotalMinutes: 200,
    defaultLeagueScoringAverage: 83,
    starterRoleMinutesBenchmark: 30,
    aliases: ['bsl', 'turkish bsl', 'turkish basketball super league', 'super lig basketball'],
  },
  {
    id: 'german-bbl',
    league: 'German Basketball Bundesliga',
    name: 'German Basketball Bundesliga',
    country: 'Germany',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'Europe/Berlin',
    regulationMinutes: 40,
    periodCount: 4,
    periodMinutes: 10,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 5,
    teamTotalMinutes: 200,
    defaultLeagueScoringAverage: 83,
    starterRoleMinutesBenchmark: 30,
    aliases: ['bbl', 'german bbl', 'german basketball bundesliga', 'easycredit bbl'],
  },
  {
    id: 'italian-lba',
    league: 'Italian Lega Basket Serie A',
    name: 'Italian Lega Basket Serie A',
    country: 'Italy',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'Europe/Rome',
    regulationMinutes: 40,
    periodCount: 4,
    periodMinutes: 10,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 5,
    teamTotalMinutes: 200,
    defaultLeagueScoringAverage: 81,
    starterRoleMinutesBenchmark: 30,
    aliases: ['lba', 'lega basket serie a', 'italian lega basket serie a'],
  },
  {
    id: 'french-lnb-elite',
    league: 'French LNB Élite',
    name: 'French LNB Élite',
    country: 'France',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'Europe/Paris',
    regulationMinutes: 40,
    periodCount: 4,
    periodMinutes: 10,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 5,
    teamTotalMinutes: 200,
    defaultLeagueScoringAverage: 81,
    starterRoleMinutesBenchmark: 30,
    aliases: ['lnb', 'lnb elite', 'french lnb elite', 'betclic elite'],
  },
  {
    id: 'greek-gbbl',
    league: 'Greek Basketball League',
    name: 'Greek Basketball League',
    country: 'Greece',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'Europe/Athens',
    regulationMinutes: 40,
    periodCount: 4,
    periodMinutes: 10,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 5,
    teamTotalMinutes: 200,
    defaultLeagueScoringAverage: 79,
    starterRoleMinutesBenchmark: 30,
    aliases: ['gbl', 'greek basket league', 'greek basketball league', 'a1 ethniki'],
  },
  {
    id: 'australian-nbl',
    league: 'Australian NBL',
    name: 'Australian NBL',
    country: 'Australia',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'Australia/Sydney',
    regulationMinutes: 40,
    periodCount: 4,
    periodMinutes: 10,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 5,
    teamTotalMinutes: 200,
    defaultLeagueScoringAverage: 91,
    starterRoleMinutesBenchmark: 30,
    aliases: ['nbl', 'australian nbl'],
  },
  {
    id: 'bcl',
    league: 'Basketball Champions League',
    name: 'Basketball Champions League',
    country: 'Europe',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'Europe/Berlin',
    regulationMinutes: 40,
    periodCount: 4,
    periodMinutes: 10,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 5,
    teamTotalMinutes: 200,
    defaultLeagueScoringAverage: 80,
    starterRoleMinutesBenchmark: 30,
    aliases: ['bcl', 'basketball champions league', 'fiba champions league'],
  },
  {
    id: 'aba-league',
    league: 'ABA League',
    name: 'ABA League',
    country: 'Balkans',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'Europe/Belgrade',
    regulationMinutes: 40,
    periodCount: 4,
    periodMinutes: 10,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 5,
    teamTotalMinutes: 200,
    defaultLeagueScoringAverage: 81,
    starterRoleMinutesBenchmark: 30,
    aliases: ['aba', 'aba league', 'admiralbet aba league'],
  },
  {
    id: 'ncaa-d1-men',
    league: "NCAA Division I Men's Basketball",
    name: "NCAA Division I Men's Basketball",
    country: 'USA',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'America/New_York',
    regulationMinutes: 40,
    periodCount: 2,
    periodMinutes: 20,
    periodType: 'half',
    overtimeMinutes: 5,
    foulLimit: 5,
    teamTotalMinutes: 200,
    defaultLeagueScoringAverage: 74,
    starterRoleMinutesBenchmark: 30,
    aliases: ['ncaa', 'ncaam', 'ncaa d1', "ncaa division i men's basketball"],
  },
  {
    id: 'cba',
    league: 'Chinese Basketball Association',
    name: 'Chinese Basketball Association',
    country: 'China',
    priority: 'P1',
    seasonFormat: 'split',
    timezone: 'Asia/Shanghai',
    regulationMinutes: 48,
    periodCount: 4,
    periodMinutes: 12,
    periodType: 'quarter',
    overtimeMinutes: 5,
    foulLimit: 6,
    teamTotalMinutes: 240,
    defaultLeagueScoringAverage: 102,
    starterRoleMinutesBenchmark: 36,
    aliases: ['cba', 'chinese basketball association'],
  },
]);

const ALIAS_INDEX = new Map();
for (const comp of BASKETBALL_COMPETITIONS) {
  ALIAS_INDEX.set(comp.id.toLowerCase(), comp);
  ALIAS_INDEX.set(comp.league.toLowerCase(), comp);
  ALIAS_INDEX.set(comp.name.toLowerCase(), comp);
  for (const alias of comp.aliases) {
    ALIAS_INDEX.set(alias.toLowerCase(), comp);
  }
}

function normalizeLookup(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

/**
 * Resolves a basketball competition by ID, league name, or alias.
 * Defaults to NBA when omitted, and throws for unknown explicit values.
 */
function resolveBasketballCompetition(leagueOrId) {
  if (leagueOrId === null || leagueOrId === undefined || String(leagueOrId).trim() === '') {
    return ALIAS_INDEX.get('nba');
  }
  const key = normalizeLookup(leagueOrId);
  const match = ALIAS_INDEX.get(key);
  if (!match) {
    throw new Error(`Unsupported basketball competition: ${leagueOrId}`);
  }
  return match;
}

function getCompetitionRules(leagueOrId) {
  return resolveBasketballCompetition(leagueOrId);
}

function listBasketballCompetitions({priority = null} = {}) {
  if (!priority) return [...BASKETBALL_COMPETITIONS];
  return BASKETBALL_COMPETITIONS.filter(c => c.priority === priority);
}

module.exports = {
  BASKETBALL_COMPETITIONS,
  DEFAULT_BASKETBALL_LEAGUE,
  getCompetitionRules,
  listBasketballCompetitions,
  resolveBasketballCompetition,
};
