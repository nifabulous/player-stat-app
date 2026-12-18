'use strict';

// F01 football data integrity: missing statistics are not zeros, a match counts once per player,
// and history never includes results that were not yet observed at the prediction cutoff.

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {projectPropStats, batchPlayerHistoryBefore} = require('../server/football-player-props');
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
    INSERT INTO football_teams (id, name, country) VALUES ('ft-h', 'Arsenal', 'England'), ('ft-a', 'Chelsea', 'England');
    INSERT INTO football_players (id, display_name, birth_date) VALUES ('fp-1', 'Bukayo Saka', '2001-09-05'),
      ('fp-2', 'bukayo saka', '2001-09-05'), ('fp-other', 'Bukayo Saka', '1999-01-01');
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score, lines_source, result_observed_at) VALUES
      ('fm-a', 1000001, '2026-11-01', '2026-11-01T15:00:00.000Z', 'ft-h', 'ft-a', 'finished', 1, 0, 'flashscore', '2026-11-01T17:30:00.000Z'),
      ('fm-late', 1000001, '2026-11-08', '2026-11-08T15:00:00.000Z', 'ft-h', 'ft-a', 'finished', 1, 0, 'flashscore', '2026-12-20T09:00:00.000Z'),
      ('fm-hist', 1000001, '2026-10-01', '2026-10-01T15:00:00.000Z', 'ft-h', 'ft-a', 'finished', 1, 0, 'fbref', NULL),
      ('fm-norun', 1000001, '2026-10-02', '2026-10-02T15:00:00.000Z', 'ft-h', 'ft-a', 'finished', 1, 0, 'statsbomb', NULL);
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

test('a match with no observation time and no successful import is excluded', () => {
  const db = openDb(':memory:');
  historyFixture(db);
  const ids = batchPlayerHistoryBefore(db, ['fp-1'], '2027-01-01T00:00:00.000Z').get('fp-1').map(r => r.matchId);
  assert.ok(!ids.includes('fm-norun'));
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
