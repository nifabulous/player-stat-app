'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'app', 'player-drawer.js'), 'utf8');

// Loads the drawer's open, close and history functions with the rendering and loading stubbed out.
function harness(search = '?view=players') {
  const location = {search};
  const calls = [];
  const element = {hidden: true, innerHTML: '', setAttribute() {}, querySelector: () => null, contains: () => false};
  const context = {
    URLSearchParams,
    state: {},
    location,
    window: {location, history: {back: () => calls.push('back')}, matchMedia: () => ({matches: false})},
    document: {getElementById: id => (id === 'playerDrawer' ? element : {inert: false, focus() {}}), contains: () => false, addEventListener() {}, createElement: () => element, body: {appendChild() {}}},
    syncViewUrl: ({mode}) => {
      calls.push(`sync:${mode}`);
      const params = new URLSearchParams(location.search);
      if (context.state.drawerPlayer) params.set('drawer', context.state.drawerPlayer); else params.delete('drawer');
      location.search = `?${params}`;
    },
  };
  const start = source.indexOf('const DRAWER = {');
  const end = source.indexOf('const drawerSeason');
  const openStart = source.indexOf('/* ---- Open and close ---- */');
  const openEnd = source.indexOf("if (typeof document !== 'undefined' && !DRAWER.bound)");
  const stubs = 'function drawerEnsureHost(){ return document.getElementById("playerDrawer"); } function drawerHost(){ return document.getElementById("playerDrawer"); } function drawerPhone(){ return false; } function drawerLoad(){ DRAWER.sections = {x: 1}; } function drawerRender(){}';
  vm.runInNewContext(`${source.slice(start, end)}\n${stubs}\n${source.slice(openStart, openEnd)}; this.api = {open: drawerOpen, close: drawerClose, dismiss: drawerDismiss, popstate: drawerPopstate, DRAWER};`, context);
  return {context, api: context.api, calls, location, element};
}

test('opening pushes one history entry and closing goes back without rebuilding the page', () => {
  const {api, calls, location, element} = harness();
  api.open('p1');
  assert.deepEqual(calls, ['sync:push']);
  assert.match(location.search, /drawer=p1/);
  api.close();
  assert.deepEqual(calls, ['sync:push', 'back']);
  assert.equal(element.hidden, true);
  location.search = '?view=players';
  assert.equal(api.popstate(), true, 'the pop caused by closing is swallowed, so the page is not rebuilt');
});

test('switching players replaces the entry instead of stacking', () => {
  const {api, calls} = harness();
  api.open('p1');
  api.open('p2');
  assert.deepEqual(calls, ['sync:push', 'sync:replace']);
});

test('Back and Forward that only toggle the drawer are handled without a page restore', () => {
  const {api, location, element, context} = harness();
  api.open('p1');
  location.search = '?view=players';
  assert.equal(api.popstate(), true);
  assert.equal(element.hidden, true);
  assert.equal(context.state.drawerPlayer, null);
  location.search = '?view=players&drawer=p1';
  assert.equal(api.popstate(), true, 'Forward reopens it');
  assert.equal(element.hidden, false);
});

test('after moving to another page, Back is a normal page restore', () => {
  const {api, location} = harness();
  api.open('p1');
  api.dismiss();
  location.search = '?view=players';
  assert.equal(api.popstate(), false, 'the page behind must be rebuilt');
  location.search = '?view=players&drawer=p1';
  assert.equal(api.popstate(), false);
});

test('a popped entry for a different page always restores the page', () => {
  const {api, location} = harness();
  api.open('p1');
  location.search = '?view=teams';
  assert.equal(api.popstate(), false);
});

test('a drawer opened from a link closes by rewriting the URL, not by going back', () => {
  const {api, calls} = harness('?view=players&drawer=p1');
  api.open('p1', {push: false});
  api.close();
  assert.deepEqual(calls, ['sync:replace']);
});

test('the next game line never claims there is no game while the data is still loading', () => {
  const start = source.indexOf('function drawerNextGame');
  const end = source.indexOf('function drawerProjectionBlock');
  const context = {PSLSpecialistModel: {timeWat: () => '02:00'}, esc: value => String(value), drawerProjection: () => null, drawerPlayer: () => ({team: 'Home'}), DRAWER: {sections: {}}};
  vm.runInNewContext(`${source.slice(start, end)}; this.next = drawerNextGame;`, context);
  assert.match(context.next(), /Loading next game/);
  context.DRAWER.sections = {games: {status: 'ready', data: {}}};
  assert.match(context.next(), /Loading next game/, 'still waiting on the projections');
  context.DRAWER.sections = {games: {status: 'ready', data: {}}, three: {status: 'error'}};
  assert.match(context.next(), /No upcoming game on record/);
  context.DRAWER.sections = {games: {status: 'ready', data: {teamSchedule: {upcoming: [{scheduledAt: '2026-12-22T01:00:00.000Z', awayTeam: 'Home', homeTeam: 'Rival'}]}}}, three: {status: 'ready', data: {}}};
  assert.match(context.next(), /at Rival, 22 Dec, 02:00 WAT/);
});

