'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {fetchOddsApiSnapshot, normalizeOddsApiEvents, toDecimalOdds} = require('../server/providers/odds-api');

function fixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('odds-home', 'basketball', 'NBA', 'Market Home', 1),
      ('odds-away', 'basketball', 'NBA', 'Market Away', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('odds-game', 'basketball', 'NBA', '2026/27', '2026-11-28T01:00:00.000Z', 'scheduled', 'odds-home', 'odds-away', 'fixture', '2026-11-27T00:00:00.000Z');
  `);
}

const EVENTS = [{
  id: 'event-1', sport_key: 'basketball_nba', commence_time: '2026-11-28T01:00:00.000Z',
  home_team: 'Market Home', away_team: 'Market Away',
  bookmakers: [{key: 'book-a', markets: [{key: 'h2h', outcomes: [
    {name: 'Market Home', price: 1.83}, {name: 'Market Away', price: 2.1},
  ]}]}],
}, {
  id: 'event-unmatched', sport_key: 'basketball_nba', commence_time: '2026-11-28T04:00:00.000Z',
  home_team: 'Unknown Home', away_team: 'Unknown Away', bookmakers: [],
}];

test('converts decimal and American odds without accepting invalid prices', () => {
  assert.equal(toDecimalOdds(1.91, 'decimal'), 1.91);
  assert.equal(toDecimalOdds(-110, 'american'), 1.9090909090909092);
  assert.equal(toDecimalOdds(150, 'american'), 2.5);
  assert.equal(toDecimalOdds(1, 'decimal'), null);
  assert.equal(toDecimalOdds('bad', 'decimal'), null);
});

test('normalizes matched free moneylines into canonical team market rows', () => {
  const db = openDb(':memory:');
  fixture(db);
  const result = normalizeOddsApiEvents(EVENTS, {db, season: '2026/27', capturedAt: '2026-11-27T20:00:00.000Z'});
  assert.equal(result.matched, 1);
  assert.equal(result.skipped, 1);
  assert.deepEqual(result.rows, [
    {gameId: 'odds-game', teamId: 'odds-home', market: 'moneyline', selection: 'home', line: null, odds: 1.83, sourceUrl: null},
    {gameId: 'odds-game', teamId: 'odds-away', market: 'moneyline', selection: 'away', line: null, odds: 2.1, sourceUrl: null},
  ]);
  db.close();
});

test('fetches only the free h2h market and does not expose the key in its result', async () => {
  let requestUrl = '';
  let requestHeaders = null;
  const response = await fetchOddsApiSnapshot({
    apiKey: 'secret-free-key',
    baseUrl: 'https://example.test/v4/sports/basketball_nba/odds',
    now: '2026-11-27T20:00:00.000Z',
    fetchImpl: async (url, options) => {
      requestUrl = String(url);
      requestHeaders = options.headers;
      return {ok: true, status: 200, headers: new Headers({'x-requests-remaining': '22'}), json: async () => EVENTS};
    },
  });
  assert.match(requestUrl, /markets=h2h/);
  assert.match(requestUrl, /regions=us/);
  assert.doesNotMatch(requestUrl, /secret-free-key/);
  assert.equal(requestHeaders['x-api-key'], 'secret-free-key');
  assert.equal(response.remaining, 22);
  assert.equal(Object.prototype.hasOwnProperty.call(response, 'apiKey'), false);
});

test('rejects failed odds responses without echoing the provider body', async () => {
  await assert.rejects(
    () => fetchOddsApiSnapshot({apiKey: 'secret-free-key', fetchImpl: async () => ({ok: false, status: 429, text: async () => 'secret-free-key quota'})}),
    error => error.message === 'The Odds API returned HTTP 429' && !error.message.includes('secret-free-key'),
  );
});
