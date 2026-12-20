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
  const element = () => ({innerHTML: '', value: '', disabled: false, title: '', listeners: {}, addEventListener(type, handler) { this.listeners[type] = handler; }});
  const elements = {'#competitionPicker': element(), '#seasonPicker': element()};
  const busy = [];
  const awaited = [];
  const root = {
    document: {querySelector: selector => elements[selector] || null, querySelectorAll: () => [], readyState: 'complete', addEventListener() {}},
    location: {search: '', href: 'http://localhost/', pathname: '/', hash: ''},
    history: {state: null, replaceState() {}},
    localStorage: {getItem: key => (key in storage ? storage[key] : null), setItem: (key, value) => { storage[key] = String(value); }},
    fetch: fetchImpl,
    dispatchEvent() {},
    PSLShell: {setBusy: value => busy.push(value), awaitSport: sport => awaited.push(sport)},
    __PSL_INITIAL_SPORT__: 'football',
  };
  root.window = root;
  vm.runInNewContext(fs.readFileSync('public/app/competition-manager.js', 'utf8'), {window: root, CustomEvent: class CustomEvent {}, URL, URLSearchParams});
  return {manager: root.PSLCompetitionManager, elements, storage, busy, awaited};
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

const TWO_BASKETBALL = [
  {id: 'basketball:nba', sport: 'basketball', label: 'NBA', seasons: ['2026/27']},
  {id: 'basketball:euroleague', sport: 'basketball', label: 'EuroLeague', seasons: ['2025/26']},
];

function sportGates() {
  const gates = {};
  const fetchImpl = url => new Promise(resolve => { gates[new URL(url, 'http://localhost').searchParams.get('sport')] = resolve; });
  return {gates, fetchImpl};
}

test('a cached catalog is selectable while it revalidates and a choice made meanwhile is kept', async () => {
  const {gates, fetchImpl} = sportGates();
  const storage = {'psl-competitions:basketball': JSON.stringify(TWO_BASKETBALL)};
  const {manager, elements} = managerHarness({fetchImpl, storage});
  gates.football({ok: true, json: async () => ({competitions: FOOTBALL_CATALOG})});
  await new Promise(resolve => setImmediate(resolve));
  const pending = manager.load('basketball');
  assert.equal(elements['#competitionPicker'].disabled, false, 'cached choices can be picked at once');
  elements['#competitionPicker'].listeners.change({target: {value: 'basketball:euroleague'}});
  gates.basketball({ok: true, json: async () => ({competitions: TWO_BASKETBALL})});
  await pending;
  assert.equal(manager.state.competition, 'basketball:euroleague', 'the response does not overwrite the choice');
});

test('a sport change holds the page content busy until the app has switched sport', async () => {
  const {gates, fetchImpl} = sportGates();
  const {manager, awaited} = managerHarness({fetchImpl});
  gates.football({ok: true, json: async () => ({competitions: FOOTBALL_CATALOG})});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(awaited, [], 'the first load has no previous sport to leave');
  void manager.load('basketball');
  assert.deepEqual(awaited, ['basketball']);
  const shell = fs.readFileSync('public/shell.js', 'utf8');
  assert.match(shell, /pendingSport && state\.sport === pendingSport && SOURCE\[pendingSport\]\) releaseSport\(\)/);
  assert.match(fs.readFileSync('public/app/runtime.js', 'utf8'), /window\.PSLShell\?\.afterRender\(\)/);
  assert.doesNotMatch(shell, /setTimeout\(releaseSport/, 'the hold never ends on a timer alone');
  assert.match(shell, /ensureSportLoaded\(sport\)\.catch[\s\S]{0,260}showNotice\(/, 'a failed load ends the hold with an explicit notice');
});

test('a failed catalog request keeps the cached competitions and reports the error', async () => {
  const storage = {'psl-competitions:basketball': JSON.stringify(TWO_BASKETBALL)};
  const {manager, elements} = managerHarness({fetchImpl: async () => { throw new Error('offline'); }, storage});
  await manager.load('basketball');
  assert.match(elements['#competitionPicker'].innerHTML, /EuroLeague/);
  assert.equal(elements['#competitionPicker'].disabled, false);
  assert.equal(manager.state.error, 'offline');
});
