'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {openDb} = require('../server/db');
const {MIGRATIONS, pendingMigrations, backupDatabase, applyMigrations} = require('../server/migrations');

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-stat-migrations-'));
  return {dir, file: path.join(dir, 'app.db')};
}

test('applies canonical migrations once and preserves legacy rows', () => {
  const {dir, file} = tempDb();
  const db = openDb(file, {migrate: false});
  db.prepare('INSERT INTO teams (id, sport, idx, name, games) VALUES (?, ?, ?, ?, ?)').run('legacy-team', 'basketball', 0, 'Legacy Team', 1);
  db.prepare('INSERT INTO players (id, sport, name, team_id, pos) VALUES (?, ?, ?, ?, ?)').run('legacy-player', 'basketball', 'Legacy Player', 'legacy-team', 'UN');
  assert.equal(pendingMigrations(db).length, MIGRATIONS.length);
  const backup = backupDatabase(file, () => '2026-11-24T09:00:00.000Z', dir);
  assert.equal(fs.existsSync(backup), true);
  applyMigrations(db, {now: () => '2026-11-24T09:00:00.000Z'});
  assert.equal(pendingMigrations(db).length, 0);
  for (const table of ['canonical_teams', 'team_aliases', 'canonical_players', 'player_aliases', 'basketball_player_alias_observations', 'games', 'game_sources', 'game_source_observations', 'player_game_lines', 'player_positions', 'import_runs', 'prediction_runs', 'player_availability_evidence', 'player_predictions', 'prediction_selections', 'prediction_selection_results', 'backtest_runs', 'team_logos', 'agent_runs', 'agent_evidence', 'agent_findings', 'agent_decisions', 'agent_shortlists', 'competitions', 'competition_rules', 'competition_sources', 'competition_capabilities', 'competition_model_config', 'competition_data_health', 'competition_market_coverage', 'player_workload']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
  }
  assert.equal(db.prepare('SELECT name FROM players WHERE id = ?').get('legacy-player').name, 'Legacy Player');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('agent_runs') WHERE name = 'competition'").get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, MIGRATIONS.length);
  for (const index of ['player_game_lines_player_idx', 'games_team_schedule_idx', 'games_away_schedule_idx']) {
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND name = ?").get(index).n, 1, index);
  }
  applyMigrations(db, {now: () => '2026-11-24T09:00:00.000Z'});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, MIGRATIONS.length);
  db.close();
  fs.rmSync(dir, {recursive: true, force: true});
});

test('enforces canonical constraints', () => {
  const {dir, file} = tempDb();
  const db = openDb(file);
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('t1', 'basketball', 'NBA', 'Team 1', 1);
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('t2', 'basketball', 'NBA', 'Team 2', 1);
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('p1', 'basketball', 'Player 1', null, '2026-11-24T00:00:00.000Z');
  assert.throws(() => db.prepare("INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES ('g', 'basketball', 'NBA', '2026/27', '2026-11-24T00:00:00.000Z', 'bad', 't1', 't2', 'x', '2026-11-24T00:00:00.000Z')").run(), /CHECK constraint failed/);
  db.close();
  fs.rmSync(dir, {recursive: true, force: true});
});

test('creates a consistent snapshot from a WAL database', () => {
  const {dir, file} = tempDb();
  const db = openDb(file, {migrate: false});
  db.exec('CREATE TABLE sample (value TEXT NOT NULL)');
  db.prepare('INSERT INTO sample (value) VALUES (?)').run('written to wal');
  const backup = backupDatabase(file, () => '2026-11-24T10:00:00.000Z', dir);
  const snapshot = new (require('node:sqlite').DatabaseSync)(backup);
  assert.equal(snapshot.prepare('SELECT value FROM sample').get().value, 'written to wal');
  snapshot.close();
  db.close();
  fs.rmSync(dir, {recursive: true, force: true});
});

test('database backup retention keeps only recent database snapshots and removes orphan journals', () => {
  const {dir, file} = tempDb();
  const db = openDb(file, {migrate: false});
  const backupDir = path.join(dir, 'backups');
  fs.mkdirSync(backupDir, {recursive: true});
  for (const [name, day] of [['old-1.db', 1], ['old-2.db', 2], ['old-3.db', 3]]) {
    const target = path.join(backupDir, name);
    fs.writeFileSync(target, 'old backup');
    fs.utimesSync(target, new Date(`2026-01-0${day}T00:00:00.000Z`), new Date(`2026-01-0${day}T00:00:00.000Z`));
  }
  fs.writeFileSync(path.join(backupDir, 'orphan.db-journal'), 'orphan');
  const created = backupDatabase(file, () => '2026-01-04T00:00:00.000Z', backupDir, {keep: 2});
  const retained = fs.readdirSync(backupDir).filter(name => name.endsWith('.db')).sort();
  assert.equal(fs.existsSync(created), true);
  assert.equal(retained.length, 2);
  assert.equal(fs.existsSync(path.join(backupDir, 'orphan.db-journal')), false);
  db.close();
  fs.rmSync(dir, {recursive: true, force: true});
});

test('the snapshot taken before a migration is removed once the migration commits', () => {
  const {dir, file} = tempDb();
  openDb(file, {migrate: false}).close();
  openDb(file).close();
  assert.deepEqual(fs.readdirSync(path.join(dir, 'backups')).filter(name => name.endsWith('.db')), []);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('the snapshot stays when a migration fails', () => {
  const {dir, file} = tempDb();
  const db = openDb(file, {migrate: false});
  db.exec('CREATE TABLE canonical_teams (unexpected TEXT)');
  db.close();
  assert.throws(() => openDb(file));
  assert.equal(fs.readdirSync(path.join(dir, 'backups')).filter(name => name.endsWith('.db')).length, 1);
  fs.rmSync(dir, {recursive: true, force: true});
});
