'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {fetchEspnInjuryReport, normalizeEspnInjuries} = require('../server/providers/espn-injuries');
const {openDb} = require('../server/db');
const {importEspnInjuryReport, listInjuryReports} = require('../server/injury-reports');

function response(body) { return {ok: true, async json() { return body; }}; }

test('normalizes ESPN injury rows into daily player/team snapshots', () => {
  const report = normalizeEspnInjuries({
    timestamp: '2026-11-25T08:00:00Z',
    season: {year: 2027, displayName: '2026-27'},
    injuries: [{id: '20', displayName: 'Example Team', injuries: [{
      id: 'inj-1', status: 'Out', date: '2026-11-24T22:00Z',
      shortComment: 'Player will not play.', longComment: 'Unavailable with an injury.',
      athlete: {displayName: 'Example Player', team: {id: '20', displayName: 'Example Team'}, position: {abbreviation: 'G'}, links: [{rel: ['playercard'], href: 'https://www.espn.com/nba/player/_/id/123/example-player'}]},
      details: {type: 'Knee', returnDate: '2026-12-01'},
    }]}],
  }, {now: '2026-11-25T09:00:00.000Z'});
  assert.equal(report.season, '2026/27');
  assert.equal(report.injuries.length, 1);
  assert.deepEqual({...report.injuries[0], payload: undefined}, {
    providerInjuryId: 'inj-1', providerPlayerId: '123', providerName: 'Example Player', providerTeamId: '20', providerTeamName: 'Example Team',
    reportedStatus: 'out', availabilityStatus: 'out', injuryDate: '2026-11-24T22:00Z', shortComment: 'Player will not play.', longComment: 'Unavailable with an injury.',
    detail: 'Knee', returnDate: '2026-12-01', sourceUrl: 'https://www.espn.com/nba/player/_/id/123/example-player', payload: undefined,
  });
  assert.equal(typeof report.injuries[0].payload, 'object');
});

test('fetches ESPN injury report from the public endpoint', async () => {
  let requested = null;
  const report = await fetchEspnInjuryReport({
    fetchImpl: async url => { requested = String(url); return response({timestamp: '2026-11-25T08:00:00Z', season: {year: 2027}, injuries: []}); },
    baseUrl: 'https://injuries.test', now: '2026-11-25T09:00:00.000Z',
  });
  assert.equal(requested, 'https://injuries.test');
  assert.equal(report.injuries.length, 0);
  assert.equal(report.sourceUrl, 'https://injuries.test');
});

