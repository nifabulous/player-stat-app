'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {fetchSportyBetFootballEvents, normalizeSportyBetEvents, normalizeSportyBetMarketQuotes, marketLine, requestHeaders, validateBaseUrl} = require('../server/providers/sportybet-football');

function response(body, status = 200) {
  return {ok: status >= 200 && status < 300, status, json: async () => body};
}

const event = {
  eventId: 'sr:match:1', estimateStartTime: 1796473800000, homeTeamName: 'Chelsea', awayTeamName: 'Liverpool',
  markets: [
    {id: '1', name: '1X2', outcomes: [{id: '1', desc: 'Home', odds: '3.38'}, {id: '2', desc: 'Draw', odds: '3.91'}, {id: '3', desc: 'Away', odds: '2.14'}]},
    {id: '18', name: 'Over/Under', specifier: 'total=2.5', outcomes: [{id: '12', desc: 'Over 2.5', odds: '1.55'}, {id: '13', desc: 'Under 2.5', odds: '2.50'}]},
    {id: '18', name: 'Over/Under', specifier: 'total=3.5', outcomes: [{id: '12', desc: 'Over 3.5', odds: '2.35'}, {id: '13', desc: 'Under 3.5', odds: '1.63'}]},
  ],
};

test('SportyBet market lines are read from the total specifier', () => {
  assert.equal(marketLine({specifier: 'total=2.5'}), 2.5);
  assert.equal(marketLine({specifier: 'foo=x&total=3.5'}), 3.5);
  assert.equal(marketLine({specifier: 'foo=x'}), null);
});

test('normalizes SportyBet events into the importer shape and keeps the 2.5 goal line', () => {
  const matches = normalizeSportyBetEvents([event]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].startsAt, event.estimateStartTime);
  assert.equal(matches[0].homeTeam, 'Chelsea');
  assert.equal(matches[0].markets.length, 2);
  assert.deepEqual(matches[0].markets[1].outcomes.map(item => item.name), ['Over 2.5', 'Under 2.5']);
  assert.equal(matches[0].markets[1].line, 2.5);
});

test('SportyBet football feed paginates, caches pages, and sends the required public headers', async () => {
  const requested = [];
  const fetchImpl = async (url, options) => {
    requested.push({url: String(url), headers: options.headers});
    const page = new URL(url).searchParams.get('pageNum');
    return response({bizCode: 10000, data: {totalNum: 2, tournaments: [{id: 't', name: 'Premier League', events: page === '1' ? [event] : [{...event, eventId: 'sr:match:2'}]}]}});
  };
  const result = await fetchSportyBetFootballEvents({fetchImpl, baseUrl: 'https://www.sportybet.com/api/ng', pageSize: 1, maxPages: 4, now: '2026-12-05T10:00:00.000Z'});
  assert.equal(result.events.length, 2);
  assert.equal(result.requests, 2);
  assert.match(requested[0].url, /pcUpcomingEvents/);
  assert.equal(new URL(requested[0].url).searchParams.has('option'), false);
  assert.equal(requested[0].headers.operid, '2');
  assert.equal(requested[0].headers.countrycode, 'NG');
  assert.match(requested[0].headers.referer, /sportybet\.com\/ng/);
});

test('SportyBet base URL is restricted to its HTTPS host', () => {
  assert.throws(() => validateBaseUrl('http://www.sportybet.com/api/ng'), /HTTPS/);
  assert.throws(() => validateBaseUrl('https://example.com/api/ng'), /sportybet\.com/);
  assert.equal(requestHeaders({country: 'ng'})['current-country'], 'NG');
});

