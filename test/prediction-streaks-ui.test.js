'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('Predictions exposes a Streaks tab and evidence panel contract', () => {
  const html = read('public/index.html');
  const panels = read('public/app/prediction-panels.js');
  const core = read('public/app/core.js');
  const viewState = read('public/view-state.js');
  const runtime = read('public/app/runtime.js');
  assert.match(html, /data-prediction-section="streaks"/);
  assert.match(html, /data-prediction-panel="streaks"/);
  assert.match(html, /id="predictionStreaks"/);
  const nav = read('public/shell-nav.js');
  assert.match(nav, /'Players'/);
  assert.match(nav, /'Streaks'/);
  assert.match(panels, /loadPredictionStreaks/);
  assert.match(panels, /renderPredictionStreaks/);
  assert.match(panels, /\/api\/predictions\/streaks/);
  assert.match(core, /predictionStreaks/);
  assert.match(viewState, /streaks/);
  assert.match(viewState, /stscope/);
  assert.match(viewState, /stmetric/);
  assert.match(viewState, /stmode/);
  assert.match(runtime, /predictionStreaksRetry|streaks/);
  assert.match(panels, /line unavailable/);
  assert.match(panels, /insufficient line history/);
  assert.doesNotMatch(panels, /place bet|bet now|bankroll/i);
});

test('prediction streaks expose the points plus assists metric label', () => {
  const panels = read('public/app/prediction-panels.js');
  assert.match(panels, /\['pointsAssists', 'P\+A'\]/);
});

test('relative streak copy explains the earlier baseline and fallback threshold', () => {
  const panels = read('public/app/prediction-panels.js');
  assert.match(panels, /last 10 games are graded against an earlier baseline floor/);
  assert.match(panels, /fewer than 5 baseline games.*fixed canonical threshold/);
});
