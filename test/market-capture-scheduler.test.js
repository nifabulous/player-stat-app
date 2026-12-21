'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {createMarketCaptureScheduler, credentialsConfigured} = require('../server/market-capture-scheduler');

test('recognizes configured Stake credentials without exposing their values', () => {
  assert.equal(credentialsConfigured({}), false);
  assert.equal(credentialsConfigured({PSL_STAKE_API_TOKEN: 'token'}), true);
  assert.equal(credentialsConfigured({PSL_STAKE_API_KEY: 'key'}), true);
  assert.equal(credentialsConfigured({PSL_SPORTYBET_CAPTURE_FILE: '/tmp/sportybet.json'}), true);
  assert.equal(credentialsConfigured({PSL_SPORTYBET_DIRECT: 'true'}), true);
  assert.equal(credentialsConfigured({PSL_BASKETBALL_RESULTS_DIRECT: 'true'}), true);
});

test('runs a capture immediately and on the configured interval', async () => {
  const timers = [];
  const cleared = [];
  const calls = [];
  const scheduler = createMarketCaptureScheduler({
    env: {PSL_STAKE_API_TOKEN: 'token'},
    intervalMs: 1234,
    runCycle: async options => {
      calls.push(options);
      return {status: 'succeeded'};
    },
    now: () => '2026-12-04T00:00:00.000Z',
    setIntervalFn: (callback, delay) => {
      timers.push({callback, delay});
      return 'timer';
    },
    clearIntervalFn: timer => cleared.push(timer),
    logger: {info() {}, error() {}},
  });

  await scheduler.start();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].now, '2026-12-04T00:00:00.000Z');
  assert.equal(timers[0].delay, 1234);

  await timers[0].callback();
  assert.equal(calls.length, 2);

  scheduler.stop();
  assert.deepEqual(cleared, ['timer']);
});

test('does not overlap a still-running capture cycle', async () => {
  const timers = [];
  let release;
  const calls = [];
  const scheduler = createMarketCaptureScheduler({
    env: {PSL_STAKE_API_TOKEN: 'token'},
    runCycle: async () => {
      calls.push('started');
      await new Promise(resolve => { release = resolve; });
      return {status: 'succeeded'};
    },
    setIntervalFn: callback => { timers.push(callback); return 'timer'; },
    clearIntervalFn() {},
    logger: {info() {}, error() {}},
  });

  const first = scheduler.start();
  await new Promise(resolve => setImmediate(resolve));
  await timers[0]();
  assert.deepEqual(calls, ['started']);
  release();
  await first;
  scheduler.stop();
});

test('runs the optional football capture after the basketball cycle', async () => {
  const calls = [];
  const scheduler = createMarketCaptureScheduler({
    env: {PSL_STAKE_API_TOKEN: 'token'},
    runCycle: async options => { calls.push(['basketball', options]); return {status: 'succeeded'}; },
    runFootballCycle: async options => { calls.push(['football', options]); return {status: 'succeeded'}; },
    now: () => '2026-12-04T00:00:00.000Z',
    setIntervalFn: () => 'timer', clearIntervalFn() {}, logger: {info() {}, error() {}},
  });
  await scheduler.start();
  assert.deepEqual(calls.map(([sport]) => sport), ['basketball', 'football']);
  scheduler.stop();
});

test('surfaces a football capture warning in the scheduler result', async () => {
  const scheduler = createMarketCaptureScheduler({
    env: {PSL_STAKE_API_TOKEN: 'token'}, runCycle: async () => ({status: 'succeeded'}),
    runFootballCycle: async () => ({status: 'completed-with-warnings'}),
    setIntervalFn: () => 'timer', clearIntervalFn() {}, logger: {info() {}, error() {}},
  });
  const result = await scheduler.start();
  assert.equal(result.status, 'completed-with-warnings');
  scheduler.stop();
});

