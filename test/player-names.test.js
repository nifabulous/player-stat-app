'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {putPlayerAlias} = require('../server/canonical-store');
const {nameKey, playerNameKeys} = require('../server/player-names');

test('one name key absorbs provider formatting differences', () => {
  assert.equal(nameKey("Royce O-Neale"), nameKey("Royce O'Neale"));
  assert.equal(nameKey('A.J. Johnson'), nameKey('AJ Johnson'));
  assert.equal(nameKey('Aj Johnson'), nameKey('AJ Johnson'));
  assert.equal(nameKey('Jaime Jaquez-Jr.'), nameKey('Jaime Jaquez Jr.'));
  assert.equal(nameKey('Bobby Portis Jr.'), nameKey('Bobby Portis'));
  assert.equal(nameKey('Scotty Pippen-Jr.'), nameKey('Scotty Pippen Jr.'));
  assert.equal(nameKey("José O'Neal Jr."), 'jose oneal');
  assert.equal(nameKey('Nikola Jokić'), 'nikola jokic');
  assert.equal(nameKey('Nene'), 'nene');
});

test('different people keep different keys', () => {
  assert.notEqual(nameKey('Jalen Williams'), nameKey('Jaylin Williams'));
  assert.notEqual(nameKey('Jalen Smith'), nameKey('Jabari Smith Jr.'));
});

test("a player's keys cover the display name and every resolved provider alias", () => {
  const db = openDb(':memory:');
  db.exec(`INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
    ('bailey', 'basketball', 'Airious Bailey', NULL, '2026-11-01T00:00:00.000Z'),
    ('other', 'basketball', 'Someone Else', NULL, '2026-11-01T00:00:00.000Z');`);
  putPlayerAlias(db, {provider: 'espn-schedule', providerPlayerId: '111', season: '2026/27', canonicalPlayerId: 'bailey', providerName: 'Ace Bailey', canonicalTeamId: null, resolution: 'reviewed', confidence: 1});
  putPlayerAlias(db, {provider: 'flashscore-web', providerPlayerId: 'fs-9', season: '2026/27', canonicalPlayerId: 'other', providerName: 'Wrong Guess', canonicalTeamId: null, resolution: 'unresolved', confidence: 0});
  const keys = playerNameKeys(db);
  assert.deepEqual([...keys.get('bailey')].sort(), ['ace bailey', 'airious bailey']);
  assert.deepEqual([...keys.get('other')], ['someone else'], 'unresolved aliases are not evidence');
  db.close();
});

test('a record holding two provider ids in one season is matched on its own name only', () => {
  const db = openDb(':memory:');
  db.exec(`INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES ('fused', 'basketball', 'Jaylin Williams', NULL, '2026-11-01T00:00:00.000Z');`);
  for (const [id, name] of [['4432823', 'Jaylin Williams'], ['4593803', 'Jalen Williams']]) {
    putPlayerAlias(db, {provider: 'espn-schedule', providerPlayerId: id, season: '2026/27', canonicalPlayerId: 'fused', providerName: name, canonicalTeamId: null, resolution: 'name-team', confidence: 0.8});
  }
  assert.deepEqual([...playerNameKeys(db).get('fused')], ['jaylin williams'], 'two ESPN athletes on one record means the aliases cannot be trusted');
  db.close();
});

test('history identity keys join one player across seasons and providers', () => {
  const {identityKeyResolver} = require('../server/player-names');
  const db = openDb(':memory:');
  db.exec(`INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES ('og', 'basketball', 'Ogugua Anunoby-OG', NULL, '2026-11-01T00:00:00.000Z');`);
  putPlayerAlias(db, {provider: 'espn-schedule', providerPlayerId: '3934719', season: '2026/27', canonicalPlayerId: 'og', providerName: 'OG Anunoby', canonicalTeamId: null, resolution: 'reviewed', confidence: 1});
  const identity = identityKeyResolver(db, {sport: 'basketball'});
  assert.equal(identity('OG Anunoby'), 'player:og');
  assert.equal(identity('Ogugua Anunoby-OG'), 'player:og');
  assert.equal(identity('Unknown Person'), 'name:unknown person');
  db.close();
});

test('preferred names come from ESPN without touching the identity name', () => {
  const {refreshPreferredNames} = require('../server/player-names');
  const db = openDb(':memory:');
  db.exec(`INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
    ('og', 'basketball', 'Ogugua Anunoby-OG', NULL, '2026-11-01T00:00:00.000Z'),
    ('fused', 'basketball', 'Jaylin Williams', NULL, '2026-11-01T00:00:00.000Z'),
    ('br', 'basketball', 'Royce O-Neale', NULL, '2026-11-01T00:00:00.000Z'),
    ('guess', 'basketball', 'Plain Name', NULL, '2026-11-01T00:00:00.000Z');`);
  const alias = (provider, id, player, name, resolution = 'name-team') => putPlayerAlias(db, {provider, providerPlayerId: id, season: '2026/27', canonicalPlayerId: player, providerName: name, canonicalTeamId: null, resolution, confidence: 0.8});
  alias('espn-schedule', '1', 'og', 'OG Anunoby', 'reviewed');
  alias('espn-schedule', '2', 'fused', 'Jaylin Williams');
  alias('espn-schedule', '3', 'fused', 'Jalen Williams');
  alias('basketball-reference', 'br:1', 'fused', 'Jaylin Williams', 'reviewed');
  alias('basketball-reference', 'br:2', 'br', "Royce O'Neale", 'reviewed');
  alias('espn-schedule', '4', 'guess', 'Someone Else', 'unresolved');
  const changed = refreshPreferredNames(db, {season: '2026/27'});
  const name = id => db.prepare('SELECT display_name AS display, preferred_name AS preferred FROM canonical_players WHERE id = ?').get(id);
  assert.deepEqual({...name('og')}, {display: 'Ogugua Anunoby-OG', preferred: 'OG Anunoby'});
  assert.deepEqual({...name('fused')}, {display: 'Jaylin Williams', preferred: 'Jaylin Williams'}, 'two ESPN athletes on one record: fall back to the reviewed roster name');
  assert.deepEqual({...name('br')}, {display: 'Royce O-Neale', preferred: "Royce O'Neale"}, 'no ESPN alias: use the reviewed roster name');
  assert.deepEqual({...name('guess')}, {display: 'Plain Name', preferred: null}, 'unresolved aliases never rename a player');
  assert.equal(changed, 3);
  assert.equal(refreshPreferredNames(db, {season: '2026/27'}), 0, 'a second run changes nothing');
  db.close();
});
