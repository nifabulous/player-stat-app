'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importMarketLines} = require('../server/market-lines');
const {
  recordPredictionSelections,
  listPredictionSelections,
  listPredictionLedger,
  listBacktestRuns,
  appendSelectionResult,
  listSelectionResults,
  createBacktestRun,
  completeBacktestRun,
  selectionClvBatch,
} = require('../server/prediction-selections');
const {gradeSelection, runSelectionBacktest, gradeSettledSelections} = require('../server/prediction-backtest');
const {handlePredictionLedgerRequest} = require('../server/prediction-ledger-route');

function seedPrediction(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active)
      VALUES ('ledger-home', 'basketball', 'NBA', 'Ledger Home', 1),
             ('ledger-away', 'basketball', 'NBA', 'Ledger Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('ledger-player', 'basketball', 'Ledger Player', '2026-12-01T00:00:00.000Z');
    INSERT INTO games
      (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('ledger-game', 'basketball', 'NBA', '2026/27', '2026-12-17T00:00:00.000Z', 'scheduled',
        'ledger-home', 'ledger-away', 'fixture', '2026-12-16T00:00:00.000Z');
    INSERT INTO prediction_runs
      (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('ledger-run', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1,
        '2026-12-16T20:00:00.000Z', '2026-12-16T20:00:00.000Z', 'succeeded', '{}');
    INSERT INTO player_predictions
      (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json,
       minutes_json, production_json, probabilities_json)
      VALUES ('ledger-prediction', 'ledger-run', 'ledger-game', 'ledger-player',
        '2026-12-16T20:00:00.000Z', '2026-12-16T20:00:00.000Z', '{}', '{}', '{}', '{}');
  `);
}

function selection() {
  return {
    predictionId: 'ledger-prediction', runId: 'ledger-run', gameId: 'ledger-game', playerId: 'ledger-player',
    provider: 'stake-sportsbook', quoteCapturedAt: '2026-12-16T19:55:00.000Z',
    market: 'points', side: 'over', line: 20.5, odds: 1.9,
    modelProbability: 0.7, edge: 0.08, expectedValue: 0.33,
    snapshot: {market: 'points', side: 'over', line: 20.5, odds: 1.9},
  };
}

test('records an immutable recommended selection idempotently', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  const first = recordPredictionSelections(db, {selections: [selection()], createdAt: '2026-12-16T20:01:00.000Z'});
  const second = recordPredictionSelections(db, {selections: [selection()], createdAt: '2026-12-16T20:02:00.000Z'});
  assert.equal(first.inserted, 1);
  assert.equal(second.inserted, 0);
  const rows = listPredictionSelections(db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].market, 'points');
  assert.equal(rows[0].line, 20.5);
  assert.equal(rows[0].snapshot.market, 'points');
  db.close();
});

test('rejects selection sides that the deterministic player-prop grader cannot grade', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  assert.throws(
    () => recordPredictionSelections(db, {selections: [{...selection(), side: 'home'}], createdAt: '2026-12-16T20:01:00.000Z'}),
    /selection side is invalid/,
  );
  db.close();
});

test('does not grade an unsettled selection as void', () => {
  assert.equal(gradeSelection(selection(), null), null);
});

test('appends selection result revisions without overwriting prior grades', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  recordPredictionSelections(db, {selections: [selection()], createdAt: '2026-12-16T20:00:00.000Z'});
  const selected = listPredictionSelections(db)[0];
  const first = appendSelectionResult(db, {selectionId: selected.id, status: 'won', actualValue: 24, gradedAt: '2026-12-18T06:00:00.000Z'});
  const second = appendSelectionResult(db, {selectionId: selected.id, status: 'void', actualValue: null, gradedAt: '2026-12-18T07:00:00.000Z'});
  assert.equal(first.revision, 1);
  assert.equal(second.revision, 2);
  assert.deepEqual(listSelectionResults(db, {selectionId: selected.id}).map(row => row.status), ['won', 'void']);
  db.close();
});

test('tracks a backtest run through completion with immutable result metadata', () => {
  const db = openDb(':memory:');
  const created = createBacktestRun(db, {
    id: 'backtest-1', sport: 'basketball', season: '2026/27', modelName: 'rolling-form', modelVersion: '7',
    config: {from: '2026-12-01', to: '2026-12-17'}, startedAt: '2026-12-17T06:00:00.000Z',
  });
  assert.equal(created.status, 'running');
  const completed = completeBacktestRun(db, {
    id: 'backtest-1', status: 'succeeded', completedAt: '2026-12-17T06:01:00.000Z',
    summary: {selections: 12, wins: 8, losses: 4, profit: 2.4},
  });
  assert.equal(completed.status, 'succeeded');
  assert.deepEqual(completed.summary, {selections: 12, wins: 8, losses: 4, profit: 2.4});
  db.close();
});

test('grades recorded selections deterministically and reports flat-stake ROI', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  db.prepare('UPDATE player_predictions SET actual_json = ?, actual_recorded_at = ? WHERE id = ?')
    .run(JSON.stringify({played: true, status: 'played', points: 24}), '2026-12-18T06:00:00.000Z', 'ledger-prediction');
  recordPredictionSelections(db, {selections: [selection()], createdAt: '2026-12-16T20:00:00.000Z'});
  const result = runSelectionBacktest(db, {
    id: 'backtest-selection-1', sport: 'basketball', season: '2026/27', modelName: 'rolling-form', modelVersion: '7',
    startedAt: '2026-12-18T07:00:00.000Z', completedAt: '2026-12-18T07:01:00.000Z',
  });
  assert.deepEqual(result.summary, {selections: 1, wins: 1, losses: 0, pushes: 0, voids: 0, stake: 1, profit: 0.9, roi: 0.9});
  assert.equal(listSelectionResults(db, {selectionId: listPredictionSelections(db)[0].id})[0].source, 'backtest:backtest-selection-1');
  const ledger = listPredictionLedger(db, {sport: 'basketball', season: '2026/27'});
  assert.deepEqual(ledger.totals, {selections: 1, graded: 1, pending: 0, wins: 1, losses: 0, pushes: 0, voids: 0, stake: 1, profit: 0.9, roi: 0.9});
  assert.equal(ledger.selections[0].latestResult.status, 'won');
  assert.equal(listBacktestRuns(db, {sport: 'basketball', season: '2026/27'}).length, 1);
  db.close();
});

test('aggregates ledger totals across the full match set while limiting returned rows', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  recordPredictionSelections(db, {selections: [selection(), {...selection(), line: 21.5, odds: 2.1}], createdAt: '2026-12-16T20:00:00.000Z'});
  const first = listPredictionSelections(db)[0];
  appendSelectionResult(db, {selectionId: first.id, status: 'won', actualValue: 24, profit: 1.8, payload: {stake: 2}, gradedAt: '2026-12-18T06:00:00.000Z'});
  const ledger = listPredictionLedger(db, {sport: 'basketball', season: '2026/27', limit: 1});
  assert.equal(ledger.selections.length, 1);
  assert.deepEqual(ledger.totals, {selections: 2, graded: 1, pending: 1, wins: 1, losses: 0, pushes: 0, voids: 0, stake: 2, profit: 1.8, roi: 0.9});
  db.close();
});

test('excludes selections created or quoted after tipoff from historical backtests', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  db.prepare('UPDATE player_predictions SET actual_json = ? WHERE id = ?')
    .run(JSON.stringify({played: true, status: 'played', points: 24}), 'ledger-prediction');
  recordPredictionSelections(db, {
    selections: [{...selection(), quoteCapturedAt: '2026-12-17T01:00:00.000Z'}],
    createdAt: '2026-12-17T01:00:00.000Z',
  });
  const result = runSelectionBacktest(db, {
    id: 'backtest-postgame-1', sport: 'basketball', season: '2026/27', modelName: 'rolling-form', modelVersion: '7',
    startedAt: '2026-12-18T07:00:00.000Z', completedAt: '2026-12-18T07:01:00.000Z',
  });
  assert.equal(result.summary.selections, 0);
  db.close();
});

test('excludes a quote captured after the prediction cutoff even when it precedes tipoff', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  db.prepare('UPDATE player_predictions SET actual_json = ? WHERE id = ?')
    .run(JSON.stringify({played: true, status: 'played', points: 24}), 'ledger-prediction');
  recordPredictionSelections(db, {
    selections: [{...selection(), quoteCapturedAt: '2026-12-16T22:00:00.000Z'}],
    createdAt: '2026-12-16T22:00:00.000Z',
  });
  const result = runSelectionBacktest(db, {
    id: 'backtest-late-quote-1', sport: 'basketball', season: '2026/27', modelName: 'rolling-form', modelVersion: '7',
    startedAt: '2026-12-18T07:00:00.000Z', completedAt: '2026-12-18T07:01:00.000Z',
  });
  assert.equal(result.summary.selections, 0);
  db.close();
});

test('grades newly settled selections once during the normal settlement lifecycle', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  db.prepare('UPDATE player_predictions SET actual_json = ? WHERE id = ?')
    .run(JSON.stringify({played: true, status: 'played', points: 24}), 'ledger-prediction');
  recordPredictionSelections(db, {selections: [selection()], createdAt: '2026-12-16T20:00:00.000Z'});
  assert.equal(gradeSettledSelections(db, {sport: 'basketball', season: '2026/27', gradedAt: '2026-12-18T06:00:00.000Z'}), 1);
  assert.equal(gradeSettledSelections(db, {sport: 'basketball', season: '2026/27', gradedAt: '2026-12-18T07:00:00.000Z'}), 0);
  assert.equal(listSelectionResults(db, {selectionId: listPredictionSelections(db)[0].id}).length, 1);
  db.close();
});

test('reports pre-tip closing-line value alongside recorded selection ROI', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  importMarketLines(db, {
    provider: 'fixture', capturedAt: '2026-12-16T19:55:00.000Z', now: '2026-12-16T19:56:00.000Z',
    rows: [{gameId: 'ledger-game', playerId: 'ledger-player', market: 'points', line: 20.5, overOdds: 1.9, underOdds: 1.8}],
  });
  importMarketLines(db, {
    provider: 'fixture', capturedAt: '2026-12-16T23:00:00.000Z', now: '2026-12-16T23:01:00.000Z',
    rows: [
      {gameId: 'ledger-game', playerId: 'ledger-player', market: 'points', line: 19.5, overOdds: 1.8, underOdds: 2},
      {gameId: 'ledger-game', playerId: 'ledger-player', market: 'rebounds', line: 9.5, overOdds: 2.2, underOdds: 1.7},
    ],
  });
  recordPredictionSelections(db, {createdAt: '2026-12-16T20:00:00.000Z', selections: [
    {...selection(), provider: 'fixture'}, {...selection(), provider: 'fixture', market: 'rebounds', line: 8.5, odds: 2.1},
  ]});
  const ledger = listPredictionLedger(db, {sport: 'basketball', season: '2026/27'});
  const pointsSelection = ledger.selections.find(selection => selection.market === 'points');
  assert.equal(pointsSelection.clv.available, true);
  assert.equal(pointsSelection.clv.lineValue, -1);
  assert.equal(pointsSelection.clv.favorable, false);
  db.close();
});

test('the closing-line summary covers every matching selection, whatever page is returned', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  const other = {gameId: 'ledger-game', playerId: 'ledger-player', market: 'rebounds'};
  capture(db, '2026-12-16T23:00:00.000Z', [twoWay(21.5, 1.9, 1.9), {...other, line: 7.5, overOdds: 2, underOdds: 1.8}]);
  const pick = overrides => ({...selection(), provider: 'fixture', ...overrides});
  recordPredictionSelections(db, {createdAt: '2026-12-16T20:00:00.000Z', selections: [
    pick({}), pick({side: 'under'}), pick({market: 'rebounds', line: 7.5, odds: 2.1}), pick({market: 'assists'}),
  ]});
  const clv = {scope: 'full-filtered-ledger', available: 3, favorableRate: 0.67, averageLineValue: 0, averagePriceValue: -0.03};
  for (const limit of [1, 2, 500]) {
    const ledger = listPredictionLedger(db, {sport: 'basketball', season: '2026/27', limit});
    assert.equal(ledger.selections.length, Math.min(limit, 4));
    assert.equal(ledger.totals.selections, 4);
    assert.deepEqual(ledger.clv, clv, `limit ${limit}`);
  }
  const graded = listPredictionSelections(db).find(row => row.market === 'points' && row.side === 'over');
  appendSelectionResult(db, {selectionId: graded.id, status: 'won', actualValue: 24, gradedAt: '2026-12-18T06:00:00.000Z'});
  const onlyGraded = listPredictionLedger(db, {sport: 'basketball', season: '2026/27', status: 'graded', limit: 1});
  assert.equal(onlyGraded.totals.selections, 1);
  assert.deepEqual(onlyGraded.clv, {scope: 'full-filtered-ledger', available: 1, favorableRate: 1, averageLineValue: 1, averagePriceValue: 0});
  db.close();
});

test('the ledger lists the newest tip-off first', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  db.exec(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      SELECT 'later-game', sport, league, season, '2026-12-19T00:00:00.000Z', status, home_team_id, away_team_id, selected_source, updated_at
      FROM games WHERE id = 'ledger-game';
    INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
      SELECT 'later-prediction', run_id, 'later-game', player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json
      FROM player_predictions WHERE id = 'ledger-prediction'`);
  recordPredictionSelections(db, {createdAt: '2026-12-16T20:00:00.000Z', selections: [
    selection(), {...selection(), predictionId: 'later-prediction', gameId: 'later-game'}]});
  const {selections} = listPredictionLedger(db, {sport: 'basketball', season: '2026/27', limit: 1});
  assert.deepEqual(selections.map(row => row.gameId), ['later-game']);
  db.close();
});

