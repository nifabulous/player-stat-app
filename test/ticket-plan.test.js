'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const ticketPlan = require('../server/ticket-plan');
const {approveAll} = require('./fixtures/approve-all');

// These tests cover planner mechanics. test/pick-gate.test.js covers which legs are approved.
const buildTicketPlan = (legs, options) => ticketPlan.buildTicketPlan(legs, {evaluatePick: approveAll, ...options});

function leg(id, overrides = {}) {
  return {
    id,
    gameId: `${id}-game`,
    playerId: `${id}-player`,
    provider: 'stake',
    market: 'points',
    side: 'over',
    line: 20.5,
    odds: 2,
    modelProbability: 0.62,
    edge: 0.12,
    expectedValue: 0.24,
    stale: false,
    ...overrides,
  };
}

test('ticket planning rejects stale, unpriced, and low-edge legs with reasons', () => {
  const plan = buildTicketPlan([
    leg('good'),
    leg('stale', {stale: true}),
    leg('no-price', {odds: null}),
    leg('thin', {edge: 0.01}),
    leg('low-probability', {modelProbability: 0.51}),
  ]);
  assert.deepEqual(plan.eligible.map(item => item.id), ['good']);
  assert.deepEqual(plan.rejected.map(item => [item.id, item.reasons]), [
    ['low-probability', ['probability-below-floor']],
    ['no-price', ['missing-price']],
    ['stale', ['stale-market']],
    ['thin', ['edge-below-floor']],
  ]);
});

test('ticket planning caps exposure and keeps same-game legs player-distinct', () => {
  const plan = buildTicketPlan([
    leg('a', {gameId: 'game-a'}),
    leg('b', {gameId: 'game-a'}),
    leg('c', {gameId: 'game-a', playerId: 'a-player'}),
    leg('d', {gameId: 'game-b'}),
    leg('e', {gameId: 'game-c'}),
  ], {maxMultiLegs: 3, maxSameGameLegs: 3, maxPerPlayer: 1, maxSingles: 3});
  assert.deepEqual(plan.singles.map(item => item.id), ['a', 'b', 'd']);
  assert.deepEqual(plan.sameGameMultis.map(group => [group.gameId, group.legs.map(item => item.id)]), [
    ['game-a', ['a', 'b']],
  ]);
  assert.deepEqual(plan.multiGame.legs.map(item => item.id), ['a', 'd', 'e']);
  assert.deepEqual(plan.limits, {maxLegs: 3, maxMultiLegs: 3, maxSameGameLegs: 3, maxPerPlayer: 1, maxSingles: 3,
    minProbability: 0.55, minEdge: 0.03, minExpectedValue: 0, requireRobustness: false});
});

test('ticket planning is singles-first and exposes capped short combinations', () => {
  const plan = buildTicketPlan(['a', 'b', 'c', 'd', 'e'].map(id => leg(id)));
  assert.equal(plan.limits.maxLegs, 3);
  assert.equal(plan.multiGame.legs.length, 3);
  assert.deepEqual(plan.shortCombos.twoLeg.legs.map(item => item.id), ['a', 'b']);
  assert.deepEqual(plan.shortCombos.threeLeg.legs.map(item => item.id), ['a', 'b', 'c']);
  assert.equal(plan.risk.mode, 'flat-stake-research');
  assert.equal(plan.risk.maxComboLegs, 3);
  assert.equal(plan.risk.singlesFirst, true);
});

test('ticket planning is deterministic and refuses oversized input', () => {
  const legs = Array.from({length: 5}, (_, index) => leg(`leg-${index}`, {edge: 0.1 - index * 0.01}));
  const first = buildTicketPlan(legs);
  const second = buildTicketPlan([...legs].reverse());
  assert.deepEqual(first, second);
  assert.throws(() => buildTicketPlan(Array.from({length: 101}, (_, index) => leg(String(index)))), /at most 100/);
});