test('a closed drawer is not displayed, whatever its layout rules say', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles', 'drawer.css'), 'utf8');
  assert.match(css, /\.drawer\[hidden\]\{display:none\}/);
});

test('a projection written at or after tip-off is never shown for that game', () => {
  const start = source.indexOf('function drawerUpcoming');
  const end = source.indexOf('function drawerLoad');
  const context = {};
  vm.runInNewContext(`${source.slice(start, end)}; this.upcoming = drawerUpcoming;`, context);
  const tip = new Date(Date.now() + 3600000).toISOString();
  const row = {playerId: 'p', scheduledAt: tip};
  const before = new Date(Date.now() - 3600000).toISOString();
  const after = new Date(Date.parse(tip) + 60000).toISOString();
  const report = extra => ({result: {projections: [row], asOf: before}, completedAt: before, ...extra});
  assert.equal(context.upcoming(report({}), 'p'), row);
  assert.equal(context.upcoming(report({completedAt: after}), 'p'), null, 'finished after tip-off');
  assert.equal(context.upcoming({result: {projections: [row], asOf: after}}, 'p'), null, 'data taken after tip-off');
  assert.equal(context.upcoming({result: {projections: [row]}}, 'p'), null, 'no timing means it cannot be shown to be pregame');
  assert.equal(context.upcoming(report({}), 'other'), null);
});

test('a report without a usable status is never described as available', () => {
  const start = source.indexOf('function drawerAvailabilityBlock');
  const end = source.indexOf('function drawerFormBlock');
  const badge = status => (status === 'out' ? {label: 'Out', tone: 'bad'} : null);
  const context = {PSLSpecialistModel: {availabilityBadge: badge, timeWat: () => '02:00', ageText: () => '1h ago'}, esc: value => String(value), drawerBlock: (title, body) => body, drawerGuard: (names, render) => render(), drawerStatus: () => context.current};
  vm.runInNewContext(`${source.slice(start, end)}; this.block = drawerAvailabilityBlock;`, context);
  const report = {shortComment: 'Ankle', source: 'espn'};
  context.current = {status: null, report};
  assert.match(context.block(), /Status n\/a/);
  assert.doesNotMatch(context.block(), /Available/);
  context.current = {status: 'available', report};
  assert.match(context.block(), /Available/);
  context.current = {status: 'out', report};
  assert.match(context.block(), /Out/);
  context.current = {status: null, report: null};
  assert.match(context.block(), /No injury report on file/);
});

test('the personal fouls section shows loading and error states instead of vanishing', () => {
  const start = source.indexOf('function drawerFoulsBlock');
  const end = source.indexOf('function drawerRender');
  const context = {DRAWER: {sections: {}, playerId: 'p'}, drawerBlock: (title, body) => `${title}:${body}`, drawerGuard: names => (context.DRAWER.sections[names[0]]?.status === 'error' ? 'error-state' : 'loading-state'), drawerUpcoming: () => null, PSLSpecialistModel: {}};
  vm.runInNewContext(`${source.slice(start, end)}; this.fouls = drawerFoulsBlock;`, context);
  assert.equal(context.fouls(), 'Personal fouls:loading-state');
  context.DRAWER.sections = {pf: {status: 'error'}};
  assert.equal(context.fouls(), 'Personal fouls:error-state');
  context.DRAWER.sections = {pf: {status: 'ready', data: {}}};
  assert.equal(context.fouls(), '', 'ready with no upcoming projection stays out of the way');
});

test('a move elsewhere while the drawer module loads cancels the pending open', async () => {
  const shell = fs.readFileSync(path.join(__dirname, '..', 'public', 'shell.js'), 'utf8');
  const start = shell.indexOf('  // The drawer module loads on first use');
  const end = shell.indexOf('  async function go(destinationId');
  const opened = [];
  const pending = [];
  const release = () => pending.splice(0).forEach(resolve => resolve());
  const root = {PSLModuleLoader: {loadAppModule: () => new Promise(resolve => pending.push(resolve))}, PSLDrawer: {open: id => opened.push(id), dismiss: () => {}}};
  const context = {root};
  vm.runInNewContext(`${shell.slice(start, end)}; this.api = {openPlayer, dismissPlayer};`, context);
  const stale = context.api.openPlayer('a');
  context.api.dismissPlayer();
  release();
  await stale;
  assert.deepEqual(opened, [], 'the player is not opened over the page the user moved to');
  const first = context.api.openPlayer('b');
  const second = context.api.openPlayer('c');
  release();
  await Promise.all([first, second]);
  assert.deepEqual(opened, ['c'], 'only the latest request opens');
});

test('a known available status without a report is stated, not replaced by no report', () => {
  const start = source.indexOf('function drawerAvailabilityBlock');
  const end = source.indexOf('function drawerFormBlock');
  const context = {PSLSpecialistModel: {availabilityBadge: () => null}, esc: value => String(value), drawerBlock: (title, body) => body, drawerGuard: (names, render) => render(), drawerStatus: () => ({status: 'available', report: null})};
  vm.runInNewContext(`${source.slice(start, end)}; this.block = drawerAvailabilityBlock;`, context);
  assert.match(context.block(), /Available/);
  assert.doesNotMatch(context.block(), /No injury report/);
});
