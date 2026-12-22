'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {filterOptions, shouldSearch, formatRangeLabel} = require('../public/controls');

test('filters dropdown options by label and value without losing the all option', () => {
  const options = [
    {value: 'ALL', label: 'All teams'},
    {value: 'ny', label: 'New York Knicks'},
    {value: 'mia', label: 'Miami Heat'},
  ];
  assert.deepEqual(filterOptions(options, 'new'), [options[0], options[1]]);
  assert.deepEqual(filterOptions(options, 'MIA'), [options[0], options[2]]);
  assert.deepEqual(filterOptions(options, ''), options);
});

test('search is enabled for marked controls or long option lists', () => {
  assert.equal(shouldSearch({searchable: true, optionCount: 2}), true);
  assert.equal(shouldSearch({searchable: false, optionCount: 12}), true);
  assert.equal(shouldSearch({searchable: false, optionCount: 6}), false);
});

test('range labels stay readable for empty, partial, and complete selections', () => {
  assert.equal(formatRangeLabel('', ''), 'Any date');
  assert.equal(formatRangeLabel('2026-11-01', ''), 'From 1 Nov 2026');
  assert.equal(formatRangeLabel('2026-11-01', '2026-11-26'), '1 Nov 2026 to 26 Nov 2026');
});

// A change handler rebuilds an open menu, so picking an option must close and refocus before announcing it.
test('picking an option keeps focus on the dropdown button', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'controls.js'), 'utf8');
  assert.match(source, /closeSelect\(state\);\s*state\.trigger\.focus\(\);\s*state\.select\.dispatchEvent/);
});
