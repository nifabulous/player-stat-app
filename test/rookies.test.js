'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb, replaceHistoricalDataset} = require('../server/db');
const {classifyRookies, normalizePlayerName} = require('../server/rookies');
const {toDataset} = require('../server/dataset');

test('normalizes accents, punctuation, and suffixes for cross-season identity matching', () => {
  assert.equal(normalizePlayerName("José O'Neal Jr."), 'jose oneal');
  assert.equal(normalizePlayerName('Jose Oneal'), 'jose oneal');
});

test('classifies current players from earlier NBA seasons and keeps missing history unknown', () => {
  const db = openDb(':memory:');
  replaceHistoricalDataset(db, {
    sport: 'basketball', source: 'fixture', competition: 'NBA', season: '2025/26', importedAt: '2026-11-20T00:00:00.000Z',
    data: {history: {players: 1, matches: 1}, dataset: {players: [{name: 'Returning Player'}]}, matches: []},
  });
  const raw = {
    sport: 'basketball', meta: {season: '2026/27'}, players: [
      {id: 'returning', name: 'Returning Player'}, {id: 'new', name: 'New Player'},
    ], teams: [], splits: [],
  };
  const statuses = classifyRookies(db, raw);
  assert.equal(statuses.get('returning').rookie, false);
  assert.equal(statuses.get('new').rookie, true);
  assert.equal(statuses.get('new').rookieSource, 'historical-nba-seasons');
  db.close();
});

test('carries rookie metadata into the dataset payload', () => {
  const data = toDataset({
    sport: 'basketball', meta: {source: 'fixture', season: '2026/27'},
    teams: [{id: 'team', name: 'Team', games: 1}],
    players: [{id: 'new', name: 'New Player', teamId: 'team', pos: 'PG', age: 20, form: null, trend: null, trendName: null}],
    splits: [],
  }, {rookieByPlayerId: new Map([['new', {rookie: true, rookieSource: 'fixture'}]])});
  assert.equal(data.players[0].rookie, true);
  assert.equal(data.players[0].rookieSource, 'fixture');
});

test('a warm rookie lookup reads only row identities, not the multi-megabyte dataset bodies', () => {
  const db = openDb(':memory:');
  replaceHistoricalDataset(db, {
    sport: 'basketball', source: 'fixture', competition: 'NBA', season: '2025/26', importedAt: '2026-11-20T00:00:00.000Z',
    data: {history: {players: 1, matches: 1}, dataset: {players: [{name: 'Returning Player'}]}, matches: []},
  });
  const raw = {sport: 'basketball', meta: {season: '2026/27'}, players: [{id: 'returning', name: 'Returning Player'}], teams: [], splits: []};
  const statements = [];
  const spy = {prepare(sql) { statements.push(sql); return db.prepare(sql); }};
  classifyRookies(spy, raw);
  statements.length = 0;
  const warm = classifyRookies(spy, raw);
  assert.equal(warm.get('returning').rookie, false);
  assert.ok(statements.length > 0, 'the warm call still checks which rows are current');
  assert.ok(statements.every(sql => !/\bdata\b/.test(sql.replace(/historical_datasets/g, ''))), `warm call must not select the data column: ${statements.join(' | ')}`);
  db.close();
});

test('a re-imported prior season invalidates the cached rookie names', () => {
  const db = openDb(':memory:');
  const put = (name, importedAt) => replaceHistoricalDataset(db, {
    sport: 'basketball', source: 'fixture', competition: 'NBA', season: '2025/26', importedAt,
    data: {history: {players: 1, matches: 1}, dataset: {players: [{name}]}, matches: []},
  });
  const raw = {sport: 'basketball', meta: {season: '2026/27'}, players: [{id: 'p', name: 'Late Addition'}], teams: [], splits: []};
  put('Someone Else', '2026-11-20T00:00:00.000Z');
  assert.equal(classifyRookies(db, raw).get('p').rookie, true);
  put('Late Addition', '2026-11-21T00:00:00.000Z');
  assert.equal(classifyRookies(db, raw).get('p').rookie, false);
  db.close();
});

test('a player listed under a legal name is not a rookie when a provider alias played last season', () => {
  const {putPlayerAlias} = require('../server/canonical-store');
  const db = openDb(':memory:');
  replaceHistoricalDataset(db, {
    sport: 'basketball', source: 'hoopR-nba-stats', competition: 'NBA', season: '2025/26', importedAt: '2026-11-20T00:00:00.000Z',
    data: {history: {players: 2, matches: 1}, dataset: {players: [{name: 'Ace Bailey'}, {name: 'Bobby Portis Jr.'}]}, matches: []},
  });
  db.exec(`INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
    ('bailey', 'basketball', 'Airious Bailey', NULL, '2026-11-01T00:00:00.000Z'),
    ('portis', 'basketball', 'Bobby Portis', NULL, '2026-11-01T00:00:00.000Z'),
    ('flagg', 'basketball', 'Brand New', NULL, '2026-11-01T00:00:00.000Z');`);
  putPlayerAlias(db, {provider: 'espn-schedule', providerPlayerId: '4711', season: '2026/27', canonicalPlayerId: 'bailey', providerName: 'Ace Bailey', canonicalTeamId: null, resolution: 'reviewed', confidence: 1});
  const raw = {sport: 'basketball', meta: {season: '2026/27'}, players: [
    {id: 'bailey', name: 'Airious Bailey'}, {id: 'portis', name: 'Bobby Portis'}, {id: 'flagg', name: 'Brand New'},
  ], teams: [], splits: []};
  const statuses = classifyRookies(db, raw);
  assert.equal(statuses.get('bailey').rookie, false, 'ESPN calls him Ace Bailey, who played in 2025/26');
  assert.equal(statuses.get('portis').rookie, false, 'hoopR lists Bobby Portis Jr.');
  assert.equal(statuses.get('flagg').rookie, true);
  db.close();
});
