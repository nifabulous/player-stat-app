'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {DEFAULT_COMPETITION_KEYS, main, parseArgs} = require('../server/refresh-basketball-results');

test('refresh basketball results defaults to every non-NBA P1 competition', () => {
  assert.equal(DEFAULT_COMPETITION_KEYS.includes('nba'), false);
  assert.equal(DEFAULT_COMPETITION_KEYS.includes('euroleague'), true);
  assert.equal(DEFAULT_COMPETITION_KEYS.includes('chinese-cba'), true);
  const parsed = parseArgs(['--competition', 'euroleague,chinese-cba', '--season', '2026/27', '--max-pages', '5', '--no-fixtures']);
  assert.deepEqual(parsed.competitions, ['euroleague', 'chinese-cba']);
  assert.equal(parsed.season, '2026/27');
  assert.equal(parsed.maxPages, 5);
  assert.equal(parsed.noFixtures, true);
  assert.deepEqual(parseArgs([], {PSL_BASKETBALL_RESULTS_COMPETITIONS: 'eurocup,wnba'}).competitions, ['eurocup', 'wnba']);
});

test('refresh basketball results validates page bounds and competition names', () => {
  assert.throws(() => parseArgs(['--max-pages', '0']), /between 1 and 100/);
  assert.throws(() => parseArgs([], {PSL_BASKETBALL_RESULTS_MAX_PAGES: '101'}), /between 1 and 100/);
  assert.throws(() => parseArgs(['--competition', 'not-a-league']), /unknown Flashscore basketball competition/);
});

test('refresh help exits successfully', async () => {
  assert.equal(await main(['--help']), 0);
});
