'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {
  resolveStatSpec,
  listSupportedStats,
  extractStatValue,
} = require('../server/agents/basketball-stat-specs');
const {scoreStatPlayer} = require('../server/agents/basketball-stat-model');
const {
  runBasketballStatSpecialist,
  getLatestBasketballStatReport,
  getBasketballStatReportByRunId,
} = require('../server/agents/basketball-stat-specialist');
const {handleAgentInsightsRequest} = require('../server/agent-insights-route');

function seedFixtureDb() {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
    ('t_home', 'basketball', 'NBA', 'Boston Celtics', 1),
    ('t_away', 'basketball', 'NBA', 'Miami Heat', 1)`).run();
  db.prepare(`INSERT INTO canonical_players (id, sport, display_name, preferred_name, created_at) VALUES
    ('p_star', 'basketball', 'Star Player', 'Star Player', '2026-10-01T00:00:00.000Z'),
    ('p_role', 'basketball', 'Role Player', 'Role Player', '2026-10-01T00:00:00.000Z'),
    ('p_out', 'basketball', 'Injured Player', 'Injured Player', '2026-10-01T00:00:00.000Z'),
    ('p_opp', 'basketball', 'Heat Guard', 'Heat Guard', '2026-10-01T00:00:00.000Z')`).run();

  for (let i = 1; i <= 10; i += 1) {
    const day = String(i).padStart(2, '0');
    const gameId = `g_past_${i}`;
    const at = `2026-12-${day}T01:00:00.000Z`;
    const updated = `2026-12-${day}T04:00:00.000Z`;
    db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES (?, 'basketball', 'NBA', '2026/27', ?, 'final', 't_home', 't_away', 110, 102, 'test', ?)`).run(gameId, at, updated);

    const insertLine = db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, minutes, points, started, played, counts_json, updated_at)
      VALUES (?, ?, ?, 'test', ?, ?, ?, 1, ?, ?)`);
    insertLine.run(gameId, 'p_star', 't_home', 34, 24, 1, JSON.stringify({reb: 10, ast: 8, stl: 3, blk: 2, tov: 4}), updated);
    insertLine.run(gameId, 'p_role', 't_home', 22, 11, 0, JSON.stringify({reb: 4, ast: 2, stl: 0, blk: 1, tov: 1}), updated);
    insertLine.run(gameId, 'p_out', 't_home', 26, 15, 1, JSON.stringify({reb: 6, ast: 3, stl: 1, blk: 0, tov: 2}), updated);
    // Deliberately leave stl null on game 5 to verify missing values are never treated as zero.
    const oppCounts = i === 5
      ? {reb: 7, ast: 5, stl: null, blk: 1, tov: 3}
      : {reb: 7, ast: 5, stl: 2, blk: 1, tov: 3};
    insertLine.run(gameId, 'p_opp', 't_away', 32, 18, 1, JSON.stringify(oppCounts), updated);
  }

  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
    VALUES ('g_next', 'basketball', 'NBA', '2026/27', '2026-12-22T01:00:00.000Z', 'scheduled', 't_home', 't_away', 'test', '2026-12-21T18:00:00.000Z')`).run();

  db.prepare(`INSERT INTO player_availability_evidence (game_id, player_id, status, source, observed_at, confidence, payload_json)
    VALUES ('g_next', 'p_out', 'out', 'espn-injuries', '2026-12-21T18:20:00.000Z', 0.9, '{}')`).run();
  return db;
}

test('resolves all six basketball count-stat specs and aliases', () => {
  assert.deepEqual(listSupportedStats(), ['points', 'rebounds', 'assists', 'steals', 'blocks', 'turnovers']);
  assert.equal(resolveStatSpec('pts').key, 'points');
  assert.equal(resolveStatSpec('stls').key, 'steals');
  assert.equal(resolveStatSpec('blk').key, 'blocks');
  assert.equal(resolveStatSpec('to').key, 'turnovers');
  assert.equal(resolveStatSpec('reb').key, 'rebounds');
  assert.equal(resolveStatSpec('ast').key, 'assists');
  assert.throws(() => resolveStatSpec('goals'), /Unsupported basketball specialist stat/);
});

test('extractStatValue preserves genuine zero and rejects null or empty string', () => {
  const stl = resolveStatSpec('steals');
  assert.equal(extractStatValue({stl: 0}, stl), 0);
  assert.equal(extractStatValue({stl: null}, stl), null);
  assert.equal(extractStatValue({stl: ''}, stl), null);
  assert.equal(extractStatValue({stl: -1}, stl), null);
  assert.equal(extractStatValue({stl: 2.5}, stl), null);
  assert.equal(extractStatValue({steals: 3}, stl), 3);
  const pts = resolveStatSpec('points');
  assert.equal(extractStatValue({}, pts, {points: 27}), 27);
  assert.equal(extractStatValue({pts: 0}, pts, {points: 27}), 0);
});

