'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('basketball UI browser modules load via classic script order, register cleanly, and render safely', () => {
  const {
    BASKETBALL_UI_SCRIPTS,
    basketballUiComponents,
    registerBasketballUi,
    renderWorkloadCard,
    renderCompetitionProfile,
    renderRotationAndPredictions,
  } = require('../public/app/basketball');

  assert.equal(typeof basketballUiComponents.renderWorkloadCard, 'function');
  assert.equal(typeof basketballUiComponents.renderCompetitionProfile, 'function');
  assert.equal(typeof basketballUiComponents.renderRotationAndPredictions, 'function');

  // Verify classic browser <script> execution order (compatible with public/app/module-loader.js)
  const sandbox = {window: {}};
  sandbox.window = sandbox;
  for (const scriptPath of BASKETBALL_UI_SCRIPTS) {
    const absPath = path.join(__dirname, '..', 'public', scriptPath);
    const code = fs.readFileSync(absPath, 'utf8');
    vm.runInNewContext(code, sandbox, {filename: absPath});
  }
  assert.ok(sandbox.PSLBasketballUI);
  assert.equal(typeof sandbox.PSLBasketballUI.registerBasketballUi, 'function');

  let registered = null;
  const manifest = sandbox.PSLBasketballUI.registerBasketballUi({
    register(sport, components, scripts) {
      registered = {sport, components, scripts};
    },
  });
  assert.equal(manifest.sport, 'basketball');
  assert.equal(registered.sport, 'basketball');
  assert.deepEqual([...registered.scripts], [...BASKETBALL_UI_SCRIPTS]);

  const localManifest = registerBasketballUi();
  assert.equal(localManifest.scripts.length, 4);

  const workloadHtml = renderWorkloadCard({
    fatigueRisk: 'high',
    minutes3d: 64,
    minutes7d: 102,
    minutes14d: 185,
    daysSinceLastAppearance: 1.1,
    consecutiveGames: 3,
    overtimeGames14d: 1,
    byCompetition: {
      EuroLeague: {games: 2, minutes: 62},
      'Spanish Liga ACB': {games: 2, minutes: 40},
    },
  });
  assert.ok(workloadHtml.includes('High fatigue risk'));
  assert.ok(workloadHtml.includes('EuroLeague'));
  assert.ok(workloadHtml.includes('Spanish Liga ACB'));
  assert.ok(!/[·–—|]/.test(workloadHtml));

  const emptyWorkloadHtml = renderWorkloadCard({});
  assert.ok(emptyWorkloadHtml.includes('n/a'));

  const profileHtml = renderCompetitionProfile({
    playerName: '<Mario Hezonja>',
    activeCompetition: {league: 'EuroLeague'},
    competitionStats: [
      {league: 'EuroLeague', season: '2026/27', games: 10, minutesPerGame: 29.5, pointsPerGame: 17.2, reboundsPerGame: 5.1, assistsPerGame: 2.3},
    ],
    allCompetitions: [
      {name: 'EuroLeague', priority: 'P1', rules: {regulationMinutes: 40, periodCount: 4, periodMinutes: 10, foulLimit: 5}, readiness: 'ready'},
    ],
  });
  assert.ok(profileHtml.includes('&lt;Mario Hezonja&gt;'));
  assert.ok(profileHtml.includes('4 x 10m'));
  assert.ok(!/[·–—|]/.test(profileHtml));

  const rotationHtml = renderRotationAndPredictions({
    league: 'EuroLeague',
    adjustments: [
      {playerName: 'Mario Hezonja', baselineMinutes: 30, challengerMinutes: 27.5, delta: -2.5, reasons: ['high-cross-competition-fatigue']},
    ],
    replaySummary: {
      gamesEvaluated: 12,
      minutesError: {mae: 2.1},
      profitability: {roiPct: 6.4},
    },
  });
  assert.ok(rotationHtml.includes('Mario Hezonja'));
  assert.ok(rotationHtml.includes('-2.5m'));
  assert.ok(rotationHtml.includes('6.4%'));
  assert.ok(!/[·–—|]/.test(rotationHtml));

  // Verify module-loader exposes basketball scripts in the same order
  const loader = require('../public/app/module-loader.js');
  assert.deepEqual([...loader.MODULES.basketball], [...registered.scripts]);
});
