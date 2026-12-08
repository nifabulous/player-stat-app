'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {selectPregameGames, runPregameCycle, parseArgs, pregameExitCode} = require('../server/pregame-cycle');

function fixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('pre-home', 'basketball', 'NBA', 'Pregame Home', 1),
      ('pre-away', 'basketball', 'NBA', 'Pregame Away', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES
      ('pre-early', 'basketball', 'NBA', '2026/27', '2026-12-02T10:45:00.000Z', 'scheduled', 'pre-home', 'pre-away', 'fixture', '2026-12-01T10:00:00.000Z'),
      ('pre-window', 'basketball', 'NBA', '2026/27', '2026-12-02T11:00:00.000Z', 'scheduled', 'pre-home', 'pre-away', 'fixture', '2026-12-01T10:00:00.000Z'),
      ('pre-late', 'basketball', 'NBA', '2026/27', '2026-12-02T11:15:00.000Z', 'scheduled', 'pre-home', 'pre-away', 'fixture', '2026-12-01T10:00:00.000Z'),
      ('pre-final', 'basketball', 'NBA', '2026/27', '2026-12-02T11:00:00.000Z', 'final', 'pre-home', 'pre-away', 'fixture', '2026-12-01T10:00:00.000Z');
  `);
}

test('selects only scheduled NBA games in the default one-hour window', () => {
  const db = openDb(':memory:');
  fixture(db);
  const selected = selectPregameGames(db, {season: '2026/27', now: '2026-12-02T10:00:00.000Z'});
  assert.deepEqual(selected.map(game => game.id), ['pre-window']);
  assert.equal(selected[0].minutesToTipoff, 60);
  assert.equal(parseArgs([]).leadTimeMinutes, 60);
  db.close();
});

test('pregame cycle calls odds, availability, and predictions for selected games in order', async () => {
  const db = openDb(':memory:');
  fixture(db);
  const calls = [];
  const result = await runPregameCycle({
    db,
    now: '2026-12-02T10:00:00.000Z',
    env: {PSL_BASKETBALL_SEASON: '2026/27'},
    stakeRunner: async options => { calls.push(['stake', options.args]); return {rows: 12}; },
    oddsRunner: async options => { calls.push(['odds', options.args]); return {rows: 4}; },
    availabilityRunner: async options => { calls.push(['availability', options.season]); return {rows: 2}; },
    predictionRunner: async options => { calls.push(['predictions', options.affectedGameIds]); return {runId: 99, predictions: 18}; },
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.lineup.status, 'unavailable');
  assert.deepEqual(result.selectedGames.map(game => game.id), ['pre-window']);
  assert.deepEqual(calls, [
    ['stake', {season: '2026/27', dryRun: false, gameIds: ['pre-window']}],
    ['odds', {season: '2026/27', dryRun: false, gameIds: ['pre-window']}],
    ['availability', '2026/27'],
    ['predictions', ['pre-window']],
  ]);
  db.close();
});

test('pregame cycle records an explicit Stake capture window and supports capture-only runs', async () => {
  const db = openDb(':memory:');
  fixture(db);
  const calls = [];
  const result = await runPregameCycle({
    db,
    now: '2026-12-02T10:00:00.000Z',
    env: {PSL_BASKETBALL_SEASON: '2026/27'},
    captureWindow: 't1',
    captureOnly: true,
    stakeRunner: async options => { calls.push(['stake', options.args]); return {rows: 12}; },
    availabilityRunner: async () => { throw new Error('must not run during capture-only'); },
    predictionRunner: async () => { throw new Error('must not run during capture-only'); },
  });
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(calls, [['stake', {season: '2026/27', dryRun: false, gameIds: ['pre-window'], captureWindow: 't1'}]]);
  assert.equal(result.prediction.status, 'skipped');
  assert.equal(result.prediction.reason, 'capture-only');
  assert.equal(parseArgs(['--capture-window', 't24', '--capture-only']).captureWindow, 't24');
  db.close();
});

test('pregame cycle does not regenerate a completed cycle for the same game window', async () => {
  const db = openDb(':memory:');
  fixture(db);
  let calls = 0;
  const options = {
    db,
    now: '2026-12-02T10:00:00.000Z',
    env: {PSL_BASKETBALL_SEASON: '2026/27'},
    stakeRunner: async () => { calls++; return {rows: 1}; },
    oddsRunner: async () => ({rows: 1}),
    availabilityRunner: async () => ({rows: 1}),
    predictionRunner: async ({cycleKey}) => {
      db.prepare(`INSERT INTO prediction_runs
        (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json, cycle_key)
        VALUES (?, 'basketball', 'NBA', '2026/27', 'rolling-form', '6', 2, ?, ?, 'succeeded', '{}', ?)`).run(`cycle-${calls}`, options.now, options.now, cycleKey);
      return {runId: `cycle-${calls}`, predictions: 1};
    },
  };
  const first = await runPregameCycle(options);
  const second = await runPregameCycle(options);
  assert.equal(first.status, 'succeeded');
  assert.equal(second.status, 'already-processed');
  assert.equal(calls, 1);
  db.close();
});

test('pregame cycle is a no-op when no game is one hour from tipoff', async () => {
  const db = openDb(':memory:');
  fixture(db);
  const result = await runPregameCycle({db, now: '2026-12-02T08:00:00.000Z', stakeRunner: () => { throw new Error('must not call'); }});
  assert.equal(result.status, 'no-games');
  assert.deepEqual(result.selectedGames, []);
  db.close();
});

test('pregame exit code exposes warning failures to schedulers', () => {
  assert.equal(pregameExitCode('succeeded'), 0);
  assert.equal(pregameExitCode('no-games'), 0);
  assert.equal(pregameExitCode('already-processed'), 0);
  assert.equal(pregameExitCode('completed-with-warnings'), 1);
});

test('pregame cycles retry a warning window without duplicating its prediction run', async () => {
  const db = openDb(':memory:');
  fixture(db);
  let stakeCalls = 0;
  let predictionCalls = 0;
  const predictionRunner = async ({cycleKey}) => {
    predictionCalls++;
    if (!db.prepare('SELECT 1 FROM prediction_runs WHERE cycle_key = ?').get(cycleKey)) {
      db.prepare(`INSERT INTO prediction_runs
        (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json, cycle_key)
        VALUES (?, 'basketball', 'NBA', '2026/27', 'rolling-form', '6', 2, ?, ?, 'succeeded', '{}', ?)`).run(`retry-${predictionCalls}`, '2026-12-02T10:00:00.000Z', '2026-12-02T10:00:00.000Z', cycleKey);
    }
    return {runId: `retry-${predictionCalls}`, predictions: 1};
  };
  const options = {
    db, now: '2026-12-02T10:00:00.000Z', env: {PSL_BASKETBALL_SEASON: '2026/27'},
    stakeRunner: async () => { stakeCalls++; if (stakeCalls === 1) throw new Error('temporary provider failure'); return {rows: 1}; },
    oddsRunner: async () => ({rows: 1}), availabilityRunner: async () => ({rows: 1}), predictionRunner,
  };
  assert.equal((await runPregameCycle(options)).status, 'completed-with-warnings');
  assert.equal((await runPregameCycle(options)).status, 'succeeded');
  assert.equal(stakeCalls, 2);
  assert.equal(predictionCalls, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prediction_runs').get().n, 1);
  db.close();
});

test('pregame cycle runs default runPredictionCycle without predictionRunner override', async () => {
  const db = openDb(':memory:');
  fixture(db);
  const result = await runPregameCycle({
    db,
    now: '2026-12-02T10:00:00.000Z',
    env: {PSL_BASKETBALL_SEASON: '2026/27'},
    stakeRunner: async () => ({rows: 0}),
    availabilityRunner: async () => ({rows: 0}),
  });
  assert.equal(result.status, 'succeeded');
  assert.ok(result.prediction.run);
  assert.equal(result.prediction.run.modelVersion, '7');
  db.close();
});
