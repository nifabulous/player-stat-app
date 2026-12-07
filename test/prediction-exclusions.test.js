'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {generatePredictions, settlePredictions, evaluatePredictions, listPlayerPredictionHistory} = require('../server/predictions');
const {listPredictionTrainingRows} = require('../server/prediction-training');

function fixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('ex-home', 'basketball', 'NBA', 'Ex Home', 1), ('ex-away', 'basketball', 'NBA', 'Ex Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES ('ex-player', 'basketball', 'Ex Player', NULL, '2026-11-20T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES
      ('ex-final', 'basketball', 'NBA', '2026/27', '2026-11-20T10:00:00.000Z', 'final', 'ex-home', 'ex-away', 100, 90, 'fixture', '2026-11-20T12:00:00.000Z'),
      ('ex-next', 'basketball', 'NBA', '2026/27', '2026-11-25T10:00:00.000Z', 'scheduled', 'ex-home', 'ex-away', NULL, NULL, 'fixture', '2026-11-24T09:00:00.000Z');
    INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
      VALUES ('ex-final', 'ex-player', 'ex-home', 'fixture', 1, 'PG', 30, 20, '{"gp":1,"min":30,"reb":5,"ast":6,"tpm":2}', NULL, NULL, '2026-11-20T12:00:00.000Z');
  `);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  db.prepare("UPDATE games SET status = 'final', home_score = 101, away_score = 99, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'ex-next'").run();
  db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
    VALUES ('ex-next', 'ex-player', 'ex-home', 'fixture', 1, 'PG', 31, 22, '{"gp":1,"min":31,"reb":6,"ast":7,"tpm":2}', NULL, NULL, '2026-11-25T12:00:00.000Z')`).run();
  settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'});
}

test('an excluded forecast leaves evaluation, training and player history', () => {
  const db = openDb(':memory:');
  fixture(db);
  const before = evaluatePredictions(db, {sport: 'basketball', season: '2026/27', scope: 'season'}).totals.predictions;
  assert.equal(before, 1);
  db.prepare("UPDATE player_predictions SET excluded_reason = 'identity-fusion test'").run();
  assert.equal(evaluatePredictions(db, {sport: 'basketball', season: '2026/27', scope: 'season'}).totals.predictions, 0);
  assert.equal(listPredictionTrainingRows(db, {sport: 'basketball', season: '2026/27'}).length, 0);
  const history = listPlayerPredictionHistory(db, {sport: 'basketball', season: '2026/27', playerId: 'ex-player', limit: 50});
  assert.equal(history.rows.length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM player_predictions').get().n, 1, 'the row stays in the ledger');
  db.close();
});
