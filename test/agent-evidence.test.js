'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {listAgentEvidence, listAgentFindings, recordAgentEvidence, recordAgentFindings} = require('../server/agents/evidence');

function seedRun(db) {
  db.prepare(`INSERT INTO agent_runs
    (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'evidence-run', 'research', '1', 'basketball', '2026/27', '{}', 'evidence-hash', 'running', '2026-12-18T00:00:00.000Z');
}

function seedPlayers(db) {
  db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)`)
    .run('evidence-player-1', 'basketball', 'Evidence Player 1', '2026-12-01T00:00:00.000Z',
      'evidence-player-2', 'basketball', 'Evidence Player 2', '2026-12-01T00:00:00.000Z');
}

test('agent evidence is validated, deduplicated, and queryable', () => {
  const db = openDb(':memory:');
  seedRun(db);
  const first = recordAgentEvidence(db, {
    agentRunId: 'evidence-run', now: '2026-12-18T01:00:00.000Z', evidence: [{
      sourceType: 'official-injury-report', sourceUrl: 'https://nba.test/report', sourceRecordId: 'report-1',
      observedAt: '2026-12-18T00:30:00.000Z', payload: {status: 'questionable'},
    }],
  });
  assert.equal(first.inserted, 1);
  const evidenceId = first.ids[0];
  const second = recordAgentEvidence(db, {
    agentRunId: 'evidence-run', now: '2026-12-18T02:00:00.000Z', evidence: [{
      id: 'not-the-persisted-id',
      sourceType: 'official-injury-report', sourceUrl: 'https://nba.test/report', sourceRecordId: 'report-1',
      observedAt: '2026-12-18T00:30:00.000Z', payload: {status: 'questionable'},
    }],
  });
  assert.equal(second.inserted, 0);
  assert.equal(second.ids[0], evidenceId);
  assert.equal(listAgentEvidence(db, {agentRunId: 'evidence-run', asOf: '2026-12-18T00:45:00Z'}).length, 0);
  const rows = listAgentEvidence(db, {agentRunId: 'evidence-run', asOf: '2026-12-18T01:15:00Z'});
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].evidence, {status: 'questionable'});
  assert.equal(listAgentEvidence(db, {agentRunId: 'evidence-run', asOf: '2026-12-18T00:15:00Z'}).length, 0);
  assert.throws(() => recordAgentEvidence(db, {agentRunId: 'evidence-run', evidence: [{sourceType: 'news', observedAt: 'not-a-time'}]}), /valid timestamp/);
  assert.throws(() => recordAgentEvidence(db, {agentRunId: 'missing', evidence: []}), /agent run does not exist/);
  assert.throws(() => recordAgentEvidence(db, {agentRunId: 'evidence-run', evidence: [{sourceType: '', observedAt: 'x'}]}), /sourceType is required/);
  db.close();
});

test('agent findings are validated, deduplicated, and filterable', () => {
  const db = openDb(':memory:');
  seedRun(db);
  const finding = {
    id: 'finding-persisted',
    findingType: 'ROTATION_CHANGE', severity: 'medium', summary: 'Projected minutes need review',
    evidenceIds: [], recommendation: 'recalculate',
  };
  const evidence = recordAgentEvidence(db, {agentRunId: 'evidence-run', evidence: [{
    sourceType: 'rotation-report', observedAt: '2026-12-18T00:30:00Z', payload: {rotation: 'changed'},
  }]});
  finding.evidenceIds = [evidence.ids[0]];
  assert.equal(recordAgentFindings(db, {agentRunId: 'evidence-run', findings: [finding]}).inserted, 1);
  const duplicateFinding = recordAgentFindings(db, {agentRunId: 'evidence-run', findings: [{...finding, id: 'not-the-persisted-finding'}]});
  assert.equal(duplicateFinding.inserted, 0);
  assert.equal(duplicateFinding.ids[0], 'finding-persisted');
  const rows = listAgentFindings(db, {agentRunId: 'evidence-run', status: 'open'});
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].evidenceIds, [evidence.ids[0]]);
  assert.equal(rows[0].recommendation, 'recalculate');
  assert.throws(() => recordAgentFindings(db, {agentRunId: 'evidence-run', findings: [{...finding, evidenceIds: ['missing']}]}), /another run or a missing record/);
  assert.throws(() => recordAgentFindings(db, {agentRunId: 'evidence-run', findings: [{...finding, evidenceIds: 'bad'}]}), /must be an array/);
  assert.throws(() => recordAgentFindings(db, {agentRunId: 'evidence-run', findings: [{findingType: 'x', severity: 'urgent', summary: 'bad'}]}), /severity is invalid/);
  db.close();
});

test('identical evidence is retained for different players in one run', () => {
  const db = openDb(':memory:');
  seedRun(db);
  seedPlayers(db);
  const result = recordAgentEvidence(db, {
    agentRunId: 'evidence-run', evidence: [
      {playerId: 'evidence-player-1', sourceType: 'team-report', observedAt: '2026-12-18T00:30:00Z', payload: {role: 'starter'}},
      {playerId: 'evidence-player-2', sourceType: 'team-report', observedAt: '2026-12-18T00:30:00Z', payload: {role: 'starter'}},
    ],
  });
  assert.equal(result.inserted, 2);
  assert.equal(new Set(result.ids).size, 2);
  assert.equal(listAgentEvidence(db, {agentRunId: 'evidence-run'}).length, 2);
  db.close();
});
