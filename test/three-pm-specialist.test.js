'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {runAgents} = require('../server/run-agents');
const {handleAgentInsightsRequest} = require('../server/agent-insights-route');
const {runAgentShadowWorkflow} = require('../server/agent-operationalisation');
const {
  getLatestThreePmReport,
  getThreePmReportByRunId,
  negbinProbAtLeast,
  poissonProbAtLeast,
  powerDevigOver,
  runThreePmSpecialist,
  scoreThreePmPlayer,
  shrinkThreePointPct,
} = require('../server/agents/three-pm-specialist');
const {reconcileTeamMinutes} = require('../server/agents/three-pm-minutes');

test('three-pm specialist negbin converges to poisson when phi is 0', () => {
  for (const mean of [0.6, 1.8, 3.2]) {
    for (const k of [1, 2, 3, 4]) {
      assert.ok(Math.abs(negbinProbAtLeast(mean, k, 0) - poissonProbAtLeast(mean, k)) < 1e-9);
    }
  }
});

test('three-pm specialist shrinks extreme shooting percentages toward league mean', () => {
  const hot = shrinkThreePointPct(5, 5, 0.355, 250);
  const cold = shrinkThreePointPct(0, 10, 0.355, 250);
  assert.ok(hot > 0.355 && hot < 0.38);
  assert.ok(cold < 0.355 && cold > 0.33);
});

test('three-pm specialist power de-vig returns calibrated probability in (0, 1)', () => {
  const fair = powerDevigOver(1.85, 1.85);
  assert.ok(Math.abs(fair - 0.5) < 1e-6);
  const fav = powerDevigOver(1.40, 2.90);
  assert.ok(fav > 0.65 && fav < 0.72);
});

test('three-pm specialist flags buy-low cold streak and hot streak regression risk', () => {
  const coldHist = [
    ...Array.from({length: 5}, () => ({minutes: 32, tpa: 8, tpm: 4})),
    {minutes: 32, tpa: 7, tpm: 1},
    {minutes: 32, tpa: 7, tpm: 0},
    {minutes: 32, tpa: 7, tpm: 1},
    {minutes: 32, tpa: 7, tpm: 1},
    {minutes: 32, tpa: 7, tpm: 1},
  ];
  const cold = scoreThreePmPlayer(coldHist, {
    leagueTpp: 0.355,
    leagueTpaPerMin: 0.14,
    oppFactor: 1.05,
    line: 2.5,
    overOdds: 2.0,
    underOdds: 1.8,
  });
  assert.ok(cold.reasonCodes.includes('BUY_LOW_COLD_STREAK'));
  assert.ok(cold.reasonCodes.includes('OPPONENT_3PA_ALLOWANCE'));
  assert.deepEqual(cold.l5TpmGames, [1, 0, 1, 1, 1]);
  assert.ok(Math.abs(cold.overProbability + cold.underProbability - 1) < 1e-5);

  const hotHist = [
    ...Array.from({length: 5}, () => ({minutes: 28, tpa: 6, tpm: 2})),
    {minutes: 28, tpa: 6, tpm: 4},
    {minutes: 28, tpa: 6, tpm: 3},
    {minutes: 28, tpa: 6, tpm: 4},
    {minutes: 28, tpa: 6, tpm: 3},
    {minutes: 28, tpa: 6, tpm: 4},
  ];
  const hot = scoreThreePmPlayer(hotHist, {
    leagueTpp: 0.355,
    leagueTpaPerMin: 0.14,
    line: 2.5,
    overOdds: 1.85,
    underOdds: 1.85,
  });
  assert.ok(hot.reasonCodes.includes('HOT_STREAK_REGRESSION_RISK'));
});

test('three-pm specialist separates push mass and returns stake on integer lines', () => {
  const hist = Array.from({length: 10}, () => ({minutes: 30, tpa: 6, tpm: 2}));
  const res = scoreThreePmPlayer(hist, {
    leagueTpp: 0.355,
    leagueTpaPerMin: 0.14,
    line: 2,
    overOdds: 2.0,
    underOdds: 1.8,
  });
  assert.ok(res.pushProbability > 0);
  assert.ok(Math.abs(res.overProbability + res.underProbability + res.pushProbability - 1) < 1e-5);
  const expectedEv = res.overProbability * (2.0 - 1) - res.underProbability;
  assert.ok(Math.abs(res.overExpectedValue - expectedEv) < 1e-4);
});

