'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  RELIABILITY_STATUSES,
  getMarketReliability,
  listMarketReliabilitySummary,
  meetsValidationGate,
} = require('../server/market-reliability');

test('market reliability assigns documented default statuses and enforces validation gate', () => {
  assert.equal(getMarketReliability({sport: 'football', market: 'goal_kicks_total'}).status, RELIABILITY_STATUSES.EXPERIMENTAL);
  assert.equal(getMarketReliability({sport: 'football', market: 'total_goals'}).status, RELIABILITY_STATUSES.EVALUATING);
  assert.equal(getMarketReliability({sport: 'basketball', market: 'points'}).status, RELIABILITY_STATUSES.EVALUATING);
  assert.equal(getMarketReliability({sport: 'basketball', market: 'unmappedProp'}).status, RELIABILITY_STATUSES.EXPERIMENTAL);

  // Incomplete evidence never promotes to validated
  const partial = {clearedPrimaryGate: true, days: 29, forwardDays: 20, rawCoverage: 0.99, closingCoverage: 0.9, lowerBound95: 0.05, estimatedContamination: 0};
  assert.equal(meetsValidationGate(partial), false);
  assert.equal(getMarketReliability({sport: 'basketball', market: 'points', evidence: partial}).status, RELIABILITY_STATUSES.EVALUATING);

  // Full evidence promotes to validated
  const full = {...partial, days: 30};
  assert.equal(meetsValidationGate(full), true);
  assert.equal(getMarketReliability({sport: 'basketball', market: 'points', evidence: full}).status, RELIABILITY_STATUSES.VALIDATED);

  // Out-of-range malformed evidence must never validate
  assert.equal(meetsValidationGate({...full, rawCoverage: 1.4}), false);
  assert.equal(meetsValidationGate({...full, closingCoverage: 1.2}), false);
  assert.equal(meetsValidationGate({...full, estimatedContamination: -0.01}), false);
  assert.equal(meetsValidationGate({...full, forwardDays: 31}), false);

  // Degradation and suspension take precedence
  assert.equal(getMarketReliability({sport: 'basketball', market: 'points', evidence: {...full, recentDegraded: true}}).status, RELIABILITY_STATUSES.DEGRADED);
  assert.equal(getMarketReliability({sport: 'basketball', market: 'points', evidence: {...full, dataQualityFailure: true}}).status, RELIABILITY_STATUSES.SUSPENDED);

  // Null or non-object evidence must fail closed without throwing (#126)
  assert.equal(meetsValidationGate(null), false);
  assert.equal(meetsValidationGate('invalid'), false);
  assert.equal(getMarketReliability({sport: 'basketball', market: 'points', evidence: null}).status, RELIABILITY_STATUSES.EVALUATING);

  const summary = listMarketReliabilitySummary();
  assert.ok(summary.some(r => r.sport === 'football' && r.market === 'goal_kicks_total' && r.label === 'Experimental'));
  assert.ok(summary.some(r => r.sport === 'football' && r.market === 'total_goals' && r.label === 'Evaluating'));
  assert.ok(summary.some(r => r.sport === 'basketball' && r.market === 'pra' && r.label === 'Evaluating'));
});
