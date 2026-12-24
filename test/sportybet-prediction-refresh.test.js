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

const AFTERNOON = {id: 'g-nba-ok', window: null};
const captureOf = (changed, at, window = AFTERNOON.window) => ({
  status: 'succeeded', now: at, captures: [{gameId: AFTERNOON.id, rows: 100, changed, ...(window ? {captureWindow: window} : {})}],
});

// Stands in for the real cycle: it records the run that later calls look for.
function recordingRefresh(db, calls) {
  return (_db, args) => {
    calls.push(args);
    db.prepare(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon,
      generated_at, cutoff_at, status, config_json, cycle_key) VALUES (?, 'basketball', 'NBA', ?, 'm', '1', 2, ?, ?, 'succeeded', '{}', ?)`)
      .run(`run-${calls.length}`, args.season, args.now, args.now, args.cycleKey);
    return {status: 'succeeded'};
  };
}

test('a bare season year is read as the season label the games carry', () => {
  const db = openDb(':memory:');
  seedGames(db);
  const calls = [];
  runSportyBetPredictionRefresh({db, season: '2026', sportyBetResult: captureOf(5, '2026-12-21T12:00:00.000Z'),
    now: '2026-12-21T12:00:01.000Z', refreshPredictions: recordingRefresh(db, calls)});
  assert.equal(calls[0].season, '2026/27');
  assert.match(calls[0].cycleKey, /^sportybet-refresh:2026\/27:/);
  db.close();
});

test('rebuilds a game only after a price change, and not again within six hours', () => {
  const db = openDb(':memory:');
  seedGames(db);
  const calls = [];
  const refreshPredictions = recordingRefresh(db, calls);
  const currentGames = new Set();
  const run = (changed, at, window) => runSportyBetPredictionRefresh({db, season: '2026/27', currentGames, refreshPredictions,
    sportyBetResult: captureOf(changed, at, window), now: at});

  run(100, '2026-12-21T10:00:00.000Z');
  assert.equal(calls.length, 1, 'first prices for a game build predictions');

  const soon = run(3, '2026-12-21T10:05:00.000Z');
  assert.equal(calls.length, 1);
  assert.deepEqual(soon.skipped.map(item => item.reason), ['refreshed-recently']);

  run(0, '2026-12-21T16:05:00.000Z');
  assert.equal(calls.length, 2, 'the change held back earlier is used once the wait is over');

  const unchanged = run(0, '2026-12-21T22:10:00.000Z');
  assert.equal(calls.length, 2);
  assert.deepEqual(unchanged.skipped.map(item => item.reason), ['no-price-change']);

  run(2, '2026-12-21T22:15:00.000Z');
  assert.equal(calls.length, 3);

  run(2, '2026-12-21T22:20:00.000Z', 't1');
  assert.equal(calls.length, 4, 'the hour-before window has its own wait');
  db.close();
});

test('the real prediction cycle counts as a finished refresh', () => {
  const db = openDb(':memory:');
  seedGames(db);
  const currentGames = new Set();
  const result = runSportyBetPredictionRefresh({db, season: '2026', currentGames,
    sportyBetResult: captureOf(5, '2026-12-21T12:00:00.000Z'), now: '2026-12-21T12:00:01.000Z'});
  assert.equal(result.status, 'succeeded', JSON.stringify(result.failures));
  assert.deepEqual(result.refreshed[0].gameIds, ['g-nba-ok']);
  assert.deepEqual([...currentGames], ['g-nba-ok|bootstrap']);
  assert.equal(db.prepare("SELECT season FROM prediction_runs WHERE sport = 'basketball'").get().season, '2026/27');
  db.close();
});

test('a price change held back before a restart is still applied', () => {
  const db = openDb(':memory:');
  seedGames(db);
  const calls = [];
  const refreshPredictions = recordingRefresh(db, calls);
  const run = (changed, at, currentGames) => runSportyBetPredictionRefresh({db, season: '2026/27', currentGames,
    refreshPredictions, sportyBetResult: captureOf(changed, at), now: at});
  const before = new Set();
  run(100, '2026-12-21T10:00:00.000Z', before);
  run(3, '2026-12-21T10:05:00.000Z', before);
  run(0, '2026-12-21T16:05:00.000Z', new Set());
  assert.equal(calls.length, 2);
  db.close();
});

test('two capture windows for one game in one pass each rebuild it', () => {
  const db = openDb(':memory:');
  seedGames(db);
  const calls = [];
  const at = '2026-12-21T12:00:00.000Z';
  runSportyBetPredictionRefresh({db, season: '2026/27', currentGames: new Set(), refreshPredictions: recordingRefresh(db, calls), now: at,
    sportyBetResult: {status: 'succeeded', now: at, captures: ['t24', 't1'].map(window => ({gameId: 'g-nba-ok', rows: 10, changed: 4, captureWindow: window}))}});
  assert.equal(calls.length, 2);
  db.close();
});

test('a later capture window is rebuilt although another window already was', () => {
  const db = openDb(':memory:');
  seedGames(db);
  const calls = [];
  const currentGames = new Set();
  const refreshPredictions = recordingRefresh(db, calls);
  for (const [changed, at, window] of [[5, '2026-12-21T01:00:00.000Z', 't24'], [0, '2026-12-21T23:00:00.000Z', 't1']]) {
    runSportyBetPredictionRefresh({db, season: '2026/27', currentGames, refreshPredictions, now: at,
      sportyBetResult: captureOf(changed, at, window)});
  }
  assert.equal(calls.length, 2);
  db.close();
});

test('a failed run does not start the six hour wait', () => {
  const db = openDb(':memory:');
  seedGames(db);
  const calls = [];
  db.exec(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json, cycle_key)
    VALUES ('bad', 'basketball', 'NBA', '2026/27', 'm', '1', 2, '2026-12-21T11:00:00.000Z', '2026-12-21T11:00:00.000Z', 'failed', '{}',
    'sportybet-refresh:2026/27:bootstrap:2026-12-21T11:00:00.000Z:g-nba-ok')`);
  runSportyBetPredictionRefresh({db, season: '2026/27', currentGames: new Set(), refreshPredictions: recordingRefresh(db, calls),
    now: '2026-12-21T12:00:00.000Z', sportyBetResult: captureOf(5, '2026-12-21T12:00:00.000Z')});
  assert.equal(calls.length, 1);
  db.close();
});

