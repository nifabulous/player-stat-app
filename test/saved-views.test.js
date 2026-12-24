'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {MAX_VIEWS, cleanQuery, normalizeViews, saveView} = require('../public/saved-views');
const {parseViewState, serializeViewState} = require('../public/view-state');
const Specialist = require('../public/app/specialist-model');

test('a saved query leaves out the open panel and a player the page does not use', () => {
  assert.equal(cleanQuery('view=performance&sport=basketball&player=p1&drawer=p2&rmarket=threes'), 'rmarket=threes&sport=basketball&view=performance');
  assert.equal(cleanQuery('view=player&player=p1'), 'player=p1&view=player');
  assert.equal(cleanQuery('sport=basketball&view=today'), cleanQuery('view=today&sport=basketball'), 'key order does not matter');
});

test('saving the same view again renames it, and names are tidied', () => {
  let views = saveView([], '  My   threes ', 'view=performance&rmarket=threes');
  views = saveView(views, 'Second', 'view=today');
  assert.deepEqual(views.map(view => view.name), ['My threes', 'Second']);
  views = saveView(views, 'Threes', 'rmarket=threes&view=performance&drawer=x');
  assert.deepEqual(views.map(view => view.name), ['Threes', 'Second']);
  assert.equal(saveView(views, '   ', 'view=teams'), views, 'a view needs a name');
  assert.equal(saveView(views, 'Long', `view=teams&q=${'x'.repeat(2001)}`), views, 'a query that could not be read back is refused');
});

test('a stored list is repaired', () => {
  assert.deepEqual(normalizeViews([{name: 'A', query: 'view=today'}, {name: 'B', query: 'view=today'}, {name: '', query: 'view=teams'}, {name: 'C'}, null, 4]), [{name: 'A', query: 'view=today'}]);
  assert.deepEqual(normalizeViews({}), []);
  assert.equal(normalizeViews(Array.from({length: 60}, (_, i) => ({name: `v${i}`, query: `view=today&q=${i}`}))).length, MAX_VIEWS);
});

const specialist = extra => ({sport: 'basketball', view: 'insights', insightsSection: 'three-pm', ...extra});

test('the specialist filter, search and sort round-trip through the URL', () => {
  const specFilters = {filter: 'watch', query: 'Bucks & co', sort: 'p3', dir: 'asc'};
  const search = `?${serializeViewState(specialist({specFilters}))}`;
  assert.deepEqual(parseViewState(search).specFilters, specFilters);
  assert.doesNotMatch(serializeViewState(specialist({specFilters: {}})), /sfil|sq=|ssort|sdir/);
  assert.doesNotMatch(serializeViewState(specialist({specFilters, specialistSection: 'changes'})), /sfil/, 'only the projections table uses them');
  assert.doesNotMatch(serializeViewState({sport: 'basketball', view: 'today', specFilters}), /sfil/);
  assert.equal(parseViewState('?sfil=<b>&ssort=DROP&sdir=up').specFilters, undefined);
});

test('names from a URL that the specialist does not have fall back to the default', () => {
  assert.deepEqual(Specialist.normalizeView('three-pm', {filter: 'low', sort: 'p6', dir: 'x'}), {filter: 'all', query: '', sort: 'expected', dir: 'desc'});
  assert.deepEqual(Specialist.normalizeView('pf', {filter: 'low', sort: 'p6', dir: 'asc'}), {filter: 'low', query: '', sort: 'p6', dir: 'asc'});
  assert.deepEqual(Specialist.viewDifferences({filter: 'all', query: 'curry', sort: 'expected', dir: 'desc', expanded: new Set()}), {query: 'curry'});
});
