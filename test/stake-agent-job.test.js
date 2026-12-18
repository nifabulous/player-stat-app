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
  db.exec(`INSERT INTO prediction_runs (id,sport,league,season,model_name,model_version,horizon,generated_at,cutoff_at,status,config_json)
    VALUES ('stake-prediction-run','basketball','NBA','2026/27','rolling-form','7',2,'2026-12-18T00:45:00Z','2026-12-18T00:45:00Z','succeeded','{}')`);
  const result = await runStakeAgentJob({db, env: {}, args: {season: '2026/27'}, now: '2026-12-18T01:00:00.000Z',
    stakeRunner: async () => ({status: 'succeeded', season: '2026/27', capturedAt: '2026-12-18T00:30:00.000Z', playerRows: 2}),
    predictionRunner: async () => ({run: {id: 'stake-prediction-run'}}),
    shadowRunner: async () => ({status: 'completed', head: {id: 'stake-head'}}),
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.shortlist.agentRunId, 'stake-head');
  assert.equal(latestShortlist(db).id, result.shortlist.id);
  db.prepare(`INSERT INTO agent_runs (id,agent_name,agent_version,sport,season,scope_json,input_hash,status,started_at)
    VALUES ('stake-head-2','head-analyst','1','basketball','2026/27','{}','stake-head-hash-2','completed','2026-12-18T02:00:00Z')`).run();
  db.prepare(`INSERT INTO prediction_runs (id,sport,league,season,model_name,model_version,horizon,generated_at,cutoff_at,status,config_json)
    VALUES ('stake-prediction-run-2','basketball','NBA','2026/27','rolling-form','7',2,'2026-12-18T01:45:00Z','2026-12-18T01:45:00Z','succeeded','{}')`).run();
  const secondRun = await runStakeAgentJob({db, env: {}, args: {season: '2026/27'}, now: '2026-12-18T02:00:00.000Z',
    stakeRunner: async () => ({status: 'succeeded', season: '2026/27', capturedAt: '2026-12-18T01:30:00.000Z', playerRows: 2}),
    predictionRunner: async () => ({run: {id: 'stake-prediction-run-2'}}),
    shadowRunner: async () => ({status: 'completed', head: {id: 'stake-head-2'}}),
  });
  assert.notEqual(secondRun.shortlist.id, result.shortlist.id);
  assert.equal(latestShortlist(db).id, secondRun.shortlist.id);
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

test('Stake agent job does not save an old shortlist when capture has no player rows', async () => {
  const db = openDb(':memory:');
  db.exec(`INSERT INTO agent_runs (id,agent_name,agent_version,sport,season,scope_json,input_hash,status,started_at)
    VALUES ('old-head','head-analyst','1','basketball','2026/27','{}','old-head-hash','completed','2026-12-01T00:00:00Z')`);
  const result = await runStakeAgentJob({db, env: {}, args: {season: '2026/27'}, now: '2026-12-18T02:00:00.000Z',
    stakeRunner: async () => ({status: 'succeeded', season: '2026/27', capturedAt: '2026-12-18T01:30:00.000Z', playerRows: 0}),
    predictionRunner: async () => { throw new Error('must not refresh without rows'); },
    shadowRunner: async () => ({status: 'completed', head: {id: 'old-head'}}),
  });
  assert.equal(result.shortlist, null);
  db.close();
});