test('runThreePmSpecialist accepts global competition and skips cleanly when no games exist', () => {
  const db = openDb(':memory:');
  try {
    const out = runThreePmSpecialist(db, {season: '2026/27', now: '2026-12-20T00:00:00.000Z'});
    assert.equal(out.status, 'skipped');
    assert.equal(out.result.reason, 'no-upcoming-games');
    assert.equal(out.result.oddsFree, true);
    assert.throws(
      () => runThreePmSpecialist(db, {competition: 'basketball:nba', season: '2026/27', now: '2026-12-20T00:00:00.000Z'}),
      /three-pm-specialist is not competition-scoped/,
    );
  } finally {
    db.close();
  }
});

test('runThreePmSpecialist excludes upcoming games updated after asOf', () => {
  const db = openDb(':memory:');
  try {
    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', 'NBA', ?, 1)`).run('t1', 'Team A');
    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', 'NBA', ?, 1)`).run('t2', 'Team B');
    db.prepare(`INSERT INTO games (id, sport, league, season, home_team_id, away_team_id, scheduled_at, status, selected_source, updated_at) VALUES (?, 'basketball', 'NBA', '2026/27', 't1', 't2', '2026-12-20T02:00:00.000Z', 'scheduled', 'nba-stats', '2026-12-20T01:00:00.000Z')`).run('future-upd-game');
    const out = runThreePmSpecialist(db, {season: '2026/27', now: '2026-12-20T00:00:00.000Z'});
    assert.equal(out.status, 'skipped');
    assert.equal(out.result.gamesCount, 0);
  } finally {
    db.close();
  }
});

test('three-pm specialist is wired into runAgents, shadow workflow, and /api/agents/three-pm', async () => {
  const db = openDb(':memory:');
  try {
    const emptyReport = getLatestThreePmReport(db, {season: '2026/27'});
    assert.equal(emptyReport.hasRun, false);
    assert.equal(emptyReport.status, 'never-run');

    const [agentRun] = runAgents(db, {agent: 'three-pm', sport: 'basketball', season: '2026/27', now: '2026-12-20T00:00:00.000Z'});
    assert.equal(agentRun.agent, 'three-pm');
    assert.equal(agentRun.status, 'succeeded');

    const shadow = runAgentShadowWorkflow(db, {sport: 'basketball', season: '2026/27', now: '2026-12-20T00:00:00.000Z'});
    assert.ok(shadow.threePm);
    assert.equal(shadow.threePm.agentName, 'three-pm-specialist');

    const responses = [];
    const send = (status, body) => responses.push({status, body});
    await handleAgentInsightsRequest({
      db,
      url: new URL('http://localhost/api/agents/three-pm?sport=basketball&season=2026%2F27'),
      req: {method: 'GET'},
      readJsonBody: async () => ({}),
      send,
    });
    assert.equal(responses[0].status, 200);
    assert.equal(responses[0].body.hasRun, true);
    assert.equal(responses[0].body.shadowOnly, true);

    await handleAgentInsightsRequest({
      db,
      url: new URL('http://localhost/api/agents/three-pm'),
      req: {method: 'POST'},
      readJsonBody: async () => ({sport: 'basketball', season: '2026/27', horizonHours: 24}),
      send,
    });
    assert.equal(responses[1].status, 200);
    assert.equal(responses[1].body.hasRun, true);

    await handleAgentInsightsRequest({
      db,
      url: new URL('http://localhost/api/agents/three-pm'),
      req: {method: 'POST'},
      readJsonBody: async () => ({sport: 'football', season: '2026/27'}),
      send,
    });
    assert.equal(responses[2].status, 400);
  } finally {
    db.close();
  }
});

