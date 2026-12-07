'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {selectDueCaptureWindows, runMarketCaptureCycle, parseArgs} = require('../server/market-capture-cycle');

function fixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('capture-home', 'basketball', 'NBA', 'Capture Home', 1),
      ('capture-away', 'basketball', 'NBA', 'Capture Away', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES
      ('capture-24', 'basketball', 'NBA', '2026/27', '2026-12-04T00:00:00.000Z', 'scheduled', 'capture-home', 'capture-away', 'fixture', '2026-12-03T00:00:00.000Z'),
      ('capture-1', 'basketball', 'NBA', '2026/27', '2026-12-03T01:00:00.000Z', 'scheduled', 'capture-home', 'capture-away', 'fixture', '2026-12-03T00:00:00.000Z'),
      ('capture-15', 'basketball', 'NBA', '2026/27', '2026-12-03T00:15:00.000Z', 'scheduled', 'capture-home', 'capture-away', 'fixture', '2026-12-03T00:00:00.000Z'),
      ('capture-close', 'basketball', 'NBA', '2026/27', '2026-12-03T00:05:00.000Z', 'scheduled', 'capture-home', 'capture-away', 'fixture', '2026-12-03T00:00:00.000Z');
  `);
}

test('finds each due capture window and keeps its game ids separate', () => {
  const db = openDb(':memory:');
  fixture(db);
  const due = selectDueCaptureWindows(db, {season: '2026/27', now: '2026-12-03T00:00:00.000Z'});
  assert.deepEqual(due.map(item => item.captureWindow), ['t24', 't1', 't15', 'closing']);
  assert.deepEqual(due.map(item => item.gameIds), [['capture-24'], ['capture-1'], ['capture-15'], ['capture-close']]);
  db.close();
});

test('runs T−24h and closing as capture-only while T−1h and T−15 refresh predictions', async () => {
  const db = openDb(':memory:');
  fixture(db);
  const calls = [];
  const result = await runMarketCaptureCycle({
    db, season: '2026/27', now: '2026-12-03T00:00:00.000Z',
    pregameRunner: async options => { calls.push(options); return {status: 'succeeded', captureWindow: options.captureWindow}; },
  });
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(calls.map(call => [call.captureWindow, call.captureOnly, call.leadTimeMinutes, call.gameIds]), [
    ['t24', true, 1440, ['capture-24']],
    ['t1', false, 60, ['capture-1']],
    ['t15', false, 15, ['capture-15']],
    ['closing', true, 5, ['capture-close']],
  ]);
  assert.equal(parseArgs(['--tolerance-minutes', '7', '--dry-run']).toleranceMinutes, 7);
  db.close();
});
