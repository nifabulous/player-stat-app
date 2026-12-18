'use strict';

// F01: bare FBref kickoff times and legacy-prefixed Flashscore ids must not create bad canonical matches.

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const linking = require('../server/football-linking');
const {normalizeKickoff} = require('../server/football-normalize');
const {planFootballIntegrityRepairs, applyFootballIntegrityRepairs, applyFootballIntegrityRepairsAtomically} = require('../server/football-integrity-repair');

const NOW = () => '2026-12-18T12:00:00.000Z';
const scheduled = (sourceMatchId, date, kickoffTime) => ({sourceMatchId, date, kickoffTime, status: 'scheduled',
  home: {sourceTeamId: 'fs-home', name: 'Home FC'}, away: {sourceTeamId: 'fs-away', name: 'Away FC'}, lines: []});
const importFlashscore = (db, matches) => linking.importSourceSeason(db,
  {source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27', matches}, {now: NOW});
const count = (db, sql) => db.prepare(sql).get().n;

test('normalizeKickoff returns UTC instants and rejects bare or zone-less times', () => {
  assert.equal(normalizeKickoff('2026-12-19T13:00:00.000Z'), '2026-12-19T13:00:00.000Z');
  assert.equal(normalizeKickoff('2026-12-19T13:00:00Z'), '2026-12-19T13:00:00.000Z');
  assert.equal(normalizeKickoff('2026-12-18T21:30:00-02:00'), '2026-12-18T23:30:00.000Z');
  assert.equal(normalizeKickoff('2026-12-18T21:30:00'), null);
  assert.equal(normalizeKickoff('2026-12-18'), null);
  assert.equal(normalizeKickoff('20:00'), null);
  assert.equal(normalizeKickoff(''), null);
  assert.equal(normalizeKickoff(null), null);
  assert.equal(normalizeKickoff('2026-13-45T99:00:00Z'), null);
  assert.equal(normalizeKickoff('2026-02-30T20:00:00Z'), null);
  assert.equal(normalizeKickoff('2028-02-29T20:00:00Z'), '2028-02-29T20:00:00.000Z');
});

test('a bare FBref kickoff time is not stored as the canonical kickoff', () => {
  const db = openDb(':memory:');
  linking.importSourceSeason(db, {source: 'fbref', competition: 'Premier League', seasonLabel: '2026/27',
    matches: [scheduled('fb-1', '2026-08-15', '20:00')]}, {now: NOW});
  assert.equal(db.prepare('SELECT kickoff_time AS k FROM football_matches').get().k, null);
  assert.equal(db.prepare('SELECT kickoff_time AS k FROM football_source_matches').get().k, '20:00');
  db.close();
});

test('an ISO kickoff from another source wins over a bare FBref time', () => {
  const db = openDb(':memory:');
  linking.importSourceSeason(db, {source: 'fbref', competition: 'Premier League', seasonLabel: '2026/27',
    matches: [scheduled('fb-1', '2026-08-15', '20:00')]}, {now: NOW});
  importFlashscore(db, [scheduled('fs-1', '2026-08-15', '2026-08-15T19:00:00.000Z')]);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_matches'), 1);
  assert.equal(db.prepare('SELECT kickoff_time AS k FROM football_matches').get().k, '2026-08-15T19:00:00.000Z');
  db.close();
});

function legacyDuplicateState(db) {
  importFlashscore(db, [scheduled('evt1', '2026-12-19', '2026-12-19T13:00:00.000Z')]);
  const canonical = db.prepare('SELECT * FROM football_matches').get();
  const source = db.prepare('SELECT * FROM football_source_matches').get();
  // The legacy row: prefixed id, date a day late, no kickoff, attached to the original canonical match.
  db.prepare("UPDATE football_source_matches SET source_match_id = 'flashscore-football-match-evt1', match_date = '2026-12-20', kickoff_time = NULL").run();
  db.prepare("UPDATE football_matches SET match_date = '2026-12-20', kickoff_time = NULL").run();
  // The newer bare-id row that a re-import staged and attached to a second canonical match.
  db.prepare(`INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status)
    VALUES ('fm_twin', ?, '2026-12-19', '2026-12-19T13:00:00.000Z', ?, ?, 'scheduled')`).run(canonical.season_id, canonical.home_team_id, canonical.away_team_id);
  db.prepare(`INSERT INTO football_source_matches (source, source_match_id, match_id, season_id, season_label, match_date, kickoff_time,
      home_source_team_id, away_source_team_id, home_source_team_name, away_source_team_name, status)
    VALUES ('flashscore', 'evt1', 'fm_twin', ?, ?, '2026-12-19', '2026-12-19T13:00:00.000Z', ?, ?, ?, ?, 'scheduled')`)
    .run(source.season_id, source.season_label, source.home_source_team_id, source.away_source_team_id,
      source.home_source_team_name, source.away_source_team_name);
  return canonical.id;
}

test('a re-import renames a legacy prefixed Flashscore row instead of creating a second match', () => {
  const db = openDb(':memory:');
  importFlashscore(db, [scheduled('evt1', '2026-12-19', '2026-12-19T13:00:00.000Z')]);
  db.prepare("UPDATE football_source_matches SET source_match_id = 'flashscore-football-match-evt1', match_date = '2026-12-20', kickoff_time = NULL").run();
  importFlashscore(db, [scheduled('evt1', '2026-12-19', '2026-12-19T13:00:00.000Z')]);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_matches'), 1);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_source_matches'), 1);
  const row = db.prepare('SELECT source_match_id AS id, match_date AS d FROM football_source_matches').get();
  assert.deepEqual({...row}, {id: 'evt1', d: '2026-12-19'});
  assert.equal(db.prepare('SELECT match_date AS d FROM football_matches').get().d, '2026-12-19');
  db.close();
});