test('three-pm specialist tuned defaults match Python parity check', () => {
  const hist = [
    ...Array.from({length: 6}, () => ({minutes: 20, tpa: 5, tpm: 2})),
    ...Array.from({length: 4}, () => ({minutes: 34, tpa: 8.5, tpm: 3})),
  ];
  const pred = scoreThreePmPlayer(hist, {leagueTpp: 0.355, leagueTpaPerMin: 0.14, oppFactor: 1.04, line: 2.5});
  assert.ok(pred.expectedMinutes > 26);
  assert.ok(Math.abs(pred.projectedTpaPerMin - 0.2434) < 0.0005);
});

test('runThreePmSpecialist excludes out shooters and tags healthy teammates with TEAMMATE_3PA_BOOST', () => {
  const db = openDb(':memory:');
  try {
    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', 'NBA', ?, 1)`).run('t1', 'Team A');
    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', 'NBA', ?, 1)`).run('t2', 'Team B');
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES (?, 'basketball', ?, '2026-12-01T00:00:00.000Z')`).run('p_out', 'Out Shooter');
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES (?, 'basketball', ?, '2026-12-01T00:00:00.000Z')`).run('p_ok', 'Healthy Shooter');
    db.prepare(`INSERT INTO games (id, sport, league, season, home_team_id, away_team_id, scheduled_at, status, selected_source, updated_at) VALUES (?, 'basketball', 'NBA', '2026/27', 't1', 't2', '2026-12-18T00:00:00.000Z', 'final', 'nba-stats', '2026-12-18T03:00:00.000Z')`).run('g_prev');
    db.prepare(`INSERT INTO games (id, sport, league, season, home_team_id, away_team_id, scheduled_at, status, selected_source, updated_at) VALUES (?, 'basketball', 'NBA', '2026/27', 't1', 't2', '2026-12-20T02:00:00.000Z', 'scheduled', 'nba-stats', '2026-12-19T12:00:00.000Z')`).run('g_next');
    db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, minutes, points, counts_json, updated_at) VALUES ('g_prev', 'p_out', 't1', 'nba-stats', 1, 32, 18, ?, '2026-12-18T03:00:00.000Z')`).run(JSON.stringify({tpa: 8, tpm: 3}));
    db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, minutes, points, counts_json, updated_at) VALUES ('g_prev', 'p_ok', 't1', 'nba-stats', 1, 30, 15, ?, '2026-12-18T03:00:00.000Z')`).run(JSON.stringify({tpa: 6, tpm: 2}));
    db.prepare(`INSERT INTO player_injury_reports (sport, league, season, provider, provider_injury_id, provider_player_id, canonical_player_id, canonical_team_id, player_name, team_name, reported_status, availability_status, short_comment, observed_at, payload_json) VALUES ('basketball', 'NBA', '2026/27', 'espn', 'e1', 'ep1', 'p_out', 't1', 'Out Shooter', 'Team A', 'out', 'out', 'ankle sprain', '2026-12-19T22:00:00.000Z', '{}')`).run();

    const out = runThreePmSpecialist(db, {season: '2026/27', now: '2026-12-20T00:00:00.000Z'});
    assert.equal(out.status, 'completed');
    assert.equal(out.result.injuryExcludedCount, 1);
    assert.equal(out.result.injuryExcluded[0].playerId, 'p_out');
    assert.equal(out.result.overCandidates.length, 1);
    assert.equal(out.result.overCandidates[0].playerId, 'p_ok');
    assert.ok(out.result.overCandidates[0].reasonCodes.includes('TEAMMATE_OUT_CONTEXT'));
    assert.deepEqual(out.result.overCandidates[0].beneficiaryOf, ['Out Shooter']);
  } finally {
    db.close();
  }
});

