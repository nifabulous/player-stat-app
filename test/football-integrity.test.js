'use strict';

// F01 football data integrity: missing statistics are not zeros, a match counts once per player,
// and history never includes results that were not yet observed at the prediction cutoff.

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {projectPropStats, batchPlayerHistoryBefore, indexSquadPlayers} = require('../server/football-player-props');
const {parseFlashscorePlayerStats} = require('../server/providers/flashscore-football');

const row = (overrides = {}) => ({
  minutes: 90, position: 'FW', goals: 0, assists: 0, shots: 0, shots_on_target: 0, yellow_cards: 0,
  red_cards: 0, fouls: 0, passes: 0, tackles: 0, xg: null, xa: null, ...overrides,
});

test('a stat the provider never reported adds no minutes of exposure', () => {
  const observed = row({shots: 4});
  const unreported = row({shots: null, shots_on_target: null});
  const withGaps = projectPropStats([observed, unreported, unreported], 90, 'player_shots');
  const observedOnly = projectPropStats([observed], 90, 'player_shots');
  assert.deepEqual(withGaps && {per90: withGaps.per90, mean: withGaps.mean},
    {per90: observedOnly.per90, mean: observedOnly.mean});
});

test('a genuine zero still counts as exposure', () => {
  const withZero = projectPropStats([row({shots: 4}), row({shots: 0})], 90, 'player_shots');
  const observedOnly = projectPropStats([row({shots: 4})], 90, 'player_shots');
  assert.ok(withZero.per90 < observedOnly.per90);
});

test('no projection when no history row reports the stat', () => {
  assert.equal(projectPropStats([row({shots: null}), row({shots: null})], 90, 'player_shots'), null);
});

test('carded needs both card columns; incomplete appearances add neither events nor minutes', () => {
  const clean = row({yellow_cards: 0, red_cards: 0});
  const booked = row({yellow_cards: 1, red_cards: 0});
  const incomplete = [row({yellow_cards: null, red_cards: null}), row({yellow_cards: 1, red_cards: null}), row({yellow_cards: null, red_cards: 0})];
  assert.equal(projectPropStats(incomplete, 90, 'player_carded'), null);
  assert.deepEqual(projectPropStats([clean, booked, ...incomplete], 90, 'player_carded'),
    projectPropStats([clean, booked], 90, 'player_carded'));
});

test('recorded Flashscore payload lists card types with explicit zeros', () => {
  const fixture = require('./fixtures/flashscore-card-entries.json');
  const lines = parseFlashscorePlayerStats(fixture.settings, fixture.stats);
  assert.ok(lines.length >= 3);
  for (const line of lines) {
    assert.equal(line.counts.rc, 0, line.name);
    assert.ok(line.counts.yc === 0 || line.counts.yc === 1, line.name);
  }
  assert.ok(lines.some(line => line.counts.yc === 1));
});

