'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {parseArgs} = require('../server/import-basketball-results');
const path = require('node:path');

test('parses the basketball results capture command without changing defaults', () => {
  assert.deepEqual(parseArgs(['--file', '/tmp/euro.json', '--league', 'EuroLeague', '--season', '2026/27', '--date', '2026-12-05']), {
    file: '/tmp/euro.json', provider: 'flashscore', league: 'EuroLeague', season: '2026/27', date: '2026-12-05',
    db: path.join(__dirname, '..', 'data', 'app.db'), dryRun: false, refreshFinal: false,
  });
});

test('requires a basketball results capture file', () => {
  assert.throws(() => parseArgs([]), /--file is required/);
  assert.throws(() => parseArgs(['--file', '/tmp/euro.json', '--date', 'bad']), /YYYY-MM-DD/);
});

test('allows an official EuroLeague results import without a capture file', () => {
  assert.deepEqual(parseArgs(['--provider', 'euroleague', '--season', '2026/27']), {
    file: null, provider: 'euroleague', league: null, season: '2026/27', date: null,
    db: path.join(__dirname, '..', 'data', 'app.db'), dryRun: false, refreshFinal: false,
  });
});