test('repair merges duplicate canonical matches created from a prefixed and a bare Flashscore id', () => {
  const db = openDb(':memory:');
  const keeperId = legacyDuplicateState(db);
  assert.deepEqual({...planFootballIntegrityRepairs(db)},
    {prefixedSourceMatches: 1, renameOnly: 0, duplicatePairs: 1, duplicateCanonicalMatches: 1, nonIsoKickoffMatches: 0});
  const result = applyFootballIntegrityRepairs(db);
  assert.equal(result.merged, 1);
  assert.deepEqual(result.skipped, []);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_matches'), 1);
  const match = db.prepare('SELECT id, match_date AS d, kickoff_time AS k FROM football_matches').get();
  assert.deepEqual({...match}, {id: keeperId, d: '2026-12-19', k: '2026-12-19T13:00:00.000Z'});
  assert.equal(db.prepare('SELECT source_match_id AS id FROM football_source_matches').get().id, 'evt1');
  assert.equal(planFootballIntegrityRepairs(db).prefixedSourceMatches, 0);
  assert.deepEqual({...applyFootballIntegrityRepairs(db)}, {renamed: 0, merged: 0, skipped: [], kickoffRecomputed: 0});
  db.close();
});

test('repair renames a prefixed row that has no bare twin and clears non-ISO canonical kickoffs', () => {
  const db = openDb(':memory:');
  importFlashscore(db, [scheduled('evt2', '2026-12-19', '2026-12-19T13:00:00.000Z')]);
  db.prepare("UPDATE football_source_matches SET source_match_id = 'flashscore-football-match-evt2'").run();
  db.prepare("UPDATE football_matches SET kickoff_time = '20:00'").run();
  assert.equal(planFootballIntegrityRepairs(db).nonIsoKickoffMatches, 1);
  const result = applyFootballIntegrityRepairs(db);
  assert.equal(result.renamed, 1);
  assert.equal(result.kickoffRecomputed, 1);
  assert.equal(db.prepare('SELECT source_match_id AS id FROM football_source_matches').get().id, 'evt2');
  assert.equal(db.prepare('SELECT kickoff_time AS k FROM football_matches').get().k, '2026-12-19T13:00:00.000Z');
  db.close();
});