test('normalizes SportyBet BTTS, double chance, correct score, corners, cards, and player props', () => {
  const quotes = normalizeSportyBetMarketQuotes({
    eventId: 'sr:match:1', homeTeamName: 'Chelsea', awayTeamName: 'Liverpool', markets: [
      {id: '1', outcomes: [{id: '1', desc: 'Home', odds: '1.7', isActive: 1}]},
      {id: '18', specifier: 'total=1.5', outcomes: [{id: '12', desc: 'Over 1.5', odds: '1.4', isActive: 1}]},
      {id: '29', outcomes: [{id: '74', desc: 'Yes', odds: '1.5', isActive: 1}, {id: '76', desc: 'No', odds: '2.6', isActive: 1}]},
      {id: '10', outcomes: [{id: '9', desc: 'Home or Draw', odds: '1.7', isActive: 1}]},
      {id: '16', specifier: 'hcp=-0.5', outcomes: [{id: '90', desc: 'Home (-0.5)', odds: '1.7', isActive: 1}]},
      {id: '45', outcomes: [{id: '274', desc: '0:0', odds: '18', isActive: 1}]},
      {id: '166', specifier: 'total=8.5', outcomes: [{id: '12', desc: 'Over 8.5', odds: '1.4', isActive: 1}]},
      {id: '139', specifier: 'total=3.5', outcomes: [{id: '13', desc: 'Under 3.5', odds: '3.7', isActive: 1}]},
      {id: '775', specifier: 'variant=pre:playerprops:1:7', outcomes: [{id: 'pre:playerprops:1:7:1', desc: 'Player 7 1+', playerName: 'Player 7', playerScore: '1+', odds: '2.6', isActive: 1}]},
    ],
  });
  assert.deepEqual([...new Set(quotes.map(quote => quote.market))].sort(), ['btts', 'cards_total', 'corners_total', 'correct_score', 'double_chance', 'handicap', 'player_goals', 'result', 'total_goals']);
  const player = quotes.find(quote => quote.market === 'player_goals');
  assert.equal(player.entityType, 'player');
  assert.equal(player.entityKey, '7');
  assert.equal(player.entityName, 'Player 7');
  assert.equal(player.line, 1);
  assert.equal(quotes.find(quote => quote.market === 'handicap').line, -0.5);
  assert.equal(quotes.find(quote => quote.market === 'total_goals').line, 1.5);
});

test('SportyBet feed normalizes _t cache-buster out of api_cache keys so recurring fetches overwrite in place', async () => {
  const {openDb} = require('../server/db');
  const db = openDb(':memory:');
  const fetchImpl = async () => response({bizCode: 10000, data: {totalNum: 1, tournaments: [{id: 't', name: 'Premier League', events: [event]}]}});
  await fetchSportyBetFootballEvents({fetchImpl, db, pageSize: 10, maxPages: 1, now: '2026-12-05T10:00:00.000Z'});
  await fetchSportyBetFootballEvents({fetchImpl, db, pageSize: 10, maxPages: 1, now: '2026-12-05T10:20:00.000Z'});
  const count = db.prepare('SELECT COUNT(*) AS n FROM api_cache').get().n;
  assert.equal(count, 1);
  db.close();
});

test('SportyBet matching ignores Youth League and SRL tournaments with identical team names', () => {
  const {matchCanonical} = require('../server/providers/stake-football');
  const games = [{
    matchId: 'ucl-1', matchDate: '2026-12-08', kickoffTime: '2026-12-08T17:45:00.000Z',
    homeName: 'Viking', awayName: 'Feyenoord',
  }];
  assert.equal(matchCanonical({
    eventId: 'sr:match:srl', startsAt: '2026-12-08T11:45:00.000Z', tournamentName: 'UEFA Champions League SRL',
    homeTeam: 'Viking FK Srl', awayTeam: 'Feyenoord SRL',
  }, games, {competition: 'UEFA Champions League'}), null);
  assert.equal(matchCanonical({
    eventId: 'sr:match:yl', startsAt: '2026-12-08T14:00:00.000Z', tournamentName: 'UEFA Youth League',
    homeTeam: 'Viking', awayTeam: 'Feyenoord',
  }, games, {competition: 'UEFA Champions League'}), null);
  assert.equal(matchCanonical({
    eventId: 'sr:match:sr', startsAt: '2026-12-08T17:45:00.000Z', tournamentName: 'UEFA Champions League',
    homeTeam: 'Viking FK', awayTeam: 'Feyenoord',
  }, games, {competition: 'UEFA Champions League'})?.matchId, 'ucl-1');
  assert.equal(matchCanonical({
    eventId: 'sr:match:afc', startsAt: '2026-12-08T17:45:00.000Z', tournamentName: 'AFC Champions League Elite',
    homeTeam: 'Viking', awayTeam: 'Feyenoord',
  }, games, {competition: 'UEFA Champions League'}), null);
  assert.equal(matchCanonical({
    eventId: 'sr:match:ll', startsAt: '2026-12-08T17:45:00.000Z', tournamentName: 'LaLiga',
    homeTeam: 'Viking', awayTeam: 'Feyenoord',
  }, games, {competition: 'La Liga'})?.matchId, 'ucl-1');
  assert.equal(matchCanonical({
    eventId: 'sr:match:ll2', startsAt: '2026-12-08T17:45:00.000Z', tournamentName: 'LaLiga 2',
    homeTeam: 'Viking', awayTeam: 'Feyenoord',
  }, games, {competition: 'La Liga'}), null);
  assert.equal(matchCanonical({
    eventId: 'sr:match:unk', startsAt: '2026-12-08T17:45:00.000Z', tournamentName: 'Premier League',
    homeTeam: 'Viking', awayTeam: 'Feyenoord',
  }, games, {competition: 'Unknown Cup'}), null);
});

