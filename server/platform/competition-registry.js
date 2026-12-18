'use strict';

const REGISTRY = [
  {
    sport: 'basketball', key: 'nba', label: 'NBA', aliases: ['nba', 'national basketball association'], active: true,
    seasonFormat: 'split-year', priority: 1, league: 'NBA', providers: ['espn-schedule', 'stake-sportsbook'],
    capabilities: ['fixtures', 'player-boxscores', 'injuries', 'player-props', 'moneyline', 'spread', 'totals'],
    rules: {periods: 4, periodMinutes: 12, regulationMinutes: 48, playerFoulLimit: 6},
  },
  {
    sport: 'basketball', key: 'wnba', label: 'WNBA', aliases: ['wnba', "women's national basketball association"], active: false,
    seasonFormat: 'calendar-year', priority: 2, league: 'WNBA', providers: ['espn-schedule'],
    capabilities: ['fixtures', 'player-boxscores', 'injuries', 'moneyline', 'spread', 'totals'],
    rules: {periods: 4, periodMinutes: 10, regulationMinutes: 40, playerFoulLimit: 6},
  },
  {
    sport: 'basketball', key: 'euroleague', label: 'EuroLeague', aliases: ['euroleague', 'euro league'], active: false,
    seasonFormat: 'split-year', priority: 3, league: 'EuroLeague', providers: ['flashscore-web'],
    capabilities: ['fixtures', 'player-boxscores', 'moneyline', 'spread', 'totals'],
    rules: {periods: 4, periodMinutes: 10, regulationMinutes: 40, playerFoulLimit: 5},
  },
  {
    sport: 'football', key: 'premier-league', label: 'Premier League', aliases: ['premier league', 'epl', 'england premier league'], active: true,
    seasonFormat: 'split-year', priority: 1, league: 'Premier League', providers: ['flashscore-web', 'stake-sportsbook', 'sportybet'],
    capabilities: ['fixtures', 'player-boxscores', 'lineups', 'injuries', 'player-props', 'match-markets'],
    rules: {periods: 2, regulationMinutes: 90, extraTimeSupported: true},
  },
  {
    sport: 'football', key: 'la-liga', label: 'La Liga', aliases: ['la liga', 'laliga', 'spanish primera division'], active: false,
    seasonFormat: 'split-year', priority: 2, league: 'La Liga', providers: ['flashscore-web', 'stake-sportsbook'],
    capabilities: ['fixtures', 'player-boxscores', 'lineups', 'match-markets'],
    rules: {periods: 2, regulationMinutes: 90, extraTimeSupported: true},
  },
  {
    sport: 'football', key: 'serie-a', label: 'Serie A', aliases: ['serie a', 'italian serie a'], active: false,
    seasonFormat: 'split-year', priority: 2, league: 'Serie A', providers: ['flashscore-web', 'stake-sportsbook'],
    capabilities: ['fixtures', 'player-boxscores', 'lineups', 'match-markets'],
    rules: {periods: 2, regulationMinutes: 90, extraTimeSupported: true},
  },
  {
    sport: 'football', key: 'bundesliga', label: 'Bundesliga', aliases: ['bundesliga', 'german bundesliga'], active: false,
    seasonFormat: 'split-year', priority: 2, league: 'Bundesliga', providers: ['flashscore-web', 'stake-sportsbook'],
    capabilities: ['fixtures', 'player-boxscores', 'lineups', 'match-markets'],
    rules: {periods: 2, regulationMinutes: 90, extraTimeSupported: true},
  },
  {
    sport: 'football', key: 'ligue-1', label: 'Ligue 1', aliases: ['ligue 1', 'french ligue 1'], active: false,
    seasonFormat: 'split-year', priority: 2, league: 'Ligue 1', providers: ['flashscore-web', 'stake-sportsbook'],
    capabilities: ['fixtures', 'player-boxscores', 'lineups', 'match-markets'],
    rules: {periods: 2, regulationMinutes: 90, extraTimeSupported: true},
  },
];

const byKey = new Map(REGISTRY.map(item => [`${item.sport}:${item.key}`, Object.freeze({...item, aliases: Object.freeze([...item.aliases]), capabilities: Object.freeze([...item.capabilities]), providers: Object.freeze([...item.providers]), rules: Object.freeze({...item.rules})})]));
const aliasIndex = new Map();
for (const item of byKey.values()) {
  for (const alias of [item.key, item.label, ...item.aliases]) aliasIndex.set(`${item.sport}:${normalize(alias)}`, item.key);
}

function normalize(value) {
  return String(value || '').trim().toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
}

function resolveCompetition(sport, value) {
  const key = aliasIndex.get(`${sport}:${normalize(value)}`);
  return key ? byKey.get(`${sport}:${key}`) || null : null;
}

function getCompetition(sport, key) {
  return byKey.get(`${sport}:${String(key || '').trim().toLowerCase()}`) || byKey.get(`${sport}:${normalize(key)}`) || null;
}

function listCompetitions({sport = null, activeOnly = false} = {}) {
  return [...byKey.values()].filter(item => (!sport || item.sport === sport) && (!activeOnly || item.active))
    .sort((left, right) => left.priority - right.priority || left.label.localeCompare(right.label));
}

function seasonIsValid(competition, season) {
  const item = typeof competition === 'string' ? resolveCompetition('basketball', competition) || resolveCompetition('football', competition) : competition;
  if (!item || typeof season !== 'string') return false;
  if (item.seasonFormat === 'calendar-year') return /^\d{4}$/.test(season);
  const match = season.match(/^(\d{4})\/(\d{2})$/);
  return Boolean(match) && match[2] === String((Number(match[1]) + 1) % 100).padStart(2, '0');
}

module.exports = {REGISTRY: Object.freeze([...byKey.values()]), getCompetition, listCompetitions, normalize, resolveCompetition, seasonIsValid};
