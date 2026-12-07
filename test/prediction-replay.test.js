'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {replaySeason} = require('../server/prediction-replay');

function seedReplayDb() {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('replay-home', 'basketball', 'NBA', 'Replay Home', 1),
      ('replay-away', 'basketball', 'NBA', 'Replay Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('replay-home-player', 'basketball', 'Replay Home Player', NULL, '2026-11-01T00:00:00.000Z'),
      ('replay-away-player', 'basketball', 'Replay Away Player', NULL, '2026-11-01T00:00:00.000Z');
    INSERT INTO games
      (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES
      ('replay-g1', 'basketball', 'NBA', '2026/27', '2026-11-01T00:00:00.000Z', 'final', 'replay-home', 'replay-away', 100, 98, 'fixture', '2026-11-02T00:00:00.000Z'),
      ('replay-g2', 'basketball', 'NBA', '2026/27', '2026-11-02T00:00:00.000Z', 'final', 'replay-home', 'replay-away', 102, 99, 'fixture', '2026-11-03T00:00:00.000Z'),
      ('replay-g3', 'basketball', 'NBA', '2026/27', '2026-11-03T00:00:00.000Z', 'final', 'replay-home', 'replay-away', 105, 101, 'fixture', '2026-11-04T00:00:00.000Z'),
      ('replay-g4', 'basketball', 'NBA', '2026/27', '2026-11-04T00:00:00.000Z', 'final', 'replay-home', 'replay-away', 110, 104, 'fixture', '2026-11-05T00:00:00.000Z');
  `);
  const line = db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
    VALUES (?, ?, ?, 'replay', 1, 'PG', ?, ?, ?, NULL, NULL, ?)`);
  for (const [index, gameId] of ['replay-g1', 'replay-g2', 'replay-g3', 'replay-g4'].entries()) {
    line.run(gameId, 'replay-home-player', 'replay-home', 30, 14 + index * 2, JSON.stringify({reb: 5, ast: 6, tpm: 2, stl: 1, blk: 0, tov: 2}), `2026-11-${String(index + 2).padStart(2, '0')}T00:00:00.000Z`);
    line.run(gameId, 'replay-away-player', 'replay-away', 28, 12 + index, JSON.stringify({reb: 6, ast: 4, tpm: 1, stl: 1, blk: 1, tov: 2}), `2026-11-${String(index + 2).padStart(2, '0')}T00:00:00.000Z`);
  }
  return db;
}

test('point-in-time replay excludes the target game and returns settled training rows', () => {
  const db = seedReplayDb();
  const rows = replaySeason(db, {season: '2026/27', from: '2026-11-04', to: '2026-11-05'});
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => Date.parse(row.cutoffAt) < Date.parse(row.scheduledAt)));
  assert.ok(rows.every(row => row.featureSnapshot.recentGames === 3));
  assert.ok(rows.every(row => row.featureSnapshot.recent.every(game => game.gameId !== 'replay-g4')));
  const home = rows.find(row => row.playerId === 'replay-home-player');
  assert.equal(home.actual.points, 20);
  assert.equal(home.actual.played, true);
  db.close();
});

test('replay calibration only uses earlier recorded outcomes', () => {
  const db = seedReplayDb();
  const rows = replaySeason(db, {
    season: '2026/27', from: '2026-11-04', to: '2026-11-05', intervalCalibrationMinSamples: 2,
  });
  const targetRows = rows.filter(row => row.gameId === 'replay-g4');
  assert.equal(targetRows.length, 2);
  assert.ok(targetRows.every(row => row.featureSnapshot.intervalCalibration?.ready));
  assert.ok(targetRows.every(row => row.featureSnapshot.intervalCalibration.metrics.points.samples >= 2));
  db.close();
});
