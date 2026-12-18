'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {getCompetition, listCompetitions, resolveCompetition, seasonIsValid} = require('../server/platform/competition-registry');

test('competition registry resolves aliases and preserves sport boundaries', () => {
  assert.equal(resolveCompetition('football', 'EPL').key, 'premier-league');
  assert.equal(resolveCompetition('basketball', 'National Basketball Association').key, 'nba');
  assert.equal(resolveCompetition('football', 'NBA'), null);
  assert.equal(getCompetition('football', 'premier-league').label, 'Premier League');
  assert.equal(getCompetition('basketball', 'euroleague').rules.playerFoulLimit, 5);
});

test('competition registry lists active competitions and validates season formats', () => {
  assert.ok(listCompetitions({activeOnly: true}).some(item => item.key === 'nba'));
  assert.equal(seasonIsValid(getCompetition('basketball', 'nba'), '2026/27'), true);
  assert.equal(seasonIsValid(getCompetition('basketball', 'wnba'), '2026'), true);
  assert.equal(seasonIsValid(getCompetition('basketball', 'wnba'), '2026/27'), false);
  assert.equal(seasonIsValid(getCompetition('basketball', 'nba'), '2026/99'), false);
  assert.equal(seasonIsValid(getCompetition('basketball', 'nba'), '2026/26'), false);
});
