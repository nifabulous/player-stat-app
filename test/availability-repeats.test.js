'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importEspnInjuryReport} = require('../server/injury-reports');
const {putAvailabilityEvidence} = require('../server/prediction-queries');
const {pruneRepeatedAvailability} = require('../server/availability-repeats');

function seeded() {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('h', 'basketball', 'NBA', 'Example Team', 1), ('a', 'basketball', 'NBA', 'Away Team', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('p', 'basketball', 'Player', '2026-11-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('g', 'basketball', 'NBA', '2026/27', '2026-11-30T00:00:00.000Z', 'scheduled', 'h', 'a', 'fixture', '2026-11-20T00:00:00.000Z');
  `);
  return db;
}

const at = hour => new Date(Date.parse('2026-11-25T00:00:00.000Z') + hour * 3_600_000).toISOString();

function put(db, hour, extra = {}) {
  putAvailabilityEvidence(db, {gameId: 'g', playerId: 'p', source: 'espn-injuries', status: 'out',
    sourceUrl: 'https://injuries.test', observedAt: at(hour), confidence: 0.9, payload: {shortComment: 'Ankle'}, ...extra});
}

const hours = db => db.prepare('SELECT observed_at AS t FROM player_availability_evidence ORDER BY observed_at').all()
  .map(row => (Date.parse(row.t) - Date.parse(at(0))) / 3_600_000);

test('of one unchanged record the first, the latest and one every six hours stay', () => {
  const db = seeded();
  for (let hour = 0; hour <= 14; hour += 1) put(db, hour);
  const dry = pruneRepeatedAvailability(db);
  assert.equal(hours(db).length, 15);
  const applied = pruneRepeatedAvailability(db, {apply: true});
  assert.equal(applied.removed, dry.removable);
  assert.deepEqual(hours(db), [0, 6, 12, 14]);
  db.close();
});

test('every change survives, on both sides of it, and news alone is not a change', () => {
  const db = seeded();
  put(db, 0);
  put(db, 1, {payload: {shortComment: 'Ankle', athlete: {status: {name: 'Active'}}}});
  put(db, 2);
  put(db, 3, {status: 'questionable'});
  put(db, 4, {status: 'questionable'});
  put(db, 5, {status: 'questionable', payload: {shortComment: 'Game-time decision'}});
  pruneRepeatedAvailability(db, {apply: true});
  assert.deepEqual(hours(db), [0, 2, 3, 4, 5]);
  db.close();
});

test('an injury import does not keep every unchanged record it writes', () => {
  const db = seeded();
  const report = hour => importEspnInjuryReport(db, {
    sport: 'basketball', league: 'NBA', season: '2026/27', provider: 'espn-injuries', sourceUrl: 'https://injuries.test', observedAt: at(hour),
    injuries: [{providerInjuryId: 'inj-1', providerPlayerId: 'p-1', providerName: 'Example Player', providerTeamId: 'team-provider',
      providerTeamName: 'Example Team', reportedStatus: 'out', availabilityStatus: 'out', injuryDate: at(0), shortComment: 'Out',
      longComment: null, detail: 'Knee', returnDate: null, sourceUrl: 'https://injuries.test/player/p-1', payload: {id: 'inj-1'}}],
  }, {season: '2026/27', now: at(hour)});
  for (let hour = 0; hour <= 4; hour += 1) report(hour);
  assert.deepEqual(hours(db), [0, 4]);
  db.close();
});
