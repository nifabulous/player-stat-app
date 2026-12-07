'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {buildTicketPlan} = require('../server/ticket-plan');

function leg(id, overrides = {}) {
  return {
    id,
    gameId: `${id}-game`,
    playerId: `${id}-player`,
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
    minProbability: 0.55, minEdge: 0.03, minExpectedValue: 0});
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

test('ticket planning deduplicates non-player match markets within the same game', () => {
  const plan = buildTicketPlan([
    leg('m1-result-home', {gameId: 'fm-1', playerId: null, market: 'result', side: 'home', edge: 0.14}),
    leg('m1-result-draw', {gameId: 'fm-1', playerId: null, market: 'result', side: 'draw', edge: 0.08}),
    leg('m1-total-over', {gameId: 'fm-1', playerId: null, market: 'total25', side: 'over', edge: 0.10}),
  ]);
  assert.deepEqual(plan.sameGameMultis, [{
    gameId: 'fm-1',
    legs: plan.sameGameMultis[0].legs,
  }]);
  assert.deepEqual(plan.sameGameMultis[0].legs.map(item => item.id), ['m1-result-home', 'm1-total-over']);
});

