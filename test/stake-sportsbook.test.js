'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {fetchStakeMatches, normalizeStakeMatches} = require('../server/providers/stake-sportsbook');

function fixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('stake-home', 'basketball', 'NBA', 'Market Home', 1),
      ('stake-away', 'basketball', 'NBA', 'Market Away', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('stake-game', 'basketball', 'NBA', '2026/27', '2026-11-28T01:00:00.000Z', 'scheduled', 'stake-home', 'stake-away', 'fixture', '2026-11-27T00:00:00.000Z');
  `);
}

const MATCHES = [{
  id: 'stake-match', startsAt: '2026-11-28T01:00:00.000Z',
  competitors: [{id: 'home', name: 'Market Home', role: 'home'}, {id: 'away', name: 'Market Away', role: 'away'}],
  offers: [{name: 'Match Winner', selections: [{name: 'Market Home', decimalOdds: 1.8, available: true}, {name: 'Market Away', decimalOdds: 2.2, available: true}]}],
}, {
  id: 'stake-no-odds', startsAt: '2026-11-28T04:00:00.000Z',
  competitors: [{name: 'Unknown Home', role: 'home'}, {name: 'Unknown Away', role: 'away'}], offers: [],
}];

test('normalizes Stake match-winner selections into canonical moneyline rows', () => {
  const db = openDb(':memory:');
  fixture(db);
  const result = normalizeStakeMatches(MATCHES, {db, season: '2026/27', capturedAt: '2026-11-27T20:00:00.000Z'});
  assert.equal(result.matched, 1);
  assert.equal(result.skipped, 1);
  assert.deepEqual(result.rows, [
    {gameId: 'stake-game', teamId: 'stake-home', market: 'moneyline', selection: 'home', line: null, odds: 1.8, sourceUrl: null, product: 'standalone', observed: true},
    {gameId: 'stake-game', teamId: 'stake-away', market: 'moneyline', selection: 'away', line: null, odds: 2.2, sourceUrl: null, product: 'standalone', observed: true},
  ]);
  db.close();
});

test('uses three bounded public requests and sends a key only in X-API-Key', async () => {
  const requests = [];
  const responses = [
    {data: [{id: 'basketball', name: 'Basketball'}], pagination: {}},
    {data: [{id: 'nba', name: 'NBA'}], pagination: {}},
    {data: MATCHES, pagination: {hasNextPage: false}},
  ];
  const result = await fetchStakeMatches({apiKey: 'secret-stake-key', baseUrl: 'https://stake.test', fetchImpl: async (url, options) => {
    requests.push({url: String(url), headers: options.headers});
    return {ok: true, status: 200, headers: new Headers({'cache-control': 'max-age=30', 'x-ratelimit-remaining': '97'}), json: async () => responses.shift()};
  }});
  assert.equal(result.matches.length, 2);
  assert.equal(requests.length, 3);
  assert.match(requests[0].url, /\/en\/sports\?/);
  assert.equal(requests[0].headers['X-API-Key'], 'secret-stake-key');
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'apiKey'), false);
});

test('supports football sport and tournament selection without changing the basketball default', async () => {
  const requests = [];
  const responses = [
    {data: [{id: 'soccer', name: 'Soccer'}, {id: 'basketball', name: 'Basketball'}]},
    {data: [{id: 'premier-league', name: 'Premier League'}, {id: 'champions-league', name: 'UEFA Champions League'}]},
    {data: [{id: 'football-match', startsAt: '2026-12-05T12:30:00.000Z'}]},
  ];
  const result = await fetchStakeMatches({sport: 'football', tournamentName: 'Premier League', baseUrl: 'https://stake.test', fetchImpl: async (url, options) => {
    requests.push({url: String(url), headers: options.headers});
    return {ok: true, status: 200, headers: new Headers(), json: async () => responses.shift()};
  }});
  assert.equal(result.sport.id, 'soccer');
  assert.equal(result.tournament.id, 'premier-league');
  assert.equal(result.matches.length, 1);
  assert.match(requests[1].url, /\/sports\/soccer\/tournaments/);
  assert.match(requests[2].url, /premier-league\/matches/);
});

test('supports an official Stake access token without sending it as an API key', async () => {
  const requests = [];
  const responses = [
    {data: [{id: 'basketball', name: 'Basketball'}]},
    {data: [{id: 'nba', name: 'NBA'}]},
    {data: MATCHES},
  ];
  await fetchStakeMatches({accessToken: 'secret-access-token', baseUrl: 'https://stake.test', fetchImpl: async (url, options) => {
    requests.push(options.headers);
    return {ok: true, status: 200, headers: new Headers(), json: async () => responses.shift()};
  }});
  assert.equal(requests[0]['x-access-token'], 'secret-access-token');
  assert.equal(Object.prototype.hasOwnProperty.call(requests[0], 'X-API-Key'), false);
});

test('rejects non-HTTPS Stake base URLs before making a request', async () => {
  await assert.rejects(() => fetchStakeMatches({baseUrl: 'http://stake.test', fetchImpl: async () => { throw new Error('must not call'); }}), /must use HTTPS/);
});

test('reuses cached catalogue and match responses on a repeated run', async () => {
  const cache = new Map();
  const responses = [
    {data: [{id: 'basketball', name: 'Basketball'}]},
    {data: [{id: 'nba', name: 'NBA'}]},
    {data: MATCHES, pagination: {hasNextPage: false}},
  ];
  let requests = 0;
  const fetchImpl = async () => {
    requests++;
    return {ok: true, status: 200, headers: new Headers(), json: async () => responses.shift()};
  };
  const cacheApi = {
    get: (url, ttlMs) => {
      const hit = cache.get(String(url));
      return hit && Date.parse('2026-11-27T20:01:00.000Z') - Date.parse(hit.fetchedAt) < ttlMs ? hit : null;
    },
    set: (url, value) => cache.set(String(url), value),
  };
  await fetchStakeMatches({baseUrl: 'https://stake.test', fetchImpl, cache: cacheApi, now: '2026-11-27T20:00:00.000Z'});
  const second = await fetchStakeMatches({baseUrl: 'https://stake.test', fetchImpl, cache: cacheApi, now: '2026-11-27T20:01:00.000Z'});
  assert.equal(requests, 3);
  assert.equal(second.meta.requests, 0);
  assert.equal(second.meta.cacheHits, 3);
  responses.push({data: []});
  const closing = await fetchStakeMatches({baseUrl:'https://stake.test', fetchImpl, cache:cacheApi,
    now:'2026-11-27T20:01:01.000Z', freshMatchPrices:true});
  assert.equal(closing.meta.cacheHits, 2);
  assert.equal(closing.meta.requests, 1);
  assert.deepEqual(closing.matches, []);
});

test('surfaces a safe retry hint for a Stake rate-limit response', async () => {
  await assert.rejects(
    () => fetchStakeMatches({baseUrl: 'https://stake.test', fetchImpl: async () => ({
      ok: false, status: 429, headers: new Headers({'retry-after': '3600', 'x-ratelimit-reset': '1764273600'}),
    })}),
    error => error.message === 'Stake Sportsbook API rate limit reached; retry after 3600 seconds' && !error.message.includes('secret'),
  );
});

test('retries a transient Stake rate limit before failing the catalogue request', async () => {
  const requests = [];
  const responses = [
    {ok: false, status: 429, headers: new Headers({'retry-after': '1'})},
    ...[
      {data: [{id: 'basketball', name: 'Basketball'}]},
      {data: [{id: 'nba', name: 'NBA'}]},
      {data: MATCHES, pagination: {hasNextPage: false}},
    ].map(body => ({ok: true, status: 200, headers: new Headers(), json: async () => body})),
  ];
  let sleeps = 0;
  const result = await fetchStakeMatches({
    baseUrl: 'https://stake.test',
    fetchImpl: async (url, options) => { requests.push(String(url)); return responses.shift(); },
    sleepImpl: async () => { sleeps++; },
    maxAttempts: 2,
  });
  assert.equal(result.matches.length, 2);
  assert.equal(requests.length, 4);
  assert.equal(sleeps, 1);
});

test('persists a rate-limit cooldown and blocks the next request before it reaches Stake', async () => {
  const cooldown = {until: null};
  const cache = {
    get: () => null,
    set: () => {},
    getCooldown: (key, now) => cooldown.until && Date.parse(cooldown.until) > Date.parse(now) ? {until: cooldown.until} : null,
    setCooldown: (key, value) => { cooldown.until = value.until; },
  };
  let requests = 0;
  await assert.rejects(() => fetchStakeMatches({
    baseUrl: 'https://stake.test', cache, now: '2026-11-27T20:00:00.000Z', maxAttempts: 1,
    fetchImpl: async () => { requests++; return {ok: false, status: 429, headers: new Headers({'retry-after': '3600'})}; },
  }), /rate limit reached/);
  await assert.rejects(() => fetchStakeMatches({
    baseUrl: 'https://stake.test', cache, now: '2026-11-27T20:01:00.000Z', fetchImpl: async () => { requests++; throw new Error('must not call'); },
  }), /rate-limit cooldown active; retry after 3540 seconds/);
  assert.equal(requests, 1);
});
