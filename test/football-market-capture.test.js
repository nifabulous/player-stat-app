'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {importSourceSeason} = require('../server/football-linking');
const {selectDueFootballCaptureWindows, resolveFootballCaptureSeason, configuredCompetitions, runFootballMarketCaptureCycle, runSportyBetFootballImport} = require('../server/football-market-capture-cycle');

function fixture(db, scheduledAt) {
  importSourceSeason(db, {
    source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27', matches: [{
      sourceMatchId: 'football-capture-1', date: scheduledAt.slice(0, 10), kickoffTime: scheduledAt, status: 'scheduled',
      home: {sourceTeamId: 'capture-home', name: 'Capture Home'}, away: {sourceTeamId: 'capture-away', name: 'Capture Away'}, lines: [],
    }],
  }, {now: '2026-12-04T12:00:00.000Z'});
}

function extraCompetitionFixture(db, scheduledAt) {
  importSourceSeason(db, {
    source: 'flashscore', competition: 'La Liga', seasonLabel: '2026/27', matches: [{
      sourceMatchId: 'football-capture-la-liga-1', date: scheduledAt.slice(0, 10), kickoffTime: scheduledAt, status: 'scheduled',
      home: {sourceTeamId: 'capture-la-home', name: 'La Capture Home'}, away: {sourceTeamId: 'capture-la-away', name: 'La Capture Away'}, lines: [],
    }],
  }, {now: '2026-12-04T12:00:00.000Z'});
}

test('selects due football capture windows by competition and canonical match id', () => {
  const db = openDb(':memory:');
  fixture(db, '2026-12-05T12:00:00.000Z');
  const due = selectDueFootballCaptureWindows(db, {competition: 'Premier League', season: '2026/27', now: '2026-12-04T12:00:00.000Z', toleranceMinutes: 10});
  assert.deepEqual(due.map(item => item.captureWindow), ['t24']);
  assert.equal(due[0].gameIds.length, 1);
  assert.equal(due[0].games[0].homeTeamName, 'Capture Home');
  db.close();
});

test('resolves the active canonical season instead of reusing a stale import season', () => {
  const db = openDb(':memory:');
  fixture(db, '2026-12-05T12:00:00.000Z');
  assert.equal(resolveFootballCaptureSeason(db, {competition: 'Premier League', env: {PSL_FOOTBALL_SEASON: '2024'}}), '2026/27');
  assert.equal(resolveFootballCaptureSeason(db, {competition: 'Premier League', env: {PSL_FOOTBALL_ODDS_SEASON: '2025/26'}}), '2025/26');
  db.close();
});

