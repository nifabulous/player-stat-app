'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {marketPerformanceForPredictions, marketFamilyPerformanceForPredictions, comparePredictionModels, marketProfitabilityForPredictions, probabilityCalibrationForPredictions} = require('../server/prediction-evaluation');

test('calculates flat-stake profitability per market side', () => {
  const rows = [
    {snapshot: {markets: {points: {line: 20.5, stale: false, over: {odds: 2}, under: {odds: 1.8}}}}, actual: {played: true, points: 22}},
    {snapshot: {markets: {points: {line: 20.5, stale: false, over: {odds: 2}, under: {odds: 1.8}}}}, actual: {played: true, points: 18}},
    {snapshot: {markets: {points: {line: 20.5, stale: false, over: {odds: 2}, under: {odds: 1.8}}}}, actual: {played: false, points: null}},
  ];
  const result = marketProfitabilityForPredictions(rows);
  assert.equal(result.points.over.wins, 1);
  assert.equal(result.points.over.losses, 1);
  assert.equal(result.points.over.turnover, 2);
  assert.equal(result.points.over.profit, 0);
  assert.equal(result.points.over.roi, 0);
  assert.equal(result.points.over.yield, 0);
  assert.equal(result.points.over.didNotPlay, 1);
  assert.equal(result.points.under.profit, -0.2);
  assert.equal(result.points.under.roi, -0.1);
});

test('can isolate profitability to explicitly recommended market sides', () => {
  const rows = [{snapshot: {
    markets: {points: {line: 20.5, stale: false, over: {odds: 2}, under: {odds: 1.8}}},
    recommendedMarkets: [{market: 'points', side: 'over', line: 20.5, odds: 2}],
  }, actual: {played: true, points: 22}}];
  const result = marketProfitabilityForPredictions(rows, {recommendationsOnly: true});
  assert.equal(result.points.over.wins, 1);
  assert.equal(result.points.under.predictions, 0);
});

test('excludes an exact 15 push from points plus assists over-15 calibration', () => {
  const result = probabilityCalibrationForPredictions([
    {probabilities: {pointsAssistsOver15: 0.4}, actual: {played: true, pointsAssists: 14}},
    {probabilities: {pointsAssistsOver15: 0.8}, actual: {played: true, pointsAssists: 15}},
    {probabilities: {pointsAssistsOver15: 0.7}, actual: {played: true, pointsAssists: 16}},
  ]);
  assert.equal(result.pointsAssistsOver15.count, 2);
  assert.equal(result.pointsAssistsOver15.buckets.reduce((sum, bucket) => sum + bucket.count, 0), 2);
  assert.equal(result.pointsAssistsOver15.conditionalOnNoPush, true);
  assert.equal(result.pointsAssistsOver15.pushes, 1);
  assert.equal(result.pointsAssistsOver15.pushRate, 0.33);
});

test('excludes missing points plus assists outcomes from calibration', () => {
  const result = probabilityCalibrationForPredictions([
    {probabilities: {pointsAssistsOver15: 0.8}, actual: {played: true, pointsAssists: null}},
    {probabilities: {pointsAssistsOver15: 0.7}, actual: {played: true, pointsAssists: 16}},
  ]);
  assert.equal(result.pointsAssistsOver15.count, 1);
});

function marketRow({actual = null, line = 15.5, over = {}, under = {}, stale = false} = {}) {
  return {
    actual,
    snapshot: {
      markets: {
        points: {
          line,
          stale,
          over: {modelProbability: 0.7, edge: 0.08, expectedValue: 0.14, ...over},
          under: {modelProbability: 0.3, edge: -0.08, expectedValue: -0.14, ...under},
        },
      },
    },
  };
}

function modelRow({modelName, modelVersion, points, pra}) {
  return {
    modelName,
    modelVersion,
    minutes: {estimate: 30, lower: 25, upper: 35},
    production: {
      points: {estimate: points, lower: points - 3, upper: points + 3},
      pra: {estimate: pra, lower: pra - 4, upper: pra + 4},
    },
    actual: {played: true, status: 'played', points: points + 1, pra: pra - 1},
    snapshot: {},
  };
}

