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
