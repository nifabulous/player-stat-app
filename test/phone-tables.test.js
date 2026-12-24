'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {labelCards, toggleMarkets, MAX_COLUMNS} = require('../public/phone-tables');

// The smallest table the helper reads: attributes, rows of cells, and class matching.
function node(extra = {}) {
  const map = new Map();
  return {colSpan: 1, textContent: '', querySelector: () => null, hasAttribute: name => map.has(name), getAttribute: name => map.get(name) ?? null,
    setAttribute: (name, value) => map.set(name, String(value)), removeAttribute: name => map.delete(name), ...extra};
}
const cell = (textContent, extra = {}) => node({tagName: 'TD', textContent, ...extra});
function table({headers, rows, classes = [], heat = false, foot = null}) {
  const wrap = node();
  const head = {cells: headers.map(header => (typeof header === 'string' ? cell(header, {tagName: 'TH'}) : header))};
  head.setAttribute = node().setAttribute;
  head.hasAttribute = () => false;
  const body = {rows: rows.map(cells => node({cells}))};
  return {...node(), wrap, head, body, closest: () => wrap, matches: selector => selector.split(',').some(one => classes.includes(one.slice(1))),
    querySelector: selector => (selector === '.perf-heat' && heat ? {} : null), tHead: {rows: [head]}, tBodies: [body], tFoot: foot && {rows: foot.map(cells => node({cells}))}};
}

test('each cell is labelled with its column, long values take a full row and roles are written out', () => {
  const rows = [[cell('24 Dec 2026'), cell('Golden State Warriors and a much longer note'), cell('101')]];
  const found = table({headers: ['Date', 'Home', 'Score ↓'], rows});
  assert.equal(labelCards(found), true);
  assert.equal(found.wrap.getAttribute('data-cards'), '');
  assert.deepEqual(rows[0].map(item => item.getAttribute('data-label')), ['Date', 'Home', 'Score']);
  assert.deepEqual(rows[0].map(item => item.hasAttribute('data-wide')), [false, true, false]);
  assert.deepEqual([found.getAttribute('role'), rows[0][0].getAttribute('role'), found.head.cells[0].getAttribute('role')], ['table', 'cell', 'columnheader']);
});

test('a spanning cell does not shift the labels after it, and footer rows are labelled too', () => {
  const rows = [[cell('Total', {colSpan: 2}), cell('12')]];
  const foot = [[cell('All'), cell('3'), cell('12')]];
  const found = table({headers: ['Team', 'Games', 'Points'], rows, foot});
  assert.equal(labelCards(found), true);
  assert.deepEqual(rows[0].map(item => item.getAttribute('data-label')), ['', 'Points']);
  assert.deepEqual(foot[0].map(item => [item.getAttribute('data-label'), item.getAttribute('role')]), [['Team', 'cell'], ['Games', 'cell'], ['Points', 'cell']]);
});

test('a header that sorts stays as a row of buttons, and a hidden header label is not repeated', () => {
  const sort = cell('Team ↑', {tagName: 'TH', querySelector: selector => (selector === 'button' ? {} : null)});
  const hidden = cell('Analysis', {tagName: 'TH', querySelector: selector => (selector === '.sr-only' ? {} : null)});
  const rows = [[cell('Heat'), cell('Open')]];
  const found = table({headers: [sort, hidden], rows});
  labelCards(found);
  assert.equal(found.wrap.getAttribute('data-cards'), 'sortable');
  assert.deepEqual([sort.hasAttribute('data-plain'), hidden.hasAttribute('data-plain')], [false, true]);
  assert.deepEqual(rows[0].map(item => item.getAttribute('data-label')), ['Team', '']);
});

test('tables that cards cannot hold keep scrolling', () => {
  const rows = [[cell('a')]];
  const many = Array.from({length: MAX_COLUMNS + 1}, (_, i) => `c${i}`);
  for (const options of [{headers: many, rows}, {headers: ['A'], rows, classes: ['history-table']}, {headers: ['A'], rows, classes: ['prediction-table']},
    {headers: ['A'], rows, heat: true}, {headers: [], rows}, {headers: ['A', 'B'], rows: [[cell('two rows', {rowSpan: 2}), cell('b')], [cell('c')]]}, {headers: ['A'], rows, foot: [[cell('f', {rowSpan: 2})]]}, {headers: [cell('Group', {tagName: 'TH', colSpan: 2})], rows}]) {
    const found = table(options);
    assert.equal(labelCards(found), false);
    assert.equal(found.wrap.hasAttribute('data-cards'), false);
  }
});

