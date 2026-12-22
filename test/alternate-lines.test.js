'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {evaluateAlternateLineLadder} = require('../server/alternate-lines');

test('evaluates Giannis assists alternate-line ladder and never invents unoffered odds', () => {
  const giannisL20 = [7, 4, 4, 3, 4, 2, 8, 6, 9, 4, 3, 4, 5, 3, 7, 7, 10, 3, 6, 6];
  const ladder = evaluateAlternateLineLadder({
    playerName: 'Giannis Antetokounmpo',
    market: 'assists',
    projection: 4.99,
    history: giannisL20,
    expectedMinutes: 31.71,
    phi: 0.18,
    quotes: [
      {line: 4.5, overOdds: 1.56, underOdds: 2.46, provider: 'stake', product: 'sgm', capturedAt: new Date().toISOString()},
      {line: 5.5, overOdds: 1.90, underOdds: 1.91, provider: 'stake', product: 'sgm', isPrimary: true, capturedAt: new Date().toISOString()},
      {line: 6.5, overOdds: 2.60, underOdds: 1.50, provider: 'stake', product: 'sgm', capturedAt: new Date().toISOString()},
    ],
  });

  assert.equal(ladder.totalLinesEvaluated, 6);
  const u45 = ladder.allLines.find(l => l.line === 4.5 && l.side === 'under');
  const u55 = ladder.allLines.find(l => l.line === 5.5 && l.side === 'under');
  const u65 = ladder.allLines.find(l => l.line === 6.5 && l.side === 'under');
  assert.ok(u45 && u55 && u65);
  assert.equal(u45.decision, 'PASS', 'U4.5 has negative cushion (-0.49)');
  assert.equal(u55.robustness.classification, 'fragile', 'U5.5 has fragile adjusted cushion (~0.22)');
  const u65Min = u65.robustness.stressTest.scenarios.find(s => s.key === 'minutes');
  assert.equal(u65Min.clearsBreakEven, false, 'U6.5 at 1.50 fails break-even stress test with +5 min');
});

test('returns bestCandidate = null when zero lines pass robustness (no forced picks)', () => {
  const ladder = evaluateAlternateLineLadder({
    playerName: 'Coinflip Player',
    market: 'assists',
    projection: 5.5,
    history: [5, 6, 4, 7, 5, 6, 5, 6],
    expectedMinutes: 30,
    phi: 0.18,
    quotes: [{line: 5.5, overOdds: 1.85, underOdds: 1.85, provider: 'stake', capturedAt: new Date().toISOString()}],
  });
  assert.equal(ladder.qualifyingCount, 0);
  assert.equal(ladder.bestCandidate, null);
});

test('ranks strong stress-tested alternate line as bestCandidate over fragile lines', () => {
  const ladder = evaluateAlternateLineLadder({
    playerName: 'Strong Over',
    market: 'assists',
    projection: 8.2,
    history: [8, 9, 7, 8, 9, 8, 9, 8, 7, 9, 8, 8],
    expectedMinutes: 36,
    phi: 0.02,
    quotes: [
      {line: 5.5, overOdds: 1.38, underOdds: 3.10, provider: 'stake', product: 'standalone', capturedAt: new Date().toISOString()},
      {line: 7.5, overOdds: 1.95, underOdds: 1.85, provider: 'stake', product: 'standalone', isPrimary: true, capturedAt: new Date().toISOString()},
    ],
  });
  assert.ok(ladder.bestCandidate);
  assert.equal(ladder.bestCandidate.line, 5.5);
  assert.equal(ladder.bestCandidate.side, 'over');
  assert.equal(ladder.bestCandidate.decision, 'CONSIDER');
  assert.ok(ladder.bestCandidate.robustness.stressTest.survived >= 3);
});

test('rejects negative projections', () => {
  assert.throws(() => evaluateAlternateLineLadder({market: 'assists', projection: -1, quotes: []}), /non-negative/);
});

test('POST /api/agents/alternate-lines validates input and returns ranked ladder', async () => {
  const {handleAgentInsightsRequest} = require('../server/agent-insights-route');
  const send = (status, body) => ({status, body});

  const badMethod = await handleAgentInsightsRequest({
    url: new URL('http://localhost/api/agents/alternate-lines'),
    req: {method: 'GET'},
    readJsonBody: async () => ({}),
    send,
  });
  assert.equal(badMethod.status, 405);

  const okRes = await handleAgentInsightsRequest({
    url: new URL('http://localhost/api/agents/alternate-lines'),
    req: {method: 'POST'},
    readJsonBody: async () => ({
      playerName: 'Giannis Antetokounmpo',
      market: 'assists',
      projection: 4.99,
      history: [7, 4, 4, 3, 4, 2, 8, 6, 9, 4, 3, 4, 5, 3, 7, 7, 10, 3, 6, 6],
      expectedMinutes: 31.71,
      phi: 0.18,
      quotes: [{line: 5.5, overOdds: 1.90, underOdds: 1.91, provider: 'stake', product: 'sgm', capturedAt: new Date().toISOString()}],
    }),
    send,
  });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.totalLinesEvaluated, 2);
});

