'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {scopeHeaders, scrollRegions, levelHeadings, focusKey} = require('../public/a11y');

// The smallest element the helper needs: attributes, closest, querySelector and scroll sizes.
function element(tag, {attributes = {}, inHead = false, scrollWidth = 100, clientWidth = 100, heading = null, noTable = false} = {}) {
  const map = new Map(Object.entries(attributes));
  return {
    tagName: tag.toUpperCase(), scrollWidth, clientWidth, scrollHeight: 50, clientHeight: 50,
    hasAttribute: name => map.has(name), getAttribute: name => map.get(name) ?? null,
    setAttribute: (name, value) => map.set(name, String(value)), removeAttribute: name => map.delete(name),
    closest: selector => (selector === 'thead' ? (inHead ? {} : null) : {querySelector: () => (heading === null ? null : {textContent: heading})}),
    querySelector: selector => (selector === 'table' && !noTable ? {} : null),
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
  const cards = element('div', {scrollWidth: 400, noTable: true});
  scrollRegions([cards]);
  assert.equal(cards.getAttribute('aria-label'), 'Data list', 'only a region holding a table is called one');
});

test('a region the page already named keeps that name, before and after it scrolls', () => {
  const strip = element('section', {attributes: {'aria-label': 'Season highlights'}, scrollWidth: 400});
  scrollRegions([strip]);
  assert.deepEqual([strip.getAttribute('tabindex'), strip.getAttribute('aria-label'), strip.getAttribute('role')], ['0', 'Season highlights', null]);
  strip.scrollWidth = 100;
  scrollRegions([strip]);
  assert.deepEqual([strip.hasAttribute('tabindex'), strip.getAttribute('aria-label')], [false, 'Season highlights']);
});

test('headings never skip a level, and a fixed level is removed once it is not needed', () => {
  const [title, card, sub, deeper] = ['h1', 'h3', 'h4', 'h2'].map(tag => element(tag));
  levelHeadings([title, card, sub, deeper]);
  assert.deepEqual([card, sub, deeper].map(item => item.getAttribute('aria-level')), ['2', '3', null]);
  const section = element('h2');
  levelHeadings([title, section, card]);
  assert.equal(card.getAttribute('aria-level'), null);
});

test('a redrawn sort or filter button can be found again, and other controls are left alone', () => {
  assert.equal(focusKey(element('button', {attributes: {'data-tk': 't_rpg'}}), value => value), '[data-tk="t_rpg"]');
  assert.equal(focusKey(element('button', {attributes: {'data-open': 'p1'}}), value => value), null);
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

// A new scrolling box must either be covered by the helper or be listed here as holding controls a keyboard reaches.
test('every box that scrolls can be scrolled from the keyboard', () => {
  const withControls = ['.prediction-sections', '.date-days', '.select-options', '.drawer-body', '.sidebar-nav', '.views-list', '.section-nav', '.more-sheet', '.spec-tabs', '.today-controls .seg', '.tableWrap[data-cards]>table.prediction-table>thead>tr'];
  const styles = path.join(__dirname, '..', 'public', 'styles');
  const css = fs.readdirSync(styles).map(name => fs.readFileSync(path.join(styles, name), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const scrolling = [...css.matchAll(/([^{}]+)\{[^{}]*overflow(?:-x|-y)?:\s*(?:auto|scroll)[^{}]*\}/g)].flatMap(match => match[1].split(',').map(selector => selector.trim()));
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'a11y.js'), 'utf8');
  const covered = source.match(/const SCROLLERS = '([^']+)'/)[1].split(',');
  assert.deepEqual([...new Set(scrolling)].filter(selector => !withControls.includes(selector) && !covered.includes(selector)), []);
});
