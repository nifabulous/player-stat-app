'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('football predictions keep the football sport and render a dedicated forecast panel', () => {
  const html = read('public/index.html');
  const bootstrap = read('public/app/bootstrap.js');
  const runtime = read('public/app/runtime.js');
  const panels = read('public/app/prediction-panels.js');
  const footballPanels = read('public/app/football-predictions.js');
  const core = read('public/app/core.js');
  assert.match(html, /id="footballPredictions"/);
  assert.match(bootstrap, /view === 'predictions'(?: \|\| view === 'today')?\) return parsed\.sport \|\| 'basketball'/);
  assert.match(runtime, /state\.sport === 'football' && state\.dataset\.football === 'live'/);
  assert.match(runtime, /loadFootballPredictions/);
  assert.match(footballPanels, /\/api\/football\/predictions/);
  assert.match(footballPanels, /SportyBet/);
  assert.match(core, /competition === 'Premier League'/);
});

test('football predictions expose the settled backtest report contract', () => {
  const football = read('public/app/football-predictions.js');
  const core = read('public/app/core.js');
  assert.match(football, /footballEvaluation/);
  assert.match(football, /\/api\/football\/predictions\/evaluation/);
  assert.match(football, /\/api\/football\/market-evaluation/);
  assert.match(football, /thresholdReadiness/);
  assert.match(football, /Market-family backtest/);
  assert.match(core, /footballEvaluation/);
});

test('football prediction browser modules parse before lazy loading', () => {
  for (const file of ['public/app/football-predictions.js', 'public/app/match.js']) {
    const result = spawnSync(process.execPath, ['--check', path.join(ROOT, file)], {encoding: 'utf8'});
    assert.equal(result.status, 0, `${file} must be valid JavaScript: ${result.stderr}`);
  }
});

test('the football view does not request basketball data and shows forecasts before the backtest', async () => {
  const runtime = read('public/app/runtime.js');
  for (const loader of ['loadPredictions', 'loadPredictionSlate', 'loadPredictionHealth', 'loadPredictionEvaluation', 'loadPredictionInjuries', 'loadPredictionStreaks']) {
    assert.match(runtime, new RegExp(`if \\(basketballPredictionView && [^\\n]*void ${loader}\\(\\);`));
  }
  const pending = new Map();
  const state = {footballPredictions: {}, footballPredictionsRequestToken: 0};
  const source = read('public/app/football-predictions.js');
  const {load} = new Function('state', 'FOOTBALL', 'fetch', '$', `${source}\nreturn {load: loadFootballPredictions};`)(
    state, {datasets: [{id: 1, competition: 'Premier League', season: '2026/27'}], datasetId: 1},
    url => new Promise(resolve => pending.set(url.split('?')[0].split('/').slice(3).join('/'), body => resolve({ok: !body.error, status: 400, json: async () => body}))),
    () => null);
  const loading = load();
  assert.deepEqual([...pending.keys()], ['predictions'], 'the slower parts wait for the forecasts');
  pending.get('predictions')({predictions: []});
  await loading;
  assert.deepEqual(state.footballPredictions, {data: {predictions: []}, loading: false, error: null});
  assert.equal(state.footballEvaluation.loading, true);
  pending.get('player-props')({error: 'no props'});
  pending.get('predictions/evaluation')({markets: {}});
  pending.get('market-evaluation')({families: {}, modelSelected: {}});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.footballPlayerProps.error, 'no props');
  assert.deepEqual(state.footballEvaluation, {data: {prediction: {markets: {}}, marketFamilies: {}, modelSelected: {}}, loading: false, error: null});
  assert.equal(state.footballPredictions.error, null, 'a failed part does not hide the forecasts');
});