function historyFixture(db) {
  db.exec(`
    INSERT INTO football_competitions (id, name, country, kind) VALUES ('premier-league', 'Premier League', 'England', 'league');
    INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2026/27', 'split');
    INSERT INTO football_import_runs (source, competition_id, season_label, started_at, finished_at, status) VALUES
      ('flashscore', 'premier-league', '2026/27', '2026-11-02T00:00:00.000Z', '2026-11-02T00:05:00.000Z', 'succeeded');
    INSERT INTO football_teams (id, name, country) VALUES ('ft-h', 'Arsenal', 'England'), ('ft-a', 'Chelsea', 'England');
    INSERT INTO football_players (id, display_name, birth_date) VALUES ('fp-mix', 'Only Mixed', '1990-02-02'), ('fp-1', 'Bukayo Saka', '2001-09-05'),
      ('fp-2', 'bukayo saka', '2001-09-05'), ('fp-other', 'Bukayo Saka', '1999-01-01');
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score, lines_source, result_observed_at) VALUES
      ('fm-a', 1000001, '2026-11-01', '2026-11-01T15:00:00.000Z', 'ft-h', 'ft-a', 'finished', 1, 0, 'flashscore', '2026-11-01T17:30:00.000Z'),
      ('fm-late', 1000001, '2026-11-08', '2026-11-08T15:00:00.000Z', 'ft-h', 'ft-a', 'finished', 1, 0, 'flashscore', '2026-12-20T09:00:00.000Z'),
      ('fm-hist', 1000001, '2026-10-01', '2026-10-01T15:00:00.000Z', 'ft-h', 'ft-a', 'finished', 1, 0, 'fbref', NULL),
      ('fm-norun', 1000001, '2026-10-02', '2026-10-02T15:00:00.000Z', 'ft-h', 'ft-a', 'finished', 1, 0, 'statsbomb', NULL),
      ('fm-mix', 1000001, '2026-10-05', '2026-10-05T15:00:00.000Z', 'ft-h', 'ft-a', 'finished', 1, 0, 'fbref', '2026-10-05T18:00:00.000Z');
    INSERT INTO football_source_ids (source, kind, source_id, entity_id, confidence, linked_at) VALUES
      ('flashscore', 'player', 'fs-1', 'fp-1', 'exact', '2026-10-01T00:00:00.000Z'),
      ('fbref', 'player', 'fb-2', 'fp-2', 'exact', '2026-11-28T16:30:00.000Z'),
      ('fbref', 'player', 'fb-o', 'fp-other', 'exact', '2026-11-28T16:30:00.000Z'),
      ('fbref', 'player', 'fb-mix', 'fp-mix', 'exact', '2026-11-28T16:30:00.000Z');
    INSERT INTO football_import_runs (source, competition_id, season_label, started_at, finished_at, status) VALUES
      ('fbref', 'premier-league', '2026/27', '2026-11-28T16:00:00.000Z', '2026-11-28T16:30:00.000Z', 'succeeded'),
      ('statsbomb', 'premier-league', '2026/27', '2026-11-28T16:00:00.000Z', NULL, 'failed');
  `);
  const insert = db.prepare(`INSERT INTO football_player_lines
    (match_id, source, source_player_id, player_id, source_team_id, team_id, position, minutes, shots)
    VALUES (?, ?, ?, 'fp-1', 'st', 'ft-h', 'FW', 90, ?)`);
  insert.run('fm-a', 'flashscore', 'fs-1', 3);
  insert.run('fm-a', 'fbref', 'fb-1', 3);
  insert.run('fm-late', 'flashscore', 'fs-1', 5);
  // The same person under another provider's id: their fbref-sourced history match, and a flashscore-less
  // copy of fm-a under the fbref id that must not be counted twice (fm-a's selected source is flashscore).
  const insertAlias = db.prepare(`INSERT INTO football_player_lines
    (match_id, source, source_player_id, player_id, source_team_id, team_id, position, minutes, shots)
    VALUES (?, ?, ?, ?, 'st', 'ft-h', 'FW', 90, ?)`);
  insertAlias.run('fm-hist', 'fbref', 'fb-2', 'fp-2', 2);
  insertAlias.run('fm-a', 'fbref', 'fb-2', 'fp-2', 3);
  insertAlias.run('fm-hist', 'fbref', 'fb-o', 'fp-other', 9);
  insertAlias.run('fm-norun', 'statsbomb', 'sb-1', 'fp-1', 4);
  insertAlias.run('fm-mix', 'fbref', 'fb-mix', 'fp-mix', 6);
  // Identity links for every fixture line; INSERT OR IGNORE keeps the explicit link times set above.
  db.exec(`INSERT OR IGNORE INTO football_source_ids (source, kind, source_id, entity_id, confidence, linked_at)
    SELECT DISTINCT source, 'player', source_player_id, player_id, 'exact', '2026-10-01T00:00:00.000Z' FROM football_player_lines`);
}

test('a match with lines from two sources contributes one appearance', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  const history = batchPlayerHistoryBefore(db, ['fp-1'], '2027-01-01T00:00:00.000Z').get('fp-1');
  assert.equal(history.filter(r => r.matchId === 'fm-a').length, 1);
  db.close();
});

test('a historical import is available from its latest successful import, and never before it', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  const ids = cutoff => batchPlayerHistoryBefore(db, ['fp-1'], cutoff).get('fp-1').map(r => r.matchId);
  assert.ok(ids('2026-12-01T00:00:00.000Z').includes('fm-hist'));
  // The fbref season was imported on 2026-11-28, so a cutoff before that could not have seen it.
  assert.ok(!ids('2026-11-20T00:00:00.000Z').includes('fm-hist'));
  db.close();
});

