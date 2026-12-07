'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {generatePredictions, settlePredictions} = require('../server/predictions');
const {getPredictionModelHealth} = require('../server/prediction-health');

function healthFixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('health-home', 'basketball', 'NBA', 'Health Home', 1),
      ('health-away', 'basketball', 'NBA', 'Health Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('health-player', 'basketball', 'Health Player', NULL, '2026-11-24T08:00:00.000Z');
    INSERT INTO games
      (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES
      ('health-final', 'basketball', 'NBA', '2026/27', '2026-11-20T10:00:00.000Z', 'final', 'health-home', 'health-away', 110, 100, 'fixture', '2026-11-20T10:00:00.000Z'),
      ('health-upcoming', 'basketball', 'NBA', '2026/27', '2026-11-25T10:00:00.000Z', 'scheduled', 'health-home', 'health-away', NULL, NULL, 'fixture', '2026-11-24T09:00:00.000Z');
    INSERT INTO player_game_lines
      (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
      VALUES ('health-final', 'health-player', 'health-home', 'fixture', 1, 'PG', 30, 20,
        '{"gp":1,"min":30,"fga":12,"fgm":7,"tpa":5,"tpm":2,"fta":4,"ftm":4,"reb":5,"ast":6,"stl":1,"blk":0,"tov":2}',
        7.5, NULL, '2026-11-20T10:00:00.000Z');
  `);
}

test('reports a waiting model health state when no forecast run exists', () => {
  const db = openDb(':memory:');
  const health = getPredictionModelHealth(db, {sport: 'basketball', season: '2026/27', challengerReportPath: '/no/such/report.json'});
  assert.equal(health.status, 'waiting');
  assert.equal(health.champion, null);
  assert.equal(health.challenger, null);
  assert.equal(health.readiness.settledRows, 0);
  assert.equal(health.calibrationWarmup.ready, false);
  assert.equal(health.calibrationWarmup.minimumSamples, 50);
  assert.deepEqual(health.settlement, {currentRun: null, latestRun: null, historicalTrainingRows: 0});
  assert.ok(health.reasons.some(reason => /no prediction run/i.test(reason)));
  db.close();
});

test('reports champion metrics, recent error, calibration, and challenger gate status', () => {
  const db = openDb(':memory:');
  healthFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  db.prepare("UPDATE games SET status = 'final', home_score = 112, away_score = 101, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'health-upcoming'").run();
  db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at, played, availability_status)
    VALUES ('health-upcoming', 'health-player', 'health-home', 'fixture', 1, 'PG', 31, 22, ?, 7.8, NULL, '2026-11-25T12:00:00.000Z', 1, 'played')`)
    .run(JSON.stringify({gp: 1, min: 31, fga: 14, fgm: 8, tpa: 5, tpm: 2, fta: 5, ftm: 4, reb: 6, ast: 7, stl: 1, blk: 0, tov: 2}));
  settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'});
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-challenger-'));
  const reportPath = path.join(tmpDir, 'challenger-2026-27.json');
  fs.writeFileSync(reportPath, JSON.stringify({
    model: {name: 'ridge-residual-challenger', version: '0.5'},
    rows: 100,
    ready_for_training: true,
    promotion: {eligible: false, reasons: ['holdout gate']},
    metrics: {},
  }));
  try {
    const health = getPredictionModelHealth(db, {sport: 'basketball', season: '2026/27', challengerReportPath: reportPath});
    assert.equal(health.champion.model.name, 'rolling-form');
    assert.equal(health.champion.model.version, '7');
    assert.equal(health.champion.metrics.points.count, 1);
    assert.equal(health.champion.recent.metrics.points.count, 1);
    assert.ok(Array.isArray(health.champion.calibration));
    assert.equal(health.calibrationWarmup.metrics.points.samples, 1);
    assert.equal(health.calibrationWarmup.metrics.points.ready, false);
    assert.equal(health.challenger.model.name, 'ridge-residual-challenger');
    assert.equal(health.challenger.promotion.eligible, false);
    assert.equal(health.settlement.currentRun.settled, 1);
    assert.equal(health.settlement.currentRun.unsettled, 0);
    assert.equal(health.settlement.historicalTrainingRows, 1);
    assert.ok(['healthy', 'watch'].includes(health.status));
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
    db.close();
  }
});

test('calls out sparse personal-foul evidence without blocking the whole model', () => {
  const db = openDb(':memory:');
  healthFixture(db);
  db.prepare("UPDATE player_game_lines SET counts_json = ? WHERE game_id = 'health-final'").run(JSON.stringify({gp: 1, min: 30, fga: 12, fgm: 7, tpa: 5, tpm: 2, fta: 4, ftm: 4, reb: 5, ast: 6, stl: 1, blk: 0, tov: 2, pf: 2}));
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  db.prepare("UPDATE games SET status = 'final', home_score = 112, away_score = 101, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'health-upcoming'").run();
  db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at, played, availability_status)
    VALUES ('health-upcoming', 'health-player', 'health-home', 'fixture', 1, 'PG', 31, 22, ?, 7.8, NULL, '2026-11-25T12:00:00.000Z', 1, 'played')`)
    .run(JSON.stringify({gp: 1, min: 31, fga: 14, fgm: 8, tpa: 5, tpm: 2, fta: 5, ftm: 4, reb: 6, ast: 7, stl: 1, blk: 0, tov: 2, pf: 3}));
  settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'});
  const health = getPredictionModelHealth(db, {sport: 'basketball', season: '2026/27', challengerReportPath: '/no/such/report.json'});
  assert.ok(health.reasons.some(reason => /personalFouls.*sparse/i.test(reason)));
  assert.ok(['healthy', 'watch'].includes(health.status));
  db.close();
});

test('a new forecast run does not reset champion health to waiting', () => {
  const db = openDb(':memory:');
  healthFixture(db);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  db.prepare("UPDATE games SET status = 'final', home_score = 112, away_score = 101, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'health-upcoming'").run();
  db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at, played, availability_status)
    VALUES ('health-upcoming', 'health-player', 'health-home', 'fixture', 1, 'PG', 31, 22, ?, 7.8, NULL, '2026-11-25T12:00:00.000Z', 1, 'played')`)
    .run(JSON.stringify({gp: 1, min: 31, fga: 14, fgm: 8, tpa: 5, tpm: 2, fta: 5, ftm: 4, reb: 6, ast: 7, stl: 1, blk: 0, tov: 2}));
  settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'});
  // The next morning's run forecasts a game that has not been played yet.
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES ('health-later', 'basketball', 'NBA', '2026/27', '2026-11-27T10:00:00.000Z', 'scheduled', 'health-away', 'health-home', NULL, NULL, 'fixture', '2026-11-26T08:00:00.000Z')`).run();
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-26T09:00:00.000Z'});
  const health = getPredictionModelHealth(db, {sport: 'basketball', season: '2026/27', challengerReportPath: '/no/such/report.json'});
  assert.notEqual(health.status, 'waiting', 'settled outcomes from earlier runs of the same model still count');
  assert.equal(health.champion.metrics.points.count, 1);
  assert.equal(health.champion.recent.metrics.points.count, 1);
  assert.equal(health.settlement.latestRun.unsettled, 1, 'the newest run is reported separately');
  db.close();
});
