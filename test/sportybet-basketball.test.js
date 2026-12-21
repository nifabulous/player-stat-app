'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  fetchSportyBetBasketballEvents,
  normalizeSportyBetBasketballMarketQuotes,
  requestHeaders,
} = require('../server/providers/sportybet-basketball');

function response(body, status = 200) {
  return {ok: status >= 200 && status < 300, status, json: async () => body};
}

const event = {
  eventId: 'sr:match:bb-1',
  estimateStartTime: 1796473800000,
  tournamentName: 'Euroleague',
  homeTeamName: 'Anadolu Efes SK',
  awayTeamName: 'Olimpia Milano',
  markets: [
    {id: '18', name: 'Over/Under (incl. overtime)', specifier: 'total=165.5', outcomes: [
      {id: '12', desc: 'Over 165.5', odds: '1.90'},
      {id: '13', desc: 'Under 165.5', odds: '1.90'},
    ]},
    {id: '18', name: '1st Half - Over/Under', specifier: 'total=80.5', outcomes: [
      {id: '12', desc: 'Over 80.5', odds: '1.85'},
      {id: '13', desc: 'Under 80.5', odds: '1.95'},
    ]},
    {id: '18', name: '1st quarter - Over/Under', specifier: 'total=40.5', outcomes: [
      {id: '12', desc: 'Over 40.5', odds: '1.80'},
      {id: '13', desc: 'Under 40.5', odds: '2.00'},
    ]},
    {id: '18', name: 'Anadolu Efes SK Over/Under (incl. overtime)', specifier: 'total=84.5', outcomes: [
      {id: '12', desc: 'Over 84.5', odds: '1.88'},
      {id: '13', desc: 'Under 84.5', odds: '1.92'},
    ]},
    {id: '1', name: 'Winner (incl. overtime)', outcomes: [
      {id: '1', desc: 'Home', odds: '1.55'},
      {id: '2', desc: 'Away', odds: '2.40'},
    ]},
  ],
};

test('normalizes basketball full-game, half, quarter, and team totals', () => {
  const quotes = normalizeSportyBetBasketballMarketQuotes(event);
  assert.equal(quotes.length, 8);
  const full = quotes.find(quote => quote.period === 'ft' && quote.entityType === 'match');
  assert.equal(full.market, 'points');
  assert.equal(full.includesOvertime, true);
  assert.equal(full.line, 165.5);
  const half = quotes.find(quote => quote.period === 'h1' && quote.selection === 'over');
  assert.equal(half.market, 'points_h1');
  assert.equal(half.includesOvertime, false);
  const quarter = quotes.find(quote => quote.period === 'q1' && quote.selection === 'under');
  assert.equal(quarter.market, 'points_q1');
  const team = quotes.find(quote => quote.entityType === 'team' && quote.selection === 'under');
  assert.equal(team.entityKey, 'home');
  assert.equal(team.market, 'team_points');
});

test('basketball SportyBet feed requests sport 2 and sends the public headers', async () => {
  const requested = [];
  const fetchImpl = async (url, options) => {
    requested.push({url: String(url), headers: options.headers});
    return response({bizCode: 10000, data: {totalNum: 1, tournaments: [{
      id: 'sr:tournament:138', name: 'Euroleague', events: [event],
    }]}});
  };
  const result = await fetchSportyBetBasketballEvents({
    fetchImpl,
    baseUrl: 'https://www.sportybet.com/api/ng',
    pageSize: 10,
    maxPages: 1,
    now: '2026-12-05T10:00:00.000Z',
  });
  assert.equal(result.events.length, 1);
  assert.equal(new URL(requested[0].url).searchParams.get('sportId'), 'sr:sport:2');
  assert.equal(requested[0].headers.countrycode, 'NG');
  assert.match(requested[0].headers.referer, /sportybet\.com\/ng/);
  assert.equal(requestHeaders({country: 'ng'})['current-country'], 'NG');
});

test('does not turn a missing outcome line into zero when a later fallback exists', () => {
  const quotes = normalizeSportyBetBasketballMarketQuotes({
    ...event,
    markets: [{id: '18', name: 'Over/Under', outcomes: [
      {id: '12', desc: 'Over', line: null, points: '72.5', odds: '1.9'},
      {id: '13', desc: 'Under', line: '', threshold: '72.5', odds: '1.9'},
    ]}],
  });
  assert.equal(quotes.length, 2);
  assert.equal(quotes[0].line, 72.5);
  assert.equal(quotes[1].line, 72.5);
});

test('skips inactive outcomes represented by boolean false', () => {
  const quotes = normalizeSportyBetBasketballMarketQuotes({
    ...event,
    markets: [{id: '18', name: 'Over/Under', specifier: 'total=72.5', outcomes: [
      {id: '12', desc: 'Over 72.5', odds: '1.9', isActive: false},
      {id: '13', desc: 'Under 72.5', odds: '1.9', isActive: true},
    ]}],
  });
  assert.deepEqual(quotes.map(quote => quote.selection), ['under']);
});

