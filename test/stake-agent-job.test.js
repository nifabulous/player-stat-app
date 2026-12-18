'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {latestShortlist} = require('../server/agent-shortlists');
const {runStakeAgentJob} = require('../server/stake-agent-job');

test('Stake agent job refreshes, shadows, and saves an immutable shortlist', async () => {
  const db = openDb(':memory:');
  db.exec(`INSERT INTO agent_runs (id,agent_name,agent_version,sport,season,scope_json,input_hash,status,started_at)
    VALUES ('stake-head','head-analyst','1','basketball','2026/27','{}','stake-head-hash','completed','2026-12-18T00:00:00Z')`);
  const result = await runStakeAgentJob({db, env: {}, args: {season: '2026/27'}, now: '2026-12-18T01:00:00.000Z',
    stakeRunner: async () => ({status: 'succeeded', season: '2026/27', capturedAt: '2026-12-18T00:30:00.000Z', playerRows: 2}),
    predictionRunner: async () => ({run: {}}),
    shadowRunner: async () => ({status: 'completed', head: {id: 'stake-head'}}),
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.shortlist.agentRunId, 'stake-head');
  assert.equal(latestShortlist(db).id, result.shortlist.id);
  db.close();
});

test('Stake agent job does not refresh on dry-run', async () => {
  const db = openDb(':memory:');
  let predictions = 0;
  const result = await runStakeAgentJob({db, env: {}, args: {dryRun: true}, stakeRunner: async () => ({status: 'dry-run'}), predictionRunner: async () => { predictions++; }});
  assert.equal(result.status, 'dry-run');
  assert.equal(predictions, 0);
  db.close();
});
