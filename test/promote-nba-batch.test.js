'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb, readSport} = require('../server/db');
const {startImportRun, listImportRuns} = require('../server/canonical-store');
const {promoteNbaBatch} = require('../server/promote-nba-batch');

function batch(points = [20, 18]) {
  return {
    sport: 'basketball', league: 'NBA', season: '2026/27', provider: 'fixture-provider',
    fetchedAt: '2026-11-24T09:00:00.000Z', requestedDate: '2026-11-24',
    teams: [
      {providerTeamId: 't-home', name: 'Home Team', sourceUrl: 'https://example.test/home'},
      {providerTeamId: 't-away', name: 'Away Team', sourceUrl: 'https://example.test/away'},
    ],
    games: [{
      providerGameId: 'g-1', scheduledAt: '2026-11-24T00:00:00.000Z', status: 'final',
      homeProviderTeamId: 't-home', awayProviderTeamId: 't-away', homeScore: points[0], awayScore: points[1],
      sourceUrl: 'https://example.test/game/g-1', payload: {id: 'g-1', points},
      playerLines: [
        {providerPlayerId: 'p-home', providerName: 'Home Player', providerTeamId: 't-home', started: true, rawPosition: null, minutes: 30, points: points[0], counts: {gp: 1, min: 30, fga: 10, fgm: 7, tpa: 3, tpm: 2, fta: 4, ftm: 4, reb: 5, ast: 4, stl: 1, blk: 0, tov: 2}, rating: null, sourceUrl: 'https://example.test/player/p-home'},
        {providerPlayerId: 'p-away', providerName: 'Away Player', providerTeamId: 't-away', started: false, rawPosition: 'C', minutes: 30, points: points[1], counts: {gp: 1, min: 30, fga: 10, fgm: 6, tpa: 2, tpm: 1, fta: 5, ftm: 4, reb: 6, ast: 3, stl: 0, blk: 1, tov: 2}, rating: null, sourceUrl: 'https://example.test/player/p-away'},
      ],
    }],
  };
}

