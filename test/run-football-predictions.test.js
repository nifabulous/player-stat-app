'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openDb} = require('../server/db');
const {parseArgs, main} = require('../server/run-football-predictions');

test('football prediction CLI keeps competition, date, window, and horizon explicit', () => {
  const options = parseArgs(['--competition', 'Premier League', '--season', '2026/27', '--date', '2026-12-05',
    '--horizon', '12', '--window', '10', '--now', '2026-12-04T18:00:00.000Z']);
  assert.deepEqual(options, {
    competition: 'Premier League', season: '2026/27', date: '2026-12-05', from: null, to: null,
    horizon: 12, window: 10, now: '2026-12-04T18:00:00.000Z', settleOnly: false,
  });
  assert.throws(() => parseArgs(['--horizon', '0']), /--horizon must be positive/);
});

test('settling again after a score correction grades the prediction on the new score, then writes nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'football-correction-'));
  const file = path.join(dir, 'app.db');
  const settle = now => main(['--competition', 'Premier League', '--season', '2026/27', '--settle-only', '--now', now],
    {PSL_DB: file}, () => {});
  const db = openDb(file);
  const stored = () => {
    const row = db.prepare("SELECT actual_json AS actual, settled_at AS settledAt FROM football_predictions WHERE id = 'p1'").get();
    return {actual: JSON.parse(row.actual), settledAt: row.settledAt};
  };
  const dataVersion = () => db.prepare('PRAGMA data_version').get().data_version;
  try {
    db.exec(`INSERT INTO football_competitions (id, name, kind) VALUES ('premier-league', 'Premier League', 'league');
      INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2026/27', 'split');
      INSERT INTO football_teams (id, name) VALUES ('h', 'Home'), ('a', 'Away');
      INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score)
        VALUES ('m1', 1000001, '2026-12-19', '2026-12-19T12:00:00.000Z', 'h', 'a', 'finished', 2, 1);
      INSERT INTO football_prediction_runs (id, competition_id, season_label, model_name, model_version, generated_at, cutoff_at, horizon, status, config_json)
        VALUES ('r1', 'premier-league', '2026/27', 'poisson', '1', '2026-12-19T10:00:00.000Z', '2026-12-19T10:00:00.000Z', 1, 'succeeded', '{}');
      INSERT INTO football_predictions (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json)
        VALUES ('p1', 'r1', 'm1', '2026-12-19T10:00:00.000Z', '2026-12-19T10:00:00.000Z', '{}',
          '{"probabilities":{"homeWin":0.6,"draw":0.3,"awayWin":0.1}}');`);
    const first = settle('2026-12-19T15:00:00.000Z');
    assert.deepEqual(first.settled, {settled: 1, corrected: 0});
    assert.equal(first.evaluation.markets.result.hits, 1);
    assert.equal(stored().actual.result, 'home');

    db.exec("UPDATE football_matches SET home_score = 1 WHERE id = 'm1'");
    const second = settle('2026-12-20T15:00:00.000Z');
    assert.deepEqual(second.settled, {settled: 0, corrected: 1});
    assert.equal(second.evaluation.markets.result.hits, 0);
    const corrected = {actual: {homeScore: 1, awayScore: 1, result: 'draw', totalGoals: 2, over25: false, bttsYes: true},
      settledAt: '2026-12-20T15:00:00.000Z'};
    assert.deepEqual(stored(), corrected);

    db.exec("UPDATE football_matches SET away_score = 0 WHERE id = 'm1'");
    assert.deepEqual(settle('2026-12-21T15:00:00.000Z').settled, {settled: 0, corrected: 1});
    const final = {actual: {homeScore: 1, awayScore: 0, result: 'home', totalGoals: 1, over25: false, bttsYes: false},
      settledAt: '2026-12-21T15:00:00.000Z'};
    assert.deepEqual(stored(), final);

    const before = dataVersion();
    assert.deepEqual(settle('2026-12-22T15:00:00.000Z').settled, {settled: 0, corrected: 0});
    assert.deepEqual(stored(), final);
    assert.equal(dataVersion(), before);
  } finally {
    db.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