test('runs the optional direct SportyBet basketball cycle after NBA markets', async () => {
  const calls = [];
  const scheduler = createMarketCaptureScheduler({
    env: {PSL_SPORTYBET_BASKETBALL_DIRECT: 'true'},
    runCycle: async options => { calls.push(['nba', options]); return {status: 'succeeded'}; },
    runSportyBetBasketballCycle: async options => { calls.push(['sportybet-basketball', options]); return {status: 'succeeded'}; },
    now: () => '2026-12-04T00:00:00.000Z',
    setIntervalFn: () => 'timer', clearIntervalFn() {}, logger: {info() {}, error() {}, warn() {}},
  });
  await scheduler.start();
  assert.deepEqual(calls.map(([sport]) => sport), ['nba', 'sportybet-basketball']);
  scheduler.stop();
});

test('isolates a failed direct SportyBet basketball cycle from football capture', async () => {
  const calls = [];
  const scheduler = createMarketCaptureScheduler({
    env: {PSL_SPORTYBET_BASKETBALL_DIRECT: 'true'},
    runCycle: async () => ({status: 'succeeded'}),
    runSportyBetBasketballCycle: async () => { throw new Error('temporary SportyBet outage'); },
    runFootballCycle: async () => { calls.push('football'); return {status: 'succeeded'}; },
    setIntervalFn: () => 'timer', clearIntervalFn() {}, logger: {info() {}, error() {}, warn() {}},
  });
  const result = await scheduler.start();
  assert.deepEqual(calls, ['football']);
  assert.equal(result.sportyBetBasketball.status, 'failed');
  assert.equal(result.football.status, 'succeeded');
  scheduler.stop();
});

test('runs direct basketball results once per results interval', async () => {
  const calls = [];
  const scheduler = createMarketCaptureScheduler({
    env: {PSL_BASKETBALL_RESULTS_DIRECT: 'true', PSL_BASKETBALL_RESULTS_INTERVAL_MS: '3600000'},
    runCycle: async () => ({status: 'succeeded'}),
    runBasketballResultsCycle: async options => { calls.push(options); return {status: 'succeeded', results: []}; },
    now: () => '2026-12-04T00:00:00.000Z',
    setIntervalFn: () => 'timer', clearIntervalFn() {}, logger: {info() {}, error() {}, warn() {}},
  });
  await scheduler.start();
  await scheduler.tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].now, '2026-12-04T00:00:00.000Z');
  scheduler.stop();
});

test('runs results-only mode even when the base market cycle fails', async () => {
  let resultsCalls = 0;
  const scheduler = createMarketCaptureScheduler({
    env: {PSL_BASKETBALL_RESULTS_DIRECT: 'true'},
    runCycle: async () => { throw new Error('Stake is not configured'); },
    runBasketballResultsCycle: async () => { resultsCalls += 1; return {status: 'succeeded', results: []}; },
    setIntervalFn: () => 'timer', clearIntervalFn() {}, logger: {info() {}, error() {}, warn() {}},
  });
  const result = await scheduler.start();
  assert.equal(resultsCalls, 1);
  assert.equal(result.basketballResults.status, 'succeeded');
  scheduler.stop();
});

test('backs off a failed results-only attempt until the interval elapses', async () => {
  let resultsCalls = 0;
  const scheduler = createMarketCaptureScheduler({
    env: {PSL_BASKETBALL_RESULTS_DIRECT: 'true', PSL_BASKETBALL_RESULTS_INTERVAL_MS: '3600000'},
    runCycle: async () => ({status: 'succeeded'}),
    runBasketballResultsCycle: async () => { resultsCalls += 1; throw new Error('Flashscore outage'); },
    now: () => '2026-12-04T00:00:00.000Z',
    setIntervalFn: () => 'timer', clearIntervalFn() {}, logger: {info() {}, error() {}, warn() {}},
  });
  await scheduler.start();
  await scheduler.tick();
  assert.equal(resultsCalls, 1);
  scheduler.stop();
});
