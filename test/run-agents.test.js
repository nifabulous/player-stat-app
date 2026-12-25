'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {AGENT_NAMES, latestRunId, parseArgs, runAgents, validatePredictionRun} = require('../server/run-agents');
const {runDataIntegrityAgent} = require('../server/agents/data-integrity');

test('agent control command exposes every runnable agent and validates horizons', () => {
  assert.ok(AGENT_NAMES.includes('head'));
  assert.ok(AGENT_NAMES.includes('strategy'));
  assert.throws(() => parseArgs(['--hours', '0.5']), /between 1 and 72/);
  assert.throws(() => parseArgs(['--min-sample', '-1']), /positive number/);
  assert.throws(() => parseArgs(['--min-sample', 'nope']), /positive number/);
  assert.equal(parseArgs(['--agent', 'critic', '--hours', '2']).agent, 'critic');
  assert.throws(() => parseArgs(['--agent', 'market']), /agent must be one of/);
  assert.equal(parseArgs(['--sport', 'football', '--competition', 'epl']).sport, 'football');
  assert.equal(parseArgs(['--sport', 'football', '--competition', 'epl']).competition, 'epl');
});

test('agent control command can trigger the full set without throwing on an empty database', () => {
  const db = openDb(':memory:');
  const results = runAgents(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(results.length, AGENT_NAMES.length - 1);
  const byAgent = new Map(results.map(result => [result.agent, result]));
  assert.equal(byAgent.get('integrity').status, 'blocked');
  assert.equal(byAgent.get('research').status, 'succeeded');
  assert.equal(byAgent.get('research').result.status, 'skipped');
  assert.equal(byAgent.get('minutes').status, 'succeeded');
  assert.equal(byAgent.get('minutes').result.status, 'skipped');
  assert.equal(byAgent.get('head').status, 'blocked');
  db.close();
});

test('agent control scopes football execution by competition and skips basketball-only agents', () => {
  const db = openDb(':memory:');
  const results = runAgents(db, {sport: 'football', competition: 'Premier League', season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  const byAgent = new Map(results.map(result => [result.agent, result]));
  assert.equal(byAgent.get('research').status, 'skipped');
  assert.equal(byAgent.get('research').result.reason, 'agent-not-scoped-to-competition');
  assert.equal(byAgent.get('postgame').status, 'succeeded');
  assert.equal(byAgent.get('integrity').result.competition, 'football:premier-league');
  assert.equal(db.prepare('SELECT competition FROM agent_runs WHERE agent_name = ?').get('data-integrity').competition, 'football:premier-league');
  db.close();
});

test('agent dispatch normalizes mixed-case sports before querying the database', () => {
  const db = openDb(':memory:');
  const result = runAgents(db, {sport: 'FOOTBALL', competition: 'Premier League', season: '2026/27', agent: 'integrity', now: '2026-12-18T00:00:00Z'})[0];
  assert.equal(result.result.sport, 'football');
  assert.equal(db.prepare("SELECT sport FROM agent_runs WHERE agent_name = 'data-integrity'").get().sport, 'football');
  db.close();
});

test('direct integrity execution rejects unknown competition scopes', () => {
  const db = openDb(':memory:');
  assert.throws(() => runDataIntegrityAgent(db, {sport: 'basketball', competition: 'not-a-league', season: '2026/27'}), /unknown basketball competition/);
  db.close();
});

test('identical agent inputs in separate competitions keep independent run identities', () => {
  const db = openDb(':memory:');
  runAgents(db, {sport: 'basketball', competition: 'NBA', season: '2026/27', agent: 'integrity', now: '2026-12-18T00:00:00.000Z'});
  runAgents(db, {sport: 'basketball', competition: 'WNBA', season: '2026/27', agent: 'integrity', now: '2026-12-18T00:00:00.000Z'});
  const rows = db.prepare("SELECT competition FROM agent_runs WHERE agent_name = 'data-integrity' ORDER BY competition").all();
  assert.deepEqual(rows.map(row => row.competition), ['basketball:nba', 'basketball:wnba']);
  db.close();
});

test('competition-scoped integrity selects the matching prediction run', () => {
  const db = openDb(':memory:');
  const insert = db.prepare(`INSERT INTO prediction_runs
    (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  insert.run('nba-run', 'basketball', 'NBA', '2026/27', 'm', '1', 1, '2026-12-17T00:00:00Z', '2026-12-17T00:00:00Z', 'succeeded', '{}');
  insert.run('wnba-run', 'basketball', 'WNBA', '2026/27', 'm', '1', 1, '2026-12-18T00:00:00Z', '2026-12-18T00:00:00Z', 'succeeded', '{}');
  insert.run('nba-future', 'basketball', 'NBA', '2026/27', 'm', '1', 1, '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z', 'succeeded', '{}');
  const nba = runAgents(db, {sport: 'basketball', competition: 'NBA', season: '2026/27', agent: 'integrity', now: '2026-12-18T01:00:00Z'})[0];
  const wnba = runAgents(db, {sport: 'basketball', competition: 'WNBA', season: '2026/27', agent: 'integrity', now: '2026-12-19T01:00:00Z'})[0];
  assert.equal(nba.result.result.report.run.id, 'nba-run');
  assert.equal(wnba.result.result.report.run.id, 'wnba-run');
  const future = runAgents(db, {sport: 'basketball', competition: 'NBA', season: '2026/27', agent: 'integrity', now: '2026-12-19T01:00:00Z'})[0];
  assert.equal(future.result.result.report.run.id, 'nba-run');
  const explicitFuture = runAgents(db, {sport: 'basketball', competition: 'NBA', season: '2026/27', agent: 'integrity', runId: 'nba-future', now: '2026-12-19T01:00:00Z'})[0];
  assert.equal(explicitFuture.status, 'failed');
  assert.match(explicitFuture.error, /outside the requested competition scope/);
  const postgame = runAgents(db, {sport: 'basketball', competition: 'NBA', season: '2026/27', agent: 'postgame', now: '2026-12-18T01:00:00Z'})[0];
  assert.equal(postgame.result.scope.runId, 'nba-run');
  const mismatched = runAgents(db, {sport: 'basketball', competition: 'NBA', season: '2026/27', agent: 'postgame', runId: 'wnba-run', now: '2026-12-19T01:00:00Z'})[0];
  assert.equal(mismatched.status, 'failed');
  assert.match(mismatched.error, /outside the requested competition/);
  db.close();
});

test('postgame run selection respects sport and cutoff', () => {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO prediction_runs (id,sport,league,season,model_name,model_version,horizon,generated_at,cutoff_at,status,config_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('old-basketball', 'basketball', 'NBA', '2026/27', 'm', '1', 1, '2026-12-17T00:00:00Z', '2026-12-17T00:00:00Z', 'succeeded', '{}');
  db.prepare(`INSERT INTO prediction_runs (id,sport,league,season,model_name,model_version,horizon,generated_at,cutoff_at,status,config_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('future-basketball', 'basketball', 'NBA', '2026/27', 'm', '1', 1, '2026-12-19T00:00:00Z', '2026-12-19T00:00:00Z', 'succeeded', '{}');
  db.prepare(`INSERT INTO prediction_runs (id,sport,league,season,model_name,model_version,horizon,generated_at,cutoff_at,status,config_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('late-cutoff', 'basketball', 'NBA', '2026/27', 'm', '1', 1, '2026-12-17T23:00:00Z', '2026-12-18T01:00:00Z', 'succeeded', '{}');
  db.prepare(`INSERT INTO prediction_runs (id,sport,league,season,model_name,model_version,horizon,generated_at,cutoff_at,status,config_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('failed-newer', 'basketball', 'NBA', '2026/27', 'm', '1', 1, '2026-12-18T00:30:00Z', '2026-12-18T00:30:00Z', 'failed', '{}');
  db.prepare(`INSERT INTO prediction_runs (id,sport,league,season,model_name,model_version,horizon,generated_at,cutoff_at,status,config_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('inverted-run', 'basketball', 'NBA', '2026/27', 'm', '1', 1, '2026-12-17T23:00:00Z', '2026-12-17T23:30:00Z', 'succeeded', '{}');
  db.prepare(`INSERT INTO prediction_runs (id,sport,league,season,model_name,model_version,horizon,generated_at,cutoff_at,status,config_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run('offset-future', 'basketball', 'NBA', '2026/27', 'm', '1', 1, '2026-12-18T00:00:00-01:00', '2026-12-18T00:00:00-01:00', 'succeeded', '{}');
  assert.equal(latestRunId(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T00:00:00Z'}), 'old-basketball');
  assert.throws(() => validatePredictionRun(db, {runId: 'late-cutoff', sport: 'basketball', season: '2026/27', now: '2026-12-18T00:00:00Z'}), /cutoff is after generation|after the invocation cutoff/);
  db.prepare("UPDATE prediction_runs SET cutoff_at = 'not-a-timestamp' WHERE id = 'old-basketball'").run();
  assert.throws(() => validatePredictionRun(db, {runId: 'old-basketball', sport: 'basketball', season: '2026/27', now: '2026-12-18T00:00:00Z'}), /timestamps are invalid/);
  assert.throws(() => validatePredictionRun(db, {runId: 'inverted-run', sport: 'basketball', season: '2026/27', now: '2026-12-18T00:00:00Z'}), /cutoff is after generation/);
  db.close();
});