test('market performance settles over and under independently and ignores pending rows', () => {
  const result = marketPerformanceForPredictions([
    marketRow({actual: {played: true, status: 'played', points: 18}}),
    marketRow({actual: {played: true, status: 'played', points: 12}}),
    marketRow({actual: null}),
    marketRow({actual: {played: false, status: 'did-not-play', points: 0}}),
  ]);

  assert.equal(result.points.over.predictions, 4);
  assert.equal(result.points.over.settled, 3);
  assert.equal(result.points.over.played, 2);
  assert.equal(result.points.over.wins, 1);
  assert.equal(result.points.over.losses, 1);
  assert.equal(result.points.over.hitRate, 0.5);
  assert.equal(result.points.under.wins, 1);
  assert.equal(result.points.under.losses, 1);
  assert.equal(result.points.under.hitRate, 0.5);
});

test('market performance records pushes and excludes stale market snapshots', () => {
  const result = marketPerformanceForPredictions([
    marketRow({actual: {played: true, status: 'played', points: 15.5}}),
    marketRow({actual: {played: true, status: 'played', points: 20}, stale: true}),
  ]);

  assert.equal(result.points.over.predictions, 1);
  assert.equal(result.points.over.played, 1);
  assert.equal(result.points.over.pushes, 1);
  assert.equal(result.points.over.wins, 0);
  assert.equal(result.points.over.losses, 0);
  assert.equal(result.points.over.hitRate, null);
  assert.equal(result.points.over.averageEdge, 0.08);
  assert.equal(result.points.over.averageExpectedValue, 0.14);
});

test('market family performance aggregates player stats and composite markets separately', () => {
  const result = marketFamilyPerformanceForPredictions([
    marketRow({actual: {played: true, status: 'played', points: 18}}),
    {
      actual: {played: true, status: 'played', pra: 25},
      snapshot: {
        markets: {
          pra: {
            line: 20.5,
            stale: false,
            over: {modelProbability: 0.65, edge: 0.1, expectedValue: 0.2},
            under: {modelProbability: 0.35, edge: -0.1, expectedValue: -0.2},
          },
        },
      },
    },
  ]);

  assert.equal(result['player-stat'].over.predictions, 1);
  assert.equal(result['player-stat'].over.wins, 1);
  assert.equal(result['player-combo'].over.predictions, 1);
  assert.equal(result['player-combo'].over.wins, 1);
});

test('market performance keeps team scopes separate from player props', () => {
  const row = marketRow({actual: {played: true, status: 'played', points: 18}});
  row.snapshot.markets.teamPoints = {
    scope: 'team', line: 110.5, stale: false,
    over: {modelProbability: 0.6, edge: 0.05, expectedValue: 0.1},
    under: {modelProbability: 0.4, edge: -0.05, expectedValue: -0.1},
  };
  const result = marketPerformanceForPredictions([row]);
  assert.ok(result.points);
  assert.ok(result['team:teamPoints']);
  assert.equal(result['team:teamPoints'].over.predictions, 1);
});

test('compares champion and challenger metrics using the same settled rows', () => {
  const result = comparePredictionModels([
    modelRow({modelName: 'rolling-form', modelVersion: '5', points: 20, pra: 30}),
    modelRow({modelName: 'ridge-challenger', modelVersion: '0.4', points: 18, pra: 28}),
  ]);
  assert.equal(result.length, 2);
  assert.deepEqual(result.map(row => `${row.name}:${row.version}`), ['ridge-challenger:0.4', 'rolling-form:5']);
  assert.equal(result.find(row => row.name === 'rolling-form').points.mae, 1);
  assert.equal(result.find(row => row.name === 'rolling-form').predictions, 1);
});

