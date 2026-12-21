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
  add('i', {points: 5}, {capturedAt: late});
  add('j', {points: 5}, {capturedAt: null});
  const report = paperReport(db, '2026/27');
  assert.equal(report.repeated, 1);
  assert.equal(report.rejected, 5);
  assert.deepEqual(report.entries.map(entry => entry.playerId), ['a', 'b', 'c', 'd', 'e', 'f'], 'a late or missing price time never becomes an entry');
  // Players g, i and j. Player a is priced by a later forecast, and player h's forecast came after tip-off.
  assert.deepEqual(report.unpricedPicks.map(pick => [pick.line, pick.result]), [[10, 'win'], [10, 'win'], [10, 'win']],
    'valid pregame picks without a usable saved price are listed with their outcome');
  assert.deepEqual(report.byMarket.points, {win: 1, loss: 1, void: 1, pending: 1, missing: 1, push: 1,
    units: 3, profit: 0, roi: 0, hitRate: 0.5, brier: 0.26});
  const labels = report.analysis.strategies.map(s => s.label);
  assert.ok(labels.includes('Model probability 70% to below 90%'));
  assert.ok(labels.includes('70% to below 90% soft markets (fouls, threes, rebounds, pra)'));
  assert.equal(paperReport(db, '2025/26').totals.roi, null);
});

test('paper analysis winning-path strategies enforce 70-90% bounds, market filters, and blended EV > 5%', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE games(id, scheduled_at, league);
    INSERT INTO games VALUES ('g','2026-12-10T20:00:00Z','NBA');
    CREATE TABLE prediction_runs(id,sport,season);
    INSERT INTO prediction_runs VALUES ('r','basketball','2026/27');
    CREATE TABLE player_predictions(id,game_id,player_id,run_id,generated_at,cutoff_at,
      feature_snapshot_json,actual_json,excluded_reason);`);
  const before = '2026-12-10T18:00:00Z';
  let id = 0;
  function add(player, market, side, modelProbability, {overOdds = 2, underOdds = 2, actualVal}) {
    const odds = side === 'over' ? overOdds : underOdds;
    const snap = {
      recommendedMarkets: [{market, side, line: 5, odds, modelProbability}],
      markets: {[market]: {line: 5, capturedAt: before, over: {odds: overOdds, stale: false}, under: {odds: underOdds, stale: false}}},
    };
    db.prepare("INSERT INTO player_predictions VALUES (?,'g',?,'r',?,?,?,?,NULL)")
      .run(++id, player, before, before, JSON.stringify(snap), JSON.stringify({[market]: actualVal}));
  }
  // 1) 0.70 inclusive, personalFouls under win; marketProb=0.50 -> blend=0.60, odds=2.0 -> blendedEV=+20% (>5%)
  add('p1', 'personalFouls', 'under', 0.70, {overOdds: 2, underOdds: 2, actualVal: 3});
  // 2) 0.85, assists over loss (excluded by assists/points Over filter & soft markets); blend=0.675, odds=2.0 -> +35%
  add('p2', 'assists', 'over', 0.85, {overOdds: 2, underOdds: 2, actualVal: 2});
  // 3) 0.75, threes over win; overOdds=1.80, underOdds=2.20 -> marketProb~0.55, blend=0.65 -> 0.65*1.80-1=+17% (>5%)
  add('p3', 'threes', 'over', 0.75, {overOdds: 1.80, underOdds: 2.20, actualVal: 6});
  // 4) 0.72, rebounds under loss; underOdds=1.80, overOdds=2.20 -> mktProb=0.55, blend=0.635; wait let's test <=5% blendedEV:
  //    with overOdds=1.50, underOdds=1.50 -> mktProb=0.50, blend=0.61, 0.61*1.50-1 = -8.5% (<=5%)
  add('p4', 'rebounds', 'under', 0.72, {overOdds: 1.50, underOdds: 1.50, actualVal: 7});
  // 5) Boundary exclusions: 0.69 (below 70%) and 0.90 (at 90% upper bound)
  add('p5', 'personalFouls', 'under', 0.69, {overOdds: 2, underOdds: 2, actualVal: 2});
  add('p6', 'personalFouls', 'under', 0.90, {overOdds: 2, underOdds: 2, actualVal: 2});

  const report = paperReport(db, '2026/27');
  const byLabel = Object.fromEntries(report.analysis.strategies.map(s => [s.label, s]));

  assert.equal(byLabel['Model probability 70% to below 90%'].units, 4);
  assert.equal(byLabel['Model probability 70% to below 90%'].win, 2);
  assert.equal(byLabel['Model probability 70% to below 90%'].loss, 2);

  assert.equal(byLabel['70% to below 90% excluding assists/points Overs'].units, 3);
  assert.equal(byLabel['70% to below 90% excluding assists/points Overs'].win, 2);
  assert.equal(byLabel['70% to below 90% excluding assists/points Overs'].loss, 1);

  assert.equal(byLabel['70% to below 90% soft markets (fouls, threes, rebounds, pra)'].units, 3);
  assert.equal(byLabel['70% to below 90% soft markets (fouls, threes, rebounds, pra)'].profit, 0.8);

  assert.equal(byLabel['70% to below 90% Unders'].units, 2);
  assert.equal(byLabel['70% to below 90% Unders'].win, 1);
  assert.equal(byLabel['70% to below 90% Unders'].loss, 1);

  assert.equal(byLabel['70% to below 90% with blended EV > 5%'].units, 3);
  assert.equal(byLabel['70% to below 90% with blended EV > 5%'].win, 2);
  assert.equal(byLabel['70% to below 90% with blended EV > 5%'].loss, 1);
});
