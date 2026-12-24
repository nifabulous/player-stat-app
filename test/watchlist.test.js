'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {normalizeList, unreadIds, changeFeed, MAX_PLAYERS} = require('../public/watchlist');
const Specialist = require('../public/app/specialist-model');
const {parseViewState, serializeViewState} = require('../public/view-state');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');
const change = (id, at, extra = {}) => ({id, at, kind: 'availability', from: null, to: 'out', comment: null, ...extra});
const LIST = [{id: 'a', name: 'Ann', addedAt: '2026-12-20T00:00:00.000Z'}, {id: 'b', name: 'Bo', addedAt: '2026-12-23T00:00:00.000Z'}];
const PLAYERS = [
  {playerId: 'a', name: 'Ann', changes: [change('a2', '2026-12-24T07:00:00.000Z'), change('a1', '2026-12-19T07:00:00.000Z')]},
  {playerId: 'b', name: 'Bo', changes: [change('b1', '2026-12-22T07:00:00.000Z')]},
  {playerId: 'gone', name: 'Gone', changes: [change('g1', '2026-12-24T09:00:00.000Z')]},
];

test('a stored list is repaired: bad ids, repeats and extra players are dropped', () => {
  const list = normalizeList([{id: 'a', name: 'Ann', addedAt: '2026-12-20T00:00:00.000Z'}, {id: 'a'}, {id: "x'y"}, null, {id: 5}, {id: 'b'}]);
  assert.deepEqual(list.map(entry => [entry.id, entry.name]), [['a', 'Ann'], ['b', 'Player']]);
  assert.ok(Number.isFinite(Date.parse(list[1].addedAt)));
  assert.deepEqual(normalizeList('nope'), []);
  assert.equal(normalizeList(Array.from({length: 80}, (_, i) => ({id: `p${i}`}))).length, MAX_PLAYERS);
});

test('unread changes are newer than the follow, not read yet, and only for followed players', () => {
  assert.deepEqual(unreadIds(PLAYERS, LIST, new Set()), ['a2']);
  assert.deepEqual(unreadIds(PLAYERS, LIST, new Set(['a2'])), []);
  assert.deepEqual(unreadIds(undefined, LIST, new Set()), []);
});

test('the feed is newest first and leaves out players who are no longer followed', () => {
  assert.deepEqual(changeFeed(PLAYERS, LIST).map(item => [item.id, item.playerName]), [['a2', 'Ann'], ['b1', 'Bo'], ['a1', 'Ann']]);
});

