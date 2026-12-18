'use strict';

// F02 football P1 targets: 30 domestic leagues, 13 continental and international competitions and
// 6 domestic cups. This is demand only. It says which competitions we intend to support and carries no
// provider ids; a competition is "supported" only when coverage-audit.js finds verified provider wiring
// and real data. The shared competition registry (platform workstream C01) consumes this list.

const league = (key, name, country, format, aliases = [], tier = 1) =>
  ({key, name, country, kind: 'league', group: 'domestic-league', tier, format, aliases});
const continental = (key, name, format, aliases = []) =>
  ({key, name, country: null, kind: 'cup', group: 'continental', tier: null, format, aliases});
const international = (key, name, format, aliases = []) =>
  ({key, name, country: null, kind: 'international', group: 'international', tier: null, format, aliases});
const cup = (key, name, country, aliases = []) =>
  ({key, name, country, kind: 'cup', group: 'domestic-cup', tier: null, format: 'split', aliases});

// Aliases are matched exactly, so an alias shared by several countries ("Championship", "Superliga", "League Cup")
// is left out; the full name is the key.
const P1_FOOTBALL_TARGETS = Object.freeze([
  league('premier-league', 'Premier League', 'England', 'split'),
  league('la-liga', 'La Liga', 'Spain', 'split', ['LaLiga']),
  league('serie-a', 'Serie A', 'Italy', 'split'),
  league('bundesliga', 'Bundesliga', 'Germany', 'split', ['1. Bundesliga']),
  league('ligue-1', 'Ligue 1', 'France', 'split'),
  league('primeira-liga', 'Primeira Liga', 'Portugal', 'split', ['Liga Portugal']),
  league('eredivisie', 'Eredivisie', 'Netherlands', 'split'),
  league('belgian-pro-league', 'Belgian Pro League', 'Belgium', 'split'),
  league('turkish-super-lig', 'Turkish Super Lig', 'Turkey', 'split', ['Super Lig']),
  league('scottish-premiership', 'Scottish Premiership', 'Scotland', 'split'),
  league('efl-championship', 'EFL Championship', 'England', 'split', [], 2),
  league('2-bundesliga', '2. Bundesliga', 'Germany', 'split', ['Bundesliga 2'], 2),
  league('la-liga-2', 'La Liga 2', 'Spain', 'split', ['LaLiga 2', 'LaLiga2'], 2),
  league('serie-b', 'Serie B', 'Italy', 'split', [], 2),
  league('ligue-2', 'Ligue 2', 'France', 'split', [], 2),
  league('austrian-bundesliga', 'Austrian Bundesliga', 'Austria', 'split'),
  league('swiss-super-league', 'Swiss Super League', 'Switzerland', 'split'),
  league('danish-superliga', 'Danish Superliga', 'Denmark', 'split'),
  league('greek-super-league', 'Greek Super League', 'Greece', 'split', ['Super League Greece']),
  league('norwegian-eliteserien', 'Norwegian Eliteserien', 'Norway', 'calendar', ['Eliteserien']),
  league('brazilian-serie-a', 'Brazilian Serie A', 'Brazil', 'calendar', ['Brasileirao']),
  league('argentine-primera-division', 'Argentine Primera Division', 'Argentina', 'calendar',
    ['Argentine Liga Profesional', 'Primera LPF']),
  league('mls', 'Major League Soccer', 'United States', 'calendar', ['MLS', 'Major League Soccer (MLS)']),
  league('liga-mx', 'Liga MX', 'Mexico', 'split'),
  league('saudi-pro-league', 'Saudi Pro League', 'Saudi Arabia', 'split'),
  league('j1-league', 'J1 League', 'Japan', 'calendar'),
  league('k-league-1', 'K League 1', 'South Korea', 'calendar'),
  league('chinese-super-league', 'Chinese Super League', 'China', 'calendar'),
  league('allsvenskan', 'Allsvenskan', 'Sweden', 'calendar'),
  league('polish-ekstraklasa', 'Polish Ekstraklasa', 'Poland', 'split', ['Ekstraklasa']),

  continental('uefa-champions-league', 'UEFA Champions League', 'split', ['Champions League']),
  continental('uefa-europa-league', 'UEFA Europa League', 'split', ['Europa League']),
  continental('uefa-conference-league', 'UEFA Conference League', 'split', ['Conference League', 'UEFA Europa Conference League']),
  international('uefa-nations-league', 'UEFA Nations League', 'split'),
  international('uefa-euro', 'UEFA Euro', 'calendar', ['European Championship', 'Euros']),
  international('fifa-world-cup', 'FIFA World Cup', 'calendar', ['World Cup']),
  international('africa-cup-of-nations', 'African Cup of Nations', 'calendar', ['Africa Cup of Nations', 'AFCON']),
  international('copa-america', 'Copa America', 'calendar'),
  continental('copa-libertadores', 'Copa Libertadores', 'calendar', ['CONMEBOL Libertadores']),
  continental('copa-sudamericana', 'Copa Sudamericana', 'calendar', ['CONMEBOL Sudamericana']),
  continental('afc-champions-league-elite', 'AFC Champions League Elite', 'split', ['AFC Champions League']),
  continental('caf-champions-league', 'CAF Champions League', 'split'),
  continental('fifa-club-world-cup', 'FIFA Club World Cup', 'calendar', ['Club World Cup']),

  cup('fa-cup', 'FA Cup', 'England'),
  cup('efl-cup', 'EFL Cup', 'England', ['Carabao Cup']),
  cup('copa-del-rey', 'Copa del Rey', 'Spain'),
  cup('coppa-italia', 'Coppa Italia', 'Italy', ['Italian Cup']),
  cup('dfb-pokal', 'DFB-Pokal', 'Germany', ['DFB Cup']),
  cup('coupe-de-france', 'Coupe de France', 'France', ['French Cup']),
]);

module.exports = {P1_FOOTBALL_TARGETS};