test('repair attaches an unattached bare twin to the legacy row\'s match before dropping the legacy row', () => {
  const db = openDb(':memory:');
  importFlashscore(db, [scheduled('evt3', '2026-12-19', '2026-12-19T13:00:00.000Z')]);
  const matchId = db.prepare('SELECT id FROM football_matches').get().id;
  db.prepare("UPDATE football_source_matches SET source_match_id = 'flashscore-football-match-evt3', kickoff_time = NULL").run();
  db.prepare(`INSERT INTO football_source_matches (source, source_match_id, match_id, season_id, season_label, match_date, kickoff_time,
      home_source_team_id, away_source_team_id, home_source_team_name, away_source_team_name, status)
    SELECT source, 'evt3', NULL, season_id, season_label, match_date, '2026-12-19T13:00:00.000Z', home_source_team_id, away_source_team_id,
      home_source_team_name, away_source_team_name, status FROM football_source_matches`).run();
  const result = applyFootballIntegrityRepairs(db);
  assert.equal(result.merged, 1);
  const rows = db.prepare('SELECT source_match_id AS id, match_id AS m FROM football_source_matches').all();
  assert.deepEqual(rows.map(r => ({...r})), [{id: 'evt3', m: matchId}]);
  assert.equal(db.prepare('SELECT kickoff_time AS k FROM football_matches').get().k, '2026-12-19T13:00:00.000Z');
  db.close();
});

test('repair rewrites an offset-bearing canonical kickoff as UTC', () => {
  const db = openDb(':memory:');
  importFlashscore(db, [scheduled('evt4', '2026-12-19', '2026-12-19T13:00:00.000Z')]);
  db.prepare("UPDATE football_source_matches SET kickoff_time = '2026-12-19T15:00:00+02:00'").run();
  db.prepare("UPDATE football_matches SET kickoff_time = '2026-12-19T15:00:00+02:00'").run();
  assert.equal(planFootballIntegrityRepairs(db).nonIsoKickoffMatches, 1);
  assert.equal(applyFootballIntegrityRepairs(db).kickoffRecomputed, 1);
  assert.equal(db.prepare('SELECT kickoff_time AS k FROM football_matches').get().k, '2026-12-19T13:00:00.000Z');
  assert.equal(planFootballIntegrityRepairs(db).nonIsoKickoffMatches, 0);
  db.close();
});

test('the atomic repair rolls everything back and throws when a pair cannot be repaired', () => {
  const db = openDb(':memory:');
  const keeperId = legacyDuplicateState(db);
  const teams = db.prepare('SELECT home_team_id AS h FROM football_matches WHERE id = ?').get(keeperId);
  db.prepare("INSERT INTO football_players (id, display_name) VALUES ('p1', 'Same Player')").run();
  // The same source player line on both canonical matches makes them impossible to reconcile.
  for (const matchId of [keeperId, 'fm_twin']) {
    db.prepare(`INSERT INTO football_player_lines (match_id, source, source_player_id, player_id, source_team_id, team_id, minutes)
      VALUES (?, 'flashscore', 's1', 'p1', 'fs-home', ?, 90)`).run(matchId, teams.h);
  }
  const before = {matches: count(db, 'SELECT COUNT(*) AS n FROM football_matches'), prefixed: planFootballIntegrityRepairs(db).prefixedSourceMatches};
  assert.throws(() => applyFootballIntegrityRepairsAtomically(db), /nothing was changed/);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_matches'), before.matches);
  assert.equal(planFootballIntegrityRepairs(db).prefixedSourceMatches, before.prefixed);
  db.close();
});

test('the atomic repair commits when every pair is repaired', () => {
  const db = openDb(':memory:');
  legacyDuplicateState(db);
  const result = applyFootballIntegrityRepairsAtomically(db);
  assert.equal(result.merged, 1);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_matches'), 1);
  db.close();
});
