'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {
  negbinProbAtLeast,
  poissonProbAtLeast,
  powerDevigOver,
  runThreePmSpecialist,
  scoreThreePmPlayer,
  shrinkThreePointPct,
} = require('../server/agents/three-pm-specialist');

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

test('runThreePmSpecialist accepts global competition and skips cleanly when no lines exist', () => {
  const db = openDb(':memory:');
  try {
    const out = runThreePmSpecialist(db, {season: '2026/27', now: '2026-12-20T00:00:00.000Z'});
    assert.equal(out.status, 'skipped');
    assert.equal(out.result.reason, 'no-upcoming-threes-lines');
    assert.throws(
      () => runThreePmSpecialist(db, {competition: 'basketball:nba', season: '2026/27', now: '2026-12-20T00:00:00.000Z'}),
      /three-pm-specialist is not competition-scoped/,
    );
  } finally {
    db.close();
  }
});
