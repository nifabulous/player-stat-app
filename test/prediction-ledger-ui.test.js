'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '../public/app', file), 'utf8');

function render(data) {
  const context = vm.createContext({
    state: {predictionLedger: {data}}, esc: value => String(value), fmtInt: value => Number(value).toLocaleString('en-GB'),
    predictionNumber: value => String(value), predictionPercent: value => (value == null ? 'n/a' : `${Math.round(value * 100)}%`),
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