test('each returned ledger row names its player and its game', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  recordPredictionSelections(db, {createdAt: '2026-12-16T20:00:00.000Z', selections: [selection()]});
  const row = () => listPredictionLedger(db, {sport: 'basketball', season: '2026/27'}).selections[0];
  assert.equal(row().player, 'Ledger Player');
  assert.equal(row().game, 'Ledger Away at Ledger Home');
  db.exec("UPDATE canonical_players SET preferred_name = 'LP' WHERE id = 'ledger-player'");
  assert.equal(row().player, 'LP');
  db.close();
});

test('a ledger row without a player has no player name', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  recordPredictionSelections(db, {createdAt: '2026-12-16T20:00:00.000Z', selections: [{...selection(), playerId: null}]});
  const [row] = listPredictionLedger(db, {sport: 'basketball', season: '2026/27'}).selections;
  assert.equal(row.player, null);
  assert.equal(row.game, 'Ledger Away at Ledger Home');
  db.close();
});

test('the ledger looks up names only for the rows it returns', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  db.exec(`INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('other-player', 'basketball', 'Other Player', '2026-12-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      SELECT 'later-game', sport, league, season, '2026-12-19T00:00:00.000Z', status, home_team_id, away_team_id, selected_source, updated_at
      FROM games WHERE id = 'ledger-game'`);
  recordPredictionSelections(db, {createdAt: '2026-12-16T20:00:00.000Z', selections: [
    selection(), {...selection(), gameId: 'later-game', playerId: 'other-player'}]});
  const asked = [];
  const spy = {prepare(sql) {
    const statement = db.prepare(sql);
    if (!/FROM canonical_players|JOIN canonical_teams/.test(sql)) return statement;
    return {all: (...ids) => { asked.push(...ids); return statement.all(...ids); }};
  }};
  const ledger = listPredictionLedger(spy, {sport: 'basketball', season: '2026/27', limit: 1});
  assert.equal(ledger.totals.selections, 2);
  assert.deepEqual(ledger.selections.map(row => row.player), ['Other Player']);
  assert.deepEqual(asked.sort(), ['later-game', 'other-player']);
  db.close();
});