test('rejects suspended, stale, unobserved, expired, and post-kickoff quotes', () => {
  const ladder = evaluateAlternateLineLadder({
    playerName: 'Giannis Antetokounmpo',
    market: 'assists',
    projection: 4.99,
    history: [7, 4, 4, 3, 4, 2, 8, 6, 9, 4, 3, 4, 5, 3, 7, 7, 10, 3, 6, 6],
    expectedMinutes: 31.71,
    phi: 0.18,
    asOf: '2026-12-21T20:00:00.000Z',
    scheduledAt: '2026-12-22T00:30:00.000Z',
    quotes: [
      {line: 5.5, overOdds: 1.9, underOdds: 1.91, provider: 'stake', stale: true, capturedAt: '2026-12-21T19:00:00.000Z'},
      {line: 5.5, overOdds: 1.9, underOdds: 1.91, provider: 'stake', suspended: true, capturedAt: '2026-12-21T19:00:00.000Z'},
      {line: 5.5, overOdds: 1.9, underOdds: 1.91, provider: 'stake', estimated: true, capturedAt: '2026-12-21T19:00:00.000Z'},
      {line: 5.5, overOdds: 1.9, underOdds: 1.91, provider: 'stake', capturedAt: '2025-01-15T12:00:00.000Z'},
      {line: 5.5, overOdds: 1.9, underOdds: 1.91, provider: 'stake', capturedAt: '2026-12-22T01:00:00.000Z'},
      {line: 5.5, overOdds: 1.9, underOdds: 1.91, provider: 'stake'},
    ],
  });
  assert.equal(ladder.totalLinesEvaluated, 0);
  assert.equal(ladder.bestCandidate, null);
  assert.equal(ladder.rejectedQuoteCount, 6);
  assert.throws(() => evaluateAlternateLineLadder({
    market: 'assists', projection: 5, asOf: 'not-a-date', quotes: [],
  }), /valid timestamp/);
});

test('computes exact incremental probability worth across alternate lines (Giannis U4.5 -> U5.5 -> U6.5)', () => {
  const ladder = evaluateAlternateLineLadder({
    playerName: 'Giannis Antetokounmpo',
    market: 'assists',
    projection: 4.99,
    history: [7, 4, 4, 3, 4, 2, 8, 6, 9, 4, 3, 4, 5, 3, 7, 7, 10, 3, 6, 6],
    expectedMinutes: 31.71,
    phi: 0.18,
    asOf: '2026-12-21T20:00:00.000Z',
    quotes: [
      {line: 4.5, underOdds: 2.46, provider: 'stake', capturedAt: '2026-12-21T19:00:00.000Z'},
      {line: 5.5, underOdds: 1.91, provider: 'stake', capturedAt: '2026-12-21T19:00:00.000Z'},
      {line: 6.5, underOdds: 1.50, provider: 'stake', capturedAt: '2026-12-21T19:00:00.000Z'},
    ],
  });
  const u45 = ladder.allLines.find(l => l.line === 4.5);
  const u55 = ladder.allLines.find(l => l.line === 5.5);
  const u65 = ladder.allLines.find(l => l.line === 6.5);

  assert.equal(u45.stepComparison.previousLine, null);
  assert.equal(u45.stepComparison.additionalCoverage, null);

  assert.equal(u55.stepComparison.previousLine, 4.5);
  assert.ok(Math.abs(u55.stepComparison.additionalCoverage - (u55.modelProbability - u45.modelProbability)) < 0.0002);
  assert.ok(u55.stepComparison.oddsDelta < 0, 'moving to safer line lowers odds');

  assert.equal(u65.stepComparison.previousLine, 5.5);
  assert.ok(Math.abs(u65.stepComparison.additionalCoverage - (u65.modelProbability - u55.modelProbability)) < 0.0002);
  assert.ok(u65.stepComparison.breakEvenDelta > 0, 'moving to safer line raises break-even probability');
  assert.ok(Math.abs(u65.stepComparison.breakEvenProbability - 0.6667) < 0.0002);
});
