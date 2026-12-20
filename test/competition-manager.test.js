'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('competition manager exposes global sport and readiness controls', () => {
  const source = fs.readFileSync('public/app/competition-manager.js', 'utf8');
  assert.match(source, /\/api\/competitions\?sport=/);
  assert.match(source, /competitionPicker/);
  assert.match(source, /seasonPicker/);
  assert.match(source, /psl:scopechange/);
});

const vm = require('node:vm');

function managerHarness({fetchImpl, storage = {}} = {}) {
  const element = () => ({innerHTML: '', value: '', disabled: false, title: '', addEventListener() {}});
  const elements = {'#competitionPicker': element(), '#seasonPicker': element()};
  const busy = [];
  const root = {
    document: {querySelector: selector => elements[selector] || null, querySelectorAll: () => [], readyState: 'complete', addEventListener() {}},
    location: {search: '', href: 'http://localhost/', pathname: '/', hash: ''},
    history: {state: null, replaceState() {}},
    localStorage: {getItem: key => (key in storage ? storage[key] : null), setItem: (key, value) => { storage[key] = String(value); }},
    fetch: fetchImpl,
    dispatchEvent() {},
    PSLShell: {setBusy: value => busy.push(value)},
    __PSL_INITIAL_SPORT__: 'football',
  };
  root.window = root;
  vm.runInNewContext(fs.readFileSync('public/app/competition-manager.js', 'utf8'), {window: root, CustomEvent: class CustomEvent {}, URL, URLSearchParams});
  return {manager: root.PSLCompetitionManager, elements, storage, busy};
}

const catalogResponse = competitions => async () => ({ok: true, json: async () => ({competitions})});
const FOOTBALL_CATALOG = [{id: 'football:premier-league', sport: 'football', label: 'Premier League', seasons: ['2026/27']}];
const BASKETBALL_CATALOG = [{id: 'basketball:nba', sport: 'basketball', label: 'NBA', seasons: ['2026/27']}];

test('the competition picker never lists another sport while a new sport loads', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const {manager, elements} = managerHarness({fetchImpl: () => gate});
  manager.state.sport = 'football';
  manager.state.catalog = FOOTBALL_CATALOG;
  const pending = manager.load('basketball');
  assert.doesNotMatch(elements['#competitionPicker'].innerHTML, /Premier League|football/);
  assert.match(elements['#competitionPicker'].innerHTML, /Loading competitions/);
  release({ok: true, json: async () => ({competitions: BASKETBALL_CATALOG})});
  await pending;
  assert.match(elements['#competitionPicker'].innerHTML, /NBA/);
  assert.doesNotMatch(elements['#competitionPicker'].innerHTML, /Premier League/);
});

test('the last catalog per sport is cached, shown at once, and ignored when it belongs to another sport', async () => {
  const storage = {
    'psl-competitions:basketball': JSON.stringify([...BASKETBALL_CATALOG, ...FOOTBALL_CATALOG]),
  };
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const {manager, elements} = managerHarness({fetchImpl: () => gate, storage});
  const pending = manager.load('basketball');
  assert.match(elements['#competitionPicker'].innerHTML, /NBA/, 'cached entries show before the slow request returns');
  assert.doesNotMatch(elements['#competitionPicker'].innerHTML, /Premier League/, 'entries with another sport prefix are dropped');
  release({ok: true, json: async () => ({competitions: BASKETBALL_CATALOG})});
  await pending;
  assert.deepEqual(JSON.parse(storage['psl-competitions:basketball']), BASKETBALL_CATALOG);
});