test('runThreePmSpecialist scopes player_availability_evidence to each gameId', () => {
  const db = openDb(':memory:');
  try {
    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', 'NBA', ?, 1)`).run('t1', 'Team A');
    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', 'NBA', ?, 1)`).run('t2', 'Team B');
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES (?, 'basketball', ?, '2026-12-01T00:00:00.000Z')`).run('p1', 'Game Scoped Player');
    db.prepare(`INSERT INTO games (id, sport, league, season, home_team_id, away_team_id, scheduled_at, status, selected_source, updated_at) VALUES (?, 'basketball', 'NBA', '2026/27', 't1', 't2', '2026-12-19T00:00:00.000Z', 'final', 'nba-stats', '2026-12-19T03:00:00.000Z')`).run('g_yday');
    db.prepare(`INSERT INTO games (id, sport, league, season, home_team_id, away_team_id, scheduled_at, status, selected_source, updated_at) VALUES (?, 'basketball', 'NBA', '2026/27', 't1', 't2', '2026-12-20T02:00:00.000Z', 'scheduled', 'nba-stats', '2026-12-19T12:00:00.000Z')`).run('g_today');
    db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, minutes, points, counts_json, updated_at) VALUES ('g_yday', 'p1', 't1', 'nba-stats', 1, 30, 15, ?, '2026-12-19T03:00:00.000Z')`).run(JSON.stringify({tpa: 6, tpm: 2}));
    db.prepare(`INSERT INTO player_availability_evidence (game_id, player_id, status, source, observed_at, payload_json) VALUES ('g_yday', 'p1', 'out', 'nba-team-report', '2026-12-19T22:00:00.000Z', '{}')`).run();

    const todayOnly = runThreePmSpecialist(db, {season: '2026/27', gameId: 'g_today', now: '2026-12-20T00:00:00.000Z'});
    assert.equal(todayOnly.status, 'completed');
    assert.equal(todayOnly.result.injuryExcludedCount, 0);
    assert.equal(todayOnly.result.overCandidates.length, 1);

    db.prepare(`INSERT INTO player_availability_evidence (game_id, player_id, status, source, observed_at, payload_json) VALUES ('g_today', 'p1', 'out', 'nba-team-report', '2026-12-19T23:00:00.000Z', '{}')`).run();
    const withTodayOut = runThreePmSpecialist(db, {season: '2026/27', gameId: 'g_today', now: '2026-12-20T00:05:00.000Z'});
    assert.equal(withTodayOut.result.injuryExcludedCount, 1);
    assert.equal(withTodayOut.result.injuryExcluded[0].playerId, 'p1');
  } finally {
    db.close();
  }
});

test('three-pm API returns exact runId on POST and supports GET ?runId=', async () => {
  const db = openDb(':memory:');
  try {
    const first = runThreePmSpecialist(db, {season: '2026/27', now: '2026-12-19T10:00:00.000Z'});
    const latest = runThreePmSpecialist(db, {season: '2026/27', now: '2026-12-19T20:00:00.000Z'});
    assert.notEqual(first.id, latest.id);

    const byId = getThreePmReportByRunId(db, {runId: first.id, season: '2026/27'});
    assert.equal(byId.runId, first.id);

    const responses = [];
    const send = (status, body) => responses.push({status, body});
    await handleAgentInsightsRequest({
      db,
      url: new URL('http://localhost/api/agents/three-pm'),
      req: {method: 'POST'},
      readJsonBody: async () => ({sport: 'basketball', season: '2026/27', now: '2026-12-19T12:00:00.000Z'}),
      send,
    });
    assert.equal(responses[0].status, 200);
    assert.notEqual(responses[0].body.runId, latest.id);
    assert.equal(responses[0].body.scope.asOf, '2026-12-19T12:00:00.000Z');

    await handleAgentInsightsRequest({
      db,
      url: new URL(`http://localhost/api/agents/three-pm?sport=basketball&season=2026%2F27&runId=${encodeURIComponent(first.id)}`),
      req: {method: 'GET'},
      readJsonBody: async () => ({}),
      send,
    });
    assert.equal(responses[1].status, 200);
    assert.equal(responses[1].body.runId, first.id);

    await handleAgentInsightsRequest({
      db,
      url: new URL('http://localhost/api/agents/three-pm?sport=basketball&season=2026%2F27&runId=missing-run-id'),
      req: {method: 'GET'},
      readJsonBody: async () => ({}),
      send,
    });
    assert.equal(responses[2].status, 404);

    await handleAgentInsightsRequest({
      db,
      url: new URL('http://localhost/api/agents/three-pm?sport=basketball&season=2026%2F27&runId=bad%20id!'),
      req: {method: 'GET'},
      readJsonBody: async () => ({}),
      send,
    });
    assert.equal(responses[3].status, 400);
  } finally {
    db.close();
  }
});

