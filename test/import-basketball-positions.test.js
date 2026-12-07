'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {importBasketballPositions, positionImportNeedsBackup} = require('../server/import-basketball-positions');
const {buildCanonicalSeasonDataset} = require('../server/rebuild-basketball-history');

function seedTeam(db, id, name) {
  db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', 'NBA', ?, 1)").run(id, name);
  db.prepare("INSERT INTO teams (id, sport, idx, name, games) VALUES (?, 'basketball', 0, ?, 0)").run(id, name);
}

function seedPlayer(db, id, name, teamId) {
  db.prepare("INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, 'basketball', ?, NULL, '2026-11-26T00:00:00.000Z')").run(id, name);
  db.prepare("INSERT INTO players (id, sport, name, team_id, pos, age, points, form, trend, trend_name) VALUES (?, 'basketball', ?, ?, 'PG', NULL, 0, NULL, NULL, NULL)").run(id, name, teamId);
}

test('imports verified positions and roster-only players with stable identity and provenance', () => {
  const db = openDb(':memory:');
  seedTeam(db, 'team-atl', 'Atlanta Hawks');
  seedTeam(db, 'team-bos', 'Boston Celtics');
  seedPlayer(db, 'player-existing', 'Aaron Wiggins', 'team-atl');

  const result = importBasketballPositions(db, {
    season: '2026/27',
    now: '2026-11-26T20:00:00.000Z',
    verifiedRows: [{team: 'Atlanta Hawks', player: 'Aaron Wiggins', player_id: 'player-existing', app_position: 'PG', verified_position: 'SG', status: 'change', source: 'Basketball-Reference 2026-27 roster', note: ''}],
    missingRows: [{bbref_team: 'BOS', player: 'New Centre', position: 'C'}],
  });

  assert.deepEqual({verified: result.verified, rosterAdded: result.rosterAdded, positionsChanged: result.positionsChanged}, {verified: 1, rosterAdded: 1, positionsChanged: 2});
  assert.equal(db.prepare("SELECT pos FROM players WHERE id = 'player-existing'").get().pos, 'SG');
  const verified = db.prepare("SELECT primary_position AS primaryPosition, secondary_position AS secondaryPosition, source, confidence FROM player_positions WHERE player_id = 'player-existing' AND season = '2026/27'").get();
  assert.equal(verified.primaryPosition, 'SG');
  assert.equal(verified.secondaryPosition, null);
  assert.equal(verified.source, 'verified');
  assert.equal(verified.confidence, 1);
  const added = db.prepare("SELECT id, display_name AS name FROM canonical_players WHERE display_name = 'New Centre'").get();
  assert.ok(added?.id);
  const alias = db.prepare('SELECT canonical_team_id AS teamId, resolution FROM player_aliases WHERE canonical_player_id = ?').get(added.id);
  assert.equal(alias.teamId, 'team-bos');
  assert.equal(alias.resolution, 'reviewed');
  assert.equal(db.prepare('SELECT primary_position AS position FROM player_positions WHERE player_id = ?').get(added.id).position, 'C');
  db.close();
});

test('rebuild includes imported roster players without game lines', () => {
  const db = openDb(':memory:');
  seedTeam(db, 'team-atl', 'Atlanta Hawks');
  seedTeam(db, 'team-bos', 'Boston Celtics');
  seedPlayer(db, 'player-existing', 'Aaron Wiggins', 'team-atl');
  db.prepare("INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES ('game-1', 'basketball', 'NBA', '2026/27', '2026-11-25T00:00:00.000Z', 'final', 'team-atl', 'team-bos', 100, 90, 'fixture', '2026-11-26T00:00:00.000Z')").run();
  db.prepare("INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at) VALUES ('game-1', 'player-existing', 'team-atl', 'fixture', 1, 'PG', 30, 20, '{\"gp\":1,\"min\":30,\"fga\":1,\"fgm\":1,\"tpa\":0,\"tpm\":0,\"fta\":0,\"ftm\":0,\"reb\":1,\"ast\":1,\"stl\":0,\"blk\":0,\"tov\":0}', NULL, NULL, '2026-11-26T00:00:00.000Z')").run();

  importBasketballPositions(db, {
    season: '2026/27',
    now: '2026-11-26T20:00:00.000Z',
    verifiedRows: [{team: 'Atlanta Hawks', player: 'Aaron Wiggins', player_id: 'player-existing', app_position: 'PG', verified_position: 'SG', status: 'change', source: 'Basketball-Reference 2026-27 roster', note: ''}],
    missingRows: [{bbref_team: 'BOS', player: 'New Centre', position: 'C'}],
  });

  const data = buildCanonicalSeasonDataset(db, {season: '2026/27', now: '2026-11-26T20:00:00.000Z'});
  assert.equal(data.players.find(player => player.id === 'player-existing').pos, 'SG');
  assert.deepEqual(data.players.find(player => player.name === 'New Centre'), {
    id: data.players.find(player => player.name === 'New Centre').id,
    name: 'New Centre', teamId: 'team-bos', pos: 'C', age: null, form: null, trend: null, trendName: null,
  });
  db.close();
});

test('position import only needs a backup when it will change canonical data', () => {
  const db = openDb(':memory:');
  seedTeam(db, 'team-atl', 'Atlanta Hawks');
  seedPlayer(db, 'player-existing', 'Aaron Wiggins', 'team-atl');
  importBasketballPositions(db, {
    season: '2026/27',
    verifiedRows: [{team: 'Atlanta Hawks', player: 'Aaron Wiggins', player_id: 'player-existing', verified_position: 'SG'}],
    missingRows: [],
  });
  const rows = [{team: 'Atlanta Hawks', player: 'Aaron Wiggins', player_id: 'player-existing', verified_position: 'SG'}];
  assert.equal(positionImportNeedsBackup(db, {season: '2026/27', verifiedRows: rows, missingRows: []}), false);
  assert.equal(positionImportNeedsBackup(db, {season: '2026/27', verifiedRows: [{...rows[0], verified_position: 'PF'}], missingRows: []}), true);
  db.close();
});
