'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Drawer = require('../public/app/player-drawer-model');

const game = (day, extra = {}) => ({gameId: `g${day}`, scheduledAt: `2026-12-${String(day).padStart(2, '0')}T01:00:00.000Z`, opponent: {name: `Opp ${day}`}, played: true, minutes: 30, counts: {tpm: 3, tpa: 8}, ...extra});

test('recent games keep played appearances, oldest first, capped to the window', () => {
  const games = [game(21), game(19), game(17, {played: false, minutes: null, counts: {}}), game(15), game(13), game(11), game(9), game(7)];
  const five = Drawer.recentGames(games, 5);
  assert.deepEqual(five.map(row => row.gameId), ['g11', 'g13', 'g15', 'g19', 'g21']);
  assert.equal(five.at(-1).tpm, 3);
  assert.equal(Drawer.recentGames(games, 20).length, 7, 'did not play games are left out');
  assert.equal(Drawer.didNotPlayCount(games, 5), 1, 'the skipped game inside the span of the window is reported');
  assert.deepEqual(Drawer.recentGames(null, 5), []);
});

test('averages use made over attempted for the rate and stay empty without data', () => {
  const rows = Drawer.recentGames([game(21, {minutes: 20, counts: {tpm: 1, tpa: 10}}), game(19, {minutes: 40, counts: {tpm: 5, tpa: 10}})], 5);
  assert.deepEqual(Drawer.averages(rows), {games: 2, minutes: 30, tpm: 3, tpa: 10, rate: 0.3});
  assert.deepEqual(Drawer.averages([]), {games: 0, minutes: null, tpm: null, tpa: null, rate: null});
  const unknown = Drawer.recentGames([game(21, {counts: {}})], 5);
  assert.equal(Drawer.averages(unknown).tpm, null, 'a missing count is not zero');
});

const forecast = (gameId, generatedAt, estimate, cutoffAt = generatedAt) => ({gameId, scheduledAt: '2026-12-21T01:00:00.000Z', generatedAt, cutoffAt, forecast: {threes: {estimate}, minutes: {estimate: 30}}, actual: {played: true, threes: 4}});

test('each game is joined to the latest forecast made before tip-off', () => {
  const rows = Drawer.recentGames([game(21)], 5);
  const history = [
    forecast('g21', '2026-12-19T09:00:00.000Z', 2),
    forecast('g21', '2026-12-20T09:00:00.000Z', 3.5),
    forecast('g21', '2026-12-21T02:00:00.000Z', 9),
  ];
  const [joined] = Drawer.joinForecasts(rows, history);
  assert.equal(joined.forecast, 3.5, 'a forecast made after tip-off is never used');
  const lateWrite = forecast('g21', '2026-12-21T03:00:00.000Z', 9, '2026-12-20T23:00:00.000Z');
  assert.equal(Drawer.joinForecasts(rows, [...history, lateWrite])[0].forecast, 3.5, 'written after tip-off, even with an earlier cutoff');
  const noTime = {...forecast('g21', null, 7), cutoffAt: '2026-12-19T00:00:00.000Z'};
  assert.equal(Drawer.joinForecasts(rows, [noTime])[0].forecast, null, 'no generation time means it cannot be shown to be pregame');
  const noCutoff = {...forecast('g21', '2026-12-19T00:00:00.000Z', 7), cutoffAt: undefined};
  assert.equal(Drawer.joinForecasts(rows, [noCutoff])[0].forecast, null, 'an unknown data cutoff cannot be shown to be pregame');
  assert.equal(Drawer.joinForecasts(rows, []).at(0).forecast, null);
});

test('accuracy counts only games with both a forecast and a result', () => {
  const joined = [{tpm: 4, forecast: 3}, {tpm: 1, forecast: 3}, {tpm: null, forecast: 2}, {tpm: 2, forecast: null}];
  assert.deepEqual(Drawer.forecastAccuracy(joined), {games: 2, averageMiss: 1.5});
  assert.deepEqual(Drawer.forecastAccuracy([]), {games: 0, averageMiss: null});
});