test('reconcileTeamMinutes enforces 240-minute budget with starter/bench role differentiation', () => {
  const recentGames = Array.from({length: 10}, (_, i) => `g${i}`);
  const playerPlayedGameIds = new Map();
  const makePlayer = (id, rawMin, gamesPlayed, extra = {}) => {
    playerPlayedGameIds.set(id, new Set(recentGames.slice(0, gamesPlayed)));
    return {
      playerId: id,
      expectedMinutes: rawMin,
      projectedTpaPerMin: 0.2,
      opponentFactor: 1.0,
      expectedTpp: 0.36,
      reasonCodes: [],
      ...extra,
    };
  };

  const teamItems = [
    ...Array.from({length: 5}, (_, i) => makePlayer(`s${i}`, 34, 10)),
    ...Array.from({length: 5}, (_, i) => makePlayer(`r${i}`, 20, 8)),
    ...Array.from({length: 4}, (_, i) => makePlayer(`b${i}`, 12, 3)),
    makePlayer('out0', 30, 10, {reasonCodes: ['INJURY_OUT']}),
  ];

  const summary = reconcileTeamMinutes(teamItems, {
    teamRecentGameIds: recentGames,
    playerPlayedGameIds,
    phi: 0.12,
    negbinProbAtLeast,
  });

  assert.equal(summary.outCount, 1);
  assert.ok(summary.rawTotal > 300);
  assert.ok(Math.abs(summary.reconciledTotal - 240) <= 0.1, `expected ~240, got ${summary.reconciledTotal}`);

  const outPlayer = teamItems.find(p => p.playerId === 'out0');
  assert.equal(outPlayer.rotationRole, 'out');
  assert.equal(outPlayer.expectedMinutes, 0);
  assert.equal(outPlayer.rawExpectedMinutes, 30);
  assert.equal(outPlayer.expectedTpa, 0);
  assert.equal(outPlayer.expectedTpm, 0);

  const starter = teamItems.find(p => p.playerId === 's0');
  const bench = teamItems.find(p => p.playerId === 'b0');
  assert.equal(starter.rotationRole, 'starter');
  assert.equal(bench.rotationRole, 'bench');
  const starterRetention = starter.expectedMinutes / starter.rawExpectedMinutes;
  const benchRetention = bench.expectedMinutes / bench.rawExpectedMinutes;
  assert.ok(starterRetention > benchRetention + 0.3, `starter (${starterRetention}) should retain far more than bench (${benchRetention})`);
  assert.ok(Math.abs(starter.expectedTpa - starter.expectedMinutes * 0.2) < 0.01);
  assert.ok(starter.p1Plus > starter.p2Plus && starter.p2Plus > starter.p3Plus);
});

test('reconcileTeamMinutes does not inflate small test rosters to 240 minutes', () => {
  const teamItems = [
    {playerId: 'p1', expectedMinutes: 30, projectedTpaPerMin: 0.2, opponentFactor: 1, expectedTpp: 0.35, reasonCodes: []},
    {playerId: 'p2', expectedMinutes: 25, projectedTpaPerMin: 0.2, opponentFactor: 1, expectedTpp: 0.35, reasonCodes: []},
  ];
  const summary = reconcileTeamMinutes(teamItems, {negbinProbAtLeast});
  assert.ok(summary.reconciledTotal <= 84);
  for (const p of teamItems) {
    assert.ok(p.expectedMinutes <= 42);
  }
});

