'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importMarketLines} = require('../server/market-lines');
const {pruneRepeatedLines} = require('../server/market-line-repeats');

const TIP = '2026-11-28T20:00:00.000Z';
const at = (hour, minute = 0) => `2026-11-28T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;

function fixture() {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('h', 'basketball', 'NBA', 'Home', 1), ('a', 'basketball', 'NBA', 'Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('p', 'basketball', 'Player', NULL, '2026-11-27T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('g', 'basketball', 'NBA', '2026/27', '${TIP}', 'scheduled', 'h', 'a', 'fixture', '2026-11-27T00:00:00.000Z');
  `);
  return db;
}

function capture(db, capturedAt, overOdds = 1.9, {captureWindow = null, line = 20.5} = {}) {
  return importMarketLines(db, {provider: 'sportybet', capturedAt, captureWindow, now: capturedAt,
    rows: [{gameId: 'g', playerId: 'p', market: 'points', line, overOdds, underOdds: 1.8}]});
}

const times = db => db.prepare('SELECT captured_at AS t FROM market_lines ORDER BY captured_at').all().map(row => row.t);

test('keeps the first and the latest capture of an unchanged price', () => {
  const db = fixture();
  const changed = [at(10), at(10, 5), at(10, 10), at(10, 15)].map(time => capture(db, time).changed);
  assert.deepEqual(times(db), [at(10), at(10, 15)]);
  assert.deepEqual(changed, [1, 0, 0, 0]);
  db.close();
});

test('keeps both sides of every price change', () => {
  const db = fixture();
  capture(db, at(10));
  capture(db, at(10, 5));
  assert.equal(capture(db, at(10, 10), 2.05).changed, 1);
  capture(db, at(10, 15), 2.05);
  capture(db, at(10, 20), 2.05);
  assert.deepEqual(times(db), [at(10), at(10, 5), at(10, 10), at(10, 20)]);
  db.close();
});

test('keeps a row every six hours, so an unchanged price never looks old', () => {
  const db = fixture();
  for (let hour = 1; hour <= 19; hour += 1) capture(db, at(hour));
  const kept = times(db);
  for (let index = 1; index < kept.length; index += 1) {
    assert.ok(Date.parse(kept[index]) - Date.parse(kept[index - 1]) <= 6 * 3_600_000, `${kept[index - 1]} to ${kept[index]}`);
  }
  assert.ok(kept.length <= 5, kept.join(' '));
  db.close();
});

test('keeps capture-window rows, the last row before tip-off and prices a pick was taken from', () => {
  const db = fixture();
  capture(db, at(18));
  capture(db, at(18, 30), 1.9, {captureWindow: 't1'});
  capture(db, at(19));
  db.exec(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
    VALUES ('r', 'basketball', 'NBA', '2026/27', 'm', '1', 1, '${at(19)}', '${at(19)}', 'succeeded', '{}');
    INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
    VALUES ('pp', 'r', 'g', 'p', '${at(19)}', '${at(19)}', '{}', '{}', '{}', '{}');
    INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, snapshot_json, created_at)
    VALUES ('s', 'k', 'pp', 'r', 'g', 'p', 'sportybet', '${at(19)}', 'points', 'over', 20.5, 1.9, '{}', '${at(19)}')`);
  capture(db, at(19, 30));
  capture(db, at(19, 45));
  capture(db, at(20, 10));
  capture(db, at(20, 20));
  assert.deepEqual(times(db), [at(18), at(18, 30), at(19), at(19, 45), at(20, 10), at(20, 20)]);
  db.close();
});

test('cleaning up stored captures removes the same rows as pruning at import', () => {
  const live = fixture();
  const stored = fixture();
  const prices = [1.9, 1.9, 1.9, 2.0, 2.0, 2.0, 2.0, 1.9, 1.9, 1.9];
  const insert = stored.prepare(`INSERT INTO market_lines (id, provider, captured_at, game_id, player_id, scope, market, line, over_odds, under_odds, payload_json, imported_at)
    VALUES (?, 'sportybet', ?, 'g', 'p', 'player', 'points', 20.5, ?, 1.8, '{"isFresh":true,"observed":true}', ?)`);
  prices.forEach((price, index) => {
    capture(live, at(10, index * 5), price);
    insert.run(`row-${index}`, at(10, index * 5), price, at(10, index * 5));
  });
  assert.deepEqual(pruneRepeatedLines(stored, {apply: false}), {scanned: 10, removable: 4, removed: 0});
  assert.equal(times(stored).length, 10);
  assert.deepEqual(pruneRepeatedLines(stored, {apply: true}), {scanned: 10, removable: 4, removed: 4});
  assert.deepEqual(times(stored), times(live));
  live.close();
  stored.close();
});
