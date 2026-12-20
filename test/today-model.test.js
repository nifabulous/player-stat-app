'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Today = require('../public/app/today-model');

// Sunday 20 Dec 2026, 14:30 Lagos time (UTC+1) is 13:30 UTC.
const NOW = Date.parse('2026-12-20T13:30:00.000Z');
const iso = lagos => new Date(Date.parse(`${lagos}:00.000Z`) - 3600000).toISOString();

test('day windows are Lagos calendar days', () => {
  const today = Today.windowFor('today', NOW);
  assert.equal(today.start, Date.parse('2026-12-19T23:00:00.000Z'));
  assert.equal(today.end, Date.parse('2026-12-20T23:00:00.000Z'));
  assert.deepEqual(today.dates, ['2026-12-20']);
  assert.deepEqual(Today.windowFor('yesterday', NOW).dates, ['2026-12-19']);
  assert.deepEqual(Today.windowFor('tomorrow', NOW).dates, ['2026-12-21']);
});

test('tonight runs from 17:00 to 09:00 Lagos time and spans two dates', () => {
  const tonight = Today.windowFor('tonight', NOW);
  assert.equal(tonight.start, Date.parse(iso('2026-12-20T17:00')));
  assert.equal(tonight.end, Date.parse(iso('2026-12-21T09:00')));
  assert.deepEqual(tonight.dates, ['2026-12-20', '2026-12-21']);
});

test('before 09:00 Lagos time tonight is the window that began the previous evening', () => {
  const lateNight = Date.parse(iso('2026-12-21T02:15'));
  const tonight = Today.windowFor('tonight', lateNight);
  assert.equal(tonight.start, Date.parse(iso('2026-12-20T17:00')));
  assert.equal(tonight.end, Date.parse(iso('2026-12-21T09:00')));
  assert.equal(Today.windowFor('today', lateNight).dates[0], '2026-12-21');
});

test('a custom window uses the given date and falls back to today when it is invalid', () => {
  assert.deepEqual(Today.windowFor('custom', NOW, '2026-12-25').dates, ['2026-12-25']);
  assert.deepEqual(Today.windowFor('custom', NOW, 'nope').dates, ['2026-12-20']);
  assert.deepEqual(Today.windowFor('custom', NOW, '2026-02-31').dates, ['2026-12-20']);
  for (const bad of ['2026-13-01', '2026-00-10', '2026-12-40', '0000-00-00']) assert.deepEqual(Today.windowFor('custom', NOW, bad).dates, ['2026-12-20'], bad);
  assert.deepEqual(Today.windowFor('weird', NOW).dates, ['2026-12-20']);
});

test('window labels state the Lagos times explicitly with plain copy', () => {
  assert.equal(Today.windowLabel(Today.windowFor('today', NOW)), 'Sunday 20 December, 00:00 to 24:00 WAT');
  assert.equal(Today.windowLabel(Today.windowFor('tonight', NOW)), 'Sunday 20 December 17:00 to Monday 21 December 09:00 WAT');
  for (const kind of Today.WINDOW_KINDS) assert.doesNotMatch(Today.windowLabel(Today.windowFor(kind, NOW, '2026-12-25')), /[·–—]/);
});

test('inWindow includes the start and excludes the end', () => {
  const win = Today.windowFor('today', NOW);
  assert.equal(Today.inWindow('2026-12-19T23:00:00.000Z', win), true);
  assert.equal(Today.inWindow('2026-12-20T22:59:59.000Z', win), true);
  assert.equal(Today.inWindow('2026-12-20T23:00:00.000Z', win), false);
  assert.equal(Today.inWindow('2026-12-19T22:59:59.000Z', win), false);
  assert.equal(Today.inWindow(null, win), false);
  assert.equal(Today.inWindow('not a date', win), false);
});