test('keeps overtime scope unknown for an unqualified full-game market', () => {
  const quotes = normalizeSportyBetBasketballMarketQuotes({
    ...event,
    markets: [{id: '18', name: 'Over/Under', specifier: 'total=165.5', outcomes: [
      {id: '12', desc: 'Over 165.5', odds: '1.9'},
      {id: '13', desc: 'Under 165.5', odds: '1.9'},
    ]}],
  });
  assert.equal(quotes[0].market, 'points');
  assert.equal(quotes[0].includesOvertime, null);
});

test('normalizes SportyBet NBA player total props and milestone alternate ladders without polluting game totals', () => {
  const quotes = normalizeSportyBetBasketballMarketQuotes({
    eventId: 'sr:match:nba-1',
    homeTeamName: 'Orlando Magic',
    awayTeamName: 'Sacramento Kings',
    markets: [
      {id: '921', name: 'Player total points', desc: 'Bane, Desmond total points (incl. overtime)', specifier: 'total=19.5|player=sr:player:1168552', outcomes: [
        {id: '12', desc: 'Over 19.5', odds: '1.81'},
        {id: '13', desc: 'Under 19.5', odds: '1.90'},
      ]},
      {id: '922', name: 'Player total assists', desc: 'Suggs, Jalen total assists (incl. overtime)', specifier: 'total=5.5|player=sr:player:2080521', outcomes: [
        {id: '12', desc: 'Over 5.5', odds: '1.78'},
        {id: '13', desc: 'Under 5.5', odds: '1.93'},
      ]},
      {id: '923', name: 'Player total rebounds', desc: 'Sabonis, Domantas total rebounds (incl. overtime)', specifier: 'total=10.5|player=sr:player:996309', outcomes: [
        {id: '12', desc: 'Over 10.5', odds: '1.85'},
        {id: '13', desc: 'Under 10.5', odds: '1.85'},
      ]},
      {id: '924', name: 'Player total 3-point field goals', desc: 'LaVine, Zach total 3-point field goals (incl. overtime)', specifier: 'total=2.5|player=sr:player:607400', outcomes: [
        {id: '12', desc: 'Over 2.5', odds: '2.10'},
        {id: '13', desc: 'Under 2.5', odds: '1.67'},
      ]},
      {id: '770', name: 'Player assists', desc: 'Player assists (incl. overtime)', specifier: 'variant=pre:playerprops:73720006:607400', outcomes: [
        {id: '1', desc: 'LaVine, Zach 2+', odds: '1.25'},
        {id: '2', desc: 'LaVine, Zach 3+', odds: '2.05'},
        {id: '3', desc: 'LaVine, Zach 4+', odds: '3.60', isActive: false},
      ]},
    ],
  });
  assert.equal(quotes.length, 10);
  assert.equal(quotes.filter(q => q.entityType === 'match').length, 0, 'player props must never leak into match totals');
  const ptsOver = quotes.find(q => q.sourceMarketId === '921' && q.selection === 'over');
  assert.equal(ptsOver.market, 'points');
  assert.equal(ptsOver.entityName, 'Desmond Bane');
  assert.equal(ptsOver.entityKey, 'sr:player:1168552');
  assert.equal(ptsOver.line, 19.5);
  assert.equal(ptsOver.product, 'standalone');
  const threeUnder = quotes.find(q => q.sourceMarketId === '924' && q.selection === 'under');
  assert.equal(threeUnder.market, 'threes');
  assert.equal(threeUnder.entityName, 'Zach LaVine');
  const ladder = quotes.filter(q => q.sourceMarketId === '770');
  assert.equal(ladder.length, 2, 'inactive milestone outcome must be skipped');
  assert.deepEqual(ladder.map(q => [q.entityName, q.threshold, q.line, q.selection, q.odds]), [
    ['Zach LaVine', 2, 1.5, 'over', 1.25],
    ['Zach LaVine', 3, 2.5, 'over', 2.05],
  ]);
});

test('excludes unverified full-game team_points market IDs like 900968 and 900969', () => {
  const quotes = normalizeSportyBetBasketballMarketQuotes({
    eventId: 'sr:match:nba-2',
    homeTeamName: 'Orlando Magic',
    awayTeamName: 'Sacramento Kings',
    markets: [
      {id: '227', name: 'Home O/U (incl. overtime)', desc: 'Orlando Magic Over/Under (incl. overtime) 114.5', specifier: 'total=114.5', outcomes: [
        {id: '12', desc: 'Over 114.5', odds: '1.90'},
        {id: '13', desc: 'Under 114.5', odds: '1.92'},
      ]},
      {id: '900969', name: 'Team total special', desc: 'Sacramento Kings Over/Under 11.5', specifier: 'total=11.5', outcomes: [
        {id: '12', desc: 'Over 11.5', odds: '1.75'},
        {id: '13', desc: 'Under 11.5', odds: '1.93'},
      ]},
      {id: '900968', name: 'Team total special', desc: 'Orlando Magic Over/Under 13.5', specifier: 'total=13.5', outcomes: [
        {id: '12', desc: 'Over 13.5', odds: '1.82'},
        {id: '13', desc: 'Under 13.5', odds: '1.85'},
      ]},
    ],
  });
  assert.equal(quotes.length, 2, 'only verified team total ID 227 should remain');
  assert.equal(quotes[0].sourceMarketId, '227');
  assert.equal(quotes[0].market, 'team_points');
});