test('reconcileTeamMinutes discounts high-minute players with zero recent appearances', () => {
  const recentGames = Array.from({length: 10}, (_, i) => `g${i}`);
  const playerPlayedGameIds = new Map();
  const makePlayer = (id, rawMin, gamesPlayed) => {
    playerPlayedGameIds.set(id, new Set(recentGames.slice(0, gamesPlayed)));
    return {
      playerId: id,
      expectedMinutes: rawMin,
      projectedTpaPerMin: 0.2,
      opponentFactor: 1.0,
      expectedTpp: 0.36,
      reasonCodes: [],
    };
  };

  const teamItems = [
    makePlayer('absent_star', 36, 0),
    ...Array.from({length: 5}, (_, i) => makePlayer(`s${i}`, 32, 10)),
    ...Array.from({length: 5}, (_, i) => makePlayer(`r${i}`, 20, 8)),
  ];
  playerPlayedGameIds.set('absent_star', new Set(['g_old']));

  reconcileTeamMinutes(teamItems, {
    teamRecentGameIds: recentGames,
    playerPlayedGameIds,
    phi: 0.12,
    negbinProbAtLeast,
  });

  const absent = teamItems.find(p => p.playerId === 'absent_star');
  assert.equal(absent.rotationRole, 'starter');
  assert.equal(absent.participationProb, 0);
  assert.ok(absent.expectedMinutes >= 30, `returning starter should keep role minutes, got ${absent.expectedMinutes}`);
});

test('reconcileTeamMinutes isolates appearances by teamId and distinguishes missing history from zero appearances', () => {
  const recentGames = ['g1', 'g2', 'g3', 'g4'];
  const playerPlayedGameIds = new Map([
    ['t_opp:p_traded', new Set(['g1', 'g2', 'g3', 'g4'])],
    ['t_home:p_home', new Set(['g1', 'g2', 'g3', 'g4'])],
    ['t_home:p_returning', new Set(['g1', 'g2'])],
  ]);
  const teamItems = [
    {playerId: 'p_traded', expectedMinutes: 30, projectedTpaPerMin: 0.2, opponentFactor: 1, expectedTpp: 0.35, reasonCodes: []},
    {playerId: 'p_home', expectedMinutes: 28, projectedTpaPerMin: 0.2, opponentFactor: 1, expectedTpp: 0.35, reasonCodes: []},
    {playerId: 'p_returning', expectedMinutes: 34, projectedTpaPerMin: 0.2, opponentFactor: 1, expectedTpp: 0.35, reasonCodes: []},
  ];
  reconcileTeamMinutes(teamItems, {teamId: 't_home', teamRecentGameIds: recentGames, playerPlayedGameIds, negbinProbAtLeast});
  const traded = teamItems.find(p => p.playerId === 'p_traded');
  assert.equal(traded.participationProb, null);
  assert.ok(traded.expectedMinutes > 0, 'unobserved player on new team should not be zeroed out');

  const returning = teamItems.find(p => p.playerId === 'p_returning');
  assert.equal(returning.rotationRole, 'starter');
  assert.ok(returning.expectedMinutes >= 30, `returning starter should not be halved, got ${returning.expectedMinutes}`);

  const noHistory = [{playerId: 'p_new', expectedMinutes: 30, projectedTpaPerMin: 0.2, opponentFactor: 1, expectedTpp: 0.35, reasonCodes: []}];
  reconcileTeamMinutes(noHistory, {teamId: 't_new', teamRecentGameIds: [], playerPlayedGameIds: new Map(), negbinProbAtLeast});
  assert.equal(noHistory[0].participationProb, null);
});

test('reconcileTeamMinutes allows a five-player rotation to reach 240 regulation minutes', () => {
  const five = Array.from({length: 5}, (_, i) => ({
    playerId: `p${i}`,
    expectedMinutes: 36,
    projectedTpaPerMin: 0.2,
    opponentFactor: 1,
    expectedTpp: 0.36,
    reasonCodes: [],
  }));
  const summary = reconcileTeamMinutes(five, {teamId: 't_short', negbinProbAtLeast});
  assert.ok(Math.abs(summary.reconciledTotal - 240) <= 0.1, `expected 240, got ${summary.reconciledTotal}`);
  for (const p of five) {
    assert.ok(p.expectedMinutes <= 48 && p.expectedMinutes >= 47.9);
  }
});

