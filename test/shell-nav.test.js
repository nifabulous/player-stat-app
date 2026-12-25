'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Nav = require('../public/shell-nav');
const {parseViewState} = require('../public/view-state');

const NBA = Nav.capabilities({sport: 'basketball', competition: null, matchAvailable: true, pfRegistered: true});
const FOOTBALL = Nav.capabilities({sport: 'football', matchAvailable: true});

const VIEWS = ['players', 'player', 'teams', 'leaders', 'compare', 'history', 'match', 'health', 'today', 'watchlist'];
const PREDICTION_SECTIONS = ['today', 'forecasts', 'accuracy', 'health', 'streaks'];
const STAT_SPECIALISTS = ['points', 'rebounds', 'assists', 'steals', 'blocks', 'turnovers'];
const INSIGHTS_SECTIONS = ['overview', 'activity', 'research', 'predictions', 'performance', 'postgame', 'strategy', 'three-pm', 'pf', 'analyst', ...STAT_SPECIALISTS];

const ids = model => model.flatMap(group => group.destinations.map(destination => destination.id));
const sectionIds = (model, id) => model.flatMap(group => group.destinations).find(destination => destination.id === id)?.sections.map(section => section.id) || [];

test('every legacy basketball view and section resolves to an available destination and round-trips', () => {
  const states = [
    ...VIEWS.map(view => ({view})),
    ...PREDICTION_SECTIONS.map(predictionSection => ({view: 'predictions', predictionSection})),
    ...INSIGHTS_SECTIONS.map(insightsSection => ({view: 'insights', insightsSection})),
  ];
  for (const state of states) {
    const resolved = Nav.resolve({...state, sport: 'basketball'}, NBA);
    assert.ok(resolved.destination, `${JSON.stringify(state)} has a destination`);
    assert.equal(resolved.available, true, `${JSON.stringify(state)} is available`);
    const target = Nav.targetFor(resolved.destination, resolved.section, NBA);
    const effectiveView = state.view === 'player' ? 'players' : state.view;
    assert.equal(target.view, effectiveView, JSON.stringify(state));
    if (state.predictionSection && target.predictionSection) assert.equal(target.predictionSection, state.predictionSection);
    if (state.insightsSection && target.insightsSection) assert.equal(target.insightsSection, state.insightsSection);
  }
});

test('the legacy section ids used above are the ones the URL parser accepts', () => {
  for (const id of PREDICTION_SECTIONS) assert.equal(parseViewState(`?psec=${id}`).predictionSection, id);
  for (const id of INSIGHTS_SECTIONS) assert.equal(parseViewState(`?isec=${id}`).insightsSection, id);
});

test('the two Predictions entry points become one destination with Agent Decisions preserved', () => {
  const model = Nav.navModel(NBA);
  assert.equal(ids(model).filter(id => id === 'predictions').length, 1);
  assert.deepEqual(sectionIds(model, 'predictions'), ['forecasts', 'agent-decisions', 'streaks']);
  assert.deepEqual(Nav.targetFor('predictions', 'agent-decisions', NBA), {destination: 'predictions', section: 'agent-decisions', view: 'insights', insightsSection: 'predictions'});
});

test('navigation is grouped into Workspace, Intelligence and Administration', () => {
  const model = Nav.navModel(NBA);
  assert.deepEqual(model.map(group => group.label), ['Workspace', 'Intelligence', 'Administration']);
  assert.deepEqual(ids(model), ['today', 'watchlist', 'matches', 'players', 'teams', 'predictions', 'specialists', 'performance', 'research', 'system']);
});

test('football reaches its views and never sees basketball-only destinations', () => {
  const model = Nav.navModel(FOOTBALL);
  assert.deepEqual(ids(model), ['matches', 'players', 'teams', 'predictions', 'system']);
  assert.deepEqual(sectionIds(model, 'predictions'), ['football-forecasts']);
  assert.deepEqual(sectionIds(model, 'system'), ['data-health']);
  for (const view of ['players', 'teams', 'leaders', 'compare', 'history', 'match', 'health', 'predictions']) {
    assert.equal(Nav.resolve({view, sport: 'football', predictionSection: 'today'}, FOOTBALL).available, true, view);
  }
  assert.equal(Nav.resolve({view: 'insights', insightsSection: 'three-pm', sport: 'football'}, FOOTBALL).available, false);
});

