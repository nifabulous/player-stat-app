'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {runDataIntegrityAgent} = require('../server/agents/data-integrity');

function seedAuditedRun(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active)
      VALUES ('agent-home', 'basketball', 'NBA', 'Agent Home', 1), ('agent-away', 'basketball', 'NBA', 'Agent Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('agent-player', 'basketball', 'Agent Player', '2026-12-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('agent-game', 'basketball', 'NBA', '2026/27', '2026-12-18T00:00:00.000Z', 'scheduled', 'agent-home', 'agent-away', 'fixture', '2026-12-17T00:00:00.000Z');
    INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('agent-run', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-17T21:39:22.000Z', '2026-12-17T21:39:22.000Z', 'succeeded', '{}');
  `);
  db.prepare(`INSERT INTO player_predictions
    (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
    VALUES ('agent-prediction', 'agent-run', 'agent-game', 'agent-player', ?, ?, ?, '{}', '{}', '{}')`).run(
    '2026-12-17T21:39:22.000Z', '2026-12-17T21:39:22.000Z', JSON.stringify({recommendedMarkets: [{market: 'points', side: 'over', line: 20.5, odds: 1.9}], markets: {}}));
}

test('runs the deterministic data integrity agent and stores an idempotent execution', () => {
  const db = openDb(':memory:');
  const first = runDataIntegrityAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(first.status, 'blocked');
  assert.equal(first.result.publicationAllowed, false);
  assert.equal(first.result.report.findings[0].code, 'NO_PREDICTION_RUN');
  const second = runDataIntegrityAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T00:01:00.000Z'});
  assert.equal(second.id, first.id);
  assert.equal(second.idempotent, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_runs').get().n, 1);
  db.close();
});

test('agent executions can be retried after a failed run without duplicating history', () => {
  const db = openDb(':memory:');
  const {runAgent} = require('../server/agents/runner');
  let attempts = 0;
  const execute = () => {
    attempts++;
    if (attempts === 1) throw new Error('temporary failure');
    return {status: 'completed', value: 42};
  };
  const first = runAgent(db, {agentName: 'test-agent', agentVersion: '1', sport: 'basketball', season: '2026/27', scope: {runId: 'run-1'}, execute, now: '2026-12-18T00:00:00.000Z'});
  assert.equal(first.status, 'failed');
  const second = runAgent(db, {agentName: 'test-agent', agentVersion: '1', sport: 'basketball', season: '2026/27', scope: {runId: 'run-1'}, execute, now: '2026-12-18T00:01:00.000Z'});
  assert.equal(second.status, 'completed');
  assert.equal(second.result.value, 42);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_runs').get().n, 1);
  db.close();
});

test('latest-scope integrity runs change identity when a new prediction run appears', () => {
  const db = openDb(':memory:');
  const first = runDataIntegrityAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  db.prepare(`INSERT INTO prediction_runs
    (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
    VALUES ('new-run', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, ?, ?, 'succeeded', '{}')`)
    .run('2026-12-18T00:01:00.000Z', '2026-12-18T00:01:00.000Z');
  const second = runDataIntegrityAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T00:01:00.000Z'});
  assert.notEqual(second.id, first.id);
  assert.equal(second.scope.runId, 'new-run');
  db.close();
});

test('integrity executions change identity when the audited run data changes', () => {
  const db = openDb(':memory:');
  const first = runDataIntegrityAgent(db, {sport: 'basketball', season: '2026/27', runId: 'run-1', now: '2026-12-18T00:00:00.000Z'});
  db.prepare(`INSERT INTO prediction_runs
    (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
    VALUES ('run-1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, ?, ?, 'succeeded', '{}')`).run('2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z');
  const second = runDataIntegrityAgent(db, {sport: 'basketball', season: '2026/27', runId: 'run-1', now: '2026-12-18T00:01:00.000Z'});
  assert.notEqual(second.id, first.id);
  db.close();
});

test('integrity executions change identity when snapshot content changes in place', () => {
  const db = openDb(':memory:');
  seedAuditedRun(db);
  const first = runDataIntegrityAgent(db, {sport: 'basketball', season: '2026/27', runId: 'agent-run', now: '2026-12-18T00:00:00.000Z'});
  db.prepare("UPDATE player_predictions SET feature_snapshot_json = replace(feature_snapshot_json, '1.9', '1.8') WHERE id = 'agent-prediction'").run();
  const second = runDataIntegrityAgent(db, {sport: 'basketball', season: '2026/27', runId: 'agent-run', now: '2026-12-18T00:01:00.000Z'});
  assert.notEqual(second.id, first.id);
  db.close();
});

test('agent completion time is recorded after execution', () => {
  const db = openDb(':memory:');
  let clockCalls = 0;
  const result = require('../server/agents/runner').runAgent(db, {
    agentName: 'clock-agent', agentVersion: '1', sport: 'basketball', season: '2026/27', scope: {runId: 'clock'},
    now: '2026-12-18T00:00:00.000Z', clock: () => (++clockCalls === 1 ? '2026-12-18T00:01:00.000Z' : '2026-12-18T00:02:00.000Z'),
    execute: () => ({status: 'completed'}),
  });
  assert.equal(result.startedAt, '2026-12-18T00:00:00.000Z');
  assert.equal(result.completedAt, '2026-12-18T00:01:00.000Z');
  db.close();
});

test('stale running executions are recoverable', () => {
  const db = openDb(':memory:');
  const {inputHash, runAgent} = require('../server/agents/runner');
  const scope = {runId: 'stale'};
  const hash = inputHash({agentName: 'stale-agent', agentVersion: '1', sport: 'basketball', season: '2026/27', scope});
  db.prepare(`INSERT INTO agent_runs
    (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, provider, model, started_at)
    VALUES ('stale-run', 'stale-agent', '1', 'basketball', '2026/27', ?, ?, 'running', 'deterministic', 'rules', ?)`)
    .run(JSON.stringify(scope), hash, '2026-12-18T00:00:00.000Z');
  const result = runAgent(db, {agentName: 'stale-agent', agentVersion: '1', sport: 'basketball', season: '2026/27', scope, now: '2026-12-18T01:00:00.000Z', execute: () => ({status: 'completed', recovered: true})});
  assert.equal(result.status, 'completed');
  assert.equal(result.result.recovered, true);
  db.close();
});
