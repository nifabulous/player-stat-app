'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {listHistoricalDatasets} = require('../server/db');
const {listFootballMatchDatasets} = require('../server/football-matches');

function historyDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE historical_datasets (id INTEGER PRIMARY KEY, sport TEXT, source TEXT, competition TEXT,
    season TEXT, imported_at TEXT, data TEXT)`);
  return db;
}

test('a re-imported dataset shows its new counts, even though the listing is cached', () => {
  const db = historyDb();
  const first = JSON.stringify({history: {players: 3, matches: 2}, matches: [{id: 'a'}, {id: 'b'}]});
  db.prepare('INSERT INTO historical_datasets (id, sport, source, competition, season, imported_at, data) VALUES (1, ?, ?, ?, ?, ?, ?)')
    .run('football', 'fbref-pannadata', 'Premier League', '2024', '2025-01-01T00:00:00.000Z', first);
  assert.equal(listHistoricalDatasets(db, 'football')[0].matches, 2);
  assert.equal(listHistoricalDatasets(db, 'football')[0].matches, 2, 'an unchanged row is served from the cache');

  const second = JSON.stringify({history: {players: 5, matches: 9}, matches: [{id: 'a'}]});
  db.prepare('UPDATE historical_datasets SET imported_at = ?, data = ? WHERE id = 1').run('2025-02-01T00:00:00.000Z', second);
  const listed = listHistoricalDatasets(db, 'football')[0];
  assert.equal(listed.matches, 9);
  assert.equal(listed.players, 5);
  assert.equal(listed.importedAt, '2025-02-01T00:00:00.000Z');
});

test('football match counts follow a re-import too', () => {
  const db = historyDb();
  db.prepare('INSERT INTO historical_datasets (id, sport, source, competition, season, imported_at, data) VALUES (1, ?, ?, ?, ?, ?, ?)')
    .run('football', 'fbref-pannadata', 'Premier League', '2024', '2025-01-01T00:00:00.000Z', JSON.stringify({matches: [{id: 'a'}]}));
  assert.equal(listFootballMatchDatasets(db)[0].matchCount, 1);
  db.prepare('UPDATE historical_datasets SET imported_at = ?, data = ? WHERE id = 1')
    .run('2025-02-01T00:00:00.000Z', JSON.stringify({matches: [{id: 'a'}, {id: 'b'}, {id: 'c'}]}));
  assert.equal(listFootballMatchDatasets(db)[0].matchCount, 3);
});

test('a deleted dataset drops out of the cached listing', () => {
  const db = historyDb();
  db.prepare('INSERT INTO historical_datasets (id, sport, source, competition, season, imported_at, data) VALUES (1, ?, ?, ?, ?, ?, ?)')
    .run('basketball', 'hoopR-nba-stats', 'NBA', '2024/25', '2025-01-01T00:00:00.000Z', JSON.stringify({history: {players: 1, matches: 1}}));
  assert.equal(listHistoricalDatasets(db).length, 1);
  db.prepare('DELETE FROM historical_datasets WHERE id = 1').run();
  assert.deepEqual(listHistoricalDatasets(db), []);
});

test('a sport-filtered listing keeps the other sport cached', () => {
  const db = historyDb();
  const body = JSON.stringify({history: {players: 1, matches: 1}});
  const insert = db.prepare('INSERT INTO historical_datasets (id, sport, source, competition, season, imported_at, data) VALUES (?, ?, ?, ?, ?, ?, ?)');
  insert.run(1, 'football', 'fixture', 'League', '2024', '2025-01-01T00:00:00.000Z', body);
  insert.run(2, 'basketball', 'fixture', 'NBA', '2024', '2025-01-01T00:00:00.000Z', body);
  let bodyReads = 0;
  const spy = {prepare(sql) {
    const statement = db.prepare(sql);
    if (!/SELECT data FROM historical_datasets/.test(sql)) return statement;
    return {get: (...args) => { bodyReads++; return statement.get(...args); }};
  }};
  listHistoricalDatasets(spy);
  listHistoricalDatasets(spy, 'basketball');
  bodyReads = 0;
  listHistoricalDatasets(spy);
  assert.equal(bodyReads, 0, 'football bodies must not be re-parsed after a basketball-only listing');
});
