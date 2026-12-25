'use strict';

// Reviewed club names that name matching cannot join. Each pair is [other name, name of the team
// to use]. Without it a second club and a second game appear, and that game never gets a final
// score. The team to use is the one the results source already uses, or for EuroLeague the one
// that holds the player history. Add a pair only after checking both names played one fixture.

const {normalizeTeamName} = require('./team-matching');

const REVIEWED_TEAM_NAMES = Object.freeze({
  'ABA League': [
    ['KD Ilirija', 'Perspektiva Ilirija'],
    ['KK Bosna Royal Sarajevo', 'KK Bosna'],
  ],
  'Basketball Champions League': [
    ['BC Rytas Vilnius', 'Rytas'],
    ['BK Sabah Baku', 'Sabah BC'],
    ['Baskets Bonn', 'Bonn'],
    ['CB Malaga', 'Unicaja'],
    ['Legia Warszawa', 'Legia'],
  ],
  'Chinese Basketball Association': [
    ['Jilin Northeast Tigers', 'Jilin'],
    ['Nanjing Monkey Kings', 'Nanjing Tongxi'],
    ['Shanxi Loongs', 'Shanxi Zhongyu'],
    ['Zhejiang Golden Bulls', 'Zhejiang Chouzhou'],
    ['Zhejiang Zhe Zheng Lions', 'Zhejiang Guangsha'],
  ],
  EuroCup: [
    ['BC Aris Thessaloniki', 'Aris'],
    ['BC Roma Spqr', 'BC Roma'],
    ['Bahcesehir Koleji', 'Bahcesehir Kol.'],
    ['CB 1939 Canarias', 'Tenerife'],
    ['Derthona Basket', 'Tortona'],
    ['FC Universitatea Cluj', 'Cluj-Napoca'],
    ['KK Bosna Royal Sarajevo', 'KK Bosna'],
    ['Ratiopharm Ulm', 'Ulm'],
    ['Tofas SK Bursa', 'Tofas'],
  ],
  EuroLeague: [
    ['ASVEL Lyon-Villeurbanne', 'LDLC ASVEL Villeurbanne'],
    ['Lyon-Villeurbanne', 'LDLC ASVEL Villeurbanne'],
  ],
  'French LNB Élite': [
    ['JDA Dijon Basket', 'Dijon'],
  ],
  NBA: [
    ['LA Clippers', 'Los Angeles Clippers'],
  ],
  'Turkish Basketball Super League': [
    ['Bahcesehir Koleji', 'Bahcesehir Kol.'],
  ],
});

const BY_LEAGUE = new Map(Object.entries(REVIEWED_TEAM_NAMES)
  .map(([league, pairs]) => [league, new Map(pairs.map(([other, used]) => [normalizeTeamName(other), used]))]));

function reviewedTeamName(league, name) {
  return BY_LEAGUE.get(league)?.get(normalizeTeamName(name)) || name;
}

module.exports = {REVIEWED_TEAM_NAMES, reviewedTeamName};
