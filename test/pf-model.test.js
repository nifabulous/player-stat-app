'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {scorePfPlayer, weightedRate} = require('../server/agents/pf-model');
const {negativeBinomialProbabilityAtLeast, poissonProbabilityAtLeast} = require('../server/specialist-distributions');

test('PF specialist negative binomial converges to Poisson at zero dispersion', () => {
  for (const mean of [0.6, 1.8, 3.2]) for (const threshold of [1, 2, 3, 6]) {
    assert.ok(Math.abs(negativeBinomialProbabilityAtLeast(mean, threshold, 0) - poissonProbabilityAtLeast(mean, threshold)) < 1e-9);
  }
});

test('PF specialist shrinks rates toward league foul rate and keeps zero fouls', () => {
  const history = [{minutes: 30, pf: 0}, {minutes: 30, pf: 0}, {minutes: 30, pf: 1}];
  const rate = weightedRate(history, {leagueRate: 3 / 36, priorMinutes: 240});
  assert.ok(rate > 0);
  const scored = scorePfPlayer(history, {expectedMinutes: 30, leagueFoulRate: 3 / 36});
  assert.equal(scored.lastFiveFouls[0], 0);
  assert.equal(scored.probabilities.p1Plus <= 1, true);
  assert.equal(scored.probabilities.p1Plus >= scored.probabilities.p2Plus, true);
  assert.equal(scored.probabilities.p6Plus >= 0, true);
});

test('PF specialist marks missing history without treating it as zero', () => {
  const scored = scorePfPlayer([{minutes: 30, pf: 0}], {missingGames: 2});
  assert.ok(scored.reasonCodes.includes('MISSING_PF_HISTORY'));
  assert.deepEqual(scored.lastFiveFouls, [0]);
});

test('PF JS scorer matches the shared Python parity fixture', () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'pf-parity.json'), 'utf8'));
  const scored = scorePfPlayer(fixture.history, fixture.options);
  for (const [key, expected] of Object.entries(fixture.expected)) {
    const actual = key.startsWith('p') ? scored.probabilities[key] : scored[key];
    assert.ok(Math.abs(actual - expected) < 0.000002, `${key}: ${actual} != ${expected}`);
  }
});

test('PF Poisson tails match the shared cross-language parity vector', () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'pf-poisson-parity.json'), 'utf8'));
  for (const row of fixture) assert.ok(Math.abs(poissonProbabilityAtLeast(row.mean, row.threshold) - row.probability) < 1e-15);
});
