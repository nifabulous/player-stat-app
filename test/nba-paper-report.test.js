'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {paperReport} = require('../server/nba-paper-report');

test('paper report locks the first eligible pick and separates missing, void and push outcomes', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE games(id, scheduled_at, league);
    INSERT INTO games VALUES ('g','2026-12-10T20:00:00Z','NBA');
    CREATE TABLE prediction_runs(id,sport,season);
    INSERT INTO prediction_runs VALUES ('r','basketball','2026/27');
    CREATE TABLE player_predictions(id,game_id,player_id,run_id,generated_at,cutoff_at,
      feature_snapshot_json,actual_json,excluded_reason);`);
  const before = '2026-12-10T18:00:00Z';
  const late = '2026-12-10T21:00:00Z';
  let id = 0;
  function add(player, actual, {generated = before, capturedAt = before, odds = 2, stale = false} = {}) {
    const snap = {recommendedMarkets: [{market: 'points', side: 'under', line: 10, odds, modelProbability: 0.6}],
      markets: {points: {line: 10, capturedAt, under: {odds, stale}}}};
    db.prepare("INSERT INTO player_predictions VALUES (?,'g',?,'r',?,?,?,?,NULL)")
      .run(++id, player, generated, before, JSON.stringify(snap), JSON.stringify(actual));
  }
  add('a', {points: 7}, {capturedAt: late});
  add('a', {points: 7});
  add('a', {points: 7}, {odds: 5, generated: '2026-12-10T19:00:00Z'});
  add('b', {points: 11});
  add('c', {points: 10});
  add('d', {points: null});
  add('e', {played: false});
  add('f', null);
  add('g', {points: 5}, {stale: true});
  add('h', {points: 5}, {generated: late});
  const report = paperReport(db, '2026/27');
  assert.equal(report.repeated, 1);
  assert.equal(report.rejected, 3);
  assert.deepEqual(report.byMarket.points, {win: 1, loss: 1, void: 1, pending: 1, missing: 1, push: 1,
    units: 3, profit: 0, roi: 0, hitRate: 0.5, brier: 0.26});
  const labels = report.analysis.strategies.map(s => s.label);
  assert.ok(labels.includes('Model probability 70% to below 90%'));
  assert.ok(labels.includes('70% to below 90% soft markets (fouls, threes, rebounds, pra)'));
  assert.equal(paperReport(db, '2025/26').totals.roi, null);
});