test('reconcileTeamMinutes reaches 240 for a six-player rotation with no history', () => {
  const six = Array.from({length: 6}, (_, i) => ({
    playerId: `p${i}`,
    expectedMinutes: 30,
    projectedTpaPerMin: 0.2,
    opponentFactor: 1,
    expectedTpp: 0.36,
    reasonCodes: [],
  }));
  const summary = reconcileTeamMinutes(six, {teamId: 't_six', negbinProbAtLeast});
  assert.ok(Math.abs(summary.reconciledTotal - 240) <= 0.1, `expected 240, got ${summary.reconciledTotal}`);
  for (const p of six) {
    assert.ok(p.expectedMinutes <= 42);
  }
});

test('reconcileTeamMinutes uses full recent-game window and drops stale BUY_LOW_COLD_STREAK after reconciliation', () => {
  const recentGames = Array.from({length: 10}, (_, i) => `g${i}`);
  const playerPlayedGameIds = new Map([
    ['t1:p_two_of_ten', new Set(['g8', 'g9'])],
  ]);
  const items = [{
    playerId: 'p_two_of_ten',
    expectedMinutes: 18,
    projectedTpaPerMin: 0.15,
    opponentFactor: 1,
    expectedTpp: 0.36,
    l5Tpp: 0.18,
    reasonCodes: ['BUY_LOW_COLD_STREAK'],
  }];
  reconcileTeamMinutes(items, {teamId: 't1', teamRecentGameIds: recentGames, playerPlayedGameIds, negbinProbAtLeast});
  assert.equal(items[0].recentAppearanceRate, 0.2);
  assert.equal(items[0].participationProb, 0.2);
  assert.equal(items[0].conditionalMinutes, 18);
  assert.ok(items[0].expectedTpa < 3.5);
  assert.ok(!items[0].reasonCodes.includes('BUY_LOW_COLD_STREAK'), 'stale BUY_LOW_COLD_STREAK should be removed when reconciled expectedTpa < 3.5');
});

test('JS scoreThreePmPlayer matches Python predict_three_pm on shared parity fixture', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'three-pm-parity.json'), 'utf8'));
  const js = scoreThreePmPlayer(fixture.history, fixture.params);
  for (const field of ['expectedMinutes', 'projectedTpaPerMin', 'opponentFactor', 'expectedTpa', 'expectedTpp', 'expectedTpm', 'overProbability', 'underProbability', 'pushProbability']) {
    assert.ok(Math.abs(js[field] - fixture.expected[field]) < 1e-4, `mismatch on ${field}: js=${js[field]} expected=${fixture.expected[field]}`);
  }
  assert.deepEqual(js.reasonCodes, fixture.expected.reasonCodes);
});

test('measureTeammateAbsenceImpact shrinks small samples and caps adjustments', () => {
  const {measureTeammateAbsenceImpact} = require('../server/agents/three-pm-teammate');
  const teamGameStats = new Map();
  // 4 games WITH absent star: healthy player takes 4 3PA in 26 min
  for (let i = 0; i < 4; i += 1) {
    teamGameStats.set(`t1:gw${i}`, new Map([
      ['p_ok', {minutes: 26, tpa: 4}],
      ['p_star', {minutes: 34, tpa: 8}],
    ]));
  }
  // Only 1 game WITHOUT star -> insufficient sample, multiplier must stay 1.0
  teamGameStats.set('t1:gwo0', new Map([['p_ok', {minutes: 34, tpa: 10}]]));
  const tooSmall = measureTeammateAbsenceImpact({
    playerId: 'p_ok', absentPlayerId: 'p_star', absentPlayerName: 'Star', teamId: 't1', teamGameStats,
  });
  assert.equal(tooSmall.measured, false);
  assert.equal(tooSmall.appliedMultiplier, 1);
  assert.equal(tooSmall.gamesWith, 4);
  assert.equal(tooSmall.gamesWithout, 1);

  // Add 3 more games WITHOUT star (4 total) -> measured lift, shrunk & capped
  for (let i = 1; i < 4; i += 1) {
    teamGameStats.set(`t1:gwo${i}`, new Map([['p_ok', {minutes: 34, tpa: 10}]]));
  }
  const measured = measureTeammateAbsenceImpact({
    playerId: 'p_ok', absentPlayerId: 'p_star', absentPlayerName: 'Star', teamId: 't1', teamGameStats,
  });
  assert.equal(measured.measured, true);
  assert.equal(measured.gamesWith, 4);
  assert.equal(measured.gamesWithout, 4);
  assert.equal(measured.tpaWith, 4);
  assert.equal(measured.tpaWithout, 10);
  assert.ok(measured.appliedMultiplier > 1 && measured.appliedMultiplier <= 1.15);
});

