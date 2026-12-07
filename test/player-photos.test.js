'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {listPlayerPhotos, headshotUrl} = require('../server/player-photos');

function photoDb(rows) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE canonical_players (id TEXT PRIMARY KEY, sport TEXT NOT NULL, display_name TEXT NOT NULL, preferred_name TEXT);
    CREATE TABLE player_aliases (provider TEXT NOT NULL, provider_player_id TEXT NOT NULL, season TEXT NOT NULL,
      canonical_player_id TEXT NOT NULL, provider_name TEXT NOT NULL, resolution TEXT NOT NULL, confidence REAL NOT NULL)`);
  const players = new Map();
  for (const row of rows) players.set(row.playerId, row.sport || 'basketball');
  for (const [id, sport] of players) {
    const row = rows.find(r => r.playerId === id);
    db.prepare('INSERT INTO canonical_players (id, sport, display_name) VALUES (?, ?, ?)').run(id, sport, row.displayName);
    db.prepare(`INSERT INTO player_aliases (provider, provider_player_id, season, canonical_player_id, provider_name, resolution, confidence)
      VALUES ('espn-schedule', ?, '2026/27', ?, ?, ?, 0.8)`).run(row.athleteId, id, row.providerName, row.resolution);
  }
  return db;
}

test('a name-matched ESPN alias gives the headshot URL; the lookup ignores accents and punctuation', () => {
  const db = photoDb([
    {playerId: 'p1', displayName: 'LeBron James', providerName: 'LeBron James', athleteId: '1966', resolution: 'name-team'},
    {playerId: 'p2', displayName: 'Royce O-Neale', providerName: "Royce O'Neale", athleteId: '4066', resolution: 'name-team'},
  ]);
  assert.deepEqual(listPlayerPhotos(db), {
    p1: 'https://a.espncdn.com/combiner/i?img=/i/headshots/nba/players/full/1966.png&w=120&h=87',
    p2: 'https://a.espncdn.com/combiner/i?img=/i/headshots/nba/players/full/4066.png&w=120&h=87',
  });
});

test('a name that does not match is left out unless a person reviewed the alias', () => {
  const db = photoDb([
    {playerId: 'p1', displayName: 'Mohamed Bamba', providerName: 'Mo Bamba', athleteId: '3917', resolution: 'name-team'},
    {playerId: 'p2', displayName: 'Ogugua Anunoby-OG', providerName: 'OG Anunoby', athleteId: '4066', resolution: 'reviewed'},
  ]);
  assert.deepEqual(Object.keys(listPlayerPhotos(db)), ['p2']);
});

test('unresolved aliases and non-numeric athlete ids never produce a URL', () => {
  const db = photoDb([
    {playerId: 'p1', displayName: 'Ann Attack', providerName: 'Ann Attack', athleteId: '12', resolution: 'unresolved'},
    {playerId: 'p2', displayName: 'Bob Back', providerName: 'Bob Back', athleteId: '../etc', resolution: 'name-team'},
  ]);
  assert.deepEqual(listPlayerPhotos(db), {});
});

test('football has no headshot source yet, so it returns no photos', () => {
  const db = photoDb([{playerId: 'p1', displayName: 'LeBron James', providerName: 'LeBron James', athleteId: '1966', resolution: 'name-team'}]);
  assert.deepEqual(listPlayerPhotos(db, {sport: 'football'}), {});
});

test('headshotUrl asks the ESPN image combiner for a small resized copy', () => {
  // The plain /i/headshots/... path ignores width/height query parameters and always returns the
  // 600x436 original (about 200 KB). The combiner endpoint really resizes.
  assert.equal(headshotUrl('1966'), 'https://a.espncdn.com/combiner/i?img=/i/headshots/nba/players/full/1966.png&w=120&h=87');
  assert.equal(headshotUrl('1966', 240), 'https://a.espncdn.com/combiner/i?img=/i/headshots/nba/players/full/1966.png&w=240&h=174');
  assert.equal(headshotUrl('1966', 600), 'https://a.espncdn.com/i/headshots/nba/players/full/1966.png', 'full size uses the original file');
  assert.equal(headshotUrl('1966', 999), headshotUrl('1966'), 'unknown sizes fall back to the avatar size');
});

test('an ESPN alias matching the public name gets a headshot even when the identity name is a provider slug', () => {
  const db = photoDb([
    {playerId: 'p1', displayName: 'Jaime Jaquez-Jr.', providerName: 'Jaime Jaquez Jr.', athleteId: '4433136', resolution: 'name-team'},
    {playerId: 'p2', displayName: 'Ogugua Anunoby-OG', providerName: 'OG Anunoby', athleteId: '3934719', resolution: 'name-team'},
  ]);
  db.prepare("UPDATE canonical_players SET preferred_name = 'OG Anunoby' WHERE id = 'p2'").run();
  assert.deepEqual(Object.keys(listPlayerPhotos(db)).sort(), ['p1', 'p2']);
});
