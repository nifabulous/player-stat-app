'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {hydrateTicketLegsWithRobustness} = require('../server/robustness-resolver');
const {buildTicketPlan} = require('../server/ticket-plan');

function seedDb() {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
    ('t_h', 'basketball', 'NBA', 'Home', 1),
    ('t_a', 'basketball', 'NBA', 'Away', 1)`).run();
  db.prepare(`INSERT INTO canonical_players (id, sport, display_name, preferred_name, created_at) VALUES
    ('p_giannis', 'basketball', 'Giannis Antetokounmpo', 'Giannis Antetokounmpo', '2026-10-01T00:00:00.000Z')`).run();

  const l20 = [7, 4, 4, 3, 4, 2, 8, 6, 9, 4, 3, 4, 5, 3, 7, 7, 10, 3, 6, 6];
  for (let i = 0; i < l20.length; i += 1) {
    const at = new Date(Date.parse('2026-11-01T01:00:00.000Z') + i * 86400000).toISOString();
    const upd = new Date(Date.parse(at) + 3 * 3600000).toISOString();
    const gid = `g_${i}`;
    db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES (?, 'basketball', 'NBA', '2026/27', ?, 'final', 't_h', 't_a', 110, 100, 'test', ?)`).run(gid, at, upd);
    db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, minutes, played, counts_json, updated_at)
      VALUES (?, 'p_giannis', 't_h', 'test', 32, 1, ?, ?)`).run(gid, JSON.stringify({ast: l20[i]}), upd);
  }
  // Post-cutoff game that must never leak into history.
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES ('g_future', 'basketball', 'NBA', '2026/27', '2026-12-22T01:00:00.000Z', 'final', 't_h', 't_a', 110, 100, 'test', '2026-12-22T04:00:00.000Z')`).run();
  db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, minutes, played, counts_json, updated_at)
    VALUES ('g_future', 'p_giannis', 't_h', 'test', 32, 1, '{"ast":99}', '2026-12-22T04:00:00.000Z')`).run();

  // Completed pre-cutoff specialist run.
  db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, competition, season, scope_json, input_hash, status, provider, model, started_at, completed_at, result_json)
    VALUES ('run_ast_1', 'ast-specialist', '1', 'basketball', 'global', '2026/27', '{}', 'h1', 'completed', 'deterministic', 'rules', '2026-12-21T18:00:00.000Z', '2026-12-21T18:00:05.000Z', ?)`).run(
    JSON.stringify({projections: [{gameId: 'g_next', playerId: 'p_giannis', expectedValue: 5.25, expectedMinutes: 32}]}),
  );
  // Post-cutoff specialist run that must be ignored.
  db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, competition, season, scope_json, input_hash, status, provider, model, started_at, completed_at, result_json)
    VALUES ('run_ast_future', 'ast-specialist', '1', 'basketball', 'global', '2026/27', '{}', 'h2', 'completed', 'deterministic', 'rules', '2026-12-22T18:00:00.000Z', '2026-12-22T18:00:05.000Z', ?)`).run(
    JSON.stringify({projections: [{gameId: 'g_next', playerId: 'p_giannis', expectedValue: 1.0, expectedMinutes: 32}]}),
  );
  return db;
}

test('hydrates missing projection and pre-cutoff history server-side from specialist runs', () => {
  const db = seedDb();
  const [hydrated] = hydrateTicketLegsWithRobustness(db, [
    {id: 'l1', gameId: 'g_next', playerId: 'p_giannis', market: 'assists', side: 'under', line: 5.5, odds: 1.91},
  ], {season: '2026/27', asOf: '2026-12-21T20:00:00.000Z'});

  assert.equal(hydrated.projection, 5.25, 'must use pre-cutoff specialist run, not post-cutoff run');
  assert.equal(hydrated.history.length, 20, 'must exclude post-cutoff game with 99 assists');
  assert.equal(hydrated.robustnessSource, 'ast-specialist:run_ast_1');
  db.close();
});

test('buildTicketPlan automatically blocks fragile legacy leg when db is provided', () => {
  const db = seedDb();
  const plan = buildTicketPlan([
    {
      id: 'legacy-giannis',
      gameId: 'g_next',
      playerId: 'p_giannis',
      provider: 'stake',
      market: 'assists',
      side: 'under',
      line: 5.5,
      odds: 1.91,
      modelProbability: 0.62,
      edge: 0.10,
      expectedValue: 0.18,
    },
  ], {db, season: '2026/27', before: '2026-12-21T20:00:00.000Z', requireRobustness: true});

  assert.equal(plan.eligible.length, 0);
  assert.deepEqual(plan.rejected[0].reasons, ['robustness-pass']);
  db.close();
});

test('excludes specialist runs that started before cutoff but completed after cutoff', () => {
  const db = seedDb();
  db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, competition, season, scope_json, input_hash, status, provider, model, started_at, completed_at, result_json)
    VALUES ('run_ast_straddle', 'ast-specialist', '1', 'basketball', 'global', '2026/27', '{}', 'h3', 'completed', 'deterministic', 'rules', '2026-12-21T19:59:00.000Z', '2026-12-21T20:01:00.000Z', ?)`).run(
    JSON.stringify({projections: [{gameId: 'g_next', playerId: 'p_giannis', expectedValue: 9.9, expectedMinutes: 34}]}),
  );
  const [hydrated] = hydrateTicketLegsWithRobustness(db, [
    {id: 'l1', gameId: 'g_next', playerId: 'p_giannis', market: 'assists', side: 'under', line: 5.5, odds: 1.91},
  ], {season: '2026/27', asOf: '2026-12-21T20:00:00.000Z'});

  assert.equal(hydrated.projection, 5.25, 'must ignore run completed after asOf');
  assert.equal(hydrated.robustnessSource, 'ast-specialist:run_ast_1');
  db.close();
});