const games = [
  {gameId: 'g1', scheduledAt: '2026-12-20T20:00:00.000Z', status: 'scheduled', home: {id: 'h1', name: 'Brooklyn Nets'}, away: {id: 'a1', name: 'Washington Wizards'}, forecastCount: 0, coverageReason: 'no-eligible-player-history', injuries: 2},
  {gameId: 'g2', scheduledAt: '2026-12-21T01:00:00.000Z', status: 'scheduled', home: {id: 'h2', name: 'Milwaukee Bucks'}, away: {id: 'a2', name: 'Golden State Warriors'}, forecastCount: 33, coverageReason: 'forecasted', injuries: 3},
  {gameId: 'g3', scheduledAt: '2026-12-22T01:00:00.000Z', status: 'scheduled', home: {id: 'h3', name: 'Boston Celtics'}, away: {id: 'a3', name: 'Atlanta Hawks'}, forecastCount: 10, coverageReason: 'forecasted', injuries: 0},
];
const projections = [
  {gameId: 'g1', playerId: 'p1', scheduledAt: games[0].scheduledAt, injuryStatus: 'available'},
  {gameId: 'g2', playerId: 'p2', scheduledAt: games[1].scheduledAt, injuryStatus: 'questionable'},
  {gameId: 'g2', playerId: 'p3', scheduledAt: games[1].scheduledAt, injuryStatus: 'available'},
  {gameId: 'g3', playerId: 'p4', scheduledAt: games[2].scheduledAt, injuryStatus: 'available'},
];
const overCandidates = [{gameId: 'g2', playerId: 'p3', scheduledAt: games[1].scheduledAt}, {gameId: 'g3', playerId: 'p4', scheduledAt: games[2].scheduledAt}];
const injuryExcluded = [{gameId: 'g1', playerId: 'p9', scheduledAt: games[0].scheduledAt}];

test('summary counts only rows inside the selected window', () => {
  const tonight = Today.windowFor('tonight', NOW);
  assert.deepEqual(Today.summarize({games, projections, overCandidates, injuryExcluded}, tonight), {games: 2, playersProjected: 3, shortlist: 1, injuryExcluded: 1});
  const later = Today.windowFor('custom', NOW, '2026-12-22');
  assert.deepEqual(Today.summarize({games, projections, overCandidates, injuryExcluded}, later), {games: 1, playersProjected: 1, shortlist: 1, injuryExcluded: 0});
});

test('summary counts distinct players and tolerates missing arrays', () => {
  const dup = [...projections, {gameId: 'g2', playerId: 'p2', scheduledAt: games[1].scheduledAt}];
  assert.equal(Today.summarize({games, projections: dup}, Today.windowFor('tonight', NOW)).playersProjected, 3);
  assert.deepEqual(Today.summarize({}, Today.windowFor('today', NOW)), {games: 0, playersProjected: 0, shortlist: 0, injuryExcluded: 0});
});

test('fixture rows merge games with projections and injuries, sorted by tip-off, without duplicates', () => {
  const rows = Today.fixtureRows({games: [games[1], games[0], games[0]], projections, injuryExcluded}, Today.windowFor('tonight', NOW));
  assert.deepEqual(rows.map(row => row.gameId), ['g1', 'g2']);
  assert.deepEqual(rows.map(row => [row.projectedPlayers, row.questionablePlayers, row.excludedPlayers, row.injuryReports]), [[1, 0, 1, 2], [2, 1, 0, 3]]);
});

test('countdown reads naturally for upcoming, started and final games', () => {
  const at = '2026-12-20T20:00:00.000Z';
  assert.deepEqual(Today.countdown(at, 'scheduled', Date.parse('2026-12-20T16:40:00.000Z')), {state: 'upcoming', text: 'in 3h 20m'});
  assert.deepEqual(Today.countdown(at, 'scheduled', Date.parse('2026-12-20T19:30:00.000Z')), {state: 'upcoming', text: 'in 30m'});
  assert.deepEqual(Today.countdown(at, 'scheduled', Date.parse('2026-12-18T20:00:00.000Z')), {state: 'upcoming', text: 'in 2d 0h'});
  assert.deepEqual(Today.countdown(at, 'scheduled', Date.parse('2026-12-20T20:20:00.000Z')), {state: 'started', text: 'Started'});
  assert.deepEqual(Today.countdown(at, 'final', Date.parse('2026-12-21T09:00:00.000Z')), {state: 'final', text: 'Final'});
  assert.deepEqual(Today.countdown(at, 'scheduled', Date.parse('2026-12-20T19:59:30.000Z')), {state: 'upcoming', text: 'in under 1m'});
});

