'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {listUnresolvedPlayerIdentities, reconcileUnresolvedPlayerIdentities, reconcileNearNameDuplicates, reconcileReviewedPlayerAliases} = require('../server/identity-review');

function setup() {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('t1', 'basketball', 'NBA', 'Team 1', 1);
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('t2', 'basketball', 'NBA', 'Team 2', 1);
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('p1', 'basketball', 'New Player', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('p2', 'basketball', 'Ambiguous Player', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('p3', 'basketball', 'Ambiguous Player', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('g1', 'basketball', 'NBA', '2026/27', '2026-11-25T01:00:00.000Z', 'final', 't1', 't2', 100, 98, 'espn-schedule', '2026-11-25T09:00:00.000Z');
  db.prepare('INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('g1', 'p1', 't1', 'espn-schedule', 1, 'PG', 30, 20, '{}', null, null, '2026-11-25T09:00:00.000Z');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('espn-schedule', 'e1', '2026/27', 'p1', 'New Player', 't1', 'unresolved', 0, 'https://espn.test/e1');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('espn-schedule', 'e2', '2026/27', 'p2', 'Ambiguous Player', 't2', 'unresolved', 0, 'https://espn.test/e2');
  return db;
}

test('lists unresolved identities with exact-name candidates and usage context', () => {
  const db = setup();
  const rows = listUnresolvedPlayerIdentities(db, {provider: 'espn-schedule', season: '2026/27'});
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.find(row => row.providerPlayerId === 'e1'), {
    provider: 'espn-schedule', providerPlayerId: 'e1', season: '2026/27', providerName: 'New Player',
    canonicalPlayerId: 'p1', canonicalPlayerName: 'New Player', canonicalPlayerCreatedAt: '2026-11-25T00:00:00.000Z', canonicalTeamId: 't1', canonicalTeamName: 'Team 1',
    resolution: 'unresolved', confidence: 0, sourceUrl: 'https://espn.test/e1', appearances: 1,
    lastSeen: '2026-11-25T01:00:00.000Z', candidates: [{id: 'p1', name: 'New Player'}], safeToReconcile: true,
  });
  assert.equal(rows.find(row => row.providerPlayerId === 'e2').safeToReconcile, false);
  db.close();
});

test('reconciles only unique exact-name identities and leaves ambiguous rows unresolved', () => {
  const db = setup();
  const result = reconcileUnresolvedPlayerIdentities(db, {provider: 'espn-schedule', season: '2026/27'});
  assert.deepEqual(result, {updated: 1, skipped: 1, remaining: 1});
  assert.equal(db.prepare("SELECT resolution FROM player_aliases WHERE provider_player_id = 'e1'").get().resolution, 'name-team');
  assert.equal(db.prepare("SELECT resolution FROM player_aliases WHERE provider_player_id = 'e2'").get().resolution, 'unresolved');
  db.close();
});

test('can list reconciled aliases for an audit trail', () => {
  const db = setup();
  reconcileUnresolvedPlayerIdentities(db, {provider: 'espn-schedule', season: '2026/27'});
  const rows = listUnresolvedPlayerIdentities(db, {provider: 'espn-schedule', season: '2026/27', resolution: 'name-team'});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].resolution, 'name-team');
  db.close();
});

test('filters the audit list by canonical-player creation time', () => {
  const db = setup();
  reconcileUnresolvedPlayerIdentities(db, {provider: 'espn-schedule', season: '2026/27'});
  const rows = listUnresolvedPlayerIdentities(db, {provider: 'espn-schedule', season: '2026/27', resolution: 'name-team', createdAfter: '2026-11-26T00:00:00.000Z'});
  assert.equal(rows.length, 0);
  db.close();
});

test('does not auto-merge edit-distance-only names without a reviewed override', () => {
  const db = setup();
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('p-typo', 'basketball', 'Dannis Jenkins', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('p-correct', 'basketball', 'Daniss Jenkins', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('g-jenkins', 'basketball', 'NBA', '2026/27', '2026-11-25T01:00:00.000Z', 'final', 't1', 't2', 100, 98, 'espn-schedule', '2026-11-25T09:00:00.000Z');
  db.prepare('INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('g-jenkins', 'p-correct', 't1', 'espn-schedule', 1, 'PG', 35, 15, '{"rebounds":2,"assists":4,"threes":1}', null, null, '2026-11-25T09:00:00.000Z');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('flashscore-web', 'flash-jenkins', '2026/27', 'p-typo', 'Dannis Jenkins', 't1', 'name-team', 0.8, 'https://flashscore.test/jenkins');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('espn-schedule', 'espn-jenkins', '2026/27', 'p-correct', 'Daniss Jenkins', 't1', 'name-team', 0.8, 'https://espn.test/jenkins');

  const result = reconcileNearNameDuplicates(db, {provider: 'espn-schedule', season: '2026/27'});
  assert.equal(result.merged, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM canonical_players WHERE id = ?').get('p-correct').n, 1);
  assert.equal(db.prepare("SELECT canonical_player_id FROM player_aliases WHERE provider_player_id = 'espn-jenkins'").get().canonical_player_id, 'p-correct');
  assert.equal(db.prepare("SELECT player_id FROM player_game_lines WHERE game_id = 'g-jenkins'").get().player_id, 'p-correct');
  assert.equal(reconcileNearNameDuplicates(db, {provider: 'espn-schedule', season: '2026/27'}).merged, 0);
  db.close();
});

test('merges provider suffix and initial-format variants only within the same team', () => {
  const db = setup();
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('p-flash', 'basketball', 'J Washington-P', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('p-espn', 'basketball', 'P.J. Washington', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('flashscore-web', 'flash-wash', '2026/27', 'p-flash', 'J Washington-P', 't2', 'name-team', 0.8, 'https://flashscore.test/wash');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('espn-schedule', 'espn-wash', '2026/27', 'p-espn', 'P.J. Washington', 't2', 'name-team', 0.8, 'https://espn.test/wash');
  const result = reconcileNearNameDuplicates(db, {provider: 'espn-schedule', season: '2026/27'});
  assert.equal(result.merged, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM canonical_players WHERE id = ?').get('p-espn').n, 0);
  assert.equal(db.prepare("SELECT canonical_player_id FROM player_aliases WHERE provider_player_id = 'espn-wash'").get().canonical_player_id, 'p-flash');
  db.close();
});

test('merges compact two-letter initial variants when the team context is unique', () => {
  const db = setup();
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('p-flash', 'basketball', 'J Green-A', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('p-espn', 'basketball', 'AJ Green', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('flashscore-web', 'flash-green', '2026/27', 'p-flash', 'J Green-A', 't2', 'name-team', 0.8, 'https://flashscore.test/green');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('espn-schedule', 'espn-green', '2026/27', 'p-espn', 'AJ Green', 't2', 'name-team', 0.8, 'https://espn.test/green');
  assert.equal(reconcileNearNameDuplicates(db, {provider: 'espn-schedule', season: '2026/27'}).merged, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM canonical_players WHERE id = ?').get('p-espn').n, 0);
  assert.equal(db.prepare("SELECT canonical_player_id FROM player_aliases WHERE provider_player_id = 'espn-green'").get().canonical_player_id, 'p-flash');
  db.close();
});

test('does not merge different two-letter first names that share only a surname', () => {
  const db = setup();
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('p-bo', 'basketball', 'Bo Smith', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('p-al', 'basketball', 'Al Smith', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('flashscore-web', 'flash-bo', '2026/27', 'p-bo', 'Bo Smith', 't2', 'name-team', 0.8, 'https://flashscore.test/bo');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('espn-schedule', 'espn-al', '2026/27', 'p-al', 'Al Smith', 't2', 'name-team', 0.8, 'https://espn.test/al');
  assert.equal(reconcileNearNameDuplicates(db, {provider: 'espn-schedule', season: '2026/27'}).merged, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM canonical_players WHERE id IN (?, ?)').get('p-bo', 'p-al').n, 2);
  db.close();
});

test('applies a reviewed provider alias to an existing duplicate canonical player', () => {
  const db = setup();
  // A real duplicate: p1 was created from Flashscore, p2 from ESPN, for the same athlete.
  db.prepare("UPDATE player_aliases SET provider = 'flashscore-web' WHERE provider_player_id = 'e1'").run();
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('espn-schedule', 'espn-reviewed', '2026/27', 'p2', 'Reviewed Alias', 't1', 'unresolved', 0, 'https://espn.test/reviewed');
  const result = reconcileReviewedPlayerAliases(db, {provider: 'espn-schedule', season: '2026/27', overrides: [{
    provider: 'espn-schedule', providerPlayerId: 'espn-reviewed', season: '2026/27', canonicalPlayerId: 'p1', sourceUrl: 'https://espn.test/reviewed',
  }]});
  assert.deepEqual(result, {merged: 1, updated: 1, skipped: 0});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM canonical_players WHERE id = ?').get('p2').n, 0);
  const alias = db.prepare("SELECT canonical_player_id AS id, resolution, confidence FROM player_aliases WHERE provider_player_id = 'espn-reviewed'").get();
  assert.equal(alias.id, 'p1');
  assert.equal(alias.resolution, 'reviewed');
  assert.equal(alias.confidence, 0.95);
  db.close();
});

test('a reviewed override that would put two ESPN athletes on one record is skipped, not merged', () => {
  const db = setup();
  // p1 already holds ESPN athlete e1; attaching a second ESPN athlete would fuse two people.
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('espn-schedule', 'espn-reviewed', '2026/27', 'p2', 'Reviewed Alias', 't1', 'unresolved', 0, 'https://espn.test/reviewed');
  const result = reconcileReviewedPlayerAliases(db, {provider: 'espn-schedule', season: '2026/27', overrides: [{
    provider: 'espn-schedule', providerPlayerId: 'espn-reviewed', season: '2026/27', canonicalPlayerId: 'p1', sourceUrl: 'https://espn.test/reviewed',
  }]});
  assert.deepEqual(result, {merged: 0, updated: 0, skipped: 1});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM canonical_players WHERE id = ?').get('p2').n, 1);
  db.close();
});

test('refuses to merge two records that hold different athletes from one provider', () => {
  const {mergeCanonicalPlayer} = require('../server/identity-review');
  const db = setup();
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('jalen', 'basketball', 'Jalen Williams', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('jaylin', 'basketball', 'Jaylin Williams', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('espn-schedule', '4593803', '2026/27', 'jalen', 'Jalen Williams', 't1', 'name-team', 0.8, null);
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('espn-schedule', '4432823', '2026/27', 'jaylin', 'Jaylin Williams', 't1', 'name-team', 0.8, null);
  const result = mergeCanonicalPlayer(db, {sourceId: 'jaylin', targetId: 'jalen', preferredName: 'Jaylin Williams'});
  assert.deepEqual(result, {merged: false, reason: 'distinct-provider-athletes'});
  assert.equal(db.prepare('SELECT display_name FROM canonical_players WHERE id = ?').get('jalen').display_name, 'Jalen Williams');
  db.close();
});

test('refuses to merge two records that both have a line in the same game', () => {
  const {mergeCanonicalPlayer} = require('../server/identity-review');
  const db = setup();
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('other', 'basketball', 'New Playr', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('g1', 'other', 't1', 'flashscore-web', 0, null, 12, 4, '{}', null, null, '2026-11-25T09:00:00.000Z');
  assert.deepEqual(mergeCanonicalPlayer(db, {sourceId: 'other', targetId: 'p1'}), {merged: false, reason: 'shared-game'});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM player_game_lines WHERE game_id = ?').get('g1').n, 2, 'no line is deleted');
  db.close();
});