test('keeps closing-line value tied to each selection cutoff', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  importMarketLines(db, {
    provider: 'fixture', capturedAt: '2026-12-16T22:00:00.000Z', now: '2026-12-16T22:01:00.000Z',
    rows: [{gameId: 'ledger-game', playerId: 'ledger-player', market: 'points', line: 20.5, overOdds: 1.9, underOdds: 1.8}],
  });
  importMarketLines(db, {
    provider: 'fixture', capturedAt: '2026-12-16T23:00:00.000Z', now: '2026-12-16T23:01:00.000Z',
    rows: [{gameId: 'ledger-game', playerId: 'ledger-player', market: 'points', line: 19.5, overOdds: 1.8, underOdds: 2}],
  });
  const early = {...selection(), id: 'early-selection', provider: 'fixture', scheduledAt: '2026-12-16T22:30:00.000Z'};
  const late = {...selection(), id: 'late-selection', provider: 'fixture', scheduledAt: '2026-12-16T23:30:00.000Z'};
  const clv = selectionClvBatch(db, [early, late]);
  assert.equal(clv.get(early.id).lineValue, 0);
  assert.equal(clv.get(early.id).priceValue, 0);
  assert.equal(clv.get(late.id).lineValue, -1);
  assert.equal(clv.get(late.id).priceValue, -0.1);
  db.close();
});

