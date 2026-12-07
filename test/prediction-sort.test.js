'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {sortPredictionRows} = require('../public/prediction-sort');

const rows = [
  {
    scheduledAt: '2026-11-29T21:00:00.000Z',
    playerName: 'Luka Doncic',
    team: {name: 'Lakers'},
    opponent: {name: 'Grizzlies'},
    minutes: {estimate: 36},
    production: {points: {estimate: 32}, rebounds: {estimate: 9}, assists: {estimate: 10}, threes: {estimate: 4}, pra: {estimate: 51}},
    probabilities: {confidence: 0.71},
    actual: null,
  },
  {
    scheduledAt: '2026-11-28T02:30:00.000Z',
    playerName: 'Anthony Davis',
    team: {name: 'Lakers'},
    opponent: {name: 'Spurs'},
    minutes: {estimate: 34},
    production: {points: {estimate: 27}, rebounds: {estimate: 12}, assists: {estimate: 4}, threes: {estimate: 1}, pra: {estimate: 43}},
    probabilities: {confidence: 0.64},
    actual: {points: 25},
  },
  {
    scheduledAt: '2026-11-30T02:30:00.000Z',
    playerName: 'Missing Projection',
    team: {name: 'Lakers'},
    opponent: {name: 'Celtics'},
    minutes: {estimate: null},
    production: {points: {estimate: null}},
    probabilities: {confidence: null},
    actual: null,
  },
];

test('sorts prediction columns in both directions while keeping missing values last', () => {
  assert.deepEqual(sortPredictionRows(rows, {key: 'points', dir: -1}).map(row => row.playerName), [
    'Luka Doncic', 'Anthony Davis', 'Missing Projection',
  ]);
  assert.deepEqual(sortPredictionRows(rows, {key: 'points', dir: 1}).map(row => row.playerName), [
    'Anthony Davis', 'Luka Doncic', 'Missing Projection',
  ]);
  assert.deepEqual(sortPredictionRows(rows, {key: 'scheduledAt', dir: 1}).map(row => row.playerName), [
    'Anthony Davis', 'Luka Doncic', 'Missing Projection',
  ]);
});

test('sorts text and nested prediction values with deterministic ties', () => {
  assert.deepEqual(sortPredictionRows(rows, {key: 'playerName', dir: 1}).map(row => row.playerName), [
    'Anthony Davis', 'Luka Doncic', 'Missing Projection',
  ]);
  assert.deepEqual(sortPredictionRows(rows, {key: 'confidence', dir: -1}).map(row => row.playerName), [
    'Luka Doncic', 'Anthony Davis', 'Missing Projection',
  ]);
  assert.deepEqual(sortPredictionRows(rows, {key: 'actual', dir: -1}).map(row => row.playerName), [
    'Anthony Davis', 'Luka Doncic', 'Missing Projection',
  ]);
});
