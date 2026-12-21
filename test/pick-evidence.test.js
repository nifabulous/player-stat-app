'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const nba = require('../server/prediction-core');
const football = require('../server/football-predictions');
const {fitModelWeight, assessMarket, basketballEvidence, footballEvidence, assessEvidence} = require('../server/pick-evidence');

// Deterministic outcomes: each cell wins at exactly the rate `truth` gives it.
function history(truth, {days = 60, odds = 2.05} = {}) {
  const rows = [];
  for (let day = 0; day < days; day++) {
    for (const [cell, modelProbability] of [[0, 0.3], [1, 0.7]]) {
      const rate = truth(modelProbability);
      for (let i = 0; i < 10; i++) {
        rows.push({key: 'basketball:points', product: 'standalone', cluster: `g${day}-${i}`, at: Date.UTC(2026, 0, 1 + day),
          modelProbability, marketProbability: 0.5, odds, won: (i * 7 + day * 3 + cell) % 10 < Math.round(rate * 10)});
      }
    }
  }
  return rows;
}

test('the fitted weight is zero when the bookmaker is right and high when the model is right', () => {
  assert.equal(fitModelWeight(history(() => 0.5)), 0);
  assert.ok(fitModelWeight(history(p => p)) > 0.8);
});

test('a market passes only when held-out picks beat the bookmaker', () => {
  const good = assessMarket(history(p => p));
  assert.equal(good.status, 'proven');
  assert.ok(good.gain.lower > 0 && good.roi.lower > 0);
  const useless = assessMarket(history(() => 0.5));
  assert.notEqual(useless.status, 'proven');
  assert.equal(useless.modelWeight, 0);
  assert.notEqual(assessMarket(history(p => 1 - p)).status, 'proven');
});

test('small samples and few games never pass, however good they look', () => {
  assert.equal(assessMarket(history(p => p, {days: 8})).status, 'collecting');
  assert.equal(assessMarket([]).status, 'collecting');
  assert.equal(assessMarket(history(p => p).map(row => ({...row, cluster: 'one-game'}))).status, 'collecting');
});

test('strong results on prices that are not confirmed standalone need a price check first', () => {
  const rows = history(p => p);
  const report = assessEvidence([...rows.map(row => ({...row, product: 'unspecified'})), ...rows.map(row => ({...row, product: 'sgm'}))]);
  assert.deepEqual(report.map(row => [row.product, row.status]), [['sgm', 'check-price-type'], ['unspecified', 'check-price-type']]);
  assert.equal(assessEvidence(rows)[0].status, 'proven');
  const mixed = assessEvidence([...rows, ...rows.map(row => ({...row, product: 'sgm'}))]);
  assert.deepEqual(mixed.map(row => row.status), ['check-price-type', 'check-price-type'], 'approval covers the whole market, so one good price type is not enough');
  assert.equal(assessEvidence([...rows, {...rows.at(-1), product: 'sgm', skipped: true}])[0].status, 'check-price-type', 'a skipped same-game price counts too');
});

test('results over every outcome are context and never prove a market', () => {
  const rows = history(p => p);
  const report = assessEvidence([...rows, ...rows.map(row => ({...row, cohort: 'all-outcomes'}))]);
  assert.deepEqual(report.map(row => [row.cohort, row.status]), [['recommended', 'proven'], ['all-outcomes', 'context-only']]);
});

test('missing prices block proof when they fall in the held-out period', () => {
  const rows = history(p => p);
  const status = day => assessEvidence([...rows, ...rows.slice(0, 100).map(row => ({...row, skipped: true, at: Date.UTC(2026, 0, day)}))])[0].status;
  assert.equal(status(1), 'proven');
  assert.equal(status(50), 'prices-missing');
  const [only] = assessEvidence([{key: 'football:total25', product: 'unspecified', skipped: true, at: 0}]);
  assert.deepEqual([only.market, only.settled, only.skipped, only.status], ['football:total25', 0, 1, 'collecting']);
  // Days 31 to 35 have only unpriced picks, so the first priced held-out date is day 36.
  const gap = rows.map(row => (row.at >= Date.UTC(2026, 0, 31) ? {...row, at: row.at + 5 * 86_400_000} : row));
  const unpriced = rows.slice(0, 100).map((row, index) => ({...row, skipped: true, at: Date.UTC(2026, 0, 31 + index % 5)}));
  assert.equal(assessEvidence(gap)[0].status, 'proven');
  assert.equal(assessEvidence([...gap, ...unpriced])[0].status, 'prices-missing');
});