const PRE_TIP = {provider: 'fixture', scheduledAt: '2026-12-17T00:00:00.000Z'};
const UNAVAILABLE = {available: false, lineValue: null, priceValue: null, favorable: null};
const twoWay = (line, overOdds, underOdds) => ({gameId: 'ledger-game', playerId: 'ledger-player', market: 'points', line, overOdds, underOdds});
const rung = (line, odds) => ({gameId: 'ledger-game', playerId: 'ledger-player', market: 'points', selection: 'over', line, odds});

// IDs are random in production. Here the highest line gets the highest ID, so the choice of row cannot pass by luck.
function capture(db, capturedAt, rows, now = capturedAt) {
  importMarketLines(db, {provider: 'fixture', capturedAt, now, rows});
  db.exec("UPDATE market_lines SET id = printf('%s %06.1f', captured_at, line)");
}

test('closing-line value compares a pick with its own line when the closing capture still offers it', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  capture(db, '2026-12-16T23:00:00.000Z', [rung(15.5, 1.1), twoWay(20.5, 1.8, 2), twoWay(21.5, 1.9, 1.9), twoWay(24.5, 2.9, 1.4), rung(29.5, 5)]);
  const over = {...selection(), ...PRE_TIP, id: 'over'};
  const under = {...selection(), ...PRE_TIP, id: 'under', side: 'under'};
  const clv = selectionClvBatch(db, [over, under]);
  assert.deepEqual(clv.get('over'), {available: true, lineValue: 0, priceValue: -0.1, favorable: true});
  assert.deepEqual(clv.get('under'), {available: true, lineValue: 0, priceValue: 0.1, favorable: false});
  db.close();
});

