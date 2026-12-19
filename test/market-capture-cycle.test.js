'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {coverageTargets, playerPriceCoverage, selectDueCaptureWindows, runMarketCaptureCycle, parseArgs} = require('../server/market-capture-cycle');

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

test('successful batches report missing prop windows without retrying paid requests', async t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  fixture(db);
  db.exec(`INSERT INTO canonical_players (id,sport,display_name,created_at)
    VALUES ('p','basketball','Example','2026-12-01T00:00:00.000Z')`);
  const add = db.prepare(`INSERT INTO market_lines
    (id,provider,captured_at,game_id,player_id,scope,market,line,over_odds,under_odds,payload_json,imported_at)
    VALUES (?,'fixture',?,?,'p','player','points',21.5,1.9,1.9,'{}','2026-12-03T00:00:00Z')`);
  add.run('valid', '2026-12-03T00:00:00Z', 'capture-1');
  add.run('early', '2026-12-02T23:15:00Z', 'capture-15');
  add.run('future', '2026-12-03T00:01:00Z', 'capture-close');
  const opts = {db, now: '2026-12-03T00:00:00.000Z', pregameRunner: async () => ({status: 'succeeded'})};
  const report = await runMarketCaptureCycle(opts);
  assert.equal(report.status, 'succeeded');
  assert.equal(report.playerPrices.covered, 1);
  assert.deepEqual(report.playerPrices.missing.map(item => item.captureWindow), ['t24', 't15', 'closing']);
  assert.equal((await runMarketCaptureCycle({...opts, dryRun: true})).playerPrices, null);
});

test('player price coverage resolves schedules from due game ids', () => {
  const db = openDb(':memory:');
  fixture(db);
  db.exec(`INSERT INTO canonical_players (id,sport,display_name,created_at)
    VALUES ('p2','basketball','Example Two','2026-12-01T00:00:00.000Z');
    INSERT INTO market_lines
      (id,provider,captured_at,game_id,player_id,scope,market,line,over_odds,under_odds,payload_json,imported_at)
      VALUES ('coverage-id','fixture','2026-12-03T00:00:00Z','capture-1','p2','player','points',21.5,1.9,1.9,'{}','2026-12-03T00:00:00Z');`);
  const due = [{captureWindow: 't1', gameIds: ['capture-1']}];
  assert.deepEqual(coverageTargets(due), [{gameId: 'capture-1', captureWindow: 't1'}]);
  const result = playerPriceCoverage(db, coverageTargets(due), '2026-12-03T00:00:00.000Z');
  assert.deepEqual(result, {
    expected: 1,
    covered: 1,
    missing: [],
    byProduct: {
      standalone: {expected: 1, covered: 0},
      sgm: {expected: 1, covered: 0},
      unspecified: {expected: 1, covered: 1},
    },
  });
  db.close();
});