test('a wrapper stops being cards when its table no longer fits one', () => {
  const found = table({headers: ['A'], rows: [[cell('a')]]});
  labelCards(found);
  assert.equal(found.wrap.hasAttribute('data-cards'), true);
  const wide = table({headers: ['A'], rows: [[cell('a')]], classes: ['prediction-table']});
  wide.closest = () => found.wrap;
  assert.equal(labelCards(wide), false);
  assert.equal(found.wrap.hasAttribute('data-cards'), false);
});

// A forecast header: a sort button that carries its column's key, and the sort state on the cell.
const sortTh = (key, label, sort = 'none') => {
  const button = node({getAttribute: name => (name === 'data-pred-sort' ? key : null)});
  const th = cell(`${label} ↕`, {tagName: 'TH', querySelector: selector => (selector === 'button' || selector === '[data-pred-sort]' ? button : null)});
  th.setAttribute('aria-sort', sort);
  return th;
};

test('the forecast table gets cards despite its width, with the lesser markets set aside and the sorted one marked', () => {
  const keys = ['playerName', 'points', 'turnovers', 'blocks', 'personalFouls'];
  const headers = [...keys.map(key => sortTh(key, key, key === 'blocks' ? 'descending' : 'none')), ...Array.from({length: MAX_COLUMNS}, (_, i) => sortTh(`x${i}`, `x${i}`))];
  const rows = [headers.map((_, i) => cell(String(i)))];
  const found = table({headers, rows, classes: ['prediction-table']});
  assert.equal(labelCards(found), false, 'without its own layout the table is too wide for cards');
  found.setAttribute('data-cards-layout', 'forecast');
  assert.equal(labelCards(found), true);
  assert.deepEqual(rows[0].slice(0, 5).map(item => item.getAttribute('data-col')), keys);
  assert.deepEqual(rows[0].slice(0, 5).map(item => item.hasAttribute('data-more')), [false, false, true, true, true]);
  assert.deepEqual(rows[0].slice(0, 5).map(item => item.hasAttribute('data-sorted')), [false, false, false, true, false]);
  assert.equal(rows[0][1].getAttribute('data-label'), 'points');
});

test('"All markets" opens one card and closes it again', () => {
  const row = node();
  const button = node({textContent: 'All markets', closest: () => row});
  toggleMarkets(button);
  assert.deepEqual([row.hasAttribute('data-markets'), button.getAttribute('aria-expanded'), button.textContent], [true, 'true', 'Fewer markets']);
  toggleMarkets(button);
  assert.deepEqual([row.hasAttribute('data-markets'), button.getAttribute('aria-expanded'), button.textContent], [false, 'false', 'All markets']);
});

test('the forecasts table asks for its own layout and offers the other markets', () => {
  const panels = fs.readFileSync(path.join(__dirname, '..', 'public', 'app', 'prediction-panels.js'), 'utf8');
  assert.match(panels, /class="grid-table prediction-table" data-cards-layout="forecast"/);
  assert.match(panels, /data-forecast-more aria-expanded="false">All markets</);
});

test('a page change lays out only the tables it touched, and the full pass covers what is already there', () => {
  let searches = 0;
  const tables = [];
  const window = {document: {addEventListener: () => {}, querySelectorAll: () => { searches++; return tables; }}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'phone-tables.js'), 'utf8'), {window, WeakSet, Set});
  const rows = [[cell('a')]];
  const found = table({headers: ['A'], rows});
  const records = nodes => [{addedNodes: nodes}];
  const holder = {nodeType: 1, matches: () => false, querySelectorAll: () => [found], closest: () => null};
  window.PSLPhoneTables.apply(records([{nodeType: 3}, holder]));
  assert.equal(rows[0][0].getAttribute('data-label'), 'A');
  // A row added in place: its own node holds no table, and points back to the one it joined.
  const added = cell('b');
  const newRow = node({cells: [added], nodeType: 1, matches: () => false, querySelectorAll: () => [], closest: () => found});
  found.body.rows.push(newRow);
  window.PSLPhoneTables.apply(records([newRow]));
  assert.equal(added.getAttribute('data-label'), 'A');
  assert.equal(searches, 0, 'a page change never searches the whole document');
  const late = table({headers: ['B'], rows: [[cell('c')]]});
  tables.push(late);
  window.PSLPhoneTables.apply();
  assert.equal(late.body.rows[0].cells[0].getAttribute('data-label'), 'B');
});

test('the helper and its styles are served, loaded and run with the other page semantics', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  assert.match(read('public/index.html'), /phone-tables\.css[\s\S]*phone-tables\.js[\s\S]*a11y\.js/);
  assert.match(read('server/index.js'), /'phone-tables\.css'[\s\S]*'phone-tables\.js'/);
  assert.match(read('public/a11y.js'), /PSLPhoneTables\?\.apply\(\)/);
});
