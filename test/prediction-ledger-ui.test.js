'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const C = require('../public/app/performance-charts');
const {MODULES} = require('../public/app/module-loader');

const read = file => fs.readFileSync(path.join(__dirname, '../public/app', file), 'utf8');

function render(data) {
  const context = vm.createContext({
    state: {predictionLedger: {data}}, esc: C.escape, fmtInt: value => Number(value).toLocaleString('en-GB'),
    predictionNumber: value => String(value), healthDate: value => `readable ${value}`, PSLPerfCharts: C,
    predictionPercent: value => (value == null ? 'n/a' : `${Math.round(value * 100)}%`),
  });
  vm.runInContext(read('prediction-ledger.js'), context);
  return context.renderPredictionLedgerReadout();
}

const tile = html => html.match(/<div class="l">CLV<\/div>.*?<\/div><\/div>/)[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('the CLV tile says how many selections of the season its rate is based on', () => {
  const html = render({totals: {selections: 1651}, clv: {available: 277, favorableRate: 0.56}, selections: []});
  assert.equal(tile(html), 'CLV 56% 277 of 1,651 with a closing price');
  assert.doesNotMatch(html, /returned page/);
});

test('the CLV tile still shows the count when no selection has a closing price', () => {
  assert.equal(tile(render({totals: {selections: 1651}, clv: {available: 0, favorableRate: null}, selections: []})), 'CLV n/a 0 of 1,651 with a closing price');
});

test('the ledger note says which selections the table and the CLV rate cover', () => {
  const selections = Array.from({length: 40}, () => ({market: 'points', side: 'over', line: 20.5, odds: 1.9}));
  const html = render({totals: {selections: 1651}, clv: {available: 277, favorableRate: 0.56}, selections});
  assert.equal(html.match(/<tr><td/g).length, 25);
  assert.match(html, /The table lists the 25 selections with the latest tip-off\./);
  assert.match(html, /CLV is the share of selections that beat the closing price, across every recorded selection of the season that has one\./);
  assert.doesNotMatch(render({totals: {selections: 1}, clv: {}, selections: selections.slice(0, 1)}), /The table lists/);
});

const PICK = {playerId: 'p1', player: 'Anthony Edwards', game: 'Los Angeles Lakers at Minnesota Timberwolves',
  scheduledAt: '2026-12-25T19:30:00.000Z', market: 'pointsAssists', side: 'under', line: 5.5, odds: 1.9};
const ledger = (...selections) => render({totals: {selections: selections.length}, clv: {}, selections});
const cells = html => [...html.match(/<tbody>(.*)<\/tbody>/s)[1].matchAll(/<td([^>]*)>(.*?)<\/td>/gs)]
  .map(([, attributes, body]) => ({label: attributes.match(/data-label="([^"]*)"/)?.[1], text: body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}));

test('a ledger row names the player, the game, the tip-off date and the pick', () => {
  const [who, pick] = cells(ledger(PICK));
  assert.equal(who.text, 'Anthony Edwards Los Angeles Lakers at Minnesota Timberwolves, readable 2026-12-25T19:30:00.000Z');
  assert.equal(pick.text, 'Under 5.5 points and assists');
  assert.match(ledger(PICK), /<button type="button" class="pname" data-open="p1">Anthony Edwards<\/button>/);
});

test('a ledger row without a known player or game says n/a and offers no profile link', () => {
  const html = ledger({...PICK, playerId: null, player: null, game: null});
  assert.equal(cells(html)[0].text, 'n/a n/a, readable 2026-12-25T19:30:00.000Z');
  assert.doesNotMatch(html, /data-open/);
});

test('stored text in a ledger row is escaped', () => {
  const hostile = '<img src=x>';
  const html = ledger({...PICK, playerId: hostile, player: hostile, game: hostile, market: hostile, latestResult: {status: hostile, profit: 1}});
  assert.doesNotMatch(html, /<img/i);
  assert.equal(html.match(/&lt;img src=x&gt;/g).length, 5);
});

test('every ledger status is capitalized the same way', () => {
  const graded = status => ({...PICK, latestResult: {status, profit: 0}});
  const html = ledger(PICK, ...['won', 'lost', 'push', 'void'].map(graded));
  assert.deepEqual(cells(html).filter(cell => cell.label === 'Status').map(cell => cell.text), ['Pending', 'Won', 'Lost', 'Push', 'Void']);
});

test('the figures of a ledger row carry their column names, for the phone layout that hides the header', () => {
  const html = ledger(PICK);
  assert.deepEqual(cells(html).slice(2).map(cell => cell.label), ['Odds', 'Status', 'Profit']);
  assert.match(html, /<table class="grid-table ledger-table">/);
  assert.equal(html.match(/<th[ >]/g).length, cells(html).length);
  assert.match(render({totals: {}, clv: {}, selections: []}), /<td colspan="5" class="l">No recorded selections yet\.<\/td>/);
});

test('the ledger table has no fixed width, and on a phone each row stacks instead of scrolling sideways', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/styles/components.css'), 'utf8');
  assert.match(css, /\.ledger-table\{min-width:0\}/);
  const phone = css.slice(css.indexOf('.ledger-table{min-width:0}')).match(/@media \(max-width:640px\)\{([\s\S]*?)\n\}/)[1];
  assert.match(phone, /\.ledger-table tbody tr\{display:grid;/);
  assert.match(css, /\.ledger-when\{white-space:nowrap\}/, 'a date never breaks across two lines');
  assert.match(ledger(PICK), /, <span class="ledger-when">readable 2026-12-25T19:30:00\.000Z<\/span><\/small>/);
  assert.match(phone, /\.ledger-table td\[data-label\]::before\{content:attr\(data-label\)/);
});

test('the market labels load before the ledger that uses them', () => {
  const order = MODULES.prediction;
  assert.ok(order.includes('/app/performance-charts.js'));
  assert.ok(order.indexOf('/app/performance-charts.js') < order.indexOf('/app/prediction-ledger.js'));
});
