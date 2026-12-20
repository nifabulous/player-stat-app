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