test('runs football odds capture without invoking basketball pregame stages', async () => {
  const db = openDb(':memory:');
  fixture(db, '2026-12-05T12:00:00.000Z');
  const calls = [];
  const result = await runFootballMarketCaptureCycle({
    db, competition: 'Premier League', season: '2026/27', now: '2026-12-04T12:00:00.000Z',
    oddsRunner: async options => { calls.push(options); return {status: 'succeeded', rows: 3}; },
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.sport, 'football');
  assert.equal(calls[0].args.tournament, 'Premier League');
  assert.equal(calls[0].args.captureWindow, 't24');
  assert.equal(calls[0].args.gameIds.length, 1);
  db.close();
});

test('regenerates only the selected football predictions at the one-hour capture', async () => {
  const db = openDb(':memory:');
  fixture(db, '2026-12-04T13:00:00.000Z');
  const calls = [];
  const result = await runFootballMarketCaptureCycle({
    db, competition: 'Premier League', season: '2026/27', now: '2026-12-04T12:00:00.000Z',
    oddsRunner: async () => ({status: 'succeeded', rows: 3}),
    availabilityRunner: async () => ({rows: 1, linked: 1}),
    predictionRunner: options => { calls.push(options); return {predictions: [{matchId: options.matchIds[0]}]}; },
  });
  assert.equal(result.captures[0].captureWindow, 't1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].matchIds.length, 1);
  assert.equal(result.captures[0].prediction.status, 'succeeded');
  db.close();
});

test('passes the real database to the default prediction generator at one-hour capture', async () => {
  const db = openDb(':memory:');
  fixture(db, '2026-12-04T13:00:00.000Z');
  const result = await runFootballMarketCaptureCycle({
    db, competition: 'Premier League', season: '2026/27', now: '2026-12-04T12:00:00.000Z',
    oddsRunner: async () => ({status: 'succeeded', rows: 0}),
    availabilityRunner: async () => ({rows: 0}),
  });
  assert.equal(result.captures[0].prediction.status, 'succeeded');
  db.close();
});

test('refreshes availability before one-hour predictions and keeps prediction generation alive on refresh failure', async () => {
  const db = openDb(':memory:');
  fixture(db, '2026-12-04T13:00:00.000Z');
  const calls = [];
  const result = await runFootballMarketCaptureCycle({
    db, competition: 'Premier League', season: '2026/27', now: '2026-12-04T12:00:00.000Z',
    oddsRunner: async () => { calls.push('odds'); return {status: 'succeeded', rows: 3}; },
    availabilityRunner: async options => { calls.push(['availability', options.gameIds]); throw new Error('FPL unavailable'); },
    predictionRunner: options => { calls.push(['predictions', options.matchIds]); return {predictions: []}; },
  });
  assert.deepEqual(calls.map(item => Array.isArray(item) ? item[0] : item), ['odds', 'availability', 'predictions']);
  assert.equal(result.captures[0].availability.status, 'failed');
  assert.match(result.captures[0].availability.error, /FPL unavailable/);
  assert.equal(result.captures[0].prediction.status, 'succeeded');
  db.close();
});

test('supports a bounded comma-separated competition list without touching unrelated fixtures', async () => {
  const db = openDb(':memory:');
  fixture(db, '2026-12-05T12:00:00.000Z');
  const calls = [];
  const result = await runFootballMarketCaptureCycle({
    db, env: {PSL_FOOTBALL_ODDS_COMPETITIONS: 'Premier League, La Liga'},
    now: '2026-12-04T12:00:00.000Z', oddsRunner: async options => { calls.push(options); return {status: 'succeeded'}; },
  });
  assert.deepEqual(result.competitions, ['Premier League', 'La Liga']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.tournament, 'Premier League');
  db.close();
});

test('defaults to every canonical competition with scheduled fixtures when no list is configured', () => {
  const db = openDb(':memory:');
  fixture(db, '2026-12-05T12:00:00.000Z');
  extraCompetitionFixture(db, '2026-12-06T12:00:00.000Z');
  assert.deepEqual(configuredCompetitions({db, env: {}}), ['La Liga', 'Premier League']);
  db.close();
});

test('imports a live SportyBet football page without requiring a saved capture file', async () => {
  const db = openDb(':memory:');
  fixture(db, '2026-12-05T12:00:00.000Z');
  const payload = {bizCode: 10000, data: {totalNum: 1, tournaments: [{name: 'Premier League', events: [{
    eventId: 'sr:match:1', estimateStartTime: Date.parse('2026-12-05T12:00:00.000Z'), homeTeamName: 'Capture Home', awayTeamName: 'Capture Away',
    markets: [
      {id: '1', outcomes: [{id: '1', desc: 'Home', odds: '2.1'}, {id: '2', desc: 'Draw', odds: '3.4'}, {id: '3', desc: 'Away', odds: '3.2'}]},
      {id: '18', specifier: 'total=2.5', outcomes: [{id: '12', desc: 'Over 2.5', odds: '1.8'}, {id: '13', desc: 'Under 2.5', odds: '2.0'}]},
    ],
  }]}]}};
  const result = await runSportyBetFootballImport({db, now: '2026-12-04T12:00:00.000Z', args: {tournament: 'Premier League', season: '2026/27'},
    fetchImpl: async () => ({ok: true, status: 200, json: async () => payload})});
  assert.equal(result.provider, 'sportybet');
  assert.equal(result.matched, 1);
  assert.equal(result.written, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM football_match_odds WHERE bookmaker = 'sportybet'").get().n, 2);
  db.close();
});

test('skips duplicate scheduler ticks inside the same football capture window via pregame_cycles', async () => {
  const db = openDb(':memory:');
  fixture(db, '2026-12-04T13:00:00.000Z');
  let oddsCalls = 0;
  let predictionCalls = 0;
  const first = await runFootballMarketCaptureCycle({
    db, competition: 'Premier League', season: '2026/27', now: '2026-12-04T11:55:00.000Z',
    oddsRunner: async () => { oddsCalls++; return {status: 'succeeded', rows: 3}; },
    availabilityRunner: async () => ({rows: 1}),
    predictionRunner: options => { predictionCalls++; return {predictions: [{matchId: options.matchIds[0]}]}; },
  });
  const second = await runFootballMarketCaptureCycle({
    db, competition: 'Premier League', season: '2026/27', now: '2026-12-04T12:00:00.000Z',
    oddsRunner: async () => { oddsCalls++; return {status: 'succeeded', rows: 3}; },
    availabilityRunner: async () => ({rows: 1}),
    predictionRunner: options => { predictionCalls++; return {predictions: [{matchId: options.matchIds[0]}]}; },
  });
  assert.equal(first.status, 'succeeded');
  assert.equal(second.status, 'already-processed');
  assert.equal(oddsCalls, 1);
  assert.equal(predictionCalls, 1);
  db.close();
});
