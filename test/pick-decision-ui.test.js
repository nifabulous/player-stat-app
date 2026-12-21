'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function panel(body) {
  const host = {innerHTML: ''};
  const context = vm.createContext({
    state: {edgeWorkbench: {sport: 'all', selectedIds: [], quote: ''}, predictionTicketPlan: {}, predictionTicketExport: {}},
    document: {addEventListener() {}}, $: () => host, URLSearchParams,
    esc: value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
    fmtInt: value => String(value), predictionPercent: value => `${(value * 100).toFixed(1)}%`,
    predictionSkeleton: () => '', fetch: async () => ({ok: true, json: async () => body}),
  });
  for (const file of ['prediction-ticket.js', 'edges-panel.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/app', file), 'utf8'), context);
  }
  return {context, host};
}

const edge = overrides => ({id: 'e1', sport: 'basketball', playerName: 'Player One', fixture: 'Home v Away', market: 'points', side: 'over',
  line: 20.5, odds: 1.9, modelProbability: 0.8, marketProbability: 0.5, betExpectedValue: -0.05, approved: false,
  decisionReason: 'market-not-proven', quarterKelly: {units: 0}, ...overrides});

test('the screener says no bet and never prefills a slip with unapproved candidates', async () => {
  const {context, host} = panel({counts: {approved: 0}, provenMarkets: [], edges: [edge(), edge({id: 'e2'}), edge({id: 'e3'})]});
  await context.loadEdgeWorkbench();
  assert.match(host.innerHTML, /No bet right now\./);
  assert.match(host.innerHTML, /this market has not beaten the bookmaker yet/);
  assert.equal(context.state.edgeWorkbench.selectedIds.length, 0);
  assert.doesNotMatch(host.innerHTML, /u stake/);
});

test('the screener shows a stake and preselects only approved bets', async () => {
  const {context, host} = panel({counts: {approved: 1}, provenMarkets: ['basketball:points'],
    edges: [edge({approved: true, decisionReason: null, betExpectedValue: 0.04, quarterKelly: {units: 1.1}}), edge({id: 'e2'})]});
  await context.loadEdgeWorkbench();
  assert.match(host.innerHTML, /1 approved bet\./);
  assert.match(host.innerHTML, /1\.10u stake/);
  assert.deepEqual([...context.state.edgeWorkbench.selectedIds], ['e1']);
});

test('the ticket planner explains why it has no bet', () => {
  const {context} = panel({});
  const rejected = ['market-not-proven', 'market-not-proven', 'stale-market'].map((reason, id) => ({id, reasons: [reason]}));
  context.state.predictionTicketPlan = {data: {plan: {eligible: [], rejected}}};
  const html = context.renderPredictionTicketPlan();
  assert.match(html, /<strong>No bet\.<\/strong> 3 model candidates checked/);
  assert.match(html, /<li>2: this market has not beaten the bookmaker yet<\/li><li>1: the price is out of date<\/li>/);
});

test('planner legs carry a bookmaker probability only when both sides are priced', () => {
  const {context} = panel({});
  const markets = {points: {line: 26.5, over: {odds: 1.9, impliedProbability: 0.5}, under: {odds: 1.9},
    alternatives: [{line: 24.5, over: {odds: 1.5, impliedProbability: 0.625}, under: {odds: 2.5}}]},
  steals: {line: 1.5, over: {odds: 1.8, impliedProbability: 0.5556}, under: null}};
  context.state.predictions = {data: {predictions: [{id: 'p', gameId: 'g', playerId: 'x', featureSnapshot: {markets,
    recommendedMarkets: [{market: 'points', side: 'over', line: 24.5, odds: 1.5}, {market: 'steals', side: 'over', line: 1.5, odds: 1.8}]}}]}};
  assert.deepEqual([...context.predictionTicketPlanLegs()].map(leg => leg.marketProbability), [0.625, null]);
});
