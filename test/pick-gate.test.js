'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {PROVEN_MARKETS, blendWithMarket, judgePick} = require('../server/pick-gate');
const {buildTicketPlan} = require('../server/ticket-plan');
const {handleTicketPlanRequest} = require('../server/ticket-plan-route');

const pick = overrides => ({sport: 'basketball', market: 'points', side: 'over', line: 20.5, odds: 2.1,
  modelProbability: 0.7, marketProbability: 0.47, ...overrides});
const PROVEN = {'basketball:points': {modelWeight: 0.5}};

test('no market is approved until its settled evidence is recorded in the registry', () => {
  assert.deepEqual(Object.keys(PROVEN_MARKETS), []);
  const verdict = judgePick(pick());
  assert.equal(verdict.approved, false);
  assert.equal(verdict.decision, 'no-bet');
  assert.equal(verdict.reason, 'market-not-proven');
  assert.equal(verdict.betProbability, 0.47, 'an unproven market keeps the bookmaker probability');
  assert.ok(verdict.betExpectedValue < 0, 'the bookmaker margin stays visible');
});

test('a proven market moves the bookmaker probability only by its recorded weight', () => {
  assert.equal(blendWithMarket(0.47, 0.7, 0), 0.47);
  assert.equal(blendWithMarket(0.47, 0.7, 1), 0.7);
  const verdict = judgePick(pick(), {provenMarkets: PROVEN});
  assert.ok(verdict.betProbability > 0.47 && verdict.betProbability < 0.7);
  assert.equal(verdict.approved, true);
  assert.equal(verdict.decision, 'bet');
  assert.equal(verdict.reason, null);
});

test('a proven market still needs a fair price and positive expected value', () => {
  const judge = overrides => judgePick(pick(overrides), {provenMarkets: PROVEN}).reason;
  assert.equal(judge({marketProbability: null}), 'no-fair-price');
  assert.equal(judge({marketProbability: 0}), 'no-fair-price');
  assert.equal(judge({odds: null}), 'missing-price');
  assert.equal(judge({line: 20}), 'whole-number-line');
  assert.equal(judge({modelProbability: 'high'}), 'missing-model-probability');
  assert.equal(judge({odds: 1.6}), 'no-value-after-market-check');
  assert.equal(judge({stale: true}), 'stale-market');
  assert.equal(judge({sport: 'football'}), 'market-not-proven');
  assert.equal(judge({sport: undefined}), 'market-not-proven');
});

test('league evidence never approves a cup match or a match without a competition type', () => {
  const judge = competitionKind => judgePick(pick({sport: 'football', market: 'total25', line: 2.5, competitionKind}),
    {provenMarkets: {'football:total25': {modelWeight: 0.5}}});
  assert.equal(judge('league').approved, true);
  assert.equal(judge('cup').reason, 'competition-not-covered');
  assert.equal(judge(undefined).reason, 'competition-not-covered');
});

test('an invalid registry weight never approves a pick', () => {
  for (const modelWeight of [0, -1, 1.5, NaN, null, '0.5']) {
    assert.equal(judgePick(pick(), {provenMarkets: {'basketball:points': {modelWeight}}}).reason, 'market-not-proven');
  }
  assert.equal(judgePick(pick({market: 'constructor', sport: ''})).reason, 'market-not-proven');
});

const leg = (id, overrides) => ({id, gameId: `${id}-game`, playerId: `${id}-player`, provider: 'stake',
  edge: 0.23, expectedValue: 0.47, stale: false, ...pick(), ...overrides});

test('the ticket planner builds no singles or combinations from unproven markets', () => {
  const plan = buildTicketPlan([leg('a'), leg('b'), leg('c', {stale: true})]);
  assert.deepEqual([plan.eligible, plan.singles, plan.sameGameMultis, plan.multiGame.legs, plan.shortCombos.twoLeg.legs],
    [[], [], [], [], []]);
  assert.deepEqual(plan.rejected.map(item => [item.id, item.reasons]),
    [['a', ['market-not-proven']], ['b', ['market-not-proven']], ['c', ['stale-market']]]);
});

test('the ticket planner ranks approved legs by checked value, not by the largest model gap', () => {
  const plan = buildTicketPlan([
    leg('big-gap', {modelProbability: 0.72, edge: 0.32, marketProbability: 0.4, odds: 2.1}),
    leg('better-value', {modelProbability: 0.7, edge: 0.2, marketProbability: 0.5, odds: 2.1}),
  ], {evaluatePick: item => judgePick(item, {provenMarkets: PROVEN})});
  assert.deepEqual(plan.singles.map(item => item.id), ['better-value', 'big-gap']);
  assert.ok(plan.singles[0].betProbability < plan.singles[0].modelProbability);
});

test('the ticket plan endpoint does not let a caller approve its own legs', () => {
  let reply;
  handleTicketPlanRequest(new URL('http://localhost/api/ticket-plan'), {
    send: (status, body) => { reply = {status, body}; },
    body: {legs: [leg('a', {approved: true, decision: 'bet'})], provenMarkets: PROVEN},
  });
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.body.plan.eligible, []);
  assert.equal(reply.body.plan.rejected[0].decision, 'no-bet');
});