test('a live result observation does not make later-imported lines from another source available', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  const ids = cutoff => batchPlayerHistoryBefore(db, ['fp-mix'], cutoff).get('fp-mix').map(r => r.matchId);
  // fm-mix result was observed 2026-10-05 but its selected fbref lines were imported 2026-11-28.
  assert.deepEqual(ids('2026-11-20T00:00:00.000Z'), []);
  assert.deepEqual(ids('2026-12-01T00:00:00.000Z'), ['fm-mix']);
  db.close();
});

test('a Flashscore result observed before the cutoff does not make lines imported after it available', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  const ids = cutoff => batchPlayerHistoryBefore(db, ['fp-1'], cutoff).get('fp-1').map(r => r.matchId);
  // fm-a's result was observed 2026-11-01T17:30Z but the Flashscore season was last imported 2026-11-02T00:05Z.
  assert.ok(!ids('2026-11-01T20:00:00.000Z').includes('fm-a'));
  assert.ok(ids('2026-11-03T00:00:00.000Z').includes('fm-a'));
  db.close();
});

test('a legacy bare kickoff time does not drop a match from history', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  db.prepare("UPDATE football_matches SET kickoff_time = '20:00' WHERE id = 'fm-a'").run();
  const history = batchPlayerHistoryBefore(db, ['fp-1'], '2026-12-01T00:00:00.000Z').get('fp-1');
  assert.deepEqual(history.map(r => r.matchId), ['fm-a', 'fm-hist']);
  db.close();
});

test('the kickoff cutoff compares instants, so equal times and offset cutoffs behave', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  db.prepare("UPDATE football_import_runs SET finished_at = '2026-10-31T00:00:00.000Z' WHERE source = 'flashscore'").run();
  db.prepare("UPDATE football_matches SET result_observed_at = NULL WHERE id = 'fm-a'").run();
  const has = cutoff => batchPlayerHistoryBefore(db, ['fp-1'], cutoff).get('fp-1').some(r => r.matchId === 'fm-a');
  // fm-a kicks off 2026-11-01T15:00:00.000Z. A match is only history strictly before the cutoff.
  assert.equal(has('2026-11-01T15:00:00Z'), false);
  assert.equal(has('2026-11-01T15:00:00.000Z'), false);
  assert.equal(has('2026-11-01T16:00:00+01:00'), false);
  assert.equal(has('2026-11-01T16:30:00+01:00'), true);
  assert.equal(has('2026-11-01T15:00:00.001Z'), true);
  db.close();
});

test('history orders and selects by UTC instant when a kickoff carries an offset', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  // 16:00+02:00 is 14:00Z, which is before fm-late (15:00Z) although it sorts after it as text.
  db.prepare("UPDATE football_matches SET kickoff_time = '2026-11-08T16:00:00+02:00' WHERE id = 'fm-a'").run();
  const history = batchPlayerHistoryBefore(db, ['fp-1'], '2027-01-01T00:00:00.000Z').get('fp-1');
  assert.deepEqual(history.map(r => r.matchId), ['fm-late', 'fm-a', 'fm-hist']);
  assert.equal(history[1].playedAt, '2026-11-08T14:00:00.000Z');
  db.close();
});

test('a line is not available before the link from its source player id to our player existed', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  db.prepare("UPDATE football_source_ids SET linked_at = '2026-11-05T00:00:00.000Z' WHERE source = 'flashscore' AND source_id = 'fs-1'").run();
  const ids = cutoff => batchPlayerHistoryBefore(db, ['fp-1'], cutoff).get('fp-1').map(r => r.matchId);
  // fm-a's result was observed and imported by 2026-11-02, but the identity link only exists from 2026-11-05.
  assert.ok(!ids('2026-11-03T00:00:00.000Z').includes('fm-a'));
  assert.ok(ids('2026-11-06T00:00:00.000Z').includes('fm-a'));
  assert.ok(!squadIds(db, '2026-11-03T00:00:00.000Z').includes('fp-1'));
  db.close();
});

test('the identity link must point at the line\'s own player', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  // The source id's link now belongs to a different player, so it says nothing about fp-1's identity.
  db.prepare("UPDATE football_source_ids SET entity_id = 'fp-other' WHERE source = 'flashscore' AND source_id = 'fs-1'").run();
  const ids = batchPlayerHistoryBefore(db, ['fp-1'], '2027-01-01T00:00:00.000Z').get('fp-1').map(r => r.matchId);
  assert.ok(!ids.includes('fm-a'));
  db.close();
});

