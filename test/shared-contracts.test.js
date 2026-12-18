'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {normalizeAgentAssessment, normalizeFixture, normalizeMarketQuote, normalizePrediction, normalizeSettlement} = require('../server/contracts');

test('shared contracts normalize football and basketball fixtures', () => {
  assert.equal(normalizeFixture({id: 'g', sport: 'football', competition: 'Premier League', season: '2026/27', scheduledAt: '2026-12-18T10:00:00Z', status: 'scheduled', homeTeamId: 'h', awayTeamId: 'a'}).sport, 'football');
  assert.throws(() => normalizeFixture({id: 'g', sport: 'basketball', competition: 'NBA', season: '2026/27', scheduledAt: '2026-12-18T10:00:00Z', status: 'scheduled', homeTeamId: 'h', awayTeamId: 'h'}), /teams must differ/);
  assert.throws(() => normalizeFixture({id: 'g', sport: 'football', competition: 'Premier League', season: '2026/27', scheduledAt: '2026-12-18T10:00:00Z', status: 'final', homeTeamId: 'h', awayTeamId: 'a', homeScore: 'bad', awayScore: 1}), /homeScore/);
  assert.throws(() => normalizeFixture({id: 'g', sport: 'football', competition: 'Premier League', season: '2026/27', scheduledAt: '2026-12-18T10:00:00Z', status: 'final', homeTeamId: 'h', awayTeamId: 'a', homeScore: 1.5, awayScore: 1}), /scores must be integers/);
  assert.throws(() => normalizeFixture({id: 'g', sport: 'football', competition: 'Premier League', season: '2026/27', scheduledAt: '2026-12-18T10:00:00Z', status: 'scheduled', homeTeamId: 'h', awayTeamId: 'a', homeScore: 1, awayScore: 0}), /cannot carry scores/);
});

