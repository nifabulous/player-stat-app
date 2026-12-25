'use strict';

// Reviewed club names that differ from the name the results source uses. SportyBet and the
// EuroLeague API spell these clubs differently, so name matching alone creates a second club
// and a second game that never gets a final score. Add a pair only after checking that both
// names played the same fixture.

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
    ['LDLC ASVEL Villeurbanne', 'Lyon-Villeurbanne'],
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
  .map(([league, pairs]) => [league, new Map(pairs.map(([other, results]) => [normalizeTeamName(other), results]))]));

function reviewedTeamName(league, name) {
  return BY_LEAGUE.get(league)?.get(normalizeTeamName(name)) || name;
}

module.exports = {REVIEWED_TEAM_NAMES, reviewedTeamName};