test('availability is compared to the millisecond, not the second', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  db.prepare(`INSERT INTO football_import_runs (source, competition_id, season_label, started_at, finished_at, status)
    VALUES ('statsbomb', 'premier-league', '2026/27', '2026-12-05T11:59:00.000Z', '2026-12-05T12:00:00.900Z', 'succeeded')`).run();
  const ids = cutoff => batchPlayerHistoryBefore(db, ['fp-1'], cutoff).get('fp-1').map(r => r.matchId);
  assert.ok(!ids('2026-12-05T12:00:00.500Z').includes('fm-norun'));
  assert.ok(ids('2026-12-05T12:00:00.950Z').includes('fm-norun'));
  db.close();
});

test('a match with no observation time and no successful import is excluded', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  const ids = batchPlayerHistoryBefore(db, ['fp-1'], '2027-01-01T00:00:00.000Z').get('fp-1').map(r => r.matchId);
  assert.ok(!ids.includes('fm-norun'));
  db.close();
});

test('an alias is used only once its identity was linked, at or before the cutoff', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  db.prepare("UPDATE football_source_ids SET linked_at = '2026-12-03T00:00:00.000Z' WHERE entity_id = 'fp-2'").run();
  const ids = cutoff => batchPlayerHistoryBefore(db, ['fp-1'], cutoff).get('fp-1').map(r => r.matchId);
  assert.ok(!ids('2026-12-01T00:00:00.000Z').includes('fm-hist'));
  assert.ok(ids('2026-12-05T00:00:00.000Z').includes('fm-hist'));
  db.close();
});

test('history merges the same person across provider ids without double counting or false merges', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  const histories = batchPlayerHistoryBefore(db, ['fp-1', 'fp-2'], '2026-12-01T00:00:00.000Z');
  const matches = id => histories.get(id).map(r => r.matchId).sort();
  assert.deepEqual(matches('fp-1'), ['fm-a', 'fm-hist']);
  assert.deepEqual(matches('fp-2'), ['fm-a', 'fm-hist']);
  const other = batchPlayerHistoryBefore(db, ['fp-other'], '2026-12-01T00:00:00.000Z').get('fp-other');
  assert.deepEqual(other.map(r => r.matchId), ['fm-hist']);
  assert.equal(other[0].shots, 9);
  db.close();
});

test('history excludes results first observed after the prediction cutoff', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  const history = batchPlayerHistoryBefore(db, ['fp-1'], '2026-12-01T00:00:00.000Z').get('fp-1');
  assert.deepEqual(history.map(r => r.matchId), ['fm-a', 'fm-hist']);
  db.close();
});

const squadIds = (db, cutoffAt) => indexSquadPlayers(db, {homeTeamId: 'ft-h', awayTeamId: 'ft-a', cutoffAt}).map(p => p.playerId);

test('the squad index applies the same import availability rule as history', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  // fm-a's Flashscore result was observed at 2026-11-01T17:30Z but its lines were imported at 2026-11-02T00:05Z.
  assert.ok(!squadIds(db, '2026-11-01T20:00:00.000Z').includes('fp-1'));
  assert.ok(squadIds(db, '2026-11-03T00:00:00.000Z').includes('fp-1'));
  db.close();
});

test('the squad index compares observation times to the millisecond', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  db.prepare("UPDATE football_import_runs SET finished_at = '2026-10-31T00:00:00.000Z' WHERE source = 'flashscore'").run();
  db.prepare("UPDATE football_matches SET result_observed_at = '2026-11-01T17:30:00.900Z' WHERE id = 'fm-a'").run();
  assert.ok(!squadIds(db, '2026-11-01T17:30:00.500Z').includes('fp-1'));
  assert.ok(squadIds(db, '2026-11-01T17:30:00.950Z').includes('fp-1'));
  db.close();
});

test('the squad index admits a historical import with no result observation once it has been imported', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  // fm-hist has no result_observed_at; its fbref season was imported 2026-11-28 and fp-2 played there.
  assert.ok(squadIds(db, '2026-12-01T00:00:00.000Z').includes('fp-2'));
  assert.ok(!squadIds(db, '2026-11-20T00:00:00.000Z').includes('fp-2'));
  db.close();
});
