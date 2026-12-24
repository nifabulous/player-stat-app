'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {scopeHeaders, scrollRegions, levelHeadings} = require('../public/a11y');

// The smallest element the helper needs: attributes, closest, querySelector and scroll sizes.
function element(tag, {attributes = {}, inHead = false, scrollWidth = 100, clientWidth = 100, heading = null} = {}) {
  const map = new Map(Object.entries(attributes));
  return {
    tagName: tag.toUpperCase(), scrollWidth, clientWidth, scrollHeight: 50, clientHeight: 50,
    hasAttribute: name => map.has(name), getAttribute: name => map.get(name) ?? null,
    setAttribute: (name, value) => map.set(name, String(value)), removeAttribute: name => map.delete(name),
    closest: selector => (selector === 'thead' ? (inHead ? {} : null) : {querySelector: () => (heading === null ? null : {textContent: heading})}),
  };
}

test('header cells get a column or row scope, and an existing one is kept', () => {
  const column = element('th', {inHead: true});
  const row = element('th');
  const set = element('th', {inHead: true, attributes: {scope: 'colgroup'}});
  scopeHeaders([column, row, set]);
  assert.deepEqual([column, row, set].map(cell => cell.getAttribute('scope')), ['col', 'row', 'colgroup']);
});

test('a table that scrolls becomes a named keyboard region, and stops being one when it fits', () => {
  const region = element('div', {scrollWidth: 400, heading: '  Running\n simulated profit '});
  scrollRegions([region]);
  assert.deepEqual([region.getAttribute('tabindex'), region.getAttribute('role'), region.getAttribute('aria-label')], ['0', 'region', 'Running simulated profit table']);
  region.scrollWidth = 100;
  scrollRegions([region]);
  assert.equal(region.hasAttribute('tabindex'), false);
  assert.equal(region.hasAttribute('role'), false);
});

test('a region that never scrolled is left alone, and one without a heading still has a name', () => {
  const fits = element('div', {attributes: {tabindex: '-1'}});
  const unnamed = element('div', {scrollWidth: 400});
  scrollRegions([fits, unnamed]);
  assert.equal(fits.getAttribute('tabindex'), '-1');
  assert.equal(unnamed.getAttribute('aria-label'), 'Data table');
});

test('headings never skip a level, and a fixed level is removed once it is not needed', () => {
  const [title, card, sub, deeper] = ['h1', 'h3', 'h4', 'h2'].map(tag => element(tag));
  levelHeadings([title, card, sub, deeper]);
  assert.deepEqual([card, sub, deeper].map(item => item.getAttribute('aria-level')), ['2', '3', null]);
  const section = element('h2');
  levelHeadings([title, section, card]);
  assert.equal(card.getAttribute('aria-level'), null);
});

test('the helper is served and loaded on the page', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  assert.match(read('public/index.html'), /<script src="\/a11y\.js" defer><\/script>/);
  assert.match(read('server/index.js'), /'a11y\.js'/);
});

test('a dropdown button is named by its label and its value', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'controls.js'), 'utf8');
  assert.match(source, /aria-label', option \? `\$\{label\}: \$\{option\.label\}` : label/);
});