test('specialists are NBA only: EuroLeague and WNBA hide them, the live default and NBA show them', () => {
  const caps = competition => Nav.capabilities({sport: 'basketball', competition, matchAvailable: true, pfRegistered: true});
  for (const competition of [null, undefined, '', 'basketball:nba']) assert.ok(ids(Nav.navModel(caps(competition))).includes('specialists'), String(competition));
  for (const competition of ['basketball:euroleague', 'basketball:wnba']) {
    const model = Nav.navModel(caps(competition));
    assert.ok(!ids(model).includes('specialists'), competition);
    assert.ok(!ids(model).includes('watchlist'), 'the watchlist follows NBA runs and injury reports');
    assert.ok(ids(model).includes('research'), 'agent sections keep today\'s reach');
    assert.equal(Nav.resolve({view: 'insights', insightsSection: 'three-pm', sport: 'basketball'}, caps(competition)).available, false);
  }
});

test('Personal Fouls appears only once the PF control is on the page', () => {
  const without = Nav.capabilities({sport: 'basketball', competition: null, matchAvailable: true, pfRegistered: false});
  assert.deepEqual(sectionIds(Nav.navModel(without), 'specialists'), ['three-pm', ...STAT_SPECIALISTS]);
  assert.deepEqual(sectionIds(Nav.navModel(NBA), 'specialists'), ['three-pm', ...STAT_SPECIALISTS, 'pf']);
});

test('all eight specialists have a named section, and the server knows each of the six stat sections', () => {
  const {listSupportedStats, BASKETBALL_STAT_SPECS} = require('../server/agents/basketball-stat-specs');
  assert.deepEqual(STAT_SPECIALISTS, listSupportedStats(), 'the section id is the stat the API takes');
  const sections = Nav.navModel(NBA).flatMap(group => group.destinations).find(item => item.id === 'specialists').sections;
  assert.deepEqual(sections.map(section => section.label), ['3PM', 'Points', 'Rebounds', 'Assists', 'Steals', 'Blocks', 'Turnovers', 'Personal Fouls']);
  for (const stat of STAT_SPECIALISTS) {
    assert.equal(sections.find(section => section.id === stat).label, BASKETBALL_STAT_SPECS[stat].label);
    assert.deepEqual(Nav.targetFor('specialists', stat, NBA), {destination: 'specialists', section: stat, view: 'insights', insightsSection: stat});
    const euroleague = Nav.capabilities({sport: 'basketball', competition: 'basketball:euroleague', matchAvailable: true, pfRegistered: true});
    assert.equal(Nav.resolve({view: 'insights', insightsSection: stat, sport: 'basketball'}, euroleague).available, false, 'the models are NBA only');
  }
});

test('Matches follows the existing availability rule', () => {
  const caps = Nav.capabilities({sport: 'basketball', competition: null, matchAvailable: false});
  assert.ok(!ids(Nav.navModel(caps)).includes('matches'));
});

test('no destination is ever empty and targetFor falls back to the first open section', () => {
  for (const caps of [NBA, FOOTBALL]) {
    for (const group of Nav.navModel(caps)) for (const destination of group.destinations) assert.ok(destination.sections.length > 0, destination.id);
  }
  assert.equal(Nav.targetFor('specialists', 'pf', Nav.capabilities({sport: 'basketball', competition: null, pfRegistered: false})).section, 'three-pm');
  assert.equal(Nav.targetFor('specialists', 'three-pm', FOOTBALL), null);
  assert.equal(Nav.targetFor('nope', 'x', NBA), null);
});

test('the phone bar fills four slots from the available destinations and keeps Specialists first in More', () => {
  const basketball = Nav.phoneBar(Nav.navModel(NBA));
  assert.deepEqual(basketball.bar, ['today', 'matches', 'players', 'predictions']);
  assert.deepEqual(basketball.more, ['specialists', 'watchlist', 'teams', 'performance', 'research', 'system']);
  const football = Nav.phoneBar(Nav.navModel(FOOTBALL));
  assert.deepEqual(football.bar, ['matches', 'players', 'predictions', 'teams']);
  assert.deepEqual(football.more, ['system']);
});

test('labels use plain copy', () => {
  const text = JSON.stringify(Nav.DESTINATIONS);
  assert.doesNotMatch(text, /[·–—]/);
  assert.doesNotMatch(text, /unknown/i);
});

test('Today has an Overview and keeps the legacy slate reachable, for basketball only', () => {
  assert.deepEqual(sectionIds(Nav.navModel(NBA), 'today'), ['overview', 'slate']);
  assert.deepEqual(Nav.targetFor('today', 'overview', NBA), {destination: 'today', section: 'overview', view: 'today'});
  assert.equal(Nav.resolve({view: 'predictions', predictionSection: 'today', sport: 'basketball'}, NBA).section, 'slate');
  assert.ok(!ids(Nav.navModel(FOOTBALL)).includes('today'));
  assert.equal(Nav.resolve({view: 'today', sport: 'football'}, FOOTBALL).available, false);
});
