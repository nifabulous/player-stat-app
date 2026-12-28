'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {putAvailabilityEvidence} = require('../server/predictions');
const {compactPayloadObject} = require('../server/payload-compact');

test('availability evidence is stored without athlete links, logos and headshots', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('h', 'basketball', 'NBA', 'Home', 1), ('a', 'basketball', 'NBA', 'Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('p', 'basketball', 'Player', NULL, '2026-11-27T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('g', 'basketball', 'NBA', '2026/27', '2026-11-28T20:00:00.000Z', 'scheduled', 'h', 'a', 'fixture', '2026-11-27T00:00:00.000Z');
  `);
  putAvailabilityEvidence(db, {gameId: 'g', playerId: 'p', source: 'espn-injuries', observedAt: '2026-11-27T12:00:00.000Z',
    payload: {shortComment: 'Ankle', athlete: {id: '1', headshot: {href: 'x'}, links: [{href: 'y'}], team: {logos: [{href: 'z'}]}}}});
  const stored = JSON.parse(db.prepare('SELECT payload_json AS p FROM player_availability_evidence').get().p);
  assert.deepEqual(stored, {shortComment: 'Ankle', athlete: {id: '1', team: {}}});
  db.close();
});

test('the player news feed ESPN nests under the athlete is not stored, other notes are', () => {
  assert.deepEqual(compactPayloadObject({notes: 'kept', athlete: {displayName: 'Player', notes: {items: [{text: 'long'}]}}}),
    {notes: 'kept', athlete: {displayName: 'Player'}});
});