test('opponent wording says more, fewer or about average', () => {
  assert.equal(Drawer.opponentText(1.0645, 'Milwaukee Bucks'), 'Milwaukee Bucks allow 6% more three-point attempts than average');
  assert.equal(Drawer.opponentText(0.93, 'Utah Jazz'), 'Utah Jazz allow 7% fewer three-point attempts than average');
  assert.equal(Drawer.opponentText(1.01, 'Utah Jazz'), 'Utah Jazz allow about an average number of three-point attempts');
  assert.equal(Drawer.opponentText(null, 'Utah Jazz'), 'n/a');
  assert.equal(Drawer.opponentText(1.2, ''), 'n/a');
});

const line = (extra) => ({provider: 'sportybet', product: 'standalone', line: 4.5, selection: null, odds: null, overOdds: 1.9, underOdds: 1.85, capturedAt: '2026-12-21T20:00:00.000Z', isFresh: true, ...extra});

const TIP = '2026-12-22T01:00:00.000Z';

test('captures at or after tip-off are never shown', () => {
  const rows = [
    line({capturedAt: '2026-12-21T20:00:00.000Z', overOdds: 1.9}),
    line({capturedAt: TIP, overOdds: 5}),
    line({capturedAt: '2026-12-22T02:00:00.000Z', overOdds: 9}),
    line({capturedAt: '2026-12-22T02:00:00.000Z', line: 3.5, selection: 'over', odds: 9, overOdds: null, underOdds: null}),
  ];
  const [book] = Drawer.marketSummary(rows, TIP);
  assert.equal(book.main.over, 1.9);
  assert.deepEqual(book.ladder, []);
  assert.deepEqual(Drawer.marketSummary(rows, null), [], 'without a tip-off time nothing can be shown as pregame');
});

test('market summary picks the most recent two-way line per bookmaker and keeps alternate prices apart', () => {
  const books = Drawer.marketSummary([
    line({capturedAt: '2026-12-21T18:00:00.000Z', line: 3.5, overOdds: 1.6, underOdds: 2.2}),
    line({capturedAt: '2026-12-21T20:00:00.000Z', line: 4.5, overOdds: 1.95, underOdds: 1.8}),
    line({capturedAt: '2026-12-21T23:00:00.000Z', line: 4.5, overOdds: 1.87, underOdds: 1.83}),
    line({capturedAt: '2026-12-21T23:00:00.000Z', line: 3.5, selection: 'over', odds: 1.34, overOdds: null, underOdds: null}),
    line({capturedAt: '2026-12-21T22:00:00.000Z', line: 3.5, selection: 'over', odds: 1.4, overOdds: null, underOdds: null}),
    line({capturedAt: '2026-12-21T23:00:00.000Z', line: 7.5, selection: 'over', odds: 4.6, overOdds: null, underOdds: null}),
    line({provider: 'other', product: 'unspecified', line: 2.5, overOdds: 1.5, underOdds: 2.4}),
  ], TIP);
  assert.deepEqual(books.map(book => [book.provider, book.product]), [['other', 'unspecified'], ['sportybet', 'standalone']]);
  const sporty = books[1];
  assert.deepEqual([sporty.main.line, sporty.main.over, sporty.main.under], [4.5, 1.87, 1.83]);
  assert.deepEqual([sporty.opened.line, sporty.opened.over], [3.5, 1.6], 'the first line seen for this bookmaker');
  assert.deepEqual(sporty.ladder, [{threshold: 4, odds: 1.34}, {threshold: 8, odds: 4.6}]);
});

test('market summary ignores other products in the headline and tolerates no data', () => {
  assert.deepEqual(Drawer.marketSummary([], TIP), []);
  assert.deepEqual(Drawer.marketSummary(null, TIP), []);
  assert.deepEqual(Drawer.marketSummary([line({product: 'sgm'})], TIP), [], 'same game multi prices are left out');
});

test('window options and chart scale are sensible', () => {
  assert.deepEqual(Drawer.WINDOWS, [5, 10, 20]);
  assert.equal(Drawer.niceMax([0, 3, 7]), 8);
  assert.equal(Drawer.niceMax([0, 0]), 2);
  assert.equal(Drawer.niceMax([null, 11.2]), 12);
});