test('closing-line value uses the line priced closest to even when the line of the pick is gone', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  capture(db, '2026-12-16T23:00:00.000Z', [twoWay(18.5, 1.4, 2.9), rung(20.5, 1.6), twoWay(21.5, 1.95, 1.85), twoWay(24.5, 2.9, 1.4), rung(29.5, 5)]);
  const over = {...selection(), ...PRE_TIP, id: 'over'};
  const under = {...selection(), ...PRE_TIP, id: 'under', side: 'under'};
  const clv = selectionClvBatch(db, [over, under]);
  assert.deepEqual(clv.get('over'), {available: true, lineValue: 1, priceValue: 0.05, favorable: true});
  assert.deepEqual(clv.get('under'), {available: true, lineValue: -1, priceValue: -0.05, favorable: false});
  db.close();
});

test('closing-line value skips a capture that has no price for both sides', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  const pick = {...selection(), ...PRE_TIP, id: 'pick'};
  capture(db, '2026-12-16T23:30:00.000Z', [rung(20.5, 1.6), rung(25.5, 3)]);
  assert.deepEqual(selectionClvBatch(db, [pick]).get('pick'), UNAVAILABLE, 'only one-sided prices');
  capture(db, '2026-12-16T22:00:00.000Z', [twoWay(20.5, 1.8, 2)]);
  assert.deepEqual(selectionClvBatch(db, [pick]).get('pick'), {available: true, lineValue: 0, priceValue: -0.1, favorable: true});
  db.close();
});

