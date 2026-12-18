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
  const second = recordAgentEvidence(db, {
    agentRunId: 'evidence-run', now: '2026-12-18T02:00:00.000Z', evidence: [{
      sourceType: 'official-injury-report', sourceUrl: 'https://nba.test/report', sourceRecordId: 'report-1',
      observedAt: '2026-12-18T00:30:00.000Z', payload: {status: 'questionable'},
    }],
  });
  assert.equal(second.inserted, 0);
  const rows = listAgentEvidence(db, {agentRunId: 'evidence-run'});
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].evidence, {status: 'questionable'});
  assert.throws(() => recordAgentEvidence(db, {agentRunId: 'missing', evidence: []}), /agent run does not exist/);
  assert.throws(() => recordAgentEvidence(db, {agentRunId: 'evidence-run', evidence: [{sourceType: '', observedAt: 'x'}]}), /sourceType is required/);
  db.close();
});

test('agent findings are validated, deduplicated, and filterable', () => {
  const db = openDb(':memory:');
  seedRun(db);
  const finding = {
    findingType: 'ROTATION_CHANGE', severity: 'medium', summary: 'Projected minutes need review',
    evidenceIds: ['evidence-1'], recommendation: 'recalculate',
  };
  assert.equal(recordAgentFindings(db, {agentRunId: 'evidence-run', findings: [finding]}).inserted, 1);
  assert.equal(recordAgentFindings(db, {agentRunId: 'evidence-run', findings: [finding]}).inserted, 0);
  const rows = listAgentFindings(db, {agentRunId: 'evidence-run', status: 'open'});
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].evidenceIds, ['evidence-1']);
  assert.equal(rows[0].recommendation, 'recalculate');
  assert.throws(() => recordAgentFindings(db, {agentRunId: 'evidence-run', findings: [{findingType: 'x', severity: 'urgent', summary: 'bad'}]}), /severity is invalid/);
  db.close();
});