test('freshness reports age and marks data older than 36 hours as stale', () => {
  assert.deepEqual(Today.freshness('2026-12-20T09:14:00.000Z', Date.parse('2026-12-20T13:30:00.000Z')), {text: '4h ago', stale: false});
  assert.deepEqual(Today.freshness('2026-12-20T13:10:00.000Z', Date.parse('2026-12-20T13:30:00.000Z')), {text: '20m ago', stale: false});
  assert.deepEqual(Today.freshness('2026-12-18T09:00:00.000Z', Date.parse('2026-12-20T13:30:00.000Z')), {text: '2d ago', stale: true});
  assert.deepEqual(Today.freshness(null, NOW), {text: 'n/a', stale: true});
});

test('time and coverage text use plain copy', () => {
  assert.equal(Today.timeWat('2026-12-20T20:00:00.000Z'), '21:00');
  assert.equal(Today.timeWat('2026-12-20T23:00:00.000Z'), '00:00');
  assert.equal(Today.coverageText({forecastCount: 33, coverageReason: 'forecasted'}), '33 player forecasts');
  assert.equal(Today.coverageText({forecastCount: 1, coverageReason: 'forecasted'}), '1 player forecast');
  assert.equal(Today.coverageText({forecastCount: 0, coverageReason: 'no-eligible-player-history'}), 'No player forecasts, limited history');
  assert.equal(Today.coverageText({forecastCount: 0, coverageReason: 'whatever'}), 'No forecasts yet');
});

test('the Today view never renders a missing value as zero', () => {
  const vm = require('node:vm');
  const source = require('node:fs').readFileSync('public/app/today.js', 'utf8');
  const start = source.indexOf('const todayNumber');
  const end = source.indexOf('const todaySkeleton');
  const context = {};
  vm.runInNewContext(`${source.slice(start, end)}; this.todayNumber = todayNumber; this.todayPct = todayPct; this.todayCount = todayCount;`, context);
  assert.equal(context.todayNumber(null), null);
  assert.equal(context.todayNumber(undefined), null);
  assert.equal(context.todayNumber(''), null);
  assert.equal(context.todayNumber(0), 0);
  assert.equal(context.todayPct(null), 'n/a');
  assert.equal(context.todayPct(0), '0.0%');
  assert.equal(context.todayPct(0.3125), '31.3%');
  assert.equal(context.todayCount(undefined), 'n/a');
  assert.equal(context.todayCount(0), '0');
  assert.equal(context.todayCount(16), '16');
});

test('a fixture never claims there are no projections or injuries before the specialist has answered', () => {
  const vm = require('node:vm');
  const source = require('node:fs').readFileSync('public/app/today.js', 'utf8');
  const start = source.indexOf('const todayNumber');
  const end = source.indexOf('function todayFixtures');
  const context = {PSLTodayModel: Today, teamLogo: () => '', esc: value => String(value)};
  vm.runInNewContext(`${source.slice(start, end)}; this.todayFixture = todayFixture;`, context);
  const row = {gameId: 'g1', scheduledAt: '2026-12-20T20:00:00.000Z', status: 'scheduled', home: {id: 'h', name: 'Home'}, away: {id: 'a', name: 'Away'}, forecastCount: 0, coverageReason: '', projectedPlayers: 0, questionablePlayers: 0, excludedPlayers: 0, injuryReports: 0};
  const render = status => context.todayFixture(row, new Map(), status);
  for (const status of ['idle', 'loading']) {
    assert.match(render(status), /3PM projections loading/);
    assert.match(render(status), /Injury status loading/);
    assert.doesNotMatch(render(status), /No 3PM projections|No injury reports/);
  }
  assert.match(render('error'), /3PM projections unavailable/);
  assert.match(render('error'), /Injury status unavailable/);
  assert.match(render('ready'), /No 3PM projections/);
  assert.match(render('ready'), /No injury reports/);
  assert.match(context.todayFixture({...row, projectedPlayers: 12, questionablePlayers: 2, excludedPlayers: 1, injuryReports: 3}, new Map(), 'ready'), /12 players projected for 3PM[\s\S]*2 questionable, 1 excluded, 3 injury reports/);
  assert.match(context.todayFixture({...row, injuryReports: 3}, new Map(), 'loading'), /3 injury reports/, 'slate injury counts do not depend on the specialist');
});
