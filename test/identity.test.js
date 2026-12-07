'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {resolveTeam, resolvePlayer, resolveGame, normalizePersonName} = require('../server/identity');

test('normalizes names without dropping tokens', () => {
  assert.equal(normalizePersonName('  Shai Gilgeous-Alexander '), 'shai gilgeous alexander');
  assert.equal(normalizePersonName('O.G. Anunoby'), 'o g anunoby');
});

test('resolves aliases, safe exact matches, and refuses ambiguous names', () => {
  const db = openDb(':memory:');
  const team = resolveTeam(db, {provider: 'fixture', providerTeamId: 't1', season: '2026/27', sport: 'basketball', league: 'NBA', name: 'Home Team', idFactory: () => 'ct1'});
  assert.equal(team.id, 'ct1');
  const first = resolvePlayer(db, {provider: 'fixture', providerPlayerId: 'p1', season: '2026/27', providerName: 'Alex Smith', providerTeamId: 't1', canonicalTeamId: 'ct1', idFactory: () => 'cp1'});
  assert.equal(first.id, 'cp1');
  const same = resolvePlayer(db, {provider: 'fixture', providerPlayerId: 'p1', season: '2026/27', providerName: 'A. Smith', providerTeamId: 't1', canonicalTeamId: 'ct1', idFactory: () => 'wrong'});
  assert.equal(same.id, 'cp1');
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('cp-existing', 'basketball', 'Alex Smith', null, '2026-11-24T00:00:00.000Z');
  const ambiguous = resolvePlayer(db, {provider: 'fixture', providerPlayerId: 'p2', season: '2026/27', providerName: 'Alex Smith', providerTeamId: 't1', canonicalTeamId: 'ct1', idFactory: () => 'cp2'});
  assert.equal(ambiguous.resolution, 'unresolved');
  assert.equal(ambiguous.id, 'cp2');
  db.close();
});

test('requires compatible team context before matching a same-name player', () => {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('ct1', 'basketball', 'NBA', 'Home Team', 1);
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('ct2', 'basketball', 'NBA', 'Away Team', 1);
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('cp-existing', 'basketball', 'Alex Smith', null, '2026-11-24T00:00:00.000Z');
  db.prepare("INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run('g1', 'basketball', 'NBA', '2026/27', '2026-11-24T00:00:00.000Z', 'final', 'ct1', 'ct2', 'fixture', '2026-11-24T00:00:00.000Z');
  db.prepare("INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run('g1', 'cp-existing', 'ct1', 'fixture', 1, null, 30, 20, '{}', null, null, '2026-11-24T00:00:00.000Z');
  const resolved = resolvePlayer(db, {provider: 'other-provider', providerPlayerId: 'p2', season: '2026/27', providerName: 'Alex Smith', providerTeamId: 'other-away', canonicalTeamId: 'ct2', idFactory: () => 'cp-new'});
  assert.equal(resolved.resolution, 'unresolved');
  assert.equal(resolved.id, 'cp-new');
  db.close();
});

test('preserves a canonical game across a rescheduled provider observation', () => {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('t1', 'basketball', 'NBA', 'Home Team', 1);
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('t2', 'basketball', 'NBA', 'Away Team', 1);
  db.prepare("INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run('g1', 'basketball', 'NBA', '2026/27', '2026-11-24T00:00:00.000Z', 'scheduled', 't1', 't2', 'fixture', '2026-11-24T00:00:00.000Z');
  db.prepare('INSERT INTO game_sources (game_id, provider, provider_game_id, status, scheduled_at, payload_json, payload_hash, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('g1', 'fixture', 'pg1', 'scheduled', '2026-11-24T00:00:00.000Z', '{}', 'h1', '2026-11-24T00:00:00.000Z');
  const resolved = resolveGame(db, {provider: 'fixture', providerGameId: 'pg1', season: '2026/27', league: 'NBA', scheduledAt: '2026-11-25T00:00:00.000Z', homeTeamId: 't1', awayTeamId: 't2', idFactory: () => 'wrong'});
  assert.equal(resolved.id, 'g1');
  db.close();
});

test('does not merge a distinct same-team game merely because it is within 72 hours', () => {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('t1', 'basketball', 'NBA', 'Home Team', 1);
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('t2', 'basketball', 'NBA', 'Away Team', 1);
  db.prepare("INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run('g1', 'basketball', 'NBA', '2026/27', '2026-11-24T00:00:00.000Z', 'final', 't1', 't2', 'fixture', '2026-11-24T00:00:00.000Z');
  const resolved = resolveGame(db, {provider: 'fixture', providerGameId: 'pg-new', season: '2026/27', league: 'NBA', scheduledAt: '2026-11-25T00:00:00.000Z', homeTeamId: 't1', awayTeamId: 't2', idFactory: () => 'g2'});
  assert.equal(resolved.id, 'g2');
  db.close();
});

test('a same-name record that already holds another athlete from this provider is not a match', () => {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('ct1', 'basketball', 'NBA', 'Home Team', 1);
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('ct2', 'basketball', 'NBA', 'Away Team', 1);
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('cp-existing', 'basketball', 'Alex Smith', null, '2026-11-24T00:00:00.000Z');
  db.prepare("INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run('g1', 'basketball', 'NBA', '2026/27', '2026-11-24T00:00:00.000Z', 'final', 'ct1', 'ct2', 'fixture', '2026-11-24T00:00:00.000Z');
  db.prepare("INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run('g1', 'cp-existing', 'ct1', 'fixture', 1, null, 30, 20, '{}', null, null, '2026-11-24T00:00:00.000Z');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('fixture', 'p1', '2026/27', 'cp-existing', 'Alex Smith', 'ct1', 'name-team', 0.8, null);
  const second = resolvePlayer(db, {provider: 'fixture', providerPlayerId: 'p9', season: '2026/27', providerName: 'Alex Smith', providerTeamId: 't1', canonicalTeamId: 'ct1', idFactory: () => 'cp-second'});
  assert.equal(second.resolution, 'unresolved');
  assert.equal(second.id, 'cp-second');
  db.close();
});
