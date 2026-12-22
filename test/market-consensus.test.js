'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {computeMarketConsensus, removeTwoWayMargin} = require('../server/market-consensus');

test('computes independent median fair probability using the Zach LaVine reference example', () => {
  const result = computeMarketConsensus({
    side: 'over',
    line: 20.5,
    targetProvider: 'stake',
    targetOdds: 1.82,
    targetCapturedAt: '2026-12-21T20:05:00.000Z',
    modelProbability: 0.56,
    asOf: '2026-12-21T20:10:00.000Z',
    quotes: [
      {provider: 'fanduel', overOdds: 1.893, underOdds: 1.847, capturedAt: '2026-12-21T20:00:00.000Z'},
      {provider: 'draftkings', overOdds: 1.833, underOdds: 1.943, capturedAt: '2026-12-21T20:00:00.000Z'},
      {provider: 'pinnacle', overOdds: 1.885, underOdds: 1.855, capturedAt: '2026-12-21T20:00:00.000Z'},
      // Target bookmaker must be excluded from its own reference consensus.
      {provider: 'stake', overOdds: 1.82, underOdds: 1.95, capturedAt: '2026-12-21T20:05:00.000Z'},
    ],
  });

  assert.equal(result.shadowOnly, true);
  assert.equal(result.referenceCount, 3);
  assert.equal(result.meetsMinBooks, true);
  assert.equal(result.excludedProvider, 'stake');
  // FanDuel 49.39%, Pinnacle 49.60%, DraftKings 51.46% -> median 49.60%.
  assert.ok(Math.abs(result.consensusProbability - 0.4960) <= 0.0005, `got ${result.consensusProbability}`);
  assert.ok(result.consensusEv < 0, '1.82 requires 54.95% > 49.60% consensus');
  assert.ok(Math.abs(result.breakEvenProbability - 0.5495) <= 0.0002);
  assert.ok(result.disagreementSpread > 0.02);
  assert.ok(result.modelVsConsensus > 0.06);
});

test('excludes stale, suspended, and unobserved reference quotes and keeps newest per provider', () => {
  const result = computeMarketConsensus({
    side: 'under',
    line: 20.5,
    targetProvider: 'sportybet',
    asOf: '2026-12-21T20:10:00.000Z',
    quotes: [
      {provider: 'fanduel', overOdds: 1.50, underOdds: 2.50, capturedAt: '2026-12-21T18:00:00.000Z'},
      {provider: 'fanduel', overOdds: 1.90, underOdds: 1.90, capturedAt: '2026-12-21T20:00:00.000Z'},
      {provider: 'draftkings', overOdds: 1.90, underOdds: 1.90, stale: true},
      {provider: 'pinnacle', overOdds: 1.90, underOdds: 1.90, suspended: true},
      {provider: 'circa', overOdds: 1.90, underOdds: 1.90, observed: false},
    ],
  });

  assert.equal(result.referenceCount, 1);
  assert.equal(result.meetsMinBooks, false);
  assert.equal(result.consensusProbability, 0.5);
  assert.equal(result.disagreementSpread, null);
  assert.equal(result.disagreementStdDev, null);
  assert.equal(result.references[0].overOdds, 1.9);
});

test('returns null disagreement metrics when no valid reference quotes exist', () => {
  const result = computeMarketConsensus({
    side: 'over',
    line: 20.5,
    targetProvider: 'stake',
    asOf: '2026-12-21T20:10:00.000Z',
    quotes: [],
  });

  assert.equal(result.referenceCount, 0);
  assert.equal(result.consensusProbability, null);
  assert.equal(result.minProbability, null);
  assert.equal(result.maxProbability, null);
  assert.equal(result.disagreementSpread, null);
  assert.equal(result.disagreementStdDev, null);
});

test('removeTwoWayMargin returns null for invalid odds', () => {
  assert.equal(removeTwoWayMargin(1.0, 1.9), null);
  assert.equal(removeTwoWayMargin(null, 1.9), null);
  assert.equal(removeTwoWayMargin(1.9, -2), null);
});

