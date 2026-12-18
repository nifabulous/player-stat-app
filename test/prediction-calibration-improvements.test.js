'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {
  calibrateMarketProbability,
  importMarketLines,
  marketComparisons,
  selectMarketRecommendations,
} = require('../server/market-lines');

test('calibrateMarketProbability shrinks tail probabilities toward fair market odds and 0.50', () => {
  // Two-sided fair odds available: 0.85 raw vs 0.50 fair -> 0.55*0.85 + 0.45*0.50 = 0.6925
  assert.equal(calibrateMarketProbability(0.85, 0.50, {market: 'points'}), 0.6925);
  // Sparse noisy market (turnovers): heavier shrinkage (0.35*0.85 + 0.65*0.50 = 0.6225)
  assert.equal(calibrateMarketProbability(0.85, 0.50, {market: 'turnovers'}), 0.6225);
  // Missing fair odds: shrinks toward 0.50
  assert.equal(calibrateMarketProbability(0.85, null, {market: 'points'}), 0.6925);
  assert.equal(calibrateMarketProbability(null, 0.50, {market: 'points'}), null);
  // Integer line with push mass: 0.45 + 0.45 + 0.10 push -> conditional 0.50, rescaled back to 0.45 each
  const overInt = calibrateMarketProbability(0.45, 0.50, {market: 'threes', pushProbability: 0.10});
  const underInt = calibrateMarketProbability(0.45, 0.50, {market: 'threes', pushProbability: 0.10});
  assert.equal(overInt, 0.45);
  assert.equal(underInt, 0.45);
  assert.ok(Math.abs((overInt + underInt + 0.10) - 1) < 1e-6);
});

test('marketComparisons preserves integer-line push probability mass for Poisson markets', () => {
  const db = openDb(':memory:');
  try {
    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('t-h', 'basketball', 'NBA', 'Home', 1), ('t-a', 'basketball', 'NBA', 'Away', 1)`).run();
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
      ('p-1', 'basketball', 'Player One', '2026-12-01T00:00:00.000Z')`).run();
    db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
      ('g-1', 'basketball', 'NBA', '2026/27', '2026-12-19T00:00:00.000Z', 'scheduled', 't-h', 't-a', 'espn', '2026-12-18T00:00:00.000Z')`).run();
    importMarketLines(db, {
      provider: 'stake',
      capturedAt: '2026-12-18T20:00:00.000Z',
      now: '2026-12-18T20:00:00.000Z',
      rows: [{gameId: 'g-1', playerId: 'p-1', market: 'threes', line: 3, overOdds: 2.0, underOdds: 2.0}],
    });
    const compared = marketComparisons(db, {
      gameId: 'g-1',
      playerId: 'p-1',
      cutoffAt: '2026-12-18T21:00:00.000Z',
      production: {threes: {estimate: 3.1, deviation: 1.8}},
    });
    const overP = compared.threes.over.modelProbability;
    const underP = compared.threes.under.modelProbability;
    assert.ok(overP + underP < 1, 'integer line calibrated over + under must leave room for push mass');
    assert.ok(Math.abs((overP + underP) - (1 - (1 - compared.threes.over.rawModelProbability - compared.threes.under.rawModelProbability))) < 0.01);
  } finally {
    db.close();
  }
});

test('marketComparisons calibrates modelProbability while preserving rawModelProbability', () => {
  const db = openDb(':memory:');
  try {
    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('t-h', 'basketball', 'NBA', 'Home', 1), ('t-a', 'basketball', 'NBA', 'Away', 1)`).run();
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
      ('p-1', 'basketball', 'Player One', '2026-12-01T00:00:00.000Z')`).run();
    db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
      ('g-1', 'basketball', 'NBA', '2026/27', '2026-12-19T00:00:00.000Z', 'scheduled', 't-h', 't-a', 'espn', '2026-12-18T00:00:00.000Z')`).run();
    importMarketLines(db, {
      provider: 'stake',
      capturedAt: '2026-12-18T20:00:00.000Z',
      now: '2026-12-18T20:00:00.000Z',
      rows: [{gameId: 'g-1', playerId: 'p-1', market: 'points', line: 18.5, overOdds: 1.9, underOdds: 1.9}],
    });
    const compared = marketComparisons(db, {
      gameId: 'g-1',
      playerId: 'p-1',
      cutoffAt: '2026-12-18T21:00:00.000Z',
      production: {points: {estimate: 26, deviation: 4}},
    });
    assert.ok(compared.points.over.rawModelProbability > 0.9);
    assert.ok(compared.points.over.modelProbability < compared.points.over.rawModelProbability);
    assert.ok(compared.points.over.modelProbability < 0.8);
  } finally {
    db.close();
  }
});

test('selectMarketRecommendations enforces stricter edge and probability floors on sparse noisy markets', () => {
  const markets = {
    turnovers: {
      line: 2.5,
      stale: false,
      over: {odds: 2.0, modelProbability: 0.54, edge: 0.04, expectedValue: 0.08, stale: false},
    },
    personalFouls: {
      line: 2.5,
      stale: false,
      under: {odds: 2.0, modelProbability: 0.57, edge: 0.07, expectedValue: 0.14, stale: false},
    },
    points: {
      line: 20.5,
      stale: false,
      over: {odds: 2.0, modelProbability: 0.54, edge: 0.04, expectedValue: 0.08, stale: false},
    },
  };
  const recs = selectMarketRecommendations(markets);
  assert.deepEqual(recs.map(r => r.market), ['personalFouls', 'points']);
});