test('shared contracts enforce point-in-time prediction and market ordering', () => {
  assert.throws(() => normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:30:00Z'}), /timestamps are not point-in-time ordered/);
  assert.throws(() => normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T08:30:00Z', minutes: -1}), /prediction.minutes/);
  assert.throws(() => normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T08:30:00Z', probabilities: {over: 1.2}}), /prediction.probabilities.over/);
  assert.throws(() => normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:00:00Z', featureSnapshot: {recent: [{observedAt: '2026-12-18T10:00:00Z'}]}}), /after prediction.cutoffAt/);
  assert.throws(() => normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:00:00Z', featureSnapshot: {recent: [{observedAt: 1797588000000}]}}), /valid ISO timestamp/);
  assert.throws(() => normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:00:00Z', featureSnapshot: {recent: [{observedAtMs: 1797588000000}]}}), /valid ISO timestamp/);
  assert.throws(() => normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:00:00Z', featureSnapshot: {recent: [{observed_at_ms: 1797588000000}]}}), /valid ISO timestamp/);
  assert.throws(() => normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:00:00Z', featureSnapshot: {recent: [{observedAt: '2026-12-18'}]}}), /explicit timezone/);
  assert.throws(() => normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:00:00Z', featureSnapshot: {recent: [{observedAt: '2026-12-18T08:00:00'}]}}), /explicit timezone/);
  assert.throws(() => normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:00:00Z', featureSnapshot: {recent: [{observedDate: '2026-12-18T10:00:00Z'}]}}), /after prediction.cutoffAt/);
  assert.throws(() => normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:00:00Z', featureSnapshot: {recent: [{observedTime: '2026-12-18T10:00:00Z'}]}}), /after prediction.cutoffAt/);
  assert.throws(() => normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:00:00Z', featureSnapshot: {recent: [{observed_time: '2026-12-18T10:00:00Z'}]}}), /after prediction.cutoffAt/);
  assert.equal(normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:00:00Z', featureSnapshot: {candidate: 'value'}}).featureSnapshot.candidate, 'value');
  assert.throws(() => normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:00:00Z', probabilities: JSON.parse('{"__proto__":0.5}')}), /not a safe probability key/);
  assert.equal(normalizePrediction({id: 'p', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', scheduledAt: '2026-12-18T10:00:00Z', generatedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:00:00Z', probabilities: {over: '0.7'}}).probabilities.over, 0.7);
  assert.throws(() => normalizeMarketQuote({provider: 'stake', gameId: 'g', market: 'points', capturedAt: '2026-12-18T10:01:00Z', cutoffAt: '2026-12-18T09:00:00Z', scheduledAt: '2026-12-18T10:00:00Z', odds: 1.9}), /post-kickoff/);
  assert.throws(() => normalizeMarketQuote({provider: 'stake', gameId: 'g', market: 'points', capturedAt: '2026-12-18T09:00:00Z', scheduledAt: '2026-12-18T10:00:00Z', odds: 1.9}), /cutoff/);
  assert.throws(() => normalizeMarketQuote({provider: 'stake', gameId: 'g', market: 'points', capturedAt: '2026-12-18T09:30:00Z', cutoffAt: '2026-12-18T09:00:00Z', scheduledAt: '2026-12-18T10:00:00Z', odds: 1.9}), /post-cutoff/);
  assert.throws(() => normalizeMarketQuote({provider: 'stake', gameId: 'g', market: 'points', capturedAt: null, scheduledAt: '2026-12-18T10:00:00Z', odds: 1.9}), /valid ISO timestamp/);
  assert.throws(() => normalizeMarketQuote({provider: 'stake', gameId: 'g', market: 'points', capturedAt: '2026-12-18T09:00:00Z', cutoffAt: '2026-12-18T09:00:00Z', scheduledAt: '2026-12-18T10:00:00Z'}), /market.odds is required/);
  assert.throws(() => normalizeMarketQuote({provider: 'stake', gameId: 'g', market: 'points', capturedAt: '2026-12-18T09:00:00', scheduledAt: '2026-12-18T10:00:00Z', odds: 1.9}), /explicit timezone/);
  assert.throws(() => normalizeMarketQuote({provider: 'stake', gameId: 'g', market: 'points', capturedAt: '2026-12-18T09:00:00.0009Z', cutoffAt: '2026-12-18T09:00:01Z', scheduledAt: '2026-12-18T10:00:00Z', odds: 1.9}), /millisecond precision/);
  assert.throws(() => normalizeMarketQuote({provider: 'stake', gameId: 'g', market: 'points', capturedAt: '2026-02-30T09:00:00Z', cutoffAt: '2026-02-30T09:30:00Z', scheduledAt: '2026-12-18T10:00:00Z', odds: 1.9}), /calendar components/);
});

test('shared contracts validate settlements and agent decisions', () => {
  assert.equal(normalizeSettlement({selectionId: 's', revision: 1, status: 'won', actualValue: 22, payout: 1.9, profit: 0.9, gradedAt: '2026-12-18T12:00:00Z'}).status, 'won');
  assert.throws(() => normalizeSettlement({selectionId: 's', revision: 1, status: 'won', gradedAt: '2026-12-18T12:00:00Z'}), /required/);
  assert.throws(() => normalizeSettlement({selectionId: 's', revision: 1, status: 'won', actualValue: true, payout: ' ', profit: false, gradedAt: '2026-12-18T12:00:00Z'}), /valid number/);
  assert.throws(() => normalizeSettlement({selectionId: 's', revision: 1, status: 'won', actualValue: 1, payout: -1, profit: 0, gradedAt: '2026-12-18T12:00:00Z'}), /valid number/);
  assert.throws(() => normalizeSettlement({selectionId: 's', revision: 1, status: 'void', actualValue: null, payout: null, profit: 1, gradedAt: '2026-12-18T12:00:00Z'}), /void settlement profit/);
  assert.throws(() => normalizeSettlement({selectionId: 's', revision: 1.5, status: 'won', actualValue: 1, payout: 2, profit: 1, gradedAt: '2026-12-18T12:00:00Z'}), /revision must be an integer/);
  assert.throws(() => normalizeSettlement({selectionId: 's', revision: 1, status: 'won', actualValue: 1, payout: 2, profit: -1, gradedAt: '2026-12-18T12:00:00Z'}), /cannot be negative/);
  assert.equal(normalizeAgentAssessment({agentName: 'critic', agentVersion: '1', sport: 'basketball', competition: 'NBA', season: '2026/27', gameId: 'g', decision: 'uncertain', decidedAt: '2026-12-18T09:00:00Z'}).decision, 'uncertain');
});