test('stores injury snapshots and links them to future-game availability evidence', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('inj-team', 'basketball', 'NBA', 'Example Team', 1);
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('inj-away', 'basketball', 'NBA', 'Away Team', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES ('inj-game', 'basketball', 'NBA', '2026/27', '2026-11-26T00:00:00.000Z', 'scheduled', 'inj-team', 'inj-away', NULL, NULL, 'fixture', '2026-11-25T09:00:00.000Z');
  `);
  const result = importEspnInjuryReport(db, {
    sport: 'basketball', league: 'NBA', season: '2026/27', provider: 'espn-injuries', sourceUrl: 'https://injuries.test', observedAt: '2026-11-25T08:00:00.000Z', injuries: [{
      providerInjuryId: 'inj-1', providerPlayerId: 'p-1', providerName: 'Example Player', providerTeamId: 'inj-team-provider', providerTeamName: 'Example Team',
      reportedStatus: 'out', availabilityStatus: 'out', injuryDate: '2026-11-25T07:00:00.000Z', shortComment: 'Out', longComment: null,
      detail: 'Knee', returnDate: null, sourceUrl: 'https://injuries.test/player/p-1', payload: {id: 'inj-1'},
    }],
  }, {season: '2026/27', now: '2026-11-25T09:00:00.000Z'});
  assert.equal(result.rows, 1);
  assert.equal(result.availabilityEvidence, 1);
  assert.equal(listInjuryReports(db, {season: '2026/27'}).length, 1);
  assert.equal(db.prepare('SELECT status FROM player_availability_evidence WHERE game_id = ?').get('inj-game').status, 'out');
  db.close();
});

test('lists only the newest injury snapshot by default and can include history explicitly', () => {
  const db = openDb(':memory:');
  const insert = db.prepare(`INSERT INTO player_injury_reports
    (sport, league, season, provider, provider_injury_id, provider_player_id, player_name, reported_status, availability_status, observed_at, payload_json)
    VALUES ('basketball', 'NBA', '2026/27', 'espn-injuries', ?, ?, ?, 'out', 'out', ?, '{}')`);
  insert.run('old-injury', 'old-player', 'Old Snapshot Player', '2026-11-25T08:00:00.000Z');
  insert.run('new-injury', 'new-player', 'Newest Snapshot Player', '2026-11-25T09:00:00.000Z');

  const latest = listInjuryReports(db, {season: '2026/27'});
  assert.deepEqual(latest.map(row => row.playerName), ['Newest Snapshot Player']);
  assert.equal(latest[0].observedAt, '2026-11-25T09:00:00.000Z');

  const history = listInjuryReports(db, {season: '2026/27', latestOnly: false});
  assert.deepEqual(history.map(row => row.playerName), ['Newest Snapshot Player', 'Old Snapshot Player']);
  db.close();
});

test('joins ESPN injury detail parts with commas, not middle dots', () => {
  const report = normalizeEspnInjuries({
    timestamp: '2026-11-25T08:00:00Z', season: {year: 2027},
    injuries: [{id: '20', displayName: 'Example Team', injuries: [{
      id: 'inj-2', status: 'Out', athlete: {displayName: 'Example Player', team: {id: '20'}, links: [{rel: ['playercard'], href: 'https://www.espn.com/nba/player/_/id/124/x'}]},
      details: {type: 'Knee', detail: 'Surgery', location: 'Leg', side: 'Right'},
    }]}],
  }, {now: '2026-11-25T09:00:00.000Z'});
  assert.equal(report.injuries[0].detail, 'Knee, Surgery, Leg, Right');
});

test('lists stored legacy injury detail with plain comma separators', () => {
  const db = openDb(':memory:');
  importEspnInjuryReport(db, {
    sport: 'basketball', league: 'NBA', season: '2026/27', provider: 'espn-injuries', sourceUrl: 'https://injuries.test', observedAt: '2026-11-25T08:00:00.000Z', injuries: [{
      providerInjuryId: 'inj-3', providerPlayerId: 'p-3', providerName: 'Legacy Player', providerTeamId: 't-3', providerTeamName: 'Legacy Team',
      reportedStatus: 'out', availabilityStatus: 'out', injuryDate: null, shortComment: null, longComment: null,
      detail: 'Lower Leg · Bruise · Leg · Right', returnDate: null, sourceUrl: null, payload: {},
    }],
  }, {season: '2026/27', now: '2026-11-25T09:00:00.000Z'});
  assert.equal(listInjuryReports(db, {season: '2026/27'})[0].detail, 'Lower Leg, Bruise, Leg, Right');
  db.close();
});

test('a player relisted under a new ESPN injury id is not cleared or marked available', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('relist-team', 'basketball', 'NBA', 'Relist Team', 1), ('relist-away', 'basketball', 'NBA', 'Away', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES ('relist-game', 'basketball', 'NBA', '2026/27', '2026-11-28T00:00:00.000Z', 'scheduled', 'relist-team', 'relist-away', NULL, NULL, 'fixture', '2026-11-25T09:00:00.000Z');
  `);
  const snapshot = (observedAt, injury) => importEspnInjuryReport(db, {
    sport: 'basketball', league: 'NBA', season: '2026/27', provider: 'espn-injuries', sourceUrl: 'https://injuries.test', observedAt, injuries: [{
      providerPlayerId: 'p-relist', providerName: 'Relist Player', providerTeamId: 'relist-team', providerTeamName: 'Relist Team',
      injuryDate: null, shortComment: null, longComment: null, returnDate: null, sourceUrl: null, payload: {}, ...injury,
    }],
  }, {season: '2026/27', now: observedAt});
  snapshot('2026-11-26T08:00:00.000Z', {providerInjuryId: 'inj-old', reportedStatus: 'out', availabilityStatus: 'out', detail: 'Knee'});
  const result = snapshot('2026-11-27T08:00:00.000Z', {providerInjuryId: 'inj-new', reportedStatus: 'day-to-day', availabilityStatus: 'questionable', detail: 'Ankle'});
  assert.equal(result.cleared, 0);
  const latest = listInjuryReports(db, {season: '2026/27'});
  assert.deepEqual(latest.map(row => row.availabilityStatus), ['questionable'], 'one row for the player, not cleared plus injured');
  const omitted = {season:'2026/27',observedAt:'2026-11-27T09:00:00.000Z',injuries:[]};
  assert.equal(importEspnInjuryReport(db, omitted).cleared, 1);
  assert.equal(listInjuryReports(db, {season:omitted.season})[0].availabilityStatus, 'unknown');
  assert.equal(db.prepare('SELECT status FROM player_availability_evidence WHERE observed_at=?').get(omitted.observedAt).status, 'unknown');
  assert.equal(importEspnInjuryReport(db, {...omitted,observedAt:'2026-11-27T10:00:00.000Z'}).cleared, 0);
  // Importing an older empty snapshot after a newer injury report must not fabricate clearance from the newer report
  const newerOut = snapshot('2026-11-27T12:00:00.000Z', {providerInjuryId: 'inj-later', reportedStatus: 'out', availabilityStatus: 'out', detail: 'Hamstring'});
  assert.equal(newerOut.rows, 1);
  const olderBackfill = importEspnInjuryReport(db, {season: '2026/27', observedAt: '2026-11-25T12:00:00.000Z', injuries: []});
  assert.equal(olderBackfill.cleared, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM player_injury_reports WHERE observed_at = ?').get('2026-11-25T12:00:00.000Z').c, 0);
  db.close();
});