test('promotes a valid batch and is idempotent', () => {
  const db = openDb(':memory:');
  const run = startImportRun(db, {id: 'run-1', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider', now: '2026-11-24T09:00:00.000Z'});
  const first = promoteNbaBatch(db, batch(), {importRunId: run.id, now: '2026-11-24T09:01:00.000Z'});
  assert.equal(first.status, 'succeeded');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM games').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM player_game_lines').get().n, 2);
  assert.equal(readSport(db, 'basketball').players.length, 2);
  const secondRun = startImportRun(db, {id: 'run-2', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider', now: '2026-11-24T10:00:00.000Z'});
  const second = promoteNbaBatch(db, batch(), {importRunId: secondRun.id, now: '2026-11-24T10:01:00.000Z'});
  assert.equal(second.counters.canonicalGamesChanged, 0);
  assert.equal(second.counters.playerLinesChanged, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM game_source_observations').get().n, 1);
  assert.equal(listImportRuns(db).at(-1).status, 'succeeded');
  db.close();
});

test('does not rebuild the current read model when an identical payload is re-imported', () => {
  const db = openDb(':memory:');
  const firstRun = startImportRun(db, {id: 'run-read-model-1', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider', now: '2026-11-24T09:00:00.000Z'});
  promoteNbaBatch(db, batch(), {importRunId: firstRun.id, now: '2026-11-24T09:01:00.000Z'});
  const firstSync = db.prepare("SELECT value FROM meta WHERE key = 'basketball.syncedAt'").get().value;
  const secondRun = startImportRun(db, {id: 'run-read-model-2', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider', now: '2026-11-24T10:00:00.000Z'});
  promoteNbaBatch(db, batch(), {importRunId: secondRun.id, now: '2026-11-24T10:01:00.000Z'});
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'basketball.syncedAt'").get().value, firstSync);
  db.close();
});

test('rolls back a final-score reconciliation failure', () => {
  const db = openDb(':memory:');
  const run = startImportRun(db, {id: 'run-bad', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider'});
  const invalid = batch();
  invalid.games[0].homeScore = 100;
  assert.throws(() => promoteNbaBatch(db, invalid, {importRunId: run.id}), /do not reconcile/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM canonical_teams').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM games').get().n, 0);
  assert.equal(listImportRuns(db)[0].status, 'failed');
  db.close();
});

test('counts a corrected game once when score and payload both change', () => {
  const db = openDb(':memory:');
  const firstRun = startImportRun(db, {id: 'run-correction-1', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider'});
  promoteNbaBatch(db, batch(), {importRunId: firstRun.id, now: '2026-11-24T09:00:00.000Z'});
  const secondRun = startImportRun(db, {id: 'run-correction-2', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider'});
  const corrected = batch([21, 18]);
  const result = promoteNbaBatch(db, corrected, {importRunId: secondRun.id, now: '2026-11-24T10:00:00.000Z'});
  assert.equal(result.counters.canonicalGamesChanged, 1);
  db.close();
});

test('refreshes unchanged final-game lines when ESPN adds DNP roster rows', () => {
  const db = openDb(':memory:');
  const firstRun = startImportRun(db, {id: 'run-dnp-1', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider'});
  promoteNbaBatch(db, batch(), {importRunId: firstRun.id, now: '2026-11-24T09:00:00.000Z'});
  const secondRun = startImportRun(db, {id: 'run-dnp-2', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider'});
  const withDnp = batch();
  withDnp.games[0].playerLines = [...withDnp.games[0].playerLines, {
    providerPlayerId: 'p-home-dnp', providerName: 'Home DNP', providerTeamId: 't-home', started: false, rawPosition: 'SG', minutes: 0, points: 0,
    played: false, availabilityStatus: 'did-not-play', notPlayedReason: 'INACTIVE',
    counts: {gp: 0, min: 0, fga: 0, fgm: 0, tpa: 0, tpm: 0, fta: 0, ftm: 0, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0}, rating: null, sourceUrl: null,
  }];
  const result = promoteNbaBatch(db, withDnp, {importRunId: secondRun.id, now: '2026-11-24T10:00:00.000Z'});
  assert.equal(result.counters.playerLinesChanged, 3);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM player_game_lines WHERE played = 0").get().n, 1);
  db.close();
});

test('positions-only ignores non-final fixtures', () => {
  const db = openDb(':memory:');
  const firstRun = startImportRun(db, {id: 'run-positions-1', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider'});
  promoteNbaBatch(db, batch(), {importRunId: firstRun.id, now: '2026-11-24T09:00:00.000Z'});
  const secondRun = startImportRun(db, {id: 'run-positions-2', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider'});
  const positioned = batch();
  positioned.games[0].playerLines[0].rawPosition = 'PG';
  positioned.games.push({providerGameId: 'scheduled-game', scheduledAt: '2026-11-25T00:00:00.000Z', status: 'scheduled', homeProviderTeamId: 't-home', awayProviderTeamId: 't-away', homeScore: null, awayScore: null, payload: {id: 'scheduled-game'}, playerLines: []});
  assert.doesNotThrow(() => promoteNbaBatch(db, positioned, {importRunId: secondRun.id, positionsOnly: true, now: '2026-11-24T10:00:00.000Z'}));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM games').get().n, 1);
  db.close();
});

test('positions-only promotes official roster evidence without rewriting game lines', () => {
  const db = openDb(':memory:');
  const firstRun = startImportRun(db, {id: 'run-roster-1', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider'});
  promoteNbaBatch(db, batch(), {importRunId: firstRun.id, now: '2026-11-24T09:00:00.000Z'});
  const before = db.prepare('SELECT game_id AS gameId, player_id AS playerId, counts_json AS counts FROM player_game_lines ORDER BY player_id').all();
  const secondRun = startImportRun(db, {id: 'run-roster-2', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider'});
  const positioned = batch();
  positioned.positionRows = [{
    providerPlayerId: 'p-home', providerName: 'Home Player', providerTeamId: 't-home', rawPosition: 'PG',
    sourceUrl: 'https://example.test/player/p-home',
    positionEvidence: {source: 'official', rawPosition: 'PG', sourceUrl: 'https://example.test/player/p-home', retrievedAt: '2026-11-24T10:00:00.000Z'},
  }];
  const result = promoteNbaBatch(db, positioned, {importRunId: secondRun.id, positionsOnly: true, now: '2026-11-24T10:00:00.000Z'});
  const after = db.prepare('SELECT game_id AS gameId, player_id AS playerId, counts_json AS counts FROM player_game_lines ORDER BY player_id').all();
  assert.deepEqual(after, before);
  assert.equal(result.counters.positionEvidenceRows, 1);
  const evidence = db.prepare("SELECT primary_position AS position, source FROM player_positions WHERE season = '2026/27' AND primary_position = 'PG'").get();
  assert.equal(evidence.position, 'PG');
  assert.equal(evidence.source, 'official');
  db.close();
});

test('verified roster positions are not overwritten by broader daily provider evidence', () => {
  const db = openDb(':memory:');
  const firstRun = startImportRun(db, {id: 'run-verified-position-1', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider'});
  promoteNbaBatch(db, batch(), {importRunId: firstRun.id, now: '2026-11-24T09:00:00.000Z'});
  const playerId = db.prepare("SELECT id FROM canonical_players WHERE display_name = 'Home Player'").get().id;
  db.prepare("INSERT INTO player_positions (player_id, season, primary_position, secondary_position, source, confidence, source_url, retrieved_at) VALUES (?, '2026/27', 'SG', NULL, 'verified', 1, 'https://www.basketball-reference.com/teams/ATL/2027.html', '2026-11-26T20:00:00.000Z')").run(playerId);
  const secondRun = startImportRun(db, {id: 'run-verified-position-2', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider'});
  const provider = batch();
  provider.games[0].playerLines[0].rawPosition = 'PG';
  provider.games[0].playerLines[0].positionEvidence = {source: 'official', rawPosition: 'PG', sourceUrl: 'https://example.test/espn-roster', retrievedAt: '2026-11-26T20:01:00.000Z'};
  promoteNbaBatch(db, provider, {importRunId: secondRun.id, positionsOnly: true, now: '2026-11-26T20:01:00.000Z'});
  const position = db.prepare("SELECT primary_position AS primaryPosition, source FROM player_positions WHERE player_id = ? AND season = '2026/27'").get(playerId);
  assert.equal(position.primaryPosition, 'SG');
  assert.equal(position.source, 'verified');
  db.close();
});