test('measureTeammateAbsenceImpact separates minutes lift from per-minute 3PA rate (Corey Kispert case)', () => {
  const {measureTeammateAbsenceImpact, selectBestTeammateImpact} = require('../server/agents/three-pm-teammate');
  const teamGameStats = new Map();
  // With teammate A: 7 games, 10.6 min, 3.43 3PA (0.324 3PA/min)
  for (let i = 0; i < 7; i += 1) {
    teamGameStats.set(`t1:gw${i}`, new Map([
      ['p_ck', {minutes: 10.6, tpa: 3.43}],
      ['p_a', {minutes: 30, tpa: 6}],
      ['p_b', {minutes: 28, tpa: 5}],
    ]));
  }
  // Without teammate A (and without B on fewer games): 13 games, 19.2 min, 5.54 3PA (0.289 3PA/min)
  for (let i = 0; i < 13; i += 1) {
    const row = new Map([['p_ck', {minutes: 19.2, tpa: 5.54}]]);
    if (i < 10) row.set('p_b', {minutes: 28, tpa: 5});
    teamGameStats.set(`t1:gwo${i}`, row);
  }
  const split = measureTeammateAbsenceImpact({
    playerId: 'p_ck', absentPlayerId: 'p_a', absentPlayerName: 'Teammate A', teamId: 't1', teamGameStats,
  });
  assert.equal(split.measured, true);
  assert.ok(split.deltaMinutes > 8, `expected positive deltaMinutes, got ${split.deltaMinutes}`);
  assert.ok(split.tpaPerMinWithout < split.tpaPerMinWith, 'per-minute 3PA rate actually dropped');
  assert.ok(split.appliedMultiplier < 1, `multiplier must follow per-minute rate, got ${split.appliedMultiplier}`);

  // selectBestTeammateImpact prefers p_a (13 without games) over p_b (3 without games)
  const picked = selectBestTeammateImpact('p_ck', [
    {playerId: 'p_b', playerName: 'Teammate B'},
    {playerId: 'p_a', playerName: 'Teammate A'},
  ], 't1', teamGameStats);
  assert.equal(picked.absentPlayerId, 'p_a');
});

test('three-pm specialist emits monotonic p1Plus..p10Plus ladder in both raw and reconciled outputs', () => {
  const history = Array.from({length: 10}, (_, i) => ({
    minutes: 34, tpa: 10, tpm: 4, scheduledAt: `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`,
  }));
  const scored = scoreThreePmPlayer(history, {
    line: 2.5,
    overOdds: 1.9,
    underOdds: 1.9,
    opponentFactor: 1.0,
    leagueTpp: 0.36,
    asOf: '2026-12-20T00:00:00.000Z',
  });
  for (let k = 1; k <= 10; k += 1) {
    assert.equal(scored[`p${k}Plus`], scored.probabilities[`p${k}Plus`]);
    assert.ok(scored[`p${k}Plus`] >= 0 && scored[`p${k}Plus`] <= 1);
    if (k > 1) assert.ok(scored[`p${k - 1}Plus`] >= scored[`p${k}Plus`], `p${k - 1}Plus must be >= p${k}Plus`);
  }
  assert.ok(scored.p5Plus > 0, 'high-volume shooter must have positive p5Plus probability');
});
