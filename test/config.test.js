'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {settingsFor, requireLive, defaultSeasonYear, ConfigError} = require('../server/providers');

test('sample is the default source for both sports, with no key needed', () => {
  for (const sport of ['football', 'basketball']) {
    const s = settingsFor(sport, {});
    assert.equal(s.source, 'sample');
    assert.doesNotThrow(() => requireLive(s));
  }
});

test('a live source without its key is refused before anything is requested', () => {
  const s = settingsFor('football', {PSL_FOOTBALL_SOURCE: 'api-football', PSL_FOOTBALL_LEAGUE: '39'});
  assert.throws(() => requireLive(s), err => err instanceof ConfigError
    && err.message.includes('PSL_API_FOOTBALL_KEY')
    && err.message.includes('PSL_FOOTBALL_SOURCE=sample'));
});

test('a key that is only spaces counts as missing', () => {
  const s = settingsFor('basketball', {PSL_BASKETBALL_SOURCE: 'api-nba', PSL_API_NBA_KEY: '   '});
  assert.throws(() => requireLive(s), /PSL_API_NBA_KEY is not set/);
});

test('football needs a league id; basketball defaults to the standard NBA league', () => {
  const fb = settingsFor('football', {PSL_FOOTBALL_SOURCE: 'api-football', PSL_API_FOOTBALL_KEY: 'k'});
  assert.throws(() => requireLive(fb), /PSL_FOOTBALL_LEAGUE is not set/);
  const bb = settingsFor('basketball', {PSL_BASKETBALL_SOURCE: 'api-nba', PSL_API_NBA_KEY: 'k'});
  assert.equal(bb.league, 'standard');
  assert.doesNotThrow(() => requireLive(bb));
});

test('an unknown source is rejected, including names that exist on every object', () => {
  assert.throws(() => settingsFor('basketball', {PSL_BASKETBALL_SOURCE: 'api-football'}), /must be one of: sample, api-nba/);
  assert.throws(() => settingsFor('football', {PSL_FOOTBALL_SOURCE: 'toString'}), /must be one of/);
});

test('an unknown sport is rejected', () => {
  assert.throws(() => settingsFor('cricket', {}), /Unknown sport/);
});

test('the season defaults to the one in progress; July onward starts a new season', () => {
  assert.equal(defaultSeasonYear(new Date('2026-11-20T00:00:00Z')), 2026);
  assert.equal(defaultSeasonYear(new Date('2026-03-01T00:00:00Z')), 2025);
  assert.equal(defaultSeasonYear(new Date('2026-07-01T00:00:00Z')), 2026);
  assert.equal(settingsFor('football', {PSL_FOOTBALL_SEASON: ' 2024 '}).season, '2024');
});

test('keys are read from the environment only and never appear in the settings text', () => {
  const s = settingsFor('football', {PSL_FOOTBALL_SOURCE: 'api-football', PSL_API_FOOTBALL_KEY: ' secret-value '});
  assert.equal(s.key, 'secret-value');
  assert.ok(!s.baseUrl.includes('secret-value'));
});