test('the report refuses more rows than its error limit allows for', () => {
  const row = history(p => p, {days: 1})[0];
  const rows = Array.from({length: 51}, (_, index) => ({...row, key: `basketball:m${index}`}));
  assert.throws(() => assessEvidence(rows), /50 rows, not 51/);
  assert.equal(assessEvidence(rows.slice(1)).length, 50);
});

test('NBA evidence counts an unpriced pick as skipped only when it is settled on a line that cannot push', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('h', 'basketball', 'NBA', 'Home', 1), ('a', 'basketball', 'NBA', 'Away', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('g', 'basketball', 'NBA', '2026/27', '2026-12-10T20:00:00.000Z', 'final', 'h', 'a', 'fixture', '2026-12-10T20:00:00.000Z');
    INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('r', 'basketball', 'NBA', '2026/27', '${nba.MODEL_NAME}', '${nba.MODEL_VERSION}', 1, '2026-12-10T18:00:00.000Z', '2026-12-10T18:00:00.000Z', 'succeeded', '{}'),
      ('old', 'basketball', 'NBA', '2026/27', '${nba.MODEL_NAME}', '0', 1, '2026-12-10T18:00:00.000Z', '2026-12-10T18:00:00.000Z', 'succeeded', '{}');
  `);
  const add = (id, line, actual, run = 'r') => {
    db.prepare("INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES (?, 'basketball', ?, '2026-11-01T00:00:00.000Z')").run(id, id);
    db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json)
      VALUES (?, ?, 'g', ?, '2026-12-10T18:00:00.000Z', '2026-12-10T18:00:00.000Z', ?, '{}', '{}', '{}', ?)`)
      .run(id, run, id, JSON.stringify({recommendedMarkets: [{market: 'points', side: 'over', line, odds: 2, modelProbability: 0.6}], markets: {}}), actual);
  };
  add('settled', 10.5, '{"points":12}');
  add('pending', 10.5, null);
  add('old-model', 10.5, '{"points":12}', 'old');
  add('whole-number', 10, '{"points":12}');
  assert.deepEqual(basketballEvidence(db, '2026/27').map(row => [row.key, row.cluster, row.skipped]), [['basketball:points', 'g', true]]);
  db.close();
});

