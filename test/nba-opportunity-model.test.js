'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {projectFromOpportunities, summarizeOpportunityReadiness} = require('../server/nba-opportunity-model');

test('computes shrunk conversion projection for potential assists', () => {
  const result = projectFromOpportunities({
    market: 'assists',
    projectedMinutes: 30,
    asOf: '2026-12-22T20:00:00.000Z',
    priorConversionRate: 0.50,
    priorOpportunities: 150,
    history: [
      {observedAt: '2026-12-15T00:00:00.000Z', minutes: 30, opportunities: 14, converted: 7},
      {observedAt: '2026-12-17T00:00:00.000Z', minutes: 30, opportunities: 14, converted: 7},
      {observedAt: '2026-12-19T00:00:00.000Z', minutes: 30, opportunities: 14, converted: 7},
    ],
  });

  assert.equal(result.shadowOnly, true);
  assert.equal(result.available, true);
  assert.equal(result.status, 'ready');
  assert.equal(result.gamesUsed, 3);
  assert.equal(result.expectedOpportunities, 14);
  assert.equal(result.rawConversionRate, 0.5);
  assert.equal(result.shrunkConversionRate, 0.5);
  assert.equal(result.expected, 7);
  assert.equal(result.conversionSignal, 'neutral');
});

test('shrinks extreme hot conversion streak toward prior', () => {
  const result = projectFromOpportunities({
    market: 'rebounds',
    projectedMinutes: 32,
    asOf: '2026-12-22T20:00:00.000Z',
    priorConversionRate: 0.60,
    priorOpportunities: 200,
    history: [
      {observedAt: '2026-12-15T00:00:00.000Z', minutes: 32, opportunities: 20, converted: 16},
      {observedAt: '2026-12-17T00:00:00.000Z', minutes: 32, opportunities: 20, converted: 16},
      {observedAt: '2026-12-19T00:00:00.000Z', minutes: 32, opportunities: 20, converted: 16},
    ],
  });

  assert.equal(result.available, true);
  assert.equal(result.rawConversionRate, 0.8);
  assert.ok(result.shrunkConversionRate > 0.60 && result.shrunkConversionRate < 0.80);
  assert.equal(result.conversionSignal, 'running-hot');
});

test('returns tracking-required when no valid tracking logs exist', () => {
  const result = projectFromOpportunities({
    market: 'assists',
    projectedMinutes: 28,
    asOf: '2026-12-22T20:00:00.000Z',
    history: [],
  });

  assert.equal(result.available, false);
  assert.equal(result.status, 'tracking-required');
  assert.equal(result.reason, 'no-valid-tracking-logs');
  assert.equal(result.expected, null);
});

test('enforces asOf cutoff and rejects invalid tracking logs', () => {
  const result = projectFromOpportunities({
    market: 'threes',
    projectedMinutes: 30,
    asOf: '2026-12-20T00:00:00.000Z',
    minGames: 2,
    history: [
      {gameId: 'g1', observedAt: '2026-12-18T00:00:00.000Z', minutes: 30, opportunities: 10, converted: 4},
      {gameId: 'g1', observedAt: '2026-12-18T00:00:00.000Z', minutes: 30, opportunities: 10, converted: 4}, // duplicate gameId
      {observedAt: '2026-12-19T00:00:00.000Z', minutes: 30, opportunities: 10, converted: 4},
      {observedAt: '2026-12-19T00:00:00.000Z', minutes: 30, opportunities: 10, converted: 4}, // exact id-less duplicate dropped
      {observedAt: '2026-12-19T00:00:00.000Z', minutes: 28, opportunities: 8, converted: 3}, // distinct id-less log same timestamp kept
      {observedAt: '2026-12-21T00:00:00.000Z', minutes: 30, opportunities: 10, converted: 10}, // future
      {observedAt: '2026-12-17T00:00:00.000Z', minutes: 30, opportunities: 5, converted: 8}, // impossible
      {observedAt: 'bad-date', minutes: 30, opportunities: 10, converted: 4}, // invalid timestamp
    ],
  });

  assert.equal(result.available, true);
  assert.equal(result.gamesUsed, 3);
  assert.equal(result.rejectedFuture, 1);
  assert.equal(result.rejectedInvalid, 2);
  assert.equal(result.rejectedDuplicate, 2);
  assert.throws(() => projectFromOpportunities({market: 'assists', projectedMinutes: 30, asOf: 'bad'}), /valid ISO timestamp/);
  assert.throws(() => projectFromOpportunities({market: 'unknown', projectedMinutes: 30, asOf: '2026-12-20T00:00:00.000Z'}), /Unsupported opportunity market/);
  assert.throws(() => projectFromOpportunities({market: 'constructor', projectedMinutes: 30, asOf: '2026-12-20T00:00:00.000Z'}), /Unsupported opportunity market/);
  assert.throws(() => projectFromOpportunities({market: 'toString', projectedMinutes: 30, asOf: '2026-12-20T00:00:00.000Z'}), /Unsupported opportunity market/);
});

test('summarizes readiness across all supported markets', () => {
  const summary = summarizeOpportunityReadiness({
    threes: [
      {observedAt: '2026-12-15T00:00:00.000Z', minutes: 30, opportunities: 8, converted: 3},
      {observedAt: '2026-12-17T00:00:00.000Z', minutes: 30, opportunities: 9, converted: 3},
      {observedAt: '2026-12-19T00:00:00.000Z', minutes: 30, opportunities: 7, converted: 3},
    ],
  }, {asOf: '2026-12-22T20:00:00.000Z'});

  assert.equal(summary.totalMarkets, 4);
  assert.equal(summary.readyCount, 1);
  assert.equal(summary.markets.threes.status, 'ready');
  assert.equal(summary.markets.assists.status, 'tracking-required');
  assert.equal(summary.markets.rebounds.status, 'tracking-required');
  assert.equal(summary.markets.points.status, 'tracking-required');
});
