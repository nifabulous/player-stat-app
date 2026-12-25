'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {openDb} = require('../server/db');
const {planSchoolIdentityRepair, applySchoolIdentityRepair} = require('../server/basketball/school-identity-repair');

const NCAA = "NCAA Division I Men's Basketball";
const PREFIX = 'flashscore-basketball-ncaa-d1-men-';
const NOW = '2026-12-25T12:00:00.000Z';

function addGame(db, id, [homeId, homeFs, homeName], [awayId, awayFs, awayName], scheduledAt) {
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES (?, 'basketball', ?, '2026/27', ?, 'final', ?, ?, 70, 60, 'flashscore-web', ?)`).run(id, NCAA, scheduledAt, homeId, awayId, scheduledAt);
  db.prepare(`INSERT INTO game_sources (game_id, provider, provider_game_id, status, scheduled_at, home_score, away_score, payload_json, payload_hash, fetched_at)
    VALUES (?, 'flashscore-web', ?, 'final', ?, 70, 60, ?, ?, ?)`).run(id, `${PREFIX}game-${id}`, scheduledAt,
    JSON.stringify({id, teams: [{id: homeFs, name: homeName}, {id: awayFs, name: awayName}]}), id, scheduledAt);
}

// "Penn State" holds two schools, and the row carries the flagship's name.
// "Utah Valley State" holds Utah State, which was seen first.
function mergedFixture(file = ':memory:') {
  const db = openDb(file);
  for (const [id, name] of [['penn', 'Penn State'], ['uvu', 'Utah Valley State'], ['navy', 'Navy'], ['duke', 'Duke']]) {
    db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', ?, ?, 1)").run(id, NCAA, name);
  }
  for (const [team, fsId] of [['penn', 'PSU'], ['penn', 'BERKS'], ['uvu', 'USU'], ['uvu', 'UVU'], ['navy', 'NAVY'], ['duke', 'DUKE']]) {
    db.prepare("INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id, source_url) VALUES ('flashscore-web', ?, '2026/27', ?, NULL)")
      .run(`${PREFIX}team-${fsId}`, team);
  }
  addGame(db, 'berks-navy', ['navy', 'NAVY', 'Navy'], ['penn', 'BERKS', 'Penn State Berks'], '2026-11-24T23:00:00.000Z');
  addGame(db, 'psu-duke', ['penn', 'PSU', 'Penn State'], ['duke', 'DUKE', 'Duke'], '2026-11-24T23:00:00.000Z');
  addGame(db, 'usu-duke', ['uvu', 'USU', 'Utah State'], ['duke', 'DUKE', 'Duke'], '2026-11-26T23:00:00.000Z');
  addGame(db, 'uvu-navy', ['uvu', 'UVU', 'Utah Valley State'], ['navy', 'NAVY', 'Navy'], '2026-11-27T23:00:00.000Z');
  return db;
}

function snapshot(db) {
  return JSON.stringify([
    db.prepare('SELECT * FROM canonical_teams ORDER BY id').all(),
    db.prepare('SELECT * FROM team_aliases ORDER BY provider_team_id').all(),
    db.prepare('SELECT * FROM games ORDER BY id').all(),
  ]);
}

function teamName(db, gameId, side) {
  return db.prepare(`SELECT t.name FROM games g JOIN canonical_teams t ON t.id = g.${side}_team_id WHERE g.id = ?`).get(gameId).name;
}

function aliasTeam(db, fsId) {
  return db.prepare(`SELECT t.id, t.name FROM team_aliases a JOIN canonical_teams t ON t.id = a.canonical_team_id
    WHERE a.provider_team_id = ?`).get(`${PREFIX}team-${fsId}`);
}

test('plans one new team for each school that does not own the merged row, without writing', () => {
  const db = mergedFixture();
  const before = snapshot(db);
  const plan = planSchoolIdentityRepair(db);
  assert.deepEqual(plan.teams.map(team => [team.canonicalName, team.keeps, team.splits.map(split => [split.name, split.games])]), [
    ['Penn State', 'Penn State', [['Penn State Berks', 1]]],
    ['Utah Valley State', 'Utah Valley State', [['Utah State', 1]]],
  ]);
  assert.deepEqual(plan.summary, {mergedTeams: 2, newTeams: 2, aliasesMoved: 2, gamesMoved: 2, blockers: 0});
  assert.equal(snapshot(db), before);
  db.close();
});

test('moves each alias and game side to the school named in the stored payload', () => {
  const db = mergedFixture();
  applySchoolIdentityRepair(db, {now: NOW});
  assert.equal(teamName(db, 'berks-navy', 'away'), 'Penn State Berks');
  assert.equal(teamName(db, 'psu-duke', 'home'), 'Penn State');
  assert.equal(teamName(db, 'usu-duke', 'home'), 'Utah State');
  assert.equal(teamName(db, 'uvu-navy', 'home'), 'Utah Valley State');
  assert.equal(aliasTeam(db, 'PSU').id, 'penn');
  assert.equal(aliasTeam(db, 'UVU').id, 'uvu');
  assert.equal(aliasTeam(db, 'BERKS').name, 'Penn State Berks');
  assert.equal(aliasTeam(db, 'USU').name, 'Utah State');
  assert.deepEqual(planSchoolIdentityRepair(db).summary, {mergedTeams: 0, newTeams: 0, aliasesMoved: 0, gamesMoved: 0, blockers: 0});
  db.close();
});

test('reuses an existing team whose name differs only in punctuation', () => {
  const db = mergedFixture();
  db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('berks', 'basketball', ?, 'Penn State-Berks', 1)").run(NCAA);
  assert.equal(planSchoolIdentityRepair(db).summary.newTeams, 1);
  applySchoolIdentityRepair(db, {now: NOW});
  assert.equal(aliasTeam(db, 'BERKS').id, 'berks');
  assert.equal(teamName(db, 'berks-navy', 'away'), 'Penn State-Berks');
  db.close();
});

const BLOCKERS = {
  'more than one existing team for a school': db => {
    for (const [id, name] of [['berks-1', 'Penn State-Berks'], ['berks-2', 'Penn State. Berks']]) {
      db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', ?, ?, 1)").run(id, NCAA, name);
    }
  },
  'a player line that names the merged team': db => {
    db.exec("INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('p1', 'basketball', 'A Player', '2026-11-01T00:00:00.000Z')");
    db.exec(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, counts_json, updated_at)
      VALUES ('psu-duke', 'p1', 'penn', 'flashscore-web', '{}', '2026-11-25T00:00:00.000Z')`);
  },
  'an alias from another provider': db => {
    db.exec("INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id) VALUES ('sportybet', 'sr:competitor:1', '2026/27', 'penn')");
  },
  'an alias with no game that names its school': db => {
    db.prepare("INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id) VALUES ('flashscore-web', ?, '2026/27', 'penn')").run(`${PREFIX}team-GHOST`);
  },
  'a game on the merged team that has no Flashscore payload': db => {
    db.exec("DELETE FROM game_sources WHERE game_id = 'psu-duke'");
  },
  'a merged row whose name matches none of its schools': db => {
    db.exec("UPDATE canonical_teams SET name = 'Penn' WHERE id = 'penn'");
  },
};

