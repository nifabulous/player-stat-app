'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {MODULES, VIEW_MODULE} = require('../public/app/module-loader');

test('keeps browser feature loading allowlisted and ordered by dependency', () => {
  assert.deepEqual(Object.keys(MODULES), ['history', 'prediction', 'profile', 'match', 'today', 'watchlist', 'performance', 'drawer', 'insights', 'basketball']);
  assert.deepEqual(VIEW_MODULE, {
    history: 'history', health: 'history', predictions: 'prediction', player: 'profile', match: 'match', insights: 'insights', today: 'today', watchlist: 'watchlist', performance: 'performance', basketball: 'basketball',
  });
  assert.deepEqual(MODULES.performance, ['/app/performance-charts.js', '/app/performance.js']);
  assert.deepEqual(MODULES.watchlist, ['/app/specialist-model.js', '/app/watchlist-view.js']);
  assert.deepEqual(MODULES.drawer, ['/app/specialist-model.js', '/app/watchlist-view.js', '/app/player-drawer-model.js', '/app/player-drawer.js']);
  assert.deepEqual(MODULES.today, ['/app/specialist-model.js', '/app/watchlist-view.js', '/app/today-model.js', '/app/today.js']);
  assert.deepEqual(MODULES.insights, ['/app/ai-insights.js', '/app/ai-postgame.js', '/app/ai-strategy.js', '/app/ai-three-pm.js', '/app/ai-stat-specialists.js', '/app/specialist-model.js', '/app/specialist-table.js', '/app/specialist-workspace.js', '/app/ai-analyst.js']);
  assert.deepEqual(MODULES.prediction, ['/app/history.js', '/app/prediction-core.js', '/app/performance-charts.js', '/app/prediction-ledger.js', '/app/prediction-panels.js', '/app/football-predictions.js', '/app/edges-panel.js']);
  assert.deepEqual(MODULES.profile, ['/app/prediction-core.js', '/app/history.js', '/app/profile.js']);
  assert.deepEqual(MODULES.match, ['/app/prediction-core.js', '/app/history.js', '/app/profile.js', '/app/basketball-lineup.js', '/app/match.js']);
  assert.deepEqual(MODULES.basketball, ['/app/basketball/workload-card.js', '/app/basketball/competition-profile.js', '/app/basketball/rotation-predictions.js', '/app/basketball/index.js']);
  for (const paths of Object.values(MODULES)) {
    for (const path of paths) assert.match(path, /^\/app\/(?:[a-z-]+\/)?[a-z-]+\.js$/);
  }
});
