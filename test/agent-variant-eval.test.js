'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  evaluateAgentVariants,
  evaluateFilterRejections,
} = require('../server/agent-variant-eval');

test('compares variants A-F on identical common observations and flags degrading variants for shadow mode', () => {
  const obs = [
    {
      at: '2026-12-10T00:00:00.000Z',
      observedAt: '2026-12-10T03:00:00.000Z',
      won: true,
      models: {
        A_stat_only: {probability: 0.60},
        B_stat_calibrated: {probability: 0.65},
        C_calibrated_market: {probability: 0.75},
        D_model_analyst: {probability: 0.55},
        E_model_analyst_critic: {probability: 0.70},
        F_full_system: {probability: 0.80},
      },
    },
    {
      at: '2026-12-11T00:00:00.000Z',
      observedAt: '2026-12-11T03:00:00.000Z',
      won: false,
      models: {
        A_stat_only: {probability: 0.40},
        B_stat_calibrated: {probability: 0.35},
        C_calibrated_market: {probability: 0.25},
        D_model_analyst: {probability: 0.45},
        E_model_analyst_critic: {probability: 0.30},
        F_full_system: {probability: 0.20},
      },
    },
    // Post-cutoff record must be excluded when asOf is supplied.
    {
      at: '2026-12-25T00:00:00.000Z',
      observedAt: '2026-12-25T03:00:00.000Z',
      won: true,
      models: {
        A_stat_only: {probability: 0.01},
        B_stat_calibrated: {probability: 0.99},
        C_calibrated_market: {probability: 0.99},
        D_model_analyst: {probability: 0.99},
        E_model_analyst_critic: {probability: 0.99},
        F_full_system: {probability: 0.99},
      },
    },
  ];

  const report = evaluateAgentVariants(obs, {asOf: '2026-12-20T00:00:00.000Z'});
  assert.equal(report.eligibleAfterCutoff, 2);
  assert.equal(report.commonObservations, 2);
  assert.equal(report.rankedByLogLoss[0], 'F_full_system');
  assert.equal(report.variants.D_model_analyst.shadowRecommended, true, 'degrading variant must stay in shadow mode');
  assert.equal(report.variants.F_full_system.shadowRecommended, false);
  assert.ok(report.variants.F_full_system.deltaLogLossVsBaseline < 0);
});

test('measures Critic/filter rejection quality and excludes pushes', () => {
  const report = evaluateFilterRejections([
    {at: '2026-12-10T00:00:00.000Z', observedAt: '2026-12-10T03:00:00.000Z', rejected: false, won: true},
    {at: '2026-12-10T00:00:00.000Z', observedAt: '2026-12-10T03:00:00.000Z', rejected: false, won: true},
    {at: '2026-12-10T00:00:00.000Z', observedAt: '2026-12-10T03:00:00.000Z', rejected: true, won: false},
    {at: '2026-12-10T00:00:00.000Z', observedAt: '2026-12-10T03:00:00.000Z', rejected: true, won: true},
    {at: '2026-12-10T00:00:00.000Z', observedAt: '2026-12-10T03:00:00.000Z', rejected: true, won: false, push: true},
  ], {asOf: '2026-12-20T00:00:00.000Z'});

  assert.equal(report.pushesExcluded, 1);
  assert.equal(report.kept.winRate, 1);
  assert.equal(report.rejected.winRate, 0.5);
  assert.equal(report.winRateLift, 0.5);
  assert.equal(report.roiLift, null);
  assert.equal(report.addsValue, true);
});

test('grades rejection quality by ROI lift over win rate when odds are provided', () => {
  const report = evaluateFilterRejections([
    // Kept low-odds favorite: wins 1 of 2 at 1.40 -> -0.30 ROI (50% win rate)
    {at: '2026-12-10T00:00:00.000Z', observedAt: '2026-12-10T03:00:00.000Z', rejected: false, won: true, odds: 1.4},
    {at: '2026-12-10T00:00:00.000Z', observedAt: '2026-12-10T03:00:00.000Z', rejected: false, won: false, odds: 1.4},
    // Rejected high-odds value bet: wins 1 of 2 at 3.00 -> +0.50 ROI (50% win rate)
    {at: '2026-12-10T00:00:00.000Z', observedAt: '2026-12-10T03:00:00.000Z', rejected: true, won: true, odds: 3.0},
    {at: '2026-12-10T00:00:00.000Z', observedAt: '2026-12-10T03:00:00.000Z', rejected: true, won: false, odds: 3.0},
  ], {asOf: '2026-12-20T00:00:00.000Z'});

  assert.equal(report.winRateLift, 0);
  assert.equal(report.kept.roi, -0.3);
  assert.equal(report.rejected.roi, 0.5);
  assert.equal(report.roiLift, -0.8);
  assert.equal(report.addsValue, false);
});