test('the entry quote of a pick is not its closing price', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  capture(db, '2026-12-16T19:55:00.000Z', [twoWay(20.5, 1.9, 1.9)]);
  const pick = {...selection(), ...PRE_TIP, id: 'pick'};
  assert.deepEqual(selectionClvBatch(db, [pick]).get('pick'), UNAVAILABLE, 'no capture after the entry');
  capture(db, '2026-12-16T23:00:00.000Z', [twoWay(20.5, 1.9, 1.9)]);
  assert.deepEqual(selectionClvBatch(db, [pick]).get('pick'), {available: true, lineValue: 0, priceValue: 0, favorable: false});
  db.close();
});

test('a pick has no closing-line value until its game starts', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  capture(db, '2026-12-16T23:00:00.000Z', [twoWay(20.5, 1.8, 2)]);
  db.exec(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
    SELECT 'later-game', sport, league, season, '2026-12-19T00:00:00.000Z', status, home_team_id, away_team_id, selected_source, updated_at
    FROM games WHERE id = 'ledger-game'`);
  capture(db, '2026-12-16T23:30:00.000Z', [{...twoWay(20.5, 2.1, 1.7), gameId: 'later-game'}]);
  recordPredictionSelections(db, {createdAt: '2026-12-16T20:00:00.000Z', selections: [
    {...selection(), provider: 'fixture'}, {...selection(), provider: 'fixture', gameId: 'later-game'}]});
  const read = now => {
    const {clv, totals, selections} = listPredictionLedger(db, {sport: 'basketball', season: '2026/27', now});
    return {available: clv.available, rate: clv.favorableRate, total: totals.selections, picks: selections.map(row => row.clv.available)};
  };
  // Rows are listed with the latest tip-off first.
  assert.deepEqual(read('2026-12-16T23:59:59.999Z'), {available: 0, rate: null, total: 2, picks: [false, false]}, 'before both games');
  assert.deepEqual(read('2026-12-17T00:00:00.000Z'), {available: 1, rate: 1, total: 2, picks: [false, true]}, 'at the first tip-off');
  assert.deepEqual(read('2026-12-19T00:00:00.000Z'), {available: 2, rate: 0.5, total: 2, picks: [true, true]}, 'at the second tip-off');
  db.close();
});

test('the ledger route picks up a tip-off at once, even when nothing was written since the last request', t => {
  const db = openDb(':memory:');
  seedPrediction(db);
  capture(db, '2026-12-16T23:00:00.000Z', [twoWay(20.5, 1.8, 2)]);
  recordPredictionSelections(db, {createdAt: '2026-12-16T20:00:00.000Z', selections: [{...selection(), provider: 'fixture'}]});
  t.mock.timers.enable({apis: ['Date'], now: Date.parse('2026-12-16T23:59:59.000Z')});
  const queries = [];
  const spy = new Proxy(db, {get: (target, key) => (key === 'prepare'
    ? sql => { queries.push(sql); return target.prepare(sql); }
    : typeof target[key] === 'function' ? target[key].bind(target) : target[key])});
  const available = () => handlePredictionLedgerRequest({db: spy, url: new URL('http://localhost/api/predictions/ledger?season=2026/27'),
    send: (status, body) => body, validId: () => true}).clv.available;
  assert.equal(available(), 0);
  queries.length = 0;
  assert.equal(available(), 0);
  assert.deepEqual(queries.filter(sql => sql.includes('prediction_selections')), [], 'a repeated request reads no selections');
  t.mock.timers.setTime(Date.parse('2026-12-17T00:00:00.000Z'));
  assert.equal(available(), 1);
  db.close();
});

test('a price imported after tip-off never becomes the closing price', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  capture(db, '2026-12-16T22:00:00.000Z', [twoWay(20.5, 1.8, 2)]);
  capture(db, '2026-12-16T23:00:00.000Z', [twoWay(20.5, 1.5, 2.5)], '2026-12-17T03:00:00.000Z');
  const pick = {...selection(), ...PRE_TIP, id: 'pick'};
  assert.equal(selectionClvBatch(db, [pick]).get('pick').priceValue, -0.1);
  db.close();
});

test('the closing price never comes from another market segment captured at the same time', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  capture(db, '2026-12-16T23:00:00.000Z', [twoWay(20.5, 1.8, 2), {...twoWay(21.5, 1.9, 1.9), selection: 'segment'}]);
  const pick = {...selection(), ...PRE_TIP, id: 'pick', line: 21.5};
  assert.deepEqual(selectionClvBatch(db, [pick]).get('pick'), {available: true, lineValue: -1, priceValue: -0.1, favorable: false});
  db.close();
});

test('the closing capture is the newest one, whichever team its rows name', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  capture(db, '2026-12-16T21:00:00.000Z', [{...twoWay(20.5, 1.7, 2.1), teamId: 'ledger-home'}]);
  capture(db, '2026-12-16T22:00:00.000Z', [twoWay(20.5, 1.8, 2)]);
  const pick = {...selection(), ...PRE_TIP, id: 'pick'};
  assert.equal(selectionClvBatch(db, [pick]).get('pick').priceValue, -0.1, 'rows without a team are newer');
  capture(db, '2026-12-16T23:00:00.000Z', [{...twoWay(20.5, 1.6, 2.3), teamId: 'ledger-away'}]);
  assert.equal(selectionClvBatch(db, [pick]).get('pick').priceValue, -0.3, 'rows of a team are newer');
  db.close();
});

test('closing-line value seeks the closing capture instead of reading the whole price history', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  const plans = [];
  const spy = {prepare(sql) {
    plans.push(...db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('[]').map(row => row.detail));
    return db.prepare(sql);
  }};
  selectionClvBatch(spy, [{...selection(), ...PRE_TIP, id: 'pick'}]);
  const reads = plans.filter(detail => /^(SEARCH|SCAN) ml\b/.test(detail));
  assert.ok(reads.length);
  for (const detail of reads) assert.match(detail, /COVERING INDEX|team_id=\? AND market=\?/, detail);
  db.close();
});

test('closing-line value handles as many selections as the ledger route returns', () => {
  const db = openDb(':memory:');
  seedPrediction(db);
  capture(db, '2026-12-16T23:00:00.000Z', [twoWay(21.5, 1.9, 1.9)]);
  const picks = Array.from({length: 5000}, (_, index) => ({...selection(), ...PRE_TIP, id: `pick-${index}`,
    gameId: index % 1000 === 999 ? 'ledger-game' : `other-game-${index}`}));
  const clv = selectionClvBatch(db, picks);
  assert.equal(clv.size, 5000);
  assert.deepEqual(picks.filter(pick => clv.get(pick.id).available).map(pick => pick.id),
    ['pick-999', 'pick-1999', 'pick-2999', 'pick-3999', 'pick-4999']);
  db.close();
});
