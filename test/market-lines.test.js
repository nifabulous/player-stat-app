'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {normalizeTwoWayOdds, marketEdge, marketFreshness} = require('../server/market-math');
const {importMarketLines, listMarketLines, marketComparisons, marketCoverageSummary, gameMarketSnapshot, teamMarketSnapshot, selectMarketRecommendations} = require('../server/market-lines');

function marketFixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('market-home', 'basketball', 'NBA', 'Market Home', 1),
      ('market-away', 'basketball', 'NBA', 'Market Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('market-player', 'basketball', 'Market Player', NULL, '2026-11-27T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('market-game', 'basketball', 'NBA', '2026/27', '2026-11-28T01:00:00.000Z', 'scheduled', 'market-home', 'market-away', 'fixture', '2026-11-27T00:00:00.000Z');
  `);
}

test('normalizes two-way decimal odds by removing the overround', () => {
  const result = normalizeTwoWayOdds(1.91, 1.91);
  assert.equal(result.overProbability, 0.5);
  assert.equal(result.underProbability, 0.5);
  assert.ok(result.overround > 0.04 && result.overround < 0.06);
});

test('rejects unusable odds and marks post-cutoff lines stale', () => {
  assert.equal(normalizeTwoWayOdds(0, 1.9), null);
  assert.deepEqual(marketEdge({modelProbability: 0.6, odds: 1.9, line: 15.5, estimate: 17, capturedAt: '2026-11-28T02:00:00.000Z', cutoffAt: '2026-11-28T01:00:00.000Z'}), {
    impliedProbability: null,
    edge: null,
    expectedValue: null,
    stale: true,
  });
});

test('marks old and future market captures with an auditable freshness reason', () => {
  assert.deepEqual(marketFreshness({
    capturedAt: '2026-11-25T00:00:00.000Z',
    cutoffAt: '2026-11-28T01:00:00.000Z',
    maxAgeHours: 36,
  }), {stale: true, reason: 'too-old', ageHours: 73});
  assert.deepEqual(marketFreshness({
    capturedAt: '2026-11-28T02:00:00.000Z',
    cutoffAt: '2026-11-28T01:00:00.000Z',
    maxAgeHours: 36,
  }), {stale: true, reason: 'after-cutoff', ageHours: -1});
  assert.deepEqual(marketFreshness({
    capturedAt: '2026-11-27T16:50:00.000Z',
    cutoffAt: '2026-11-28T01:00:00.000Z',
    maxAgeHours: 36,
  }), {stale: false, reason: null, ageHours: 8.17});
});

test('imports immutable player market snapshots and lists the latest pre-cutoff line', () => {
  const db = openDb(':memory:');
  marketFixture(db);
  const imported = importMarketLines(db, {
    provider: 'fixture-book',
    capturedAt: '2026-11-27T16:50:00.000Z',
    now: '2026-11-27T16:51:00.000Z',
    rows: [{
      gameId: 'market-game', playerId: 'market-player', market: 'points', line: 15.5,
      overOdds: 1.91, underOdds: 1.77, sourceUrl: 'https://book.test/game',
    }],
  });
  assert.equal(imported.rows, 1);
  assert.throws(() => importMarketLines(db, {
    provider: 'fixture-book', capturedAt: '2026-11-27T16:50:00.000Z', now: '2026-11-27T16:52:00.000Z',
    rows: [{gameId: 'market-game', playerId: 'unknown', market: 'points', line: 15.5, overOdds: 1.91, underOdds: 1.77}],
  }), /player does not exist/);
  const rows = listMarketLines(db, {gameId: 'market-game', playerId: 'market-player', market: 'points', before: '2026-11-28T01:00:00.000Z'});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].scope, 'player');
  assert.equal(rows[0].line, 15.5);
  assert.ok(rows[0].overProbability < 0.5);
  assert.equal(rows[0].stale, false);
  db.close();
});

test('labels auditable capture windows without changing immutable line identity', () => {
  const db = openDb(':memory:');
  marketFixture(db);
  importMarketLines(db, {
    provider: 'stake-sportsbook', captureWindow: 't24', capturedAt: '2026-11-27T01:00:00.000Z', now: '2026-11-27T01:01:00.000Z',
    rows: [{gameId: 'market-game', playerId: 'market-player', market: 'points', line: 15.5, overOdds: 1.91, underOdds: 1.77}],
  });
  const rows = listMarketLines(db, {gameId: 'market-game', playerId: 'market-player', market: 'points'});
  assert.equal(rows[0].captureWindow, 't24');
  assert.equal(rows[0].payload.captureWindow, 't24');
  assert.equal(listMarketLines(db, {gameId: 'market-game', playerId: 'market-player', market: 'points', captureWindow: 't1'}).length, 0);
  db.close();
});

test('can filter market snapshots by provider without changing the default listing', () => {
  const db = openDb(':memory:');
  marketFixture(db);
  importMarketLines(db, {provider: 'fixture-book', capturedAt: '2026-11-27T16:50:00.000Z', now: '2026-11-27T16:51:00.000Z', rows: [
    {gameId: 'market-game', playerId: 'market-player', market: 'points', line: 15.5, overOdds: 1.91, underOdds: 1.77},
  ]});
  importMarketLines(db, {provider: 'stake-sportsbook', capturedAt: '2026-11-27T17:50:00.000Z', now: '2026-11-27T17:51:00.000Z', rows: [
    {gameId: 'market-game', playerId: 'market-player', market: 'points', line: 15.5, overOdds: 1.91, underOdds: 1.77},
  ]});
  assert.equal(listMarketLines(db, {gameId: 'market-game', playerId: 'market-player', market: 'points'}).length, 2);
  const stake = listMarketLines(db, {gameId: 'market-game', playerId: 'market-player', market: 'points', provider: 'stake-sportsbook'});
  assert.equal(stake.length, 1);
  assert.equal(stake[0].provider, 'stake-sportsbook');
  db.close();
});

test('persists explicit scopes and exposes game and team total snapshots', () => {
  const db = openDb(':memory:');
  marketFixture(db);
  importMarketLines(db, {provider: 'stake-sportsbook', capturedAt: '2026-11-27T16:50:00.000Z', now: '2026-11-27T16:51:00.000Z', rows: [
    {gameId: 'market-game', market: 'points', selection: 'match', line: 215.5, overOdds: 1.9, underOdds: 1.9},
    {gameId: 'market-game', teamId: 'market-home', market: 'points', line: 110.5, overOdds: 1.85, underOdds: 1.95},
  ]});
  const gameRows = listMarketLines(db, {gameId: 'market-game', scope: 'game'});
  const teamRows = listMarketLines(db, {gameId: 'market-game', scope: 'team'});
  assert.equal(gameRows.length, 1);
  assert.equal(gameRows[0].scope, 'game');
  assert.equal(teamRows.length, 1);
  assert.equal(teamRows[0].scope, 'team');
  const gameSnapshot = gameMarketSnapshot(db, {gameId: 'market-game', cutoffAt: '2026-11-28T01:00:00.000Z'});
  assert.equal(gameSnapshot.total.available, true);
  assert.equal(gameSnapshot.total.line, 215.5);
  assert.equal(gameSnapshot.total.over.odds, 1.9);
  assert.equal(gameSnapshot.total.under.odds, 1.9);
  const teamSnapshot = teamMarketSnapshot(db, {gameId: 'market-game', teamId: 'market-home', cutoffAt: '2026-11-28T01:00:00.000Z'});
  assert.equal(teamSnapshot.available, true);
  assert.equal(teamSnapshot.line, 110.5);
  db.close();
});

test('builds a fair pre-cutoff game moneyline snapshot and excludes later captures', () => {
  const db = openDb(':memory:');
  marketFixture(db);
  importMarketLines(db, {provider: 'stake-sportsbook', capturedAt: '2026-11-27T16:50:00.000Z', now: '2026-11-27T16:51:00.000Z', rows: [
    {gameId: 'market-game', teamId: 'market-home', market: 'moneyline', selection: 'home', odds: 1.8},
    {gameId: 'market-game', teamId: 'market-away', market: 'moneyline', selection: 'away', odds: 2.2},
  ]});
  importMarketLines(db, {provider: 'stake-sportsbook', capturedAt: '2026-11-28T01:01:00.000Z', now: '2026-11-28T01:02:00.000Z', rows: [
    {gameId: 'market-game', teamId: 'market-home', market: 'moneyline', selection: 'home', odds: 1.7},
    {gameId: 'market-game', teamId: 'market-away', market: 'moneyline', selection: 'away', odds: 2.4},
  ]});
  const snapshot = gameMarketSnapshot(db, {gameId: 'market-game', cutoffAt: '2026-11-28T01:00:00.000Z'});
  assert.equal(snapshot.available, true);
  assert.equal(snapshot.home.odds, 1.8);
  assert.equal(snapshot.away.odds, 2.2);
  assert.equal(snapshot.home.fairProbability + snapshot.away.fairProbability, 1);
  assert.equal(snapshot.provider, 'stake-sportsbook');
  db.close();
});

test('selects the balanced main pre-cutoff spread from alternate handicap lines', () => {
  const db = openDb(':memory:');
  marketFixture(db);
  importMarketLines(db, {provider: 'stake-sportsbook', capturedAt: '2026-11-27T16:50:00.000Z', now: '2026-11-27T16:51:00.000Z', rows: [
    {gameId: 'market-game', teamId: 'market-home', market: 'spread', selection: 'home', line: -14.5, odds: 2.9},
    {gameId: 'market-game', teamId: 'market-away', market: 'spread', selection: 'away', line: 14.5, odds: 1.38},
    {gameId: 'market-game', teamId: 'market-home', market: 'spread', selection: 'home', line: -9.5, odds: 1.88},
    {gameId: 'market-game', teamId: 'market-away', market: 'spread', selection: 'away', line: 9.5, odds: 1.86},
  ]});
  const snapshot = gameMarketSnapshot(db, {gameId: 'market-game', cutoffAt: '2026-11-28T01:00:00.000Z'});
  assert.equal(snapshot.spread.available, true);
  assert.equal(snapshot.spread.absSpread, 9.5);
  assert.equal(snapshot.spread.homeLine, -9.5);
  assert.equal(snapshot.spread.awayLine, 9.5);
  db.close();
});

test('selects only fresh positive-edge market sides and sorts strongest first', () => {
  const recommendations = selectMarketRecommendations({
    points: {
      line: 15.5,
      stale: false,
      over: {odds: 2.1, modelProbability: 0.62, edge: 0.12, expectedValue: 0.3, stale: false},
      under: {odds: 1.7, modelProbability: 0.38, edge: -0.2, expectedValue: -0.35, stale: false},
    },
    rebounds: {
      line: 5.5,
      stale: true,
      over: {odds: 2.2, modelProbability: 0.65, edge: 0.15, expectedValue: 0.43, stale: true},
    },
    assists: {
      line: 4.5,
      stale: false,
      over: {odds: 2, modelProbability: 0.54, edge: 0.04, expectedValue: 0.08, stale: false},
    },
  });

  assert.deepEqual(recommendations, [{
    market: 'points',
    side: 'over',
    line: 15.5,
    odds: 2.1,
    modelProbability: 0.62,
    edge: 0.12,
    expectedValue: 0.3,
    stale: false,
  }, {
    market: 'assists',
    side: 'over',
    line: 4.5,
    odds: 2,
    modelProbability: 0.54,
    edge: 0.04,
    expectedValue: 0.08,
    stale: false,
  }]);
});

test('market coverage distinguishes unavailable, stale, and available no-edge markets', () => {
  assert.deepEqual(marketCoverageSummary({}, []), {
    status: 'unavailable', lines: 0, freshLines: 0, staleLines: 0, markets: 0, recommendations: 0,
  });
  assert.deepEqual(marketCoverageSummary({points: {line: 15.5, stale: true, staleReason: 'too-old'}}, []), {
    status: 'stale', lines: 1, freshLines: 0, staleLines: 1, markets: 1, recommendations: 0,
  });
  assert.deepEqual(marketCoverageSummary({points: {line: 15.5, stale: false}}, []), {
    status: 'available', lines: 1, freshLines: 1, staleLines: 0, markets: 1, recommendations: 0,
  });
  assert.equal(marketCoverageSummary({points: {line: 15.5, stale: false}}, [{market: 'points'}]).recommendations, 1);
});

test('recommendation thresholds can be tightened without mutating the market snapshot', () => {
  const markets = {
    points: {
      line: 20.5,
      stale: false,
      over: {odds: 1.9, modelProbability: 0.56, edge: 0.03, expectedValue: 0.064, stale: false},
    },
  };
  assert.deepEqual(selectMarketRecommendations(markets, {minEdge: 0.05}), []);
  assert.equal(markets.points.over.edge, 0.03);
});

test('preserves alternate sportsbook lines instead of collapsing the Stake dropdown to one line', () => {
  const db = openDb(':memory:');
  marketFixture(db);
  importMarketLines(db, {provider: 'stake-sportsbook', capturedAt: '2026-11-27T16:50:00.000Z', now: '2026-11-27T16:51:00.000Z', rows: [
    {gameId: 'market-game', playerId: 'market-player', market: 'points', line: 15.5, overOdds: 1.8, underOdds: 2.0},
    {gameId: 'market-game', playerId: 'market-player', market: 'points', line: 20.5, overOdds: 2.2, underOdds: 1.6},
  ]});
  const markets = marketComparisons(db, {
    gameId: 'market-game', playerId: 'market-player', production: {points: {estimate: 18, deviation: 4}}, cutoffAt: '2026-11-28T01:00:00.000Z',
  });
  assert.equal(markets.points.line, 15.5);
  assert.equal(markets.points.alternatives.length, 1);
  assert.equal(markets.points.alternatives[0].line, 20.5);
  const recommendations = selectMarketRecommendations(markets, {minEdge: -1, minExpectedValue: -1, minProbability: 0});
  assert.equal(recommendations.filter(row => row.market === 'points').length, 4);
  db.close();
});

test('collapses repeated historical captures of the same live line', () => {
  const db = openDb(':memory:');
  marketFixture(db);
  importMarketLines(db, {provider: 'stake-sportsbook', capturedAt: '2026-11-27T16:50:00.000Z', now: '2026-11-27T16:50:00.000Z', rows: [
    {gameId: 'market-game', playerId: 'market-player', market: 'points', line: 20.5, overOdds: 1.9, underOdds: 1.8},
  ]});
  importMarketLines(db, {provider: 'stake-sportsbook', capturedAt: '2026-11-27T16:55:00.000Z', now: '2026-11-27T16:55:00.000Z', rows: [
    {gameId: 'market-game', playerId: 'market-player', market: 'points', line: 20.5, overOdds: 1.85, underOdds: 1.85},
  ]});
  importMarketLines(db, {provider: 'stake-sportsbook', capturedAt: '2026-11-27T17:00:00.000Z', now: '2026-11-27T17:00:00.000Z', rows: [
    {gameId: 'market-game', playerId: 'market-player', market: 'points', line: 21.5, overOdds: 1.9, underOdds: 1.8},
  ]});
  const markets = marketComparisons(db, {gameId: 'market-game', playerId: 'market-player', production: {points: {estimate: 20, deviation: 4}}, cutoffAt: '2026-11-28T01:00:00.000Z'});
  assert.equal(markets.points.line, 21.5);
  assert.deepEqual(markets.points.alternatives.map(row => row.line), [20.5]);
  assert.equal(markets.points.alternatives[0].overOdds, 1.85);
  db.close();
});

test('accepts negative handicap lines from sportsbook markets', () => {
  const db = openDb(':memory:');
  marketFixture(db);
  importMarketLines(db, {provider: 'stake-sportsbook', capturedAt: '2026-11-27T16:50:00.000Z', now: '2026-11-27T16:51:00.000Z', rows: [
    {gameId: 'market-game', teamId: 'market-home', market: 'spread', selection: 'home', line: -4.5, odds: 1.91},
  ]});
  const row = db.prepare('SELECT line, scope FROM market_lines WHERE market = ?').get('spread');
  assert.equal(row.line, -4.5);
  assert.equal(row.scope, 'team');
  db.close();
});

test('gameTotalSnapshot keeps newest odds instead of letting older quotes overwrite them', () => {
  const db = openDb(':memory:');
  marketFixture(db);
  importMarketLines(db, {provider: 'sportybet', capturedAt: '2026-11-27T16:00:00.000Z', now: '2026-11-27T16:01:00.000Z', rows: [
    {gameId: 'market-game', scope: 'game', market: 'points', selection: 'match', line: 224.5, overOdds: 1.75, underOdds: 2.05, sourceMarketId: '225'},
  ]});
  importMarketLines(db, {provider: 'sportybet', capturedAt: '2026-11-27T17:00:00.000Z', now: '2026-11-27T17:01:00.000Z', rows: [
    {gameId: 'market-game', scope: 'game', market: 'points', selection: 'match', line: 224.5, overOdds: 1.92, underOdds: 1.86, sourceMarketId: '225'},
  ]});
  const snap = gameMarketSnapshot(db, {gameId: 'market-game', cutoffAt: '2026-11-27T18:00:00.000Z'});
  assert.equal(snap.total.line, 224.5);
  assert.equal(snap.total.capturedAt, '2026-11-27T17:00:00.000Z');
  assert.equal(snap.total.over.odds, 1.92);
  assert.equal(snap.total.under.odds, 1.86);
  db.close();
});

test('gameTotalSnapshot excludes unverified SportyBet sub-period market IDs', () => {
  const db = openDb(':memory:');
  marketFixture(db);
  importMarketLines(db, {provider: 'sportybet', capturedAt: '2026-11-27T16:00:00.000Z', now: '2026-11-27T16:01:00.000Z', rows: [
    {gameId: 'market-game', scope: 'game', market: 'points', selection: 'match', line: 222.5, overOdds: 1.90, underOdds: 1.90, sourceMarketId: '225'},
  ]});
  importMarketLines(db, {provider: 'sportybet', capturedAt: '2026-11-27T17:00:00.000Z', now: '2026-11-27T17:01:00.000Z', rows: [
    {gameId: 'market-game', scope: 'game', market: 'points', selection: 'match', line: 33.5, overOdds: 1.85, underOdds: 1.85, sourceMarketId: '921'},
    {gameId: 'market-game', scope: 'game', market: 'points', selection: 'match', line: 49.5, overOdds: 1.85, underOdds: 1.85, sourceMarketId: '1193'},
    {gameId: 'market-game', scope: 'game', market: 'points', selection: 'match', line: 61.5, overOdds: 1.85, underOdds: 1.85},
  ]});
  const snap = gameMarketSnapshot(db, {gameId: 'market-game', cutoffAt: '2026-11-27T18:00:00.000Z'});
  assert.equal(snap.total.line, 222.5);
  assert.equal(snap.total.over.odds, 1.90);
  db.close();
});

