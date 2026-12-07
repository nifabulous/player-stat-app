'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {parseArgs} = require('../server/run-football-predictions');

test('football prediction CLI keeps competition, date, window, and horizon explicit', () => {
  const options = parseArgs(['--competition', 'Premier League', '--season', '2026/27', '--date', '2026-12-05',
    '--horizon', '12', '--window', '10', '--now', '2026-12-04T18:00:00.000Z']);
  assert.deepEqual(options, {
    competition: 'Premier League', season: '2026/27', date: '2026-12-05', from: null, to: null,
    horizon: 12, window: 10, now: '2026-12-04T18:00:00.000Z', settleOnly: false,
  });
  assert.throws(() => parseArgs(['--horizon', '0']), /--horizon must be positive/);
});
