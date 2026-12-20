'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {handleAgentInsightsRequest} = require('../server/agent-insights-route');
const {runAgentShadowWorkflow} = require('../server/agent-operationalisation');
const {evaluateFrozenThreePm, runThreePmEval} = require('../server/agents/three-pm-eval');

test('evaluateFrozenThreePm splits versions, DNPs vs missing rows, and isolates SGM quotes', () => {
  const db = openDb(':memory:');
  try {
    db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('t1', 'basketball', 'NBA', 'Team A', 1)").run();
    db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('t2', 'basketball', 'NBA', 'Team B', 1)").run();
    db.prepare("INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('p1', 'basketball', 'Player 1', '2026-12-01T00:00:00.000Z')").run();
    db.prepare("INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('p_dnp', 'basketball', 'DNP Player', '2026-12-01T00:00:00.000Z')").run();
    db.prepare("INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('p_miss', 'basketball', 'Missing Player', '2026-12-01T00:00:00.000Z')").run();
    db.prepare("INSERT INTO games (id, sport, league, season, home_team_id, away_team_id, scheduled_at, status, selected_source, updated_at) VALUES ('g1', 'basketball', 'NBA', '2026/27', 't1', 't2', '2026-12-19T00:00:00.000Z', 'final', 'nba-stats', '2026-12-19T03:00:00.000Z')").run();
    db.prepare("INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, minutes, points, counts_json, updated_at) VALUES ('g1', 'p1', 't1', 'nba-stats', 1, 30, 15, ?, '2026-12-19T03:00:00.000Z')").run(JSON.stringify({tpm: 3}));
    db.prepare("INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, minutes, points, counts_json, updated_at) VALUES ('g1', 'p_dnp', 't1', 'nba-stats', 0, 0, 0, ?, '2026-12-19T03:00:00.000Z')").run(JSON.stringify({tpm: 0}));
    const payload = JSON.stringify({
      overCandidates: [{gameId: 'g1', playerId: 'p1'}],
      projections: [
        {gameId: 'g1', playerId: 'p1', p1Plus: 0.9, p2Plus: 0.7, p3Plus: 0.4, p4Plus: 0.15},
        {gameId: 'g1', playerId: 'p_dnp', p1Plus: 0.5, p2Plus: 0.2, p3Plus: 0.1, p4Plus: 0.05},
        {gameId: 'g1', playerId: 'p_miss', p1Plus: 0.5, p2Plus: 0.2, p3Plus: 0.1, p4Plus: 0.05},
      ],
    });
    db.prepare("INSERT INTO agent_runs (id, agent_name, agent_version, sport, competition, season, scope_json, input_hash, status, provider, model, started_at, completed_at, result_json) VALUES ('r0', 'three-pm-specialist', '5', 'basketball', 'global', '2026/27', '{}', 'h0', 'completed', 'deterministic', 'rules', '2026-12-18T19:00:00.000Z', '2026-12-18T19:01:00.000Z', ?)").run(payload);
    db.prepare("INSERT INTO agent_runs (id, agent_name, agent_version, sport, competition, season, scope_json, input_hash, status, provider, model, started_at, completed_at, result_json) VALUES ('r1', 'three-pm-specialist', '6', 'basketball', 'global', '2026/27', '{}', 'h1', 'completed', 'deterministic', 'rules', '2026-12-18T21:00:00.000Z', '2026-12-18T21:01:00.000Z', ?)").run(payload);
    db.prepare("INSERT INTO market_lines (id, game_id, player_id, team_id, provider, market, scope, line, over_odds, under_odds, captured_at, imported_at, source_url, payload_json) VALUES ('q1', 'g1', 'p1', 't1', 'stake-sportsbook', 'threes', 'player', 1.5, 1.9, 1.9, '2026-12-18T22:00:00.000Z', '2026-12-18T22:01:00.000Z', 'https://stake.com/match', '{}')").run();
    db.prepare("INSERT INTO market_lines (id, game_id, player_id, team_id, provider, market, scope, line, over_odds, under_odds, captured_at, imported_at, source_url, payload_json) VALUES ('q2', 'g1', 'p1', 't1', 'stake-sportsbook', 'threes', 'player', 0.5, 1.5, 2.5, '2026-12-18T22:00:00.000Z', '2026-12-18T22:01:00.000Z', 'https://stake.com/sgm/x', '{\"product\":\"sgm\"}')").run();

    const out = evaluateFrozenThreePm(db, {season: '2026/27'});
    assert.equal(out.settledPlayerGames, 1);
    assert.equal(out.exclusions.confirmedDnp, 1);
    assert.equal(out.exclusions.missingPlayerGameRecord, 1);
    assert.equal(out.market.benchmark, 'closing-pre-tipoff-market');
    assert.equal(out.market.standalone.count, 0);
    assert.equal(out.market.unspecified.count, 1);
    assert.equal(out.market.unspecified.overValueBets, 0);
    assert.equal(out.market.nonSgm.count, 1);
    assert.equal(out.market.sgm.count, 1);
    assert.equal(out.market.sgm.overValueBets, 0);
    assert.equal(out.market.nonSgm.overValueBets, 0);
    assert.equal(out.byVersion['5'].settledPlayerGames, 1);
    assert.equal(out.byVersion['6'].settledPlayerGames, 1);
  } finally {
    db.close();
  }
});

test('three-pm-eval runs automatically in shadow workflow and serves GET /api/agents/three-pm/eval', async () => {
  const db = openDb(':memory:');
  try {
    const shadow = runAgentShadowWorkflow(db, {sport: 'basketball', season: '2026/27', now: '2026-12-20T00:00:00.000Z'});
    assert.ok(shadow.threePmEval);
    assert.equal(shadow.threePmEval.agentName, 'three-pm-eval');
    assert.equal(runThreePmEval(db, {season: '2026/27', now: '2026-12-20T00:00:00.000Z'}).idempotent, true);

    const responses = [];
    const send = (status, body) => responses.push({status, body});
    await handleAgentInsightsRequest({
      db,
      url: new URL('http://localhost/api/agents/three-pm/eval?sport=basketball&season=2026%2F27'),
      req: {method: 'GET'},
      readJsonBody: async () => ({}),
      send,
    });
    assert.equal(responses[0].status, 200);
    assert.equal(responses[0].body.season, '2026/27');
  } finally {
    db.close();
  }
});
