'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importMarketLines} = require('../server/market-lines');
const {marketLineHistory, closingLineValue} = require('../server/market-history');
const {movement} = require('../server/performance-report');
const {closingQuote} = require('../server/market-math');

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

// One capture as SportyBet returns it: the main line, alternate lines priced for both sides, and a ladder of
// one-sided "over" prices. IDs are random in production, so here the highest line gets the highest ID.
function ladderCapture(db, capturedAt, main) {
  const both = (line, overOdds, underOdds) => ({gameId: 'hist-game', playerId: 'hist-player', market: 'points', line, overOdds, underOdds});
  const rung = (line, odds) => ({gameId: 'hist-game', playerId: 'hist-player', market: 'points', selection: 'over', line, odds});
  importMarketLines(db, {provider: 'sportybet', capturedAt, now: capturedAt, rows: [
    rung(main - 5, 1.1), both(main - 2, 1.45, 2.6), both(main, 1.88, 1.86), both(main + 2, 2.7, 1.42), rung(main + 5, 4.2),
  ]});
  db.exec("UPDATE market_lines SET id = printf('%s %06.1f', captured_at, line)");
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

test('a tip-off supplied by the caller cannot give an upcoming game a closing price', () => {
  const db = openDb(':memory:');
  fixture(db);
  snapshot(db, '2026-12-02T08:00:00.000Z', 20.5);
  const {scheduledAt} = db.prepare("SELECT scheduled_at AS scheduledAt FROM games WHERE id = 'hist-game'").get();
  const before = new Date(Date.parse(scheduledAt) - 1).toISOString();
  const read = options => marketLineHistory(db, {gameId: 'hist-game', playerId: 'hist-player', market: 'points', line: 20.5, ...options}).closingForLine;
  assert.equal(read({now: before}), null, 'the game has not started');
  assert.equal(read({now: before, scheduledAt: '2026-12-02T09:00:00.000Z'}), null, 'a past time does not start the game');
  assert.equal(read({now: scheduledAt, scheduledAt: '2099-01-01T00:00:00.000Z'}), null, 'a supplied time that is still ahead');
  assert.equal(read({now: scheduledAt}).line, 20.5, 'the game has started');
  db.close();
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

test('a missing closing price is never read as odds of 0', () => {
  const unavailable = {available: false, lineValue: null, priceValue: null, favorable: null};
  for (const missing of [null, undefined, '']) {
    for (const side of ['over', 'under']) {
      for (const line of [19.5, 20.5, 21.5]) {
        const closing = {line, overOdds: 1.9, underOdds: 1.9, [`${side}Odds`]: missing};
        assert.deepEqual(closingLineValue({recommendation: {side, line: 20.5, odds: 1.91}, closing}), unavailable, `${side}, close ${line} at ${missing}`);
      }
    }
  }
});

test('a missing line or entry price is never read as 0', () => {
  const recommendation = {side: 'over', line: 20.5, odds: 1.91};
  const closing = {line: 20.5, overOdds: 1.8, underOdds: 2};
  for (const missing of [null, undefined, '']) {
    assert.equal(closingLineValue({recommendation, closing: {...closing, line: missing}}).available, false, `closing line ${missing}`);
    assert.equal(closingLineValue({recommendation: {...recommendation, line: missing}, closing}).available, false, `entry line ${missing}`);
    assert.equal(closingLineValue({recommendation: {...recommendation, odds: missing}, closing}).available, false, `entry odds ${missing}`);
  }
});

test('each snapshot is the main line of its capture, not an arbitrary alternate line', () => {
  const db = openDb(':memory:');
  fixture(db);
  ladderCapture(db, '2026-12-02T08:00:00.000Z', 20.5);
  ladderCapture(db, '2026-12-02T10:00:00.000Z', 21.5);
  ladderCapture(db, '2026-12-02T11:05:00.000Z', 23.5);
  const history = marketLineHistory(db, {gameId: 'hist-game', playerId: 'hist-player', market: 'points'});
  assert.deepEqual([history.opening.line, history.closing.line, history.latest.line], [20.5, 21.5, 23.5]);
  assert.equal(history.lineMovement, 1);
  assert.equal(history.closingForLine, null, 'no pick was given');
  db.close();
});

test('a pick is compared with its own line while the closing capture still offers it for both sides', () => {
  const db = openDb(':memory:');
  fixture(db);
  ladderCapture(db, '2026-12-02T10:00:00.000Z', 21.5);
  const closingFor = line => marketLineHistory(db, {gameId: 'hist-game', playerId: 'hist-player', market: 'points', line}).closingForLine;
  assert.deepEqual([closingFor(19.5).line, closingFor(19.5).overOdds], [19.5, 1.45]);
  assert.equal(closingFor(20.5).line, 21.5, 'the line is gone, so the main line stands in');
  assert.equal(closingFor(16.5).line, 21.5, 'a one-sided ladder price is not a closing price');
  assert.equal(marketLineHistory(db, {gameId: 'hist-game', playerId: 'hist-player', market: 'points', line: 19.5}).closing.line, 21.5,
    'the market history does not depend on the pick');
  db.close();
});

test('the row limit never hides the closing capture or part of it', () => {
  const db = openDb(':memory:');
  fixture(db);
  ladderCapture(db, '2026-12-02T10:00:00.000Z', 21.5);
  ladderCapture(db, '2026-12-02T11:05:00.000Z', 23.5);
  const history = marketLineHistory(db, {gameId: 'hist-game', playerId: 'hist-player', market: 'points', limit: 2});
  assert.equal(history.rows.length, 2);
  assert.equal(history.closing.line, 21.5);
  db.close();
});

test('a price imported after tip-off is history, but never the closing price', () => {
  const db = openDb(':memory:');
  fixture(db);
  snapshot(db, '2026-12-02T08:00:00.000Z', 20.5);
  importMarketLines(db, {provider: 'stake-sportsbook', captureWindow: 'closing', capturedAt: '2026-12-02T10:55:00.000Z', now: '2026-12-02T15:00:00.000Z', rows: [
    {gameId: 'hist-game', playerId: 'hist-player', market: 'points', line: 18.5, overOdds: 1.91, underOdds: 1.91},
  ]});
  const history = marketLineHistory(db, {gameId: 'hist-game', playerId: 'hist-player', market: 'points', line: 18.5});
  assert.deepEqual([history.latest.line, history.closing.line, history.closingForLine.line, history.windows.closing], [18.5, 20.5, 20.5, null]);
  db.close();
});

test('odds movement compares one line, and is unavailable when the closing capture dropped it', () => {
  const db = openDb(':memory:');
  fixture(db);
  const read = () => {
    const {lineMovement, overOddsMovement, underOddsMovement} = marketLineHistory(db, {gameId: 'hist-game', playerId: 'hist-player', market: 'points'});
    return {lineMovement, overOddsMovement, underOddsMovement};
  };
  ladderCapture(db, '2026-12-02T08:00:00.000Z', 20.5);
  ladderCapture(db, '2026-12-02T09:00:00.000Z', 22.5);
  assert.deepEqual(read(), {lineMovement: 2, overOddsMovement: -0.43, underOddsMovement: 0.74}, '20.5 is still offered, as an alternate');
  ladderCapture(db, '2026-12-02T10:00:00.000Z', 21.5);
  assert.deepEqual(read(), {lineMovement: 1, overOddsMovement: null, underOddsMovement: null}, '20.5 is gone');
  db.close();
});

test('a pick has no closing row when only one side was ever priced', () => {
  const db = openDb(':memory:');
  fixture(db);
  importMarketLines(db, {provider: 'fixture', capturedAt: '2026-12-02T10:00:00.000Z', now: '2026-12-02T10:00:00.000Z', rows: [
    {gameId: 'hist-game', playerId: 'hist-player', market: 'points', selection: 'over', line: 20.5, odds: 1.7, overOdds: 1.7},
  ]});
  const history = marketLineHistory(db, {gameId: 'hist-game', playerId: 'hist-player', market: 'points', line: 20.5});
  assert.equal(history.closing.line, 20.5);
  assert.equal(history.closingForLine, null);
  db.close();
});

test('a snapshot never mixes bookmakers, markets, or players that share a capture time', () => {
  const db = openDb(':memory:');
  fixture(db);
  const at = '2026-12-02T10:00:00.000Z';
  const row = (market, line, overOdds, underOdds) => ({gameId: 'hist-game', playerId: 'hist-player', market, line, overOdds, underOdds});
  importMarketLines(db, {provider: 'book-a', capturedAt: at, now: at, rows: [row('points', 20.5, 1.9, 1.9), row('rebounds', 7.5, 1.9, 1.9)]});
  importMarketLines(db, {provider: 'book-b', capturedAt: at, now: at, rows: [row('points', 22.5, 1.8, 2), row('points', 20.5, 1.5, 2.5)]});
  const both = marketLineHistory(db, {gameId: 'hist-game', playerId: 'hist-player', market: 'points', line: 20.5});
  assert.deepEqual([both.closing.provider, both.closing.line], ['book-b', 22.5]);
  assert.deepEqual([both.closingForLine.provider, both.closingForLine.overOdds], ['book-b', 1.5]);
  const oneBook = marketLineHistory(db, {gameId: 'hist-game', playerId: 'hist-player', provider: 'book-a', line: 20.5});
  assert.deepEqual([oneBook.closing.market, oneBook.closingForLine.market], ['rebounds', 'rebounds']);
  db.close();
});

test('a market without over and under prices still reports its last row', () => {
  const db = openDb(':memory:');
  fixture(db);
  for (const [capturedAt, odds] of [['2026-12-02T08:00:00.000Z', 1.7], ['2026-12-02T10:00:00.000Z', 1.6]]) {
    importMarketLines(db, {provider: 'fixture', capturedAt, now: capturedAt, rows: [{gameId: 'hist-game', teamId: 'hist-home', market: 'moneyline', odds}]});
  }
  const history = marketLineHistory(db, {gameId: 'hist-game', teamId: 'hist-home', market: 'moneyline'});
  assert.deepEqual([history.opening.odds, history.closing.odds, history.latest.odds], [1.7, 1.6, 1.6]);
  db.close();
});

test('the main line does not depend on the order of the rows', () => {
  const rows = [{line: 21.5, overOdds: 2, underOdds: 1.8}, {line: 19.5, overOdds: 1.8, underOdds: 2}, {line: null, overOdds: 1.9, underOdds: 1.9}];
  assert.equal(closingQuote(rows, 20.5).row.line, 19.5, 'equally close to even, so the lower line');
  assert.equal(closingQuote([...rows].reverse(), 20.5).row.line, 19.5);
  assert.equal(closingQuote(rows, 21.5).row.line, 21.5);
  assert.equal(closingQuote([rows[2]]), null, 'a row without a line is never used');
});