test('SportyBet matching resolves European club transliterations and shorthand aliases', () => {
  const {matchCanonical} = require('../server/providers/stake-football');
  const pairs = [
    ['UEFA Champions League', 'Slovan Bratislava', 'Shakhtar Donetsk', 'Slovan Bratislava', 'Shakhtar D', '2026-12-09T17:45:00.000Z'],
    ['UEFA Champions League', 'Lens', 'Bodo/Glimt', 'Lens', 'Bodoe/Glimt', '2026-12-09T20:00:00.000Z'],
    ['UEFA Champions League', 'PSV', 'Atl. Madrid', 'PSV Eindhoven', 'Atletico Madrid', '2026-12-09T20:00:00.000Z'],
    ['UEFA Europa League', 'Lech Poznan (Pol)', 'Ferencváros', 'KKS Lech Poznan', 'Ferencvarosi Budapest', '2026-12-10T20:00:00.000Z'],
    ['UEFA Europa League', 'Lyon (Fra)', 'Royale Union SG (Bel)', 'Lyon', 'Union Gilloise', '2026-12-10T20:00:00.000Z'],
    ['UEFA Europa League', 'Levski Sofia (Bul)', 'Lillestrom', 'PFC Levski Sofia', 'Lillestroem SK', '2026-12-10T20:00:00.000Z'],
    ['UEFA Conference League', 'Hearts (Sco)', 'Borac Banja Luka (Bih)', 'Heart of Midlothian FC', 'FK Borac Banja Luka', '2026-12-10T20:00:00.000Z'],
  ];
  for (const [competition, dbHome, dbAway, feedHome, feedAway, kickoff] of pairs) {
    const matched = matchCanonical({
      eventId: `ev-${dbHome}`,
      startsAt: kickoff,
      tournamentName: competition,
      homeTeam: feedHome,
      awayTeam: feedAway,
    }, [{
      matchId: `m-${dbHome}`,
      matchDate: kickoff.slice(0, 10),
      kickoffTime: kickoff,
      homeName: dbHome,
      awayName: dbAway,
    }], {competition});
    assert.equal(matched?.matchId, `m-${dbHome}`, `${feedHome} vs ${feedAway}`);
  }
});

test('country-qualified overrides match Saudi Super Cup but reject non-Saudi Super Cup', () => {
  const {matchCanonical} = require('../server/providers/stake-football');
  const games = [{
    matchId: 'm-saudi',
    matchDate: '2026-12-23',
    kickoffTime: '2026-12-23T16:00:00.000Z',
    homeName: 'Al Ahli SC',
    awayName: 'Al Nassr',
  }];
  assert.equal(matchCanonical({
    startsAt: '2026-12-23T16:00:00.000Z',
    tournamentName: 'Super Cup',
    categoryName: 'Saudi Arabia',
    homeTeam: 'Al Ahli Saudi FC',
    awayTeam: 'Al Nassr Club',
  }, games, {competition: 'Saudi Super Cup'})?.matchId, 'm-saudi');
  assert.equal(matchCanonical({
    startsAt: '2026-12-23T16:00:00.000Z',
    tournamentName: 'Super Cup',
    categoryName: 'Spain',
    homeTeam: 'Al Ahli Saudi FC',
    awayTeam: 'Al Nassr Club',
  }, games, {competition: 'Saudi Super Cup'}), null);
  assert.equal(matchCanonical({
    startsAt: '2026-12-23T16:00:00.000Z',
    tournamentName: 'Super Cup',
    homeTeam: 'Al Ahli Saudi FC',
    awayTeam: 'Al Nassr Club',
  }, games, {competition: 'Saudi Super Cup'}), null);

  // Premier League requires country category (Egypt must not match England Premier League fallback)
  const eplGames = [{matchId: 'm-epl', matchDate: '2026-12-23', kickoffTime: '2026-12-23T15:00:00.000Z', homeName: 'Al Masry', awayName: 'El Gouna'}];
  assert.equal(matchCanonical({
    startsAt: '2026-12-23T15:00:00.000Z', tournamentName: 'Premier League', categoryName: 'Egypt', homeTeam: 'Al-Masry', awayTeam: 'El Gouna FC',
  }, eplGames, {competition: 'Premier League'}), null);
  assert.equal(matchCanonical({
    startsAt: '2026-12-23T15:00:00.000Z', tournamentName: 'Premier League', homeTeam: 'Al-Masry', awayTeam: 'El Gouna FC',
  }, eplGames, {competition: 'Premier League'}), null);
  assert.equal(matchCanonical({
    startsAt: '2026-12-23T15:00:00.000Z', tournamentName: 'Premier League', categoryName: 'Egypt', homeTeam: 'Al-Masry', awayTeam: 'El Gouna FC',
  }, eplGames, {competition: 'Egyptian Premier League'})?.matchId, 'm-epl');
});