test('ticket planning deduplicates non-player match markets within the same game and simulates joint odds', () => {
  const plan = buildTicketPlan([
    leg('m1-result-home', {gameId: 'fm-1', playerId: null, market: 'result', side: 'home', edge: 0.14}),
    leg('m1-result-draw', {gameId: 'fm-1', playerId: null, market: 'result', side: 'draw', edge: 0.08}),
    leg('m1-total-over', {gameId: 'fm-1', playerId: null, market: 'total25', side: 'over', edge: 0.10}),
  ]);
  assert.equal(plan.sameGameMultis.length, 1);
  assert.equal(plan.sameGameMultis[0].gameId, 'fm-1');
  assert.deepEqual(plan.sameGameMultis[0].legs.map(item => item.id), ['m1-result-home', 'm1-total-over']);
  assert.ok(plan.sameGameMultis[0].simulation.jointProbability > 0);
  assert.ok(plan.sameGameMultis[0].simulation.fairOdds > 1);
  assert.equal(plan.sameGameMultis[0].simulation.correlationSource, 'conservative-fallback');
});

test('ticket planning learns cross-season empirical SGM correlations when db is supplied', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('sgm-home', 'basketball', 'NBA', 'SGM Home', 1),
      ('sgm-away', 'basketball', 'NBA', 'SGM Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
      ('sgm-p1', 'basketball', 'Guard One', '2026-01-01T00:00:00.000Z'),
      ('sgm-p2', 'basketball', 'Forward Two', '2026-01-01T00:00:00.000Z');
  `);
  const insertGame = db.prepare(`INSERT INTO games
    (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES (?, 'basketball', 'NBA', ?, ?, 'final', 'sgm-home', 'sgm-away', 105, 100, 'fixture', ?)`);
  const insertLine = db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, minutes, points, counts_json, updated_at, played)
    VALUES (?, ?, 'sgm-home', 'fixture', 32, ?, ?, ?, 1)`);
  for (let i = 1; i <= 6; i++) {
    const d1 = `2026-03-${String(i).padStart(2, '0')}T10:00:00.000Z`;
    insertGame.run(`g25-${i}`, '2025/26', d1, d1);
    insertLine.run(`g25-${i}`, 'sgm-p1', 15 + i * 2, JSON.stringify({reb: 5, ast: 6}), d1);
    insertLine.run(`g25-${i}`, 'sgm-p2', 12 + i * 2, JSON.stringify({reb: 7, ast: 3}), d1);
  }
  const d2 = '2026-11-05T10:00:00.000Z';
  insertGame.run('g26-1', '2026/27', d2, d2);
  insertLine.run('g26-1', 'sgm-p1', 20, JSON.stringify({reb: 5, ast: 6}), d2);
  insertLine.run('g26-1', 'sgm-p2', 18, JSON.stringify({reb: 7, ast: 3}), d2);

  const plan = buildTicketPlan([
    leg('leg-p1', {gameId: 'upcoming-sgm', playerId: 'sgm-p1', metric: 'points', side: 'over'}),
    leg('leg-p2', {gameId: 'upcoming-sgm', playerId: 'sgm-p2', metric: 'points', side: 'over'}),
  ], {db, season: '2026/27', before: '2026-11-20T00:00:00.000Z', minSamples: 5});
  assert.equal(plan.sameGameMultis[0].simulation.correlationSource, 'settled player-game box scores (cross-season fallback)');
  assert.ok(plan.sameGameMultis[0].simulation.pairCorrelations[0].correlation > 0);
  db.close();
});

test('ticket planning rejects missing EV when recalculated EV is non-positive and blocks cross-provider SGMs', () => {
  const plan = buildTicketPlan([
    leg('neg-ev', {line: 5.5, expectedValue: null, modelProbability: 0.60, odds: 1.50, edge: 0.05}),
    leg('stake-leg', {gameId: 'g-mix', playerId: 'p1', provider: 'stake'}),
    leg('sporty-leg', {gameId: 'g-mix', playerId: 'p2', provider: 'sportybet'}),
    leg('no-provider-1', {gameId: 'g-none', playerId: 'p3', provider: null}),
    leg('no-provider-2', {gameId: 'g-none', playerId: 'p4', provider: null}),
  ]);
  const neg = plan.rejected.find(r => r.id === 'neg-ev');
  assert.ok(neg, 'leg with missing expectedValue and -10% recalculated EV must be rejected');
  assert.equal(neg.line, 5.5);
  assert.deepEqual(neg.reasons, ['expected-value-below-floor']);
  assert.equal(plan.sameGameMultis.length, 0, 'cross-provider and un-providered legs must not form SGMs');
});