function view() {
  const context = {PSLSpecialistModel: Specialist, esc: value => String(value ?? '').replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`), state: {}, DATA: {basketball: []}, Date,
    document: {addEventListener: () => {}}, CSS: {escape: value => value}};
  vm.runInNewContext(`${read('app/watchlist-view.js')}; Object.assign(this, {text: watchChangeText, list: watchChangeList, row: watchRow, history: watchDrawerHistory});`, context);
  context.PSLWatchlist = {button: () => ''};
  return context;
}
const plain = html => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

test('changes read as plain sentences', () => {
  const {text} = view();
  const base = {agent: 'three-pm', matchup: 'Milwaukee Bucks @ Golden State Warriors', minutes: {from: 30, to: 33}, expected: {from: 2, to: 2.4}, probabilities: {}};
  assert.equal(plain(text({kind: 'availability', from: 'day-to-day', to: 'out'})), 'Out, was day to day');
  assert.equal(plain(text({kind: 'availability', from: 'out', to: null})), 'Not on the injury report, was out');
  assert.equal(plain(text({kind: 'availability', from: null, to: 'unknown'})), 'Status n/a, was not on the injury report');
  assert.equal(plain(text({...base, kind: 'projection', moved: ['minutes', 'expected', 'p2Plus']})), '3PM, Bucks at Warriors: expected 3PM 2.0 to 2.4 ▲, minutes 30.0 to 33.0 ▲');
  assert.equal(plain(text({...base, kind: 'projection', moved: ['p2Plus', 'p3Plus'], probabilities: {p2Plus: {from: 0.6, to: 0.56}, p3Plus: {from: 0.3, to: 0.41}}})), '3PM, Bucks at Warriors: chance of 3+ 30.0% to 41.0% ▲');
  assert.equal(plain(text({...base, agent: 'pf', kind: 'removed'})), 'No longer projected for Personal fouls, Bucks at Warriors');
});

test('names and comments from the data are escaped, and only new changes carry the label', () => {
  const {list} = view();
  const html = list([{...change('x', '2026-12-24T07:00:00.000Z', {comment: '<img src=x>'}), playerId: 'a', playerName: '<b>Ann</b>'}, {...change('y', '2026-12-23T07:00:00.000Z'), playerId: 'a', playerName: 'Ann'}], new Set(['x']));
  assert.doesNotMatch(html, /<img|<b>Ann/);
  assert.equal((html.match(/>New</g) || []).length, 1);
  assert.match(html, /24 Dec, 08:00/, 'times are in Lagos time');
});

test('a projection shows only for a game that has not started', () => {
  const {row} = view();
  const point = (expected, minutes) => ({at: '2026-12-24T07:00:00.000Z', minutes, expected, probabilities: {}});
  const player = tipOff => ({playerId: 'a', name: 'Ann', team: 'Golden State Warriors', availability: null, nextGame: null, changes: [],
    games: {'three-pm': [{matchup: 'A @ B', scheduledAt: tipOff, points: [point(2, 30), point(2.4, 30)]}], pf: []}});
  const cells = tipOff => plain(row(LIST[0], player(tipOff), new Set()).replace(/<\/td>/g, ' ; '));
  assert.match(cells(new Date(Date.now() + 3_600_000).toISOString()), /; 30\.0 ; 2\.4was 2\.0 ; n\/a ;/);
  assert.match(cells(new Date(Date.now() - 3_600_000).toISOString()), /; n\/a ; n\/a ; n\/a ;/);
  assert.match(plain(row(LIST[0], null, new Set())), /No NBA record/);
});

test('the watchlist view is part of the URL, and its filter follows the list', () => {
  assert.equal(parseViewState('?sport=basketball&view=watchlist').view, 'watchlist');
  assert.match(serializeViewState({sport: 'basketball', view: 'watchlist'}), /view=watchlist/);
  const rows = Specialist.normalizeRows('three-pm', {projections: [{gameId: 'g', playerId: 'a', playerName: 'Ann'}, {gameId: 'g', playerId: 'c', playerName: 'Cy'}]}, new Set(['a']));
  assert.deepEqual(Specialist.applyView(rows, {filter: 'watch'}).map(item => item.playerId), ['a']);
  assert.equal(Specialist.filterCounts('three-pm', rows).watch, 1);
});

// A minimal page: enough to prove when the store asks the server and what it counts.
test('no request is made for an empty list, and reading the page clears the count', async () => {
  const stored = {};
  const calls = [];
  const events = [];
  const window = {
    document: {addEventListener: () => {}, dispatchEvent: event => events.push(event.detail.reason), querySelectorAll: () => [], hidden: false},
    localStorage: {getItem: key => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; }},
    CustomEvent: class { constructor(type, init) { this.detail = init.detail; } },
    addEventListener: () => {}, setTimeout: () => {}, setInterval: () => {},
    fetch: async url => { calls.push(url); return {ok: true, json: async () => ({players: [{playerId: 'a', name: 'Ann', changes: [change('new', '2099-01-01T00:00:00.000Z')]}]})}; },
  };
  const context = {window, state: {sport: 'basketball', competition: null, dataset: {basketball: 'live'}}, URLSearchParams, Date};
  vm.runInNewContext(read('watchlist.js'), context);
  const store = window.PSLWatchlist;
  await store.refresh({now: true});
  assert.deepEqual(calls, []);
  store.toggle('a', 'Ann');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.match(calls[0], /players=a/);
  await store.refresh();
  assert.equal(calls.length, 1, 'a recent answer is reused');
  assert.equal(store.unread().length, 1);
  store.markRead();
  assert.equal(store.unread().length, 0);
  assert.deepEqual(JSON.parse(stored['psl-watchlist-read']), ['new']);
  assert.ok(events.includes('read'));
  context.state.sport = 'football';
  await store.refresh({force: true});
  assert.equal(calls.length, 1, 'nothing is requested outside the live NBA season');
  store.toggle('a', 'Ann');
  assert.equal(store.list().length, 0);
});
