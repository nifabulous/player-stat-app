'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {runAgentShadowWorkflow} = require('../server/agent-operationalisation');
const {AGENT_NAMES, parseArgs, runAgents} = require('../server/run-agents');
const {BASKETBALL_STAT_SPECS, listSupportedStats} = require('../server/agents/basketball-stat-specs');

const STATS = listSupportedStats();
const AGENTS = STATS.map(stat => BASKETBALL_STAT_SPECS[stat].agentName);
const NOW = '2026-12-21T19:00:00.000Z';

// Two played games and one to come. `healthy` adds the prediction run that the integrity check needs before the slate can be trusted.
function fixture({healthy = true, tipOff = '2026-12-22T01:00:00.000Z'} = {}) {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('h', 'basketball', 'NBA', 'Boston Celtics', 1), ('a', 'basketball', 'NBA', 'Miami Heat', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('p1', 'basketball', 'Home Star', '2026-10-01T00:00:00Z'), ('p2', 'basketball', 'Away Star', '2026-10-01T00:00:00Z');
  `);
  const game = db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
    VALUES (?, 'basketball', 'NBA', '2026/27', ?, ?, 'h', 'a', 'test', ?)`);
  const line = db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, minutes, points, started, played, counts_json, updated_at)
    VALUES (?, ?, ?, 'test', 32, 20, 1, 1, '{"reb":8,"ast":5,"stl":1,"blk":1,"tov":2,"pf":3,"tpm":2,"tpa":6}', ?)`);
  for (const day of ['18', '20']) {
    const updated = `2026-12-${day}T04:00:00.000Z`;
    game.run(`g${day}`, `2026-12-${day}T01:00:00.000Z`, 'final', updated);
    line.run(`g${day}`, 'p1', 'h', updated);
    line.run(`g${day}`, 'p2', 'a', updated);
  }
  if (tipOff) game.run('next', tipOff, 'scheduled', '2026-12-21T12:00:00.000Z');
  if (healthy) db.prepare(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
    VALUES ('run', 'basketball', 'NBA', '2026/27', 'm', '1', 1, '2026-12-21T17:00:00Z', '2026-12-21T17:00:00Z', 'succeeded', '{}')`).run();
  return db;
}
const storedAgents = db => db.prepare(`SELECT agent_name AS name, status FROM agent_runs WHERE agent_name IN (${AGENTS.map(() => '?').join(', ')}) ORDER BY agent_name`).all(...AGENTS);

test('the scheduled run stores one projection run for each of the six stat specialists', () => {
  const db = fixture();
  try {
    const result = runAgentShadowWorkflow(db, {season: '2026/27', now: NOW});
    assert.equal(result.status, 'completed');
    assert.equal(result.pf.status, 'completed');
    assert.deepEqual(Object.keys(result.stats), STATS);
    for (const stat of STATS) {
      assert.equal(result.stats[stat].status, 'completed', stat);
      assert.equal(result.stats[stat].analyzed, 2, stat);
    }
    assert.deepEqual(storedAgents(db).map(row => row.name), [...AGENTS].sort());
    const run = db.prepare("SELECT id, scope_json AS scope, started_at AS startedAt FROM agent_runs WHERE agent_name = 'pts-specialist'").get();
    assert.equal(run.id, result.stats.points.runId);
    assert.equal(run.startedAt, NOW, 'the forecast is cut off at the time of the run');
    assert.equal(JSON.parse(run.scope).horizonHours, 24);
    assert.ok(JSON.stringify(result.stats).length < 2000, 'the job output carries a summary, not every projection');
  } finally { db.close(); }
});

test('the scheduled run stops the six when the head analyst is blocked, the same as Personal Fouls', () => {
  const db = fixture({healthy: false});
  try {
    const result = runAgentShadowWorkflow(db, {season: '2026/27', now: NOW});
    assert.equal(result.head.status, 'blocked');
    assert.equal(result.pf.reason, 'head-blocked');
    for (const stat of STATS) assert.deepEqual(result.stats[stat], {status: 'skipped', reason: 'head-blocked', agentName: BASKETBALL_STAT_SPECS[stat].agentName});
    assert.deepEqual(storedAgents(db), [], 'nothing is stored from data that failed its check');
  } finally { db.close(); }
});

test('the six project only games that have not started, and say so when there are none', () => {
  const db = fixture({tipOff: '2026-12-21T18:30:00.000Z'});
  try {
    const result = runAgentShadowWorkflow(db, {season: '2026/27', now: NOW});
    assert.equal(result.pf.result.reason, 'no-upcoming-games');
    for (const stat of STATS) assert.deepEqual([result.stats[stat].status, result.stats[stat].reason, result.stats[stat].analyzed], ['skipped', 'no-upcoming-games', 0], stat);
    assert.equal(result.status, 'completed');
  } finally { db.close(); }
});

test('football and competition scoped runs leave the six out', () => {
  const db = fixture();
  try {
    for (const scope of [{sport: 'football', competition: 'Premier League'}, {sport: 'basketball', competition: 'NBA'}]) {
      const result = runAgentShadowWorkflow(db, {...scope, season: '2026/27', now: NOW});
      for (const stat of STATS) assert.equal(result.stats[stat].status, 'skipped', stat);
    }
    assert.deepEqual(storedAgents(db), []);
  } finally { db.close(); }
});

test('one failing stat specialist is reported and does not stop the others or lose the head result', () => {
  const db = fixture();
  try {
    db.exec(`CREATE TRIGGER refuse_steals BEFORE INSERT ON agent_runs WHEN NEW.agent_name = 'stl-specialist' BEGIN SELECT RAISE(ABORT, 'disk is full'); END`);
    const result = runAgentShadowWorkflow(db, {season: '2026/27', now: NOW});
    assert.equal(result.status, 'failed');
    assert.equal(result.head.status, 'completed');
    assert.deepEqual(result.stats.steals, {status: 'failed', agentName: 'stl-specialist', error: 'disk is full'});
    assert.equal(result.stats.blocks.status, 'completed');
    assert.equal(result.stats.turnovers.status, 'completed');
  } finally { db.close(); }
});

test('the agent command runs each stat specialist by its stat or its agent name', () => {
  const db = fixture();
  try {
    for (const stat of STATS) assert.ok(AGENT_NAMES.includes(stat), stat);
    assert.equal(parseArgs(['--agent', 'reb-specialist']).agent, 'reb-specialist');
    const [byStat] = runAgents(db, {agent: 'points', season: '2026/27', now: NOW});
    assert.deepEqual([byStat.agent, byStat.status, byStat.result.agentName], ['points', 'succeeded', 'pts-specialist']);
    const [byName] = runAgents(db, {agent: 'reb-specialist', season: '2026/27', now: NOW});
    assert.deepEqual([byName.agent, byName.status, byName.result.agentName], ['rebounds', 'succeeded', 'reb-specialist']);
  } finally { db.close(); }
});