test('reconcileTeamMinutes caps upward starter minutes realistically when teammates are out', () => {
  const {reconcileTeamMinutes} = require('../server/nba-specialist-minutes');
  const teamItems = [
    {playerId: 's1', expectedMinutes: 33.5, reasonCodes: []},
    {playerId: 's2', expectedMinutes: 32, reasonCodes: []},
    {playerId: 's3', expectedMinutes: 28, reasonCodes: []},
    {playerId: 's4', expectedMinutes: 26, reasonCodes: []},
    {playerId: 's5', expectedMinutes: 24, reasonCodes: []},
    {playerId: 'r1', expectedMinutes: 16, reasonCodes: []},
    {playerId: 'r2', expectedMinutes: 14, reasonCodes: []},
    {playerId: 'r3', expectedMinutes: 12, reasonCodes: []},
    {playerId: 'b1', expectedMinutes: 8, reasonCodes: []},
    {playerId: 'b2', expectedMinutes: 6, reasonCodes: []},
    {playerId: 'o1', expectedMinutes: 28, reasonCodes: ['INJURY_OUT']},
  ];
  const played = new Map(teamItems.map(i => [`t1:${i.playerId}`, new Set(['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'g8', 'g9'])]));
  const summary = reconcileTeamMinutes(teamItems, {
    teamId: 't1',
    teamRecentGameIds: ['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'g8', 'g9', 'g10'],
    playerPlayedGameIds: played,
  });
  const s1 = teamItems.find(i => i.playerId === 's1');
  assert.equal(s1.rawExpectedMinutes, 33.5);
  assert.ok(s1.expectedMinutes <= 38.5, `starter should not spike past 38.5 min, got ${s1.expectedMinutes}`);
  assert.ok(s1.expectedMinutes <= s1.rawExpectedMinutes + 4.1, `starter gain too large: ${s1.rawExpectedMinutes} -> ${s1.expectedMinutes}`);
  assert.ok(Math.abs(summary.reconciledTotal - 240) <= 0.1, `team total should stay ~240, got ${summary.reconciledTotal}`);
  const summed = teamItems.reduce((sum, i) => sum + i.expectedMinutes, 0);
  assert.ok(Math.abs(summed - 240) <= 0.1, `summed player minutes should stay ~240, got ${summed}`);
});

test('reconcileTeamMinutes prioritizes same-position backup when a center is out', () => {
  const {reconcileTeamMinutes} = require('../server/nba-specialist-minutes');
  const teamItems = [
    {playerId: 'g1', position: 'PG', expectedMinutes: 32, reasonCodes: []},
    {playerId: 'g2', position: 'SG', expectedMinutes: 30, reasonCodes: []},
    {playerId: 'w1', position: 'SF', expectedMinutes: 28, reasonCodes: []},
    {playerId: 'w2', position: 'SF', expectedMinutes: 26, reasonCodes: []},
    {playerId: 'f1', position: 'PF', expectedMinutes: 24, reasonCodes: []},
    {playerId: 'bg', position: 'PG', expectedMinutes: 14, reasonCodes: []},
    {playerId: 'bw', position: 'SF', expectedMinutes: 14, reasonCodes: []},
    {playerId: 'bc', position: 'C', expectedMinutes: 14, reasonCodes: []},
    {playerId: 'b2', position: 'SG', expectedMinutes: 12, reasonCodes: []},
    {playerId: 'b3', position: 'SF', expectedMinutes: 10, reasonCodes: []},
    {playerId: 'out_c', position: 'C', expectedMinutes: 34, reasonCodes: ['INJURY_OUT']},
  ];
  const played = new Map(teamItems.map(i => [`t1:${i.playerId}`, new Set(['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'g8', 'g9'])]));
  const summary = reconcileTeamMinutes(teamItems, {
    teamId: 't1',
    teamRecentGameIds: ['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'g8', 'g9', 'g10'],
    playerPlayedGameIds: played,
  });
  const backupC = teamItems.find(i => i.playerId === 'bc');
  const backupG = teamItems.find(i => i.playerId === 'bg');
  assert.ok(backupC.expectedMinutes > backupG.expectedMinutes + 2, `backup center (${backupC.expectedMinutes}) should gain noticeably more than backup guard (${backupG.expectedMinutes})`);
  assert.ok(Math.abs(summary.reconciledTotal - 240) <= 0.1);
});

test('loadLatestRosterByTeam prefers verified player_positions over box-score position', () => {
  const {loadLatestRosterByTeam} = require('../server/nba-specialist-roster');
  const db = seedFixtureDb();
  db.prepare(`UPDATE player_game_lines SET position = 'SF' WHERE player_id = 'p_out'`).run();
  db.prepare(`INSERT INTO player_positions (player_id, season, primary_position, source, confidence, retrieved_at)
    VALUES
    ('p_out', '2026/27', 'C', 'verified', 1.0, '2026-11-01T00:00:00.000Z'),
    ('p_role', '2026/27', 'PG', 'verified', 1.0, '2026-12-22T00:00:00.000Z')`).run();
  db.prepare(`UPDATE player_game_lines SET position = 'SF' WHERE player_id = 'p_role'`).run();
  const roster = loadLatestRosterByTeam(db, {season: '2026/27', asOf: '2026-12-21T18:30:00.000Z'});
  const outPlayer = (roster.get('t_home') || []).find(p => p.playerId === 'p_out');
  const rolePlayer = (roster.get('t_home') || []).find(p => p.playerId === 'p_role');
  assert.equal(outPlayer?.position, 'C');
  assert.equal(rolePlayer?.position, 'SF', 'post-cutoff retrieved_at position must not override box-score position');
  db.close();
});

test('scoreStatPlayer produces monotonic tail probabilities and L5/L10/L20 summaries', () => {
  const spec = resolveStatSpec('steals');
  const history = Array.from({length: 12}, (_, i) => ({minutes: 30, value: i % 2 === 0 ? 2 : 1}));
  const scored = scoreStatPlayer(history, spec, {leagueRate: 0.8 / 24, opponentFactor: 1.05});
  assert.equal(scored.games, 12);
  assert.equal(scored.last5.games, 5);
  assert.equal(scored.last10.games, 10);
  assert.equal(scored.last20.games, 12);
  assert.ok(scored.probabilities.p1Plus >= scored.probabilities.p2Plus);
  assert.ok(scored.probabilities.p2Plus >= scored.probabilities.p3Plus);
  assert.ok(scored.probabilities.p3Plus >= scored.probabilities.p4Plus);
  assert.ok(scored.probabilities.p4Plus >= scored.probabilities.p5Plus);
  assert.ok(scored.probabilities.p5Plus >= scored.probabilities.p6Plus);
  const astSpec = resolveStatSpec('assists');
  for (const rung of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
    assert.ok(astSpec.thresholds.includes(rung), `assists ladder should include ${rung}+`);
  }
});

test('runs all five specialists end-to-end with injury exclusions and strict runId retrieval', () => {
  const db = seedFixtureDb();
  const now = '2026-12-21T18:30:00.000Z';

  for (const stat of listSupportedStats()) {
    const run = runBasketballStatSpecialist(db, {stat, season: '2026/27', now, horizonHours: 24});
    assert.equal(run.status, 'completed');
    const report = getBasketballStatReportByRunId(db, {stat, runId: run.id, season: '2026/27'});
    assert.equal(report.runId, run.id);
    assert.equal(report.analyzed, 4);
    assert.equal(report.excluded.length, 1);
    assert.equal(report.excluded[0].playerId, 'p_out');
    assert.equal(report.excluded[0].expectedMinutes, 0);
    assert.equal(report.excluded[0].expectedValue, 0);

    if (stat === 'steals') {
      const opp = report.projections.find(p => p.playerId === 'p_opp');
      assert.equal(opp.games, 9, 'null steal row should be excluded, not converted to 0');
      assert.equal(opp.missingGames, 1);
      assert.ok(opp.reasonCodes.includes('MISSING_STAT_HISTORY'));
    }

    const latest = getLatestBasketballStatReport(db, {stat, season: '2026/27'});
    assert.equal(latest.runId, run.id);
  }
  db.close();
});

test('each run names the matchup, its horizon and where its rosters come from, as the other specialists do', () => {
  const db = seedFixtureDb();
  try {
    const run = runBasketballStatSpecialist(db, {stat: 'points', season: '2026/27', now: '2026-12-21T18:30:00.000Z', horizonHours: 24});
    for (const row of run.result.projections) assert.equal(row.matchup, 'Miami Heat @ Boston Celtics', row.playerName);
    assert.equal(run.result.horizonHours, 24);
    assert.equal(run.result.rosterSource, 'latest-pre-cutoff-game');
  } finally { db.close(); }
});

test('HTTP route lists supported stats and runs requested specialist by stat', async () => {
  const db = seedFixtureDb();
  const send = (status, body) => ({status, body});

  const listRes = await handleAgentInsightsRequest({
    db,
    url: new URL('http://localhost/api/agents/basketball-specialists'),
    req: {method: 'GET'},
    readJsonBody: async () => ({}),
    send,
  });
  assert.equal(listRes.status, 200);
  assert.deepEqual(listRes.body.supportedStats, ['points', 'rebounds', 'assists', 'steals', 'blocks', 'turnovers']);

  const runRes = await handleAgentInsightsRequest({
    db,
    url: new URL('http://localhost/api/agents/basketball-specialists'),
    req: {method: 'POST'},
    readJsonBody: async () => ({stat: 'blocks', season: '2026/27', now: '2026-12-21T18:30:00.000Z'}),
    send,
  });
  assert.equal(runRes.status, 200);
  assert.equal(runRes.body.stat, 'blocks');
  assert.equal(runRes.body.status, 'completed');
  assert.equal(runRes.body.analyzed, 4);
  db.close();
});
