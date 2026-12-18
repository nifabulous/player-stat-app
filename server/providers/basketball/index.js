'use strict';

const {resolveBasketballCompetition, listBasketballCompetitions} = require('../../basketball/competitions');
const euroleague = require('./euroleague');
const flashscoreBasketball = require('./flashscore-basketball');

const FLASHSCORE_SUPPORTED = Object.freeze([
  'fixtures',
  'team-stats',
  'player-boxscores',
  'period-scores',
]);

const FLASHSCORE_UNSUPPORTED = Object.freeze([
  'injuries',
  'rosters',
  'personal-fouls',
  'market-quotes',
]);

function getBasketballProviderCapabilities(league = 'NBA') {
  const competition = resolveBasketballCompetition(league);
  if (competition.id === 'euroleague') {
    return {
      competitionId: competition.id,
      league: competition.league,
      primaryProvider: 'euroleague-api',
      providers: ['euroleague-api', 'flashscore-web'],
      capabilities: euroleague.getEuroLeagueProviderCapabilities(),
    };
  }
  if (competition.id === 'nba') {
    return {
      competitionId: competition.id,
      league: competition.league,
      primaryProvider: 'espn-schedule',
      providers: ['espn-schedule', 'flashscore-web', 'stake-sportsbook'],
      capabilities: {
        provider: 'espn-schedule',
        competitionId: 'nba',
        league: 'NBA',
        requiresPaidKey: false,
        supported: ['fixtures', 'team-stats', 'player-boxscores', 'injuries', 'period-scores', 'market-quotes'],
        unsupported: [],
      },
    };
  }
  return {
    competitionId: competition.id,
    league: competition.league,
    primaryProvider: 'flashscore-web',
    providers: ['flashscore-web'],
    capabilities: {
      provider: 'flashscore-web',
      competitionId: competition.id,
      league: competition.league,
      requiresPaidKey: false,
      supported: FLASHSCORE_SUPPORTED,
      unsupported: FLASHSCORE_UNSUPPORTED,
      notes: 'Uses manual or captured Flashscore basketball payloads; unverified markets remain unavailable.',
    },
  };
}

function listBasketballProviderCapabilities() {
  return listBasketballCompetitions().map(comp => getBasketballProviderCapabilities(comp.league));
}

module.exports = {
  euroleague,
  flashscoreBasketball,
  getBasketballProviderCapabilities,
  listBasketballProviderCapabilities,
};
