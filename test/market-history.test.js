'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importMarketLines} = require('../server/market-lines');
const {marketLineHistory, closingLineValue} = require('../server/market-history');
const {movement} = require('../server/performance-report');

function fixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('hist-home', 'basketball', 'NBA', 'History Home', 1),
      ('hist-away', 'basketball', 'NBA', 'History Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at)
      VALUES ('hist-player', 'basketball', 'History Player', NULL, '2026-12-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('hist-game', 'basketball', 'NBA', '2026/27', '2026-12-02T11:00:00.000Z', 'scheduled', 'hist-home', 'hist-away', 'fixture', '2026-12-01T00:00:00.000Z');
  `);
}

function snapshot(db, capturedAt, line, overOdds = 1.91, underOdds = 1.91) {
  importMarketLines(db, {provider: 'stake-sportsbook', capturedAt, now: capturedAt, rows: [{
    gameId: 'hist-game', playerId: 'hist-player', market: 'points', line, overOdds, underOdds,
  }]});
}

test('builds opening, latest, and pre-tip closing market snapshots', () => {
  const db = openDb(':memory:');
  fixture(db);
  snapshot(db, '2026-12-02T08:00:00.000Z', 20.5, 1.91, 1.91);
  snapshot(db, '2026-12-02T09:30:00.000Z', 19.5, 1.84, 2.01);
  snapshot(db, '2026-12-02T11:05:00.000Z', 18.5, 1.8, 2.1);
  const history = marketLineHistory(db, {gameId: 'hist-game', playerId: 'hist-player', market: 'points'});
  assert.equal(history.captures, 3);
  assert.equal(history.opening.line, 20.5);
  assert.equal(history.latest.line, 18.5);
  assert.equal(history.closing.line, 19.5);
  assert.equal(history.lineMovement, -1);
  assert.equal(history.closing.overOdds, 1.84);
  db.close();
});

test('exposes the latest immutable snapshot for each scheduled capture window', () => {
  const db = openDb(':memory:');
  fixture(db);
  for (const [captureWindow, capturedAt, line] of [
    ['t24', '2026-12-01T11:00:00.000Z', 20.5],
    ['t1', '2026-12-02T10:00:00.000Z', 19.5],
    ['closing', '2026-12-02T10:55:00.000Z', 18.5],
  ]) {
    importMarketLines(db, {provider: 'stake-sportsbook', captureWindow, capturedAt, now: capturedAt, rows: [{
      gameId: 'hist-game', playerId: 'hist-player', market: 'points', line, overOdds: 1.91, underOdds: 1.91,
    }]});
  }
  const history = marketLineHistory(db, {gameId: 'hist-game', playerId: 'hist-player', market: 'points'});
  assert.equal(history.windows.t24.line, 20.5);
  assert.equal(history.windows.t1.line, 19.5);
  assert.equal(history.windows.closing.line, 18.5);
  db.close();
});

// Each case enters at 20.5. The pick beat the close when its own line is easier to win than the closing line.
const LINE_MOVES = [
  {side: 'over', closeLine: 21.5, lineValue: 1, favorable: true, movement: 'toward'},
  {side: 'over', closeLine: 19.5, lineValue: -1, favorable: false, movement: 'away'},
  {side: 'under', closeLine: 21.5, lineValue: -1, favorable: false, movement: 'away'},
  {side: 'under', closeLine: 19.5, lineValue: 1, favorable: true, movement: 'toward'},
];

test('a line that moves toward the pick is favorable, for both sides and both directions', () => {
  for (const {side, closeLine, lineValue, favorable} of LINE_MOVES) {
    // The closing price moves the other way each time, so only the line can decide the result.
    const closeOdds = favorable ? 2 : 1.8;
    const value = closingLineValue({recommendation: {side, line: 20.5, odds: 1.91}, closing: {line: closeLine, overOdds: closeOdds, underOdds: closeOdds}});
    assert.deepEqual(value, {available: true, lineValue, priceValue: favorable ? 0.09 : -0.11, favorable}, `${side} 20.5, close ${closeLine}`);
  }
});

test('closing-line value agrees with the movement shown on the Performance page', () => {
  for (const {side, closeLine, favorable, movement: expected} of LINE_MOVES) {
    const entry = {side, line: 20.5, product: 'standalone', marketProbability: 0.5, capturedAt: '2026-12-01T10:00:00.000Z', scheduledAt: '2026-12-02T11:00:00.000Z'};
    const closing = {line: closeLine, overOdds: 1.91, underOdds: 1.91, product: 'standalone', capturedAt: '2026-12-02T10:00:00.000Z', importedAt: '2026-12-02T10:01:00.000Z'};
    assert.equal(movement(entry, [closing]), expected, `${side} 20.5, close ${closeLine}`);
    assert.equal(closingLineValue({recommendation: {side, line: 20.5, odds: 1.91}, closing}).favorable, favorable, `${side} 20.5, close ${closeLine}`);
  }
});

test('same-line price improvement is favorable when closing odds shorten', () => {
  const value = closingLineValue({recommendation: {side: 'over', line: 20.5, odds: 1.91}, closing: {line: 20.5, overOdds: 1.8}});
  assert.deepEqual(value, {available: true, lineValue: 0, priceValue: -0.11, favorable: true});
});

test('history uses the true opening capture even when response rows are limited', () => {
  const db = openDb(':memory:');
  fixture(db);
  snapshot(db, '2026-12-01T00:00:00.000Z', 20.5);
  for (let index = 1; index <= 4; index++) snapshot(db, `2026-12-01T0${index}:00:00.000Z`, 20.5 - index);
  const history = marketLineHistory(db, {gameId: 'hist-game', playerId: 'hist-player', market: 'points', limit: 2});
  assert.equal(history.captures, 5);
  assert.equal(history.opening.line, 20.5);
  assert.equal(history.rows.length, 2);
  db.close();
});