test('a price move seen in one capture window makes the other windows due', () => {
  const db = openDb(':memory:');
  seedGames(db);
  const calls = [];
  const currentGames = new Set();
  const refreshPredictions = recordingRefresh(db, calls);
  // The last pass carries the t1 label and no new price: the move was seen while capturing t24.
  for (const [changed, at, window] of [[5, '2026-12-20T02:00:00.000Z', 't1'], [3, '2026-12-21T02:00:00.000Z', 't24'],
    [0, '2026-12-21T23:00:00.000Z', 't1']]) {
    runSportyBetPredictionRefresh({db, season: '2026/27', currentGames, refreshPredictions, now: at,
      sportyBetResult: captureOf(changed, at, window)});
  }
  assert.equal(calls.length, 3);
  db.close();
});

test('another game whose id starts the same way does not hold a game back', () => {
  const db = openDb(':memory:');
  seedGames(db);
  const calls = [];
  db.exec(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json, cycle_key)
    VALUES ('other', 'basketball', 'NBA', '2026/27', 'm', '1', 2, '2026-12-21T11:00:00.000Z', '2026-12-21T11:00:00.000Z', 'succeeded', '{}',
    'sportybet-refresh:2026/27:bootstrap:2026-12-21T11:00:00.000Z:g-nba-ok-2')`);
  runSportyBetPredictionRefresh({db, season: '2026/27', currentGames: new Set(), refreshPredictions: recordingRefresh(db, calls),
    now: '2026-12-21T12:00:00.000Z', sportyBetResult: captureOf(5, '2026-12-21T12:00:00.000Z')});
  assert.equal(calls.length, 1);
  db.close();
});

test('a held change is applied by the next capture of the game, whatever its window', () => {
  const db = openDb(':memory:');
  seedGames(db);
  const calls = [];
  const currentGames = new Set();
  const refreshPredictions = recordingRefresh(db, calls);
  const run = (changed, at, window) => runSportyBetPredictionRefresh({db, season: '2026/27', currentGames,
    refreshPredictions, now: at, sportyBetResult: captureOf(changed, at, window)});
  run(5, '2026-12-21T22:00:00.000Z', 't24');
  run(0, '2026-12-21T22:05:00.000Z', null);
  run(3, '2026-12-21T22:10:00.000Z', 't24');
  assert.equal(calls.length, 2, 'the t24 window is still waiting');
  run(0, '2026-12-22T00:00:00.000Z', 't1');
  assert.equal(calls.length, 3, 'the t24 window never returns, and the change is applied anyway');
  db.close();
});
