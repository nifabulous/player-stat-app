'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {runPfSpecialist, getPfReportByRunId, getPfPerformance, settlePfForecasts} = require('../server/agents/pf-specialist');
const {loadPfContext} = require('../server/agents/pf-context');
const {runAgents} = require('../server/run-agents');
const {runAgentShadowWorkflow} = require('../server/agent-operationalisation');

function setup(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('pf-t1', 'basketball', 'NBA', 'PF Team A', 1), ('pf-t2', 'basketball', 'NBA', 'PF Team B', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('pf-p1', 'basketball', 'PF Starter', '2026-10-01T00:00:00Z'), ('pf-p2', 'basketball', 'PF Teammate', '2026-10-01T00:00:00Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES
      ('pf-prev-1', 'basketball', 'NBA', '2026/27', '2026-12-18T00:00:00Z', 'final', 'pf-t1', 'pf-t2', 100, 90, 'fixture', '2026-12-18T03:00:00Z'),
      ('pf-prev-2', 'basketball', 'NBA', '2026/27', '2026-12-19T00:00:00Z', 'final', 'pf-t1', 'pf-t2', 100, 90, 'fixture', '2026-12-19T03:00:00Z'),
      ('pf-next', 'basketball', 'NBA', '2026/27', '2026-12-20T02:00:00Z', 'scheduled', 'pf-t1', 'pf-t2', NULL, NULL, 'fixture', '2026-12-19T12:00:00Z');
    INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, started, position, minutes, points, counts_json, updated_at) VALUES
      ('pf-prev-1', 'pf-p1', 'pf-t1', 'fixture', 1, 1, 'C', 32, 15, '{"pf":4,"reb":8}', '2026-12-18T03:00:00Z'),
      ('pf-prev-1', 'pf-p2', 'pf-t1', 'fixture', 1, 0, 'PF', 20, 8, '{"pf":1}', '2026-12-18T03:00:00Z'),
      ('pf-prev-2', 'pf-p1', 'pf-t1', 'fixture', 1, 1, 'C', 30, 12, '{"pf":3,"reb":7}', '2026-12-19T03:00:00Z'),
      ('pf-prev-2', 'pf-p2', 'pf-t1', 'fixture', 1, 0, 'PF', 22, 9, '{"pf":0}', '2026-12-19T03:00:00Z');
  `);
}

test('PF specialist produces odds-free 1+ through 6+ projections and stores cutoff', () => {
  const db = openDb(':memory:');
  try {
    setup(db);
    const run = runPfSpecialist(db, {season: '2026/27', now: '2026-12-20T00:00:00Z'});
    assert.equal(run.status, 'completed');
    assert.equal(run.result.shadowOnly, true);
    assert.equal(run.result.oddsFree, true);
    assert.ok(run.result.projections.length >= 2);
    const player = run.result.projections.find(item => item.playerId === 'pf-p1');
    assert.ok(player);
    assert.equal(player.availability, 'no-report');
    assert.equal(typeof player.probabilities.p6Plus, 'number');
    assert.ok(player.dataCutoff === undefined || player.dataCutoff <= '2026-12-20T00:00:00.000Z');
    const persisted = db.prepare('SELECT COUNT(*) AS count FROM specialist_forecasts WHERE agent_run_id = ?').get(run.id);
    assert.equal(Number(persisted.count), run.result.projections.length);
    assert.ok(getPfReportByRunId(db, {runId: run.id, season: '2026/27'}));
  } finally { db.close(); }
});

test('historical PF context ignores a backfill imported after the requested cutoff', () => {
  const db = openDb(':memory:');
  try {
    setup(db);
    db.prepare("UPDATE player_game_lines SET counts_json = '{\"reb\":8}' WHERE game_id = 'pf-prev-1' AND player_id = 'pf-p1'").run();
    const before = loadPfContext(db, {season: '2026/27', asOf: '2026-12-20T00:00:00Z'});
    assert.equal(before.playerHistory.get('pf-p1').length, 1);
    db.prepare(`UPDATE player_game_lines SET counts_json = '{"pf":4,"reb":8}', personal_fouls_imported_at = '2026-12-20T01:00:00Z', personal_fouls_observed_at = '2026-12-18T03:00:00Z' WHERE game_id = 'pf-prev-1' AND player_id = 'pf-p1'`).run();
    db.prepare(`INSERT INTO personal_foul_observations
      (id, game_id, player_id, provider, source_record_id, personal_fouls, observed_at, imported_at, payload_hash, payload_json)
      VALUES ('late-pf', 'pf-prev-1', 'pf-p1', 'backfill', 'late-pf', 4, '2026-12-18T03:00:00Z', '2026-12-20T01:00:00Z', 'late-pf-hash', '{}')`).run();
    const afterLate = loadPfContext(db, {season: '2026/27', asOf: '2026-12-20T00:00:00Z'});
    assert.equal(afterLate.playerHistory.get('pf-p1').length, 1);
    db.prepare("UPDATE personal_foul_observations SET imported_at = '2026-12-19T04:00:00Z' WHERE id = 'late-pf'").run();
    db.prepare("UPDATE player_game_lines SET personal_fouls_imported_at = '2026-12-19T04:00:00Z' WHERE game_id = 'pf-prev-1' AND player_id = 'pf-p1'").run();
    const afterEligible = loadPfContext(db, {season: '2026/27', asOf: '2026-12-20T00:00:00Z'});
    assert.equal(afterEligible.playerHistory.get('pf-p1').length, 2);
    assert.equal(afterEligible.playerHistory.get('pf-p1')[0].pf, 4);
  } finally { db.close(); }
});

test('PF specialist is registered in runAgents and shadow workflow', () => {
  const db = openDb(':memory:');
  try {
    const [result] = runAgents(db, {agent: 'pf', sport: 'basketball', season: '2026/27', now: '2026-12-20T00:00:00Z'});
    assert.equal(result.agent, 'pf');
    assert.equal(result.status, 'succeeded');
    const shadow = runAgentShadowWorkflow(db, {sport: 'basketball', season: '2026/27', now: '2026-12-20T00:00:00Z'});
    assert.ok(shadow.pf);
    assert.equal(shadow.pf.agentName, 'pf-specialist');
  } finally { db.close(); }
});

test('PF specialist settlements remain immutable and record corrected box scores as revisions', () => {
  const db = openDb(':memory:');
  try {
    setup(db);
    const run = runPfSpecialist(db, {season: '2026/27', now: '2026-12-20T00:00:00Z'});
    db.exec(`UPDATE games SET status = 'final', home_score = 100, away_score = 90, updated_at = '2026-12-20T05:00:00Z' WHERE id = 'pf-next';
      INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, minutes, points, counts_json, updated_at)
      VALUES ('pf-next', 'pf-p1', 'pf-t1', 'fixture', 1, 30, 10, '{"pf":2}', '2026-12-20T05:00:00Z');`);
    const first = settlePfForecasts(db, {season: '2026/27', now: '2026-12-20T06:00:00Z'});
    assert.equal(first.settled, 1);
    db.prepare("UPDATE player_game_lines SET counts_json = '{\"pf\":3}', updated_at = '2026-12-20T07:00:00Z' WHERE game_id = 'pf-next' AND player_id = 'pf-p1'").run();
    const second = settlePfForecasts(db, {season: '2026/27', now: '2026-12-20T08:00:00Z'});
    assert.equal(second.revised, 1);
    const revisions = db.prepare('SELECT actual_personal_fouls AS pf, revision FROM specialist_forecast_settlements WHERE forecast_id = (SELECT id FROM specialist_forecasts WHERE agent_run_id = ? AND player_id = \'pf-p1\') ORDER BY revision').all(run.id);
    assert.deepEqual(revisions.map(row => ({pf: row.pf, revision: row.revision})), [{pf: 2, revision: 1}, {pf: 3, revision: 2}]);
  } finally { db.close(); }
});

test('PF specialist keeps an excluded player conditional estimate separate from zeroed active fields', () => {
  const db = openDb(':memory:');
  try {
    setup(db);
    db.prepare(`INSERT INTO player_injury_reports
      (sport, league, season, provider, provider_injury_id, provider_player_id, canonical_player_id, canonical_team_id,
       player_name, team_name, reported_status, availability_status, short_comment, observed_at, payload_json)
      VALUES ('basketball', 'NBA', '2026/27', 'fixture', 'pf-injury', 'pf-p1', 'pf-p1', 'pf-t1',
        'PF Starter', 'PF Team A', 'out', 'out', 'ankle', '2026-12-19T23:00:00Z', '{}')`).run();
    const run = runPfSpecialist(db, {season: '2026/27', now: '2026-12-20T00:00:00Z'});
    const player = run.result.projections.find(item => item.playerId === 'pf-p1');
    assert.equal(player.expectedMinutes, 0);
    assert.equal(player.expectedPersonalFouls, 0);
    assert.ok(player.expectedMinutesIfPlaying > 0);
    assert.ok(player.expectedPersonalFoulsIfPlaying > 0);
    assert.equal(player.p1Plus, 0);
    assert.equal(player.projectionCondition, 'excluded');
  } finally { db.close(); }
});

test('PF settlement corrects a DNP void when a later box score confirms the player played', () => {
  const db = openDb(':memory:');
  try {
    setup(db);
    const run = runPfSpecialist(db, {season: '2026/27', now: '2026-12-20T00:00:00Z'});
    db.exec(`UPDATE games SET status = 'final', home_score = 100, away_score = 90, updated_at = '2026-12-20T05:00:00Z' WHERE id = 'pf-next';
      INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, minutes, points, counts_json, updated_at)
      VALUES ('pf-next', 'pf-p1', 'pf-t1', 'fixture', 0, 0, 0, '{}', '2026-12-20T05:00:00Z');`);
    const voided = settlePfForecasts(db, {season: '2026/27', now: '2026-12-20T06:00:00Z'});
    assert.equal(voided.void, 1);
    db.prepare("UPDATE player_game_lines SET played = 1, minutes = 30, counts_json = '{\"pf\":2}', updated_at = '2026-12-20T07:00:00Z' WHERE game_id = 'pf-next' AND player_id = 'pf-p1'").run();
    const corrected = settlePfForecasts(db, {season: '2026/27', now: '2026-12-20T08:00:00Z'});
    assert.equal(corrected.revised, 1);
    const rows = db.prepare('SELECT settlement_status AS status, actual_personal_fouls AS pf FROM specialist_forecast_settlements WHERE forecast_id = (SELECT id FROM specialist_forecasts WHERE agent_run_id = ? AND player_id = \'pf-p1\') ORDER BY revision').all(run.id);
    assert.deepEqual(rows.map(row => ({status: row.status, pf: row.pf})), [{status: 'void', pf: null}, {status: 'settled', pf: 2}]);
  } finally { db.close(); }
});

test('PF performance keeps model-version metrics independent for the same player-game', () => {
  const db = openDb(':memory:');
  try {
    setup(db);
    const run = runPfSpecialist(db, {season: '2026/27', now: '2026-12-20T00:00:00Z'});
    const source = db.prepare('SELECT * FROM specialist_forecasts WHERE agent_run_id = ? AND player_id = ? LIMIT 1').get(run.id, 'pf-p1');
    db.prepare(`INSERT INTO agent_runs
      (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, provider, model, started_at, completed_at, result_json)
      VALUES ('pf-version-2-run', 'pf-specialist', '2', 'basketball', '2026/27', '{}', 'pf-version-2-hash', 'completed', 'deterministic', 'rules', '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z', '{}')`).run();
    db.prepare(`INSERT INTO specialist_forecasts
      (id, agent_run_id, agent_name, model_version, sport, league, season, game_id, player_id, forecast_at, data_cutoff,
       expected_minutes, foul_rate_per_minute, expected_personal_fouls, probabilities_json, opponent_factor,
       injury_status, reason_codes_json, input_evidence_json, status, created_at)
      VALUES ('pf-version-2-forecast', 'pf-version-2-run', 'pf-specialist', '2', 'basketball', 'NBA', '2026/27', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`).run(
      source.game_id, source.player_id, source.forecast_at, source.data_cutoff, source.expected_minutes,
      source.foul_rate_per_minute, source.expected_personal_fouls, source.probabilities_json, source.opponent_factor,
      source.injury_status, source.reason_codes_json, source.input_evidence_json, source.created_at);
    const performance = getPfPerformance(db, {season: '2026/27', maxForecasts: 100});
    assert.equal(performance.byModelVersion['1'].forecasts, 2);
    assert.equal(performance.byModelVersion['2'].forecasts, 1);
    const limited = getPfPerformance(db, {season: '2026/27', maxForecasts: 1});
    assert.equal(limited.totalUnique, 3);
    assert.equal(limited.truncated, true);
  } finally { db.close(); }
});

test('PF settlement prefers personal_foul_observations over box-score counts and records source', () => {
  const db = openDb(':memory:');
  try {
    setup(db);
    const run = runPfSpecialist(db, {season: '2026/27', now: '2026-12-20T00:00:00Z'});
    db.exec(`UPDATE games SET status = 'final', home_score = 100, away_score = 90, updated_at = '2026-12-20T05:00:00Z' WHERE id = 'pf-next';
      INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, minutes, points, counts_json, updated_at)
      VALUES ('pf-next', 'pf-p1', 'pf-t1', 'fixture', 1, 30, 10, '{"pf":2}', '2026-12-20T05:00:00Z');
      INSERT INTO personal_foul_observations (id, game_id, player_id, provider, source_record_id, personal_fouls, observed_at, imported_at, payload_hash, payload_json)
      VALUES ('obs-1', 'pf-next', 'pf-p1', 'espn-schedule', 's1', 5, '2026-12-20T05:30:00Z', '2026-12-20T05:31:00Z', 'h1', '{}');`);
    const settled = settlePfForecasts(db, {season: '2026/27', now: '2026-12-20T06:00:00Z'});
    assert.equal(settled.settled, 1);
    const row = db.prepare(`SELECT actual_personal_fouls AS pf, source, observed_at AS observedAt FROM specialist_forecast_settlements
      WHERE forecast_id = (SELECT id FROM specialist_forecasts WHERE agent_run_id = ? AND player_id = 'pf-p1') ORDER BY revision DESC LIMIT 1`).get(run.id);
    assert.equal(row.pf, 5);
    assert.equal(row.source, 'personal_foul_observations');
    assert.equal(row.observedAt, '2026-12-20T05:31:00Z');
  } finally { db.close(); }
});

test('PF loadPfContext coverage.foulRows counts genuine zeros and observation overrides', () => {
  const {loadPfContext} = require('../server/agents/pf-context');
  const db = openDb(':memory:');
  try {
    db.exec(`
      INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('t1', 'basketball', 'NBA', 'A', 1), ('t2', 'basketball', 'NBA', 'B', 1);
      INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('p1', 'basketball', 'Zero Foul', '2026-10-01T00:00:00Z'), ('p2', 'basketball', 'Obs Foul', '2026-10-01T00:00:00Z');
      INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
        VALUES ('g1', 'basketball', 'NBA', '2026/27', '2026-12-18T00:00:00Z', 'final', 't1', 't2', 100, 90, 'fixture', '2026-12-18T03:00:00Z');
      INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, started, position, minutes, points, counts_json, updated_at) VALUES
        ('g1', 'p1', 't1', 'fixture', 1, 1, 'PG', 20, 10, '{"pf":0}', '2026-12-18T03:00:00Z'),
        ('g1', 'p2', 't1', 'fixture', 1, 0, 'PF', 15, 5, '{}', '2026-12-18T03:00:00Z');
      INSERT INTO personal_foul_observations (id, game_id, player_id, provider, source_record_id, personal_fouls, observed_at, imported_at, payload_hash, payload_json)
        VALUES ('obs-zero', 'g1', 'p2', 'espn-schedule', 's2', 0, '2026-12-18T04:00:00Z', '2026-12-18T04:01:00Z', 'h2', '{}');
    `);
    const ctx = loadPfContext(db, {season: '2026/27', asOf: '2026-12-20T00:00:00Z'});
    assert.equal(ctx.coverage.historyRows, 2);
    assert.equal(ctx.coverage.foulRows, 2);
    assert.equal(ctx.coverage.missingFoulRows, 0);
  } finally { db.close(); }
});
