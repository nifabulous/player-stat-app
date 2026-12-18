'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {MODULES, VIEW_MODULE} = require('../public/app/module-loader');

test('keeps browser feature loading allowlisted and ordered by dependency', () => {
  assert.deepEqual(Object.keys(MODULES), ['history', 'prediction', 'profile', 'match', 'insights']);
  assert.deepEqual(VIEW_MODULE, {
    history: 'history', health: 'history', predictions: 'prediction', player: 'profile', match: 'match', insights: 'insights',
  });
  assert.deepEqual(MODULES.insights, ['/app/ai-insights.js', '/app/ai-postgame.js', '/app/ai-strategy.js', '/app/ai-analyst.js']);
  assert.deepEqual(MODULES.prediction, ['/app/history.js', '/app/prediction-core.js', '/app/prediction-ledger.js', '/app/prediction-panels.js', '/app/football-predictions.js', '/app/edges-panel.js']);
  assert.deepEqual(MODULES.profile, ['/app/prediction-core.js', '/app/history.js', '/app/profile.js']);
  assert.deepEqual(MODULES.match, ['/app/prediction-core.js', '/app/history.js', '/app/profile.js', '/app/basketball-lineup.js', '/app/match.js']);
  for (const paths of Object.values(MODULES)) {
    for (const path of paths) assert.match(path, /^\/app\/[a-z-]+\.js$/);
  }
});