test('strips unvalidated or post-cutoff prefilled projection and history', () => {
  const db = seedDb();
  const [replaced] = hydrateTicketLegsWithRobustness(db, [
    {
      id: 'l-prefill-db',
      gameId: 'g_next',
      playerId: 'p_giannis',
      market: 'assists',
      side: 'under',
      line: 5.5,
      odds: 1.91,
      projection: 1.2,
      history: [99, 99, 99],
    },
  ], {season: '2026/27', asOf: '2026-12-21T20:00:00.000Z'});
  assert.equal(replaced.projection, 5.25, 'DB cutoff-filtered projection must override unvalidated prefilled value');
  assert.equal(replaced.history.length, 20, 'DB cutoff-filtered history must override unvalidated prefilled value');

  const [stripped] = hydrateTicketLegsWithRobustness(db, [
    {
      id: 'l-prefill-backdated',
      gameId: 'g_unknown',
      playerId: 'p_unknown',
      market: 'assists',
      side: 'under',
      line: 5.5,
      odds: 1.91,
      projection: 2.0,
      projectionAsOf: '2026-12-20T01:00:00.000Z',
      history: [1, 2, 3],
      historyAsOf: '2026-12-20T01:00:00.000Z',
      phi: 0.99,
    },
  ], {season: '2026/27', asOf: '2026-12-21T20:00:00.000Z'});
  assert.equal(stripped.projection, undefined, 'backdated prefilled projection must be stripped');
  assert.equal(stripped.history, undefined, 'backdated prefilled history must be stripped');
  assert.equal(stripped.phi, 0.18, 'caller-supplied phi must be replaced by configured market default');
  db.close();
});

test('does not substitute a projection from another game when exact gameId is missing', () => {
  const db = seedDb();
  const [wrongGame] = hydrateTicketLegsWithRobustness(db, [
    {id: 'l-other-game', gameId: 'g_different', playerId: 'p_giannis', market: 'assists', side: 'under', line: 5.5, odds: 1.91},
  ], {season: '2026/27', asOf: '2026-12-21T20:00:00.000Z'});
  assert.equal(wrongGame.projection, undefined, 'must not reuse g_next projection for g_different');

  // A genuinely game-agnostic projection may still be used as fallback.
  db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, competition, season, scope_json, input_hash, status, provider, model, started_at, completed_at, result_json)
    VALUES ('run_ast_agnostic', 'ast-specialist', '1', 'basketball', 'global', '2026/27', '{}', 'h4', 'completed', 'deterministic', 'rules', '2026-12-21T19:00:00.000Z', '2026-12-21T19:00:05.000Z', ?)`).run(
    JSON.stringify({projections: [{playerId: 'p_giannis', expectedValue: 5.0, expectedMinutes: 30}]}),
  );
  const [agnostic] = hydrateTicketLegsWithRobustness(db, [
    {id: 'l-agnostic', gameId: 'g_different', playerId: 'p_giannis', market: 'assists', side: 'under', line: 5.5, odds: 1.91},
  ], {season: '2026/27', asOf: '2026-12-21T20:00:00.000Z'});
  assert.equal(agnostic.projection, 5.0);
  db.close();
});

test('fails closed on invalid explicit cutoff and strips prefilled fields on unconfigured markets', () => {
  const db = seedDb();
  const [badCutoff] = hydrateTicketLegsWithRobustness(db, [
    {
      id: 'l-bad-cutoff',
      gameId: 'g_next',
      playerId: 'p_giannis',
      market: 'assists',
      side: 'under',
      line: 5.5,
      odds: 1.91,
      projection: 2.0,
      history: [1, 2, 3],
      phi: 0.99,
    },
  ], {season: '2026/27', asOf: 'not-a-valid-date'});
  assert.equal(badCutoff.projection, undefined, 'invalid explicit cutoff must not fall forward to now');
  assert.equal(badCutoff.history, undefined);
  assert.equal(badCutoff.phi, undefined);

  const [unconfigured] = hydrateTicketLegsWithRobustness(db, [
    {
      id: 'l-unconfigured',
      gameId: 'g_next',
      playerId: 'p_giannis',
      market: 'fantasy-score',
      side: 'under',
      line: 40.5,
      odds: 1.91,
      projection: 30.0,
      history: [20, 25],
      phi: 0.88,
    },
  ], {season: '2026/27', asOf: '2026-12-21T20:00:00.000Z'});
  assert.equal(unconfigured.projection, undefined, 'unconfigured market must strip prefilled projection');
  assert.equal(unconfigured.history, undefined);
  assert.equal(unconfigured.phi, undefined);
  db.close();
});
