'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {
  startImportRun,
  finishImportRun,
  putTeamAlias,
  putPlayerAlias,
  putGameSource,
  listGames,
  listImportRuns,
} = require('../server/canonical-store');

function setup() {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('t1', 'basketball', 'NBA', 'Team 1', 1);
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('t2', 'basketball', 'NBA', 'Team 2', 1);
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('p1', 'basketball', 'Player 1', null, '2026-11-24T00:00:00.000Z');
  db.prepare("INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run('g1', 'basketball', 'NBA', '2026/27', '2026-11-24T00:00:00.000Z', 'final', 't1', 't2', 100, 98, 'fixture-provider', '2026-11-24T09:00:00.000Z');
  return db;
}

test('stores import runs, aliases, sources, and idempotent observations', () => {
  const db = setup();
  const run = startImportRun(db, {id: 'run-1', season: '2026/27', requestedSource: 'auto', selectedSource: 'fixture-provider', now: '2026-11-24T09:00:00.000Z'});
  assert.equal(run.status, 'running');
  putTeamAlias(db, {provider: 'fixture-provider', providerTeamId: 'pt1', season: '2026/27', canonicalTeamId: 't1'});
  putPlayerAlias(db, {provider: 'fixture-provider', providerPlayerId: 'pp1', season: '2026/27', canonicalPlayerId: 'p1', providerName: 'Player 1', canonicalTeamId: 't1', resolution: 'provider-id', confidence: 1});
  assert.throws(() => putPlayerAlias(db, {provider: 'fixture-provider', providerPlayerId: 'pp1', season: '2026/27', canonicalPlayerId: 'other', providerName: 'Player 1', resolution: 'reviewed', confidence: .95}), /cannot be rebound/);
  const source = {gameId: 'g1', provider: 'fixture-provider', providerGameId: 'pg1', status: 'final', scheduledAt: '2026-11-24T00:00:00.000Z', homeScore: 100, awayScore: 98, payload: {id: 'pg1', score: [100, 98]}, fetchedAt: '2026-11-24T09:00:00.000Z', importRunId: 'run-1'};
  assert.equal(putGameSource(db, source).observationInserted, true);
  assert.equal(putGameSource(db, source).observationInserted, false);
  finishImportRun(db, 'run-1', {status: 'succeeded', finishedAt: '2026-11-24T09:01:00.000Z', counters: {canonicalGamesChanged: 1}, summary: {warnings: []}});
  assert.equal(listImportRuns(db)[0].status, 'succeeded');
  assert.equal(listGames(db, {season: '2026/27', status: 'final'}).length, 1);
  db.close();
});

test('rejects secret-bearing summaries', () => {
  const db = openDb(':memory:');
  assert.throws(() => startImportRun(db, {season: '2026/27', requestedSource: 'auto', summary: {apiKey: 'secret'}}), /secret-bearing/);
  db.close();
});