test('ticket planning blocks fragile and RECHECK legs when robustness inputs are provided', () => {
  const plan = buildTicketPlan([
    leg('fragile', {
      side: 'under',
      line: 5.5,
      projection: 5.25,
      history: [7, 4, 4, 3, 4, 2, 8, 6, 9, 4, 3, 4, 5, 3, 7, 7, 10, 3, 6, 6],
      expectedMinutes: 32,
      odds: 1.91,
      modelProbability: 0.60,
      marketProbability: 0.48,
      edge: 0.12,
    }),
    leg('recheck', {
      side: 'under',
      line: 7.5,
      projection: 3.8,
      history: [4, 3, 5, 4, 2, 3, 4, 5, 3, 4],
      expectedMinutes: 19,
      odds: 1.78,
      modelProbability: 0.91,
      marketProbability: 0.52,
      edge: 0.39,
    }),
  ]);
  assert.equal(plan.eligible.length, 0);
  assert.deepEqual(plan.rejected.map(r => [r.id, r.reasons]), [
    ['fragile', ['robustness-pass']],
    ['recheck', ['robustness-recheck']],
  ]);
});

test('ticket planning isolates provider and product across multi-game parlays and requires player line', () => {
  const mixed = buildTicketPlan([
    leg('g1-stake-sa', {gameId: 'g1', playerId: 'p1', provider: 'stake', product: 'standalone', edge: 0.14}),
    leg('g2-sporty-sa', {gameId: 'g2', playerId: 'p2', provider: 'sportybet', product: 'standalone', edge: 0.12}),
    leg('g3-stake-sgm', {gameId: 'g3', playerId: 'p3', provider: 'stake', product: 'sgm', edge: 0.11}),
    leg('g4-no-line', {gameId: 'g4', playerId: 'p4', provider: 'stake', product: 'standalone', line: null}),
  ]);
  assert.equal(mixed.rejected.find(r => r.id === 'g4-no-line')?.reasons[0], 'missing-line');
  assert.deepEqual(mixed.multiGame.legs.map(l => l.id), ['g1-stake-sa'], 'must not mix SportyBet or SGM into Stake standalone parlay');
  assert.equal(mixed.shortCombos.twoLeg.legs.length, 1);

  const strictRobust = buildTicketPlan([
    leg('no-robust', {gameId: 'g5', playerId: 'p5'}),
  ], {requireRobustness: true});
  assert.equal(strictRobust.eligible.length, 0);
  assert.deepEqual(strictRobust.rejected[0].reasons, ['missing-robustness-inputs']);

  // Standalone legs in the same game must never be emitted as a same-game multi.
  const standaloneSameGame = buildTicketPlan([
    leg('sa-1', {gameId: 'g-sa', playerId: 'p1', provider: 'stake', product: 'standalone'}),
    leg('sa-2', {gameId: 'g-sa', playerId: 'p2', provider: 'stake', product: 'standalone'}),
  ]);
  assert.equal(standaloneSameGame.sameGameMultis.length, 0);

  // Best viable provider/product cohort wins over a single higher-edge leg from another cohort.
  const cohorts = buildTicketPlan([
    leg('solo-sporty', {gameId: 'g1', playerId: 'p1', provider: 'sportybet', product: 'standalone', edge: 0.20}),
    leg('pair-stake-1', {gameId: 'g2', playerId: 'p2', provider: 'stake', product: 'standalone', edge: 0.10}),
    leg('pair-stake-2', {gameId: 'g3', playerId: 'p3', provider: 'stake', product: 'standalone', edge: 0.09}),
  ]);
  assert.deepEqual(cohorts.multiGame.legs.map(l => l.id), ['pair-stake-1', 'pair-stake-2']);
});