test('football evidence uses recommended picks from the last forecast made before kickoff in league matches with a full price', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO football_competitions (id, name, country, kind) VALUES ('pl', 'Premier League', 'England', 'league'), ('cup', 'Cup', NULL, 'cup');
    INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'pl', '2026/27', 'split'), (1000002, 'cup', '2026/27', 'split');
    INSERT INTO football_teams (id, name, country) VALUES ('h', 'Home', 'England'), ('a', 'Away', 'England');
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score) VALUES
      ('m1', 1000001, '2026-12-01', '2026-12-01T15:00:00.000Z', 'h', 'a', 'finished', 2, 1),
      ('m2', 1000002, '2026-12-01', '2026-12-01T15:00:00.000Z', 'h', 'a', 'finished', 2, 1);
    INSERT INTO football_prediction_runs (id, competition_id, season_label, model_name, model_version, generated_at, cutoff_at, horizon, status, config_json) VALUES
      ('early', 'pl', '2026/27', '${football.MODEL_NAME}', '${football.MODEL_VERSION}', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z', 1, 'succeeded', '{}'),
      ('last', 'pl', '2026/27', '${football.MODEL_NAME}', '${football.MODEL_VERSION}', '2026-12-01T15:30:00+01:00', '2026-12-01T15:30:00+01:00', 1, 'succeeded', '{}'),
      ('late', 'pl', '2026/27', '${football.MODEL_NAME}', '${football.MODEL_VERSION}', '2026-12-01T16:00:00.000Z', '2026-12-01T16:00:00.000Z', 1, 'succeeded', '{}');
  `);
  const add = db.prepare(`INSERT INTO football_predictions (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json, market_json)
    VALUES (?, ?, ?, ?, ?, '{}', ?, '{}')`);
  const forecast = (probability, capturedAt = '2026-12-01T09:00:00.000Z') => JSON.stringify({
    marketOdds: {stale: false, capturedAt, result: {home: 2, draw: 3.5, away: 4}, total25: {over: 1.9, under: null}},
    recommendations: [
      {market: 'result', selection: 'home', probability, odds: 2, recommended: true},
      {market: 'result', selection: 'draw', probability: 0.2, odds: 3.5, recommended: false},
      {market: 'total25', selection: 'over', probability: 0.6, odds: 1.9, recommended: true},
    ],
  });
  add.run('p1', 'early', 'm1', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z', forecast(0.5));
  add.run('p2', 'last', 'm1', '2026-12-01T15:30:00+01:00', '2026-12-01T15:30:00+01:00', forecast(0.6));
  add.run('p3', 'late', 'm1', '2026-12-01T16:00:00.000Z', '2026-12-01T16:00:00.000Z', forecast(0.9));
  add.run('p4', 'last', 'm2', '2026-12-01T14:00:00.000Z', '2026-12-01T14:00:00.000Z', forecast(0.6));
  db.exec(`INSERT INTO football_prediction_runs (id, competition_id, season_label, model_name, model_version, generated_at, cutoff_at, horizon, status, config_json)
    VALUES ('old-model', 'pl', '2026/27', '${football.MODEL_NAME}', '0.1', '2026-12-01T14:50:00.000Z', '2026-12-01T14:50:00.000Z', 1, 'succeeded', '{}'),
    ('future-cutoff', 'pl', '2026/27', '${football.MODEL_NAME}', '${football.MODEL_VERSION}', '2026-12-01T14:40:00.000Z', '2026-12-01T14:55:00.000Z', 1, 'succeeded', '{}')`);
  add.run('p6', 'future-cutoff', 'm1', '2026-12-01T14:40:00.000Z', '2026-12-01T14:55:00.000Z', forecast(0.98));
  add.run('p5', 'old-model', 'm1', '2026-12-01T14:50:00.000Z', '2026-12-01T14:50:00.000Z', forecast(0.99));
  const recommended = () => footballEvidence(db).filter(row => row.cohort === 'recommended');
  const rows = recommended();
  assert.deepEqual(rows.map(row => [row.key, row.cluster, row.modelProbability, row.won, row.skipped]),
    [['football:result', 'm1', 0.6, true, false], ['football:total25', 'm1', 0.6, true, true]], 'a one-sided total counts as skipped');
  assert.deepEqual(footballEvidence(db).filter(row => row.cohort === 'all-outcomes').map(row => row.modelProbability), [0.6, 0.2, 0.6]);
  assert.ok(rows[0].marketProbability < 0.5, 'the bookmaker margin is removed');
  for (const capturedAt of ['2026-12-01T14:45:00.000Z', null]) {
    db.prepare("UPDATE football_predictions SET forecast_json = ? WHERE id = 'p2'").run(forecast(0.6, capturedAt));
    assert.deepEqual(recommended().map(row => row.skipped), [true, true], 'a price captured after the forecast cutoff, or at an unrecorded time, is not evidence');
  }
  for (const marketOdds of [null, {...JSON.parse(forecast(0.6)).marketOdds, stale: true}]) {
    db.prepare("UPDATE football_predictions SET forecast_json = ? WHERE id = 'p2'").run(JSON.stringify({...JSON.parse(forecast(0.6)), marketOdds}));
    assert.deepEqual(recommended().map(row => row.skipped), [true, true], 'a missing or stale price counts as skipped');
  }
  db.close();
});