for (const [label, corrupt] of Object.entries(BLOCKERS)) {
  test(`refuses to write when there is ${label}`, () => {
    const db = mergedFixture();
    corrupt(db);
    const before = snapshot(db);
    assert.ok(planSchoolIdentityRepair(db).summary.blockers > 0);
    assert.throws(() => applySchoolIdentityRepair(db, {now: NOW}), /blocked/);
    assert.equal(snapshot(db), before);
    db.close();
  });
}

test('command line tool is a dry run by default and backs up before --apply', t => {
  const {main} = require('../scripts/repair-basketball-school-identity');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'school-repair-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'app.db');
  mergedFixture(file).close();
  // Creating the fixture can leave migration backups behind.
  const backups = path.join(dir, 'backups');
  fs.rmSync(backups, {recursive: true, force: true});
  const run = args => {
    const written = [];
    main(args, {write: text => written.push(text), now: () => new Date(NOW)});
    return JSON.parse(written.join(''));
  };

  const dry = run(['--db', file]);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.plan.summary.newTeams, 2);
  assert.equal(fs.existsSync(backups), false);

  const applied = run(['--db', file, '--apply']);
  assert.equal(applied.status, 'applied');
  assert.equal(fs.existsSync(applied.backup), true);
  assert.equal(run(['--db', file, '--apply']).status, 'already-applied');
});
