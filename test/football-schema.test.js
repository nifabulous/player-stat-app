'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {MIGRATIONS} = require('../server/migrations');

const FOOTBALL_TABLES = [
  'football_competitions', 'football_seasons', 'football_teams', 'football_players', 'football_source_ids',
  'football_matches', 'football_source_matches', 'football_player_lines', 'football_lineups',
  'football_import_runs', 'football_blob_migrations', 'football_team_aliases',
  'football_match_team_stats', 'football_match_odds', 'football_market_quotes', 'football_player_status_snapshots',
];

test('migration version prefixes are unique, so no migration is silently skipped', () => {
  const versions = MIGRATIONS.map(migration => migration.version);
  assert.equal(new Set(versions).size, versions.length, `duplicate versions in ${MIGRATIONS.map(m => m.name).join(', ')}`);
});

test('football core migration creates every football table empty', () => {
  const db = openDb(':memory:');
  for (const table of FOOTBALL_TABLES) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
  }
  const columns = db.prepare('PRAGMA table_info(football_matches)').all().map(column => column.name);
  assert.equal(columns.includes('lineups_observed_at'), true);
  assert.equal(columns.includes('result_observed_at'), true);
  db.close();
});

test('football season ids use one valid minimum above blob ids', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO football_competitions (id, name, kind) VALUES ('premier-league', 'Premier League', 'league')").run();
  assert.throws(() => db.prepare("INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000000, 'premier-league', '2026/27', 'split')").run(), /CHECK constraint failed/);
  db.prepare("INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2026/27', 'split')").run();
  db.close();
});

test('football matches reject datetimes in match_date and a team playing itself', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO football_competitions (id, name, kind) VALUES ('premier-league', 'Premier League', 'league')").run();
  db.prepare("INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2026/27', 'split')").run();
  db.prepare("INSERT INTO football_teams (id, name) VALUES ('ft_a', 'A'), ('ft_b', 'B')").run();
  const insert = "INSERT INTO football_matches (id, season_id, match_date, home_team_id, away_team_id, status) VALUES (?, 1000001, ?, ?, ?, 'scheduled')";
  assert.throws(() => db.prepare(insert).run('fm_1', '2026-08-21T19:00:00Z', 'ft_a', 'ft_b'), /CHECK constraint failed/);
  assert.throws(() => db.prepare(insert).run('fm_2', '2026-08-21', 'ft_a', 'ft_a'), /CHECK constraint failed/);
  db.prepare(insert).run('fm_3', '2026-08-21', 'ft_a', 'ft_b');
  db.close();
});

test('competition-scoped team aliases can be reviewed without changing global source ids', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO football_competitions (id, name, kind) VALUES ('uefa-champions-league', 'UEFA Champions League', 'cup')").run();
  db.prepare("INSERT INTO football_teams (id, name) VALUES ('ft_a', 'United')").run();
  db.prepare(`INSERT INTO football_team_aliases
    (competition_id, source, source_team_id, entity_team_id, confidence, created_at)
    VALUES ('uefa-champions-league', 'flashscore', 'fs-1', 'ft_a', 'manual', '2026-11-28T12:00:00.000Z')`).run();
  assert.equal(db.prepare('SELECT entity_team_id AS id FROM football_team_aliases WHERE competition_id = ? AND source_team_id = ?').get('uefa-champions-league', 'fs-1').id, 'ft_a');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_source_ids').get().n, 0);
  db.close();
});
