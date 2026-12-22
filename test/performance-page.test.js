'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const C = require('../public/app/performance-charts');
const {parseViewState, serializeViewState} = require('../public/view-state');
const Nav = require('../public/shell-nav');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'app', 'performance.js'), 'utf8');

test('missing figures read as n/a and returns keep their sign', () => {
  assert.equal(C.percent(null), 'n/a');
  assert.equal(C.number(undefined), 'n/a');
  assert.equal(C.count(''), '0');
  assert.equal(C.percent(-0.0792), '-7.9%');
  assert.equal(C.number(-399.9336), '-399.9');
  assert.equal(C.marketName('stealsBlocks'), 'Steals and blocks');
  assert.equal(C.bookName('stake-sportsbook'), 'Stake sportsbook');
  assert.equal(C.shortDay('2026-12-11'), '11 Dec');
});

test('axis steps cover the data, including a range below zero', () => {
  const steps = C.ticks(-403, 0);
  assert.ok(steps[0] <= -403 && steps.at(-1) >= 0, String(steps));
  assert.ok(steps.length <= 7);
  assert.deepEqual(C.ticks(0, 1), [0, 0.25, 0.5, 0.75, 1]);
});

test('charts draw one focusable mark per day and per band, and escape what they show', () => {
  const rows = [{day: '2026-12-11', profit: -92, cumulative: -92, drawdown: 92, units: 1188},
    {day: '2026-12-13', profit: -62, cumulative: -154, drawdown: 154, units: 640}];
  assert.equal((C.profitChart(rows, 600).match(/data-perf-day=/g) || []).length, 2);
  assert.equal((C.drawdownChart(rows, 600, '2026-12-13').match(/is-picked/g) || []).length, 1);
  const bands = [{low: 0.5, high: 0.6, count: 10, predicted: 0.56, observed: 0.46, priced: 0, bookmaker: null, bookmakerObserved: null}];
  const chart = C.calibrationChart(bands, 600, '0.5');
  assert.equal((chart.match(/data-perf-band="0.5"/g) || []).length, 1);
  assert.equal((chart.match(/perf-dot is-book/g) || []).length, 0, 'a band the bookmaker never priced has no bookmaker point');
  assert.ok(!chart.includes('NaN'));
  assert.ok(!C.profitChart([{day: '<x>', profit: 0, cumulative: 0, drawdown: 0, units: 0}], 300).includes('<x>'));
});

test('a single game day still draws without dividing by zero', () => {
  const rows = [{day: '2026-12-11', profit: 1, cumulative: 1, drawdown: 0, units: 1}];
  assert.ok(!C.profitChart(rows, 320).includes('NaN'));
  assert.ok(!C.drawdownChart(rows, 320).includes('NaN'));
});

test('small samples are not shaded and bias is read in words', () => {
  assert.deepEqual(C.heat(0.1, 29), {tone: 'flat', strength: 0});
  assert.equal(C.heat(0.1, 30).tone, 'up');
  assert.equal(C.heat(-0.9, 500).strength, 48);
  assert.equal(C.biasReading(-0.4), 'Expected more than happened');
  assert.equal(C.biasReading(0.4), 'Expected less than happened');
  assert.equal(C.biasReading(0.01), 'On target');
});

test('filters round trip through the address and bad values are dropped', () => {
  const state = {sport: 'basketball', view: 'performance', perfFilters: {from: '2026-12-11', side: 'under', price: 'sgm', band: '0.6', market: 'pra'}};
  const query = serializeViewState(state, '');
  assert.deepEqual(parseViewState(`?${query}`).perfFilters, state.perfFilters);
  assert.equal(parseViewState('?view=performance&rfrom=2026-02-31&rside=both&rband=2').perfFilters, undefined);
  assert.ok(!serializeViewState({...state, view: 'players'}, `?${query}`).includes('rfrom'), 'filters leave the address with the view');
});

test('performance opens on the overview for the NBA and keeps the older pages', () => {
  const nba = Nav.capabilities({sport: 'basketball'});
  assert.equal(Nav.targetFor('performance', null, nba).view, 'performance');
  assert.deepEqual(Nav.navModel(nba).flatMap(group => group.destinations).find(item => item.id === 'performance').sections.map(section => section.id),
    ['overview', 'accuracy', 'effectiveness', 'post-game']);
  const other = Nav.capabilities({sport: 'basketball', competition: 'basketball:euroleague'});
  assert.equal(Nav.targetFor('performance', null, other).view, 'predictions', 'the report covers the NBA only');
});

test('a slower, older response never replaces a newer filter choice', async () => {
  const pending = [];
  const context = {state: {sport: 'basketball', view: 'performance', perfFilters: {}}, URLSearchParams, Date,
    seasonFor: () => '2026/27', document: {getElementById: () => null, addEventListener: () => {}},
    window: {addEventListener: () => {}},
    fetch: url => new Promise(resolve => pending.push({url, resolve}))};
  vm.runInNewContext(`${source}; this.load = loadPerformanceView; this.perf = PERF;`, context);
  const answer = body => ({ok: true, json: async () => body});
  const first = context.load();
  context.state.perfFilters = {market: 'points'};
  const second = context.load();
  assert.match(pending[1].url, /market=points/);
  pending[1].resolve(answer({tag: 'new'}));
  await second;
  pending[0].resolve(answer({tag: 'old'}));
  await first;
  assert.equal(context.perf.data.tag, 'new');
  assert.equal(context.perf.status, 'ready');
  await context.load();
  assert.equal(pending.length, 2, 'a fresh result for the same filters is reused');
});

test('the market check counts each status without newer browser methods', () => {
  const context = {PSLPerfCharts: C, esc: C.escape, PERF_OPEN: null, state: {}, URLSearchParams, Date,
    document: {addEventListener: () => {}}, window: {addEventListener: () => {}}};
  vm.runInNewContext(`Object.groupBy = undefined; ${source}; this.check = perfCheck;`, context);
  const row = status => ({market: 'points', price: 'sgm', status, settled: 40, days: 3});
  const html = context.check({evidence: {modelVersion: 7, rows: [row('collecting'), row('collecting'), row('failed')]}});
  assert.match(html, /3 market and price type pairs: 2 [^,]+, 1 [^.]+\./);
});

test('results for earlier filters are marked and cannot be used while new ones load', async () => {
  const html = [];
  const host = {clientWidth: 800, contains: () => false, querySelectorAll: () => [], querySelector: () => null,
    setAttribute: () => {}, set innerHTML(value){ html.push(value); }};
  const context = {state: {sport: 'basketball', view: 'performance', perfFilters: {}}, URLSearchParams, Date,
    seasonFor: () => '2026/27', document: {getElementById: id => (id === 'performanceContent' ? host : null), addEventListener: () => {}},
    window: {addEventListener: () => {}},
    fetch: async () => ({ok: true, json: async () => ({})})};
  vm.runInNewContext(`${source}
    perfFilterBar = () => '<form></form>';
    perfCoverage = perfTiles = perfProfit = perfCalibration = perfMarkets = perfProjection = perfClosing = perfCheck = perfSelections = () => '<b>figures</b>';
    perfSpecialists = () => '';
    this.load = loadPerformanceView;`, context);
  await context.load();
  assert.doesNotMatch(html.at(-1), /inert/);
  context.state.perfFilters = {market: 'points'};
  const second = context.load();
  assert.match(html.at(-1), /class="perf-report" inert>/);
  assert.match(html.at(-1), /previous choice/);
  await second;
  assert.doesNotMatch(html.at(-1), /inert|previous choice/);
});
