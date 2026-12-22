'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {createMarketCaptureScheduler} = require('../server/market-capture-scheduler');
const {runSportyBetPredictionRefresh} = require('../server/sportybet-prediction-refresh');

function seedGames(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('t1', 'basketball', 'NBA', 'Orlando Magic', 1),
      ('t2', 'basketball', 'NBA', 'Sacramento Kings', 1),
      ('t3', 'basketball', 'EuroLeague', 'Real Madrid', 1),
      ('t4', 'basketball', 'EuroLeague', 'Barcelona', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
      ('g-nba-ok', 'basketball', 'NBA', '2026/27', '2026-12-22T01:00:00.000Z', 'scheduled', 't1', 't2', 'espn-schedule', '2026-12-21T20:00:00.000Z'),
      ('g-nba-started', 'basketball', 'NBA', '2026/27', '2026-12-21T22:00:00.000Z', 'scheduled', 't1', 't2', 'espn-schedule', '2026-12-21T20:00:00.000Z'),
      ('g-euro', 'basketball', 'EuroLeague', '2026/27', '2026-12-22T01:00:00.000Z', 'scheduled', 't3', 't4', 'sportybet', '2026-12-21T20:00:00.000Z');
  `);
}

test('refreshes eligible NBA games and records explicit skip reasons', () => {
  const db = openDb(':memory:');
  seedGames(db);
  const calls = [];
  const refreshPredictions = (_db, args) => {
    calls.push(args);
    return {status: 'succeeded'};
  };
  const sportyBetResult = {
    status: 'succeeded',
    now: '2026-12-21T23:00:00.000Z',
    captures: [{
      captureWindow: 't1',
      now: '2026-12-21T23:00:00.000Z',
      captures: [
        {gameId: 'g-nba-ok', rows: 420},
        {gameId: 'g-nba-started', rows: 200},
        {gameId: 'g-euro', rows: 80},
      ],
    }, {
      captureWindow: 'closing',
      now: '2026-12-21T23:00:00.000Z',
      captures: [
        {gameId: 'g-nba-ok', rows: 420},
      ],
    }],
  };

  const completedKeys = new Set();
  const first = runSportyBetPredictionRefresh({
    db,
    season: '2026/27',
    sportyBetResult,
    now: '2026-12-21T23:01:00.000Z',
    refreshPredictions,
    completedKeys,
  });
  assert.equal(first.status, 'succeeded');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].affectedGameIds, ['g-nba-ok']);
  assert.deepEqual(
    first.skipped.map(s => [s.gameId, s.reason]),
    [
      ['g-nba-started', 'game-started-or-missing'],
      ['g-euro', 'league-not-nba'],
      ['g-nba-ok', 'capture-only-window'],
    ],
  );

  // Repeated capture of the exact same snapshot must not duplicate the refresh.
  const second = runSportyBetPredictionRefresh({
    db,
    season: '2026/27',
    sportyBetResult,
    now: '2026-12-21T23:02:00.000Z',
    refreshPredictions,
    completedKeys,
  });
  assert.equal(second.status, 'skipped');
  assert.equal(calls.length, 1);
  assert.ok(second.skipped.some(s => s.gameId === 'g-nba-ok' && s.reason === 'already-refreshed-for-snapshot'));
  db.close();
});

test('failed Stake capture never blocks SportyBet-triggered prediction refresh', async () => {
  const db = openDb(':memory:');
  seedGames(db);
  const refreshed = [];
  const scheduler = createMarketCaptureScheduler({
    db,
    env: {PSL_SPORTYBET_BASKETBALL_DIRECT: 'true', PSL_BASKETBALL_SEASON: '2026/27'},
    runCycle: async () => { throw new Error('Stake rate limit'); },
    runSportyBetBasketballCycle: async () => ({
      status: 'succeeded',
      now: '2026-12-21T23:00:00.000Z',
      captures: [{gameId: 'g-nba-ok', rows: 380, captureWindow: 't15'}],
    }),
    runSportyBetRefresh: args => {
      refreshed.push(args.sportyBetResult.captures[0].gameId);
      return {status: 'succeeded', refreshed: [{gameIds: ['g-nba-ok']}], skipped: []};
    },
    now: () => '2026-12-21T23:00:05.000Z',
    setIntervalFn: () => 'timer',
    clearIntervalFn() {},
    logger: {info() {}, warn() {}, error() {}},
  });

  const result = await scheduler.start();
  assert.equal(result.status, 'failed', 'Stake failure status is preserved on primary result');
  assert.deepEqual(refreshed, ['g-nba-ok'], 'SportyBet refresh must still run when Stake fails');
  assert.equal(result.sportyBetRefresh.status, 'succeeded');
  scheduler.stop();
  db.close();
});

test('partial SportyBet captures trigger refresh and non-success refresh results are retried', async () => {
  const db = openDb(':memory:');
  seedGames(db);
  const completedKeys = new Set();
  const calls = [];
  const partialResult = {
    status: 'completed-with-warnings',
    now: '2026-12-21T23:00:00.000Z',
    captures: [{gameId: 'g-nba-ok', rows: 200, captureWindow: 't1'}],
  };

  // First refresh returns failed -> must NOT mark complete.
  const first = runSportyBetPredictionRefresh({
    db,
    season: '2026/27',
    sportyBetResult: partialResult,
    now: '2026-12-21T23:00:05.000Z',
    refreshPredictions: () => {
      calls.push('failed');
      return {status: 'failed', error: 'db busy'};
    },
    completedKeys,
  });
  assert.equal(first.status, 'completed-with-warnings');
  assert.equal(first.refreshed.length, 0);
  assert.equal(completedKeys.size, 0);

  // Scheduler allows completed-with-warnings SportyBet capture to trigger refresh.
  const scheduler = createMarketCaptureScheduler({
    db,
    env: {PSL_SPORTYBET_BASKETBALL_DIRECT: 'true', PSL_BASKETBALL_SEASON: '2026/27'},
    runCycle: async () => ({status: 'succeeded'}),
    runSportyBetBasketballCycle: async () => partialResult,
    runSportyBetRefresh: args => runSportyBetPredictionRefresh({
      ...args,
      refreshPredictions: () => {
        calls.push('retry-ok');
        return {status: 'succeeded'};
      },
    }),
    now: () => '2026-12-21T23:00:10.000Z',
    setIntervalFn: () => 'timer',
    clearIntervalFn() {},
    logger: {info() {}, warn() {}, error() {}},
  });
  const res = await scheduler.start();
  assert.equal(res.sportyBetRefresh.status, 'succeeded');
  assert.deepEqual(calls, ['failed', 'retry-ok']);
  scheduler.stop();
  db.close();
});
