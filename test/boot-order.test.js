'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'public', 'app', name), 'utf8');
const bootstrap = read('bootstrap.js');
const runtime = read('runtime.js');
const fnBody = (source, name) => source.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\)\\{([\\s\\S]*?)\\n\\}`))?.[1] || '';

test('first paint waits only for the sport named in the URL', () => {
  const boot = fnBody(bootstrap, 'boot');
  assert.doesNotMatch(boot, /Promise\.all\(\[loadSport\('football'\), loadSport\('basketball'\)/, 'boot must not block on both sports');
  assert.match(boot, /initialSportFromUrl\(\)/);
  assert.match(boot, /await ensureSportLoaded\(first\)/);
  assert.match(boot, /void ensureSportLoaded\(other\)/, 'the other sport loads in the background after first paint');
});

test('every path into a sport waits for that sport to load', () => {
  assert.match(fnBody(bootstrap, 'applyUrlViewState'), /await ensureSportLoaded\(targetSport\)/, 'deep links and Back/Forward');
  assert.match(fnBody(runtime, 'setSport'), /if \(!sportLoaded\(s\)\)/, 'sport toggle before the background load finishes');
});

test('opening Predictions from football waits for basketball before switching dataset', () => {
  const shell = fs.readFileSync(path.join(__dirname, '..', 'public', 'shell.js'), 'utf8');
  assert.match(shell, /target\.view === 'predictions'[\s\S]{0,200}await ensureSportLoaded\('basketball'\)/);
  assert.match(shell, /setDataset\('live'/);
});

test('the first-paint sport guess follows the same view rules as the app', () => {
  const vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const snippet = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const guess = search => {
    const context = {window: {}, location: {search}, localStorage: {getItem: () => null}, document: {documentElement: {setAttribute() {}}}, URLSearchParams};
    context.window = context;
    vm.runInNewContext(snippet, context);
    return context.__PSL_INITIAL_SPORT__;
  };
  assert.equal(guess('?view=predictions'), 'basketball');
  assert.equal(guess('?view=match'), 'basketball');
  assert.equal(guess('?view=match&sport=football'), 'football');
  assert.equal(guess('?sport=basketball&view=players'), 'basketball');
  assert.equal(guess('?view=today'), 'basketball');
  assert.equal(guess('?view=today&sport=football'), 'football');
  assert.equal(guess(''), 'football');
});

test('opening the 3PM section by link loads its data without needing a click', () => {
  assert.match(runtime, /state\.insightsSection === 'three-pm'[\s\S]{0,260}void loadAiThreePm\(\)/);
});

test('opening a stat specialist by link loads its data without needing a click', () => {
  assert.match(runtime, /isStatSpecialist\(state\.insightsSection\)[\s\S]{0,200}ensureStatSpecialist\(state\.insightsSection\)/);
});

test('a redraw while the insights modules are still loading does not throw, and the stat report loads once they are in', () => {
  const vm = require('node:vm');
  const start = runtime.indexOf("if (state.view === 'insights' && state.sport === 'basketball' && typeof loadAiInsights");
  const block = runtime.slice(start, runtime.indexOf('if (basketballPredictionView && !state.predictions.loading', start));
  const calls = [];
  const context = {
    state: {view: 'insights', sport: 'basketball', insightsSection: 'points', specialistSection: 'changes', aiInsights: {season: '2026/27', data: {}}},
    seasonFor: () => '2026/27', loadAiInsights() {}, // ai-insights.js is the first of the insights files to arrive.
  };
  vm.runInNewContext(block, context);
  Object.assign(context, {PSLSpecialistModel: require('../public/app/specialist-model'), isStatSpecialist: id => id === 'points', ensureStatSpecialist: id => calls.push(`report ${id}`)});
  vm.runInNewContext(block, context);
  assert.deepEqual(calls, [], 'the workspace itself is not in yet');
  context.loadSpecialistChanges = id => calls.push(`changes ${id}`);
  vm.runInNewContext(block, context);
  assert.deepEqual(calls, ['report points', 'changes points']);
});