test('enforces asOf cutoff and rejects missing or malformed capture timestamps', () => {
  const result = computeMarketConsensus({
    side: 'over',
    targetProvider: 'stake',
    asOf: '2026-12-21T20:00:00.000Z',
    quotes: [
      {provider: 'fanduel', overOdds: 1.40, underOdds: 2.80, capturedAt: 'not-a-timestamp'},
      {provider: 'fanduel', overOdds: 1.30, underOdds: 3.10, capturedAt: '2026-02-30T19:00:00.000Z'},
      {provider: 'fanduel', overOdds: 1.25, underOdds: 3.60, capturedAt: '2026-12-21T19:30:00'},
      {provider: 'fanduel', overOdds: 1.22, underOdds: 3.90, capturedAt: '2026-12-21T20:00:00.0001Z'},
      {provider: 'fanduel', overOdds: 1.15, underOdds: 5.50, capturedAt: '2026-12-19T18:00:00.000Z'},
      {provider: 'fanduel', overOdds: 1.90, underOdds: 1.90, capturedAt: '2026-12-21T19:00:00.000Z'},
      {provider: 'fanduel', overOdds: 1.20, underOdds: 4.50, capturedAt: '2026-12-21T21:00:00.000Z'},
      {provider: 'draftkings', overOdds: 1.90, underOdds: 1.90, capturedAt: '2026-12-19T18:00:00.000Z'},
      {provider: 'pinnacle', overOdds: 1.90, underOdds: 1.90},
    ],
  });

  assert.equal(result.referenceCount, 1);
  assert.equal(result.consensusProbability, 0.5);
  assert.equal(result.references[0].capturedAt, '2026-12-21T19:00:00.000Z');
  assert.throws(() => computeMarketConsensus({asOf: 'invalid', quotes: []}), /valid ISO timestamp/);
  assert.throws(() => computeMarketConsensus({asOf: '2026-02-30T19:00:00.000Z', quotes: []}), /valid ISO timestamp/);
  assert.throws(() => computeMarketConsensus({side: 'undre', asOf: '2026-12-21T20:00:00.000Z', quotes: []}), /side must be/);
});

test('handles integer pushable lines with shared push-aware EV', () => {
  const quotes = [
    {provider: 'fanduel', overOdds: 1.9, underOdds: 1.9, capturedAt: '2026-12-21T19:00:00.000Z'},
  ];
  const noPush = computeMarketConsensus({
    side: 'over',
    line: 20,
    targetProvider: 'stake',
    targetOdds: 2.0,
    targetCapturedAt: '2026-12-21T19:30:00.000Z',
    asOf: '2026-12-21T20:00:00.000Z',
    quotes,
  });
  assert.equal(noPush.pushAware, false);
  assert.equal(noPush.consensusEv, null, 'integer line without pushProbability must not report conditional EV as wager EV');

  const missingLine = computeMarketConsensus({
    side: 'over',
    targetProvider: 'stake',
    targetOdds: 2.0,
    targetCapturedAt: '2026-12-21T19:30:00.000Z',
    asOf: '2026-12-21T20:00:00.000Z',
    quotes,
  });
  assert.equal(missingLine.pushAware, false);
  assert.equal(missingLine.consensusEv, null, 'missing line without pushProbability must not assume zero push');

  const futureTarget = computeMarketConsensus({
    side: 'over',
    line: 20.5,
    targetProvider: 'stake',
    targetOdds: 2.2,
    targetCapturedAt: '2026-12-21T20:30:00.000Z',
    asOf: '2026-12-21T20:00:00.000Z',
    quotes,
  });
  assert.equal(futureTarget.breakEvenProbability, null, 'post-cutoff target price must be excluded');
  assert.equal(futureTarget.consensusEv, null);

  for (const badStatus of [{targetStale: true}, {targetSuspended: true}, {targetObserved: false}]) {
    const res = computeMarketConsensus({
      side: 'over',
      line: 20.5,
      targetProvider: 'stake',
      targetOdds: 2.2,
      targetCapturedAt: '2026-12-21T19:30:00.000Z',
      asOf: '2026-12-21T20:00:00.000Z',
      quotes,
      ...badStatus,
    });
    assert.equal(res.breakEvenProbability, null, 'ineligible target quote must not produce break-even');
    assert.equal(res.consensusEv, null, 'ineligible target quote must not produce EV');
  }

  assert.throws(() => computeMarketConsensus({
    side: 'over',
    line: 20.5,
    targetOdds: 2.0,
    targetCapturedAt: '2026-12-21T19:30:00.000Z',
    asOf: '2026-12-21T20:00:00.000Z',
    quotes,
  }), /targetProvider is required/);

  const withPush = computeMarketConsensus({
    side: 'over',
    line: 20,
    pushProbability: 0.2,
    targetProvider: 'stake',
    targetOdds: 2.2,
    targetCapturedAt: '2026-12-21T19:30:00.000Z',
    asOf: '2026-12-21T20:00:00.000Z',
    quotes,
  });
  assert.equal(withPush.pushAware, true);
  // Conditional p=0.5, push=0.2 -> win=0.4, loss=0.4 -> EV = 0.4 * 1.2 - 0.4 = +0.08
  assert.equal(withPush.consensusEv, 0.08);
});
