'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {learnSameGameCorrelations, simulateSameGameMulti, pairKey} = require('../server/same-game-multi');

function seedCorrelationDb() {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('corr-home', 'basketball', 'NBA', 'Correlation Home', 1),
      ('corr-away', 'basketball', 'NBA', 'Correlation Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
      ('corr-player-a', 'basketball', 'Correlation A', '2026-11-01T00:00:00.000Z'),
      ('corr-player-b', 'basketball', 'Correlation B', '2026-11-01T00:00:00.000Z');
  `);
  const game = db.prepare(`INSERT INTO games
    (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES (?, 'basketball', 'NBA', '2026/27', ?, 'final', 'corr-home', 'corr-away', 100, 100, 'fixture', ?)`);
  const line = db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, minutes, points, counts_json, updated_at, played)
    VALUES (?, ?, ?, 'fixture', 30, ?, ?, ?, 1)`);
  for (let index = 1; index <= 10; index++) {
    const date = `2026-11-${String(index).padStart(2, '0')}T10:00:00.000Z`;
    const gameId = `corr-game-${index}`;
    game.run(gameId, date, date);
    line.run(gameId, 'corr-player-a', 'corr-home', 10 + index, JSON.stringify({reb: 5, ast: 4, tov: 2}), date);
    line.run(gameId, 'corr-player-b', 'corr-home', 20 - index, JSON.stringify({reb: 4, ast: 5, tov: 2}), date);
  }
  return db;
}

test('learns a shrunk negative teammate correlation from settled box scores', () => {
  const db = seedCorrelationDb();
  const legs = [
    {id: 'a-points', playerId: 'corr-player-a', metric: 'points', probability: 0.6},
    {id: 'b-points', playerId: 'corr-player-b', metric: 'points', probability: 0.6},
  ];
  const learned = learnSameGameCorrelations(db, {season: '2026/27', before: '2026-11-20T00:00:00.000Z', legs, minSamples: 5});
  const pair = learned.pairs[0];
  assert.equal(pair.samples, 10);
  assert.ok(pair.rawCorrelation < 0);
  assert.ok(pair.correlation < 0);
  assert.equal(learned.correlationMatrix[pairKey('a-points', 'b-points')], pair.correlation);
  db.close();
});

test('learns separate metrics when two legs belong to the same player', () => {
  const db = seedCorrelationDb();
  const learned = learnSameGameCorrelations(db, {
    season: '2026/27', before: '2026-11-20T00:00:00.000Z', minSamples: 5,
    legs: [
      {id: 'same-points', playerId: 'corr-player-a', metric: 'points'},
      {id: 'same-rebounds', playerId: 'corr-player-a', metric: 'rebounds'},
    ],
  });
  assert.equal(learned.pairs[0].samples, 10);
  assert.equal(learned.pairs[0].rawCorrelation, 0);
  db.close();
});

test('the simulator accepts negative pair correlations and remains deterministic', () => {
  const legs = [
    {id: 'left', probability: 0.6},
    {id: 'right', probability: 0.6},
  ];
  const options = {iterations: 2000, seed: 23, correlationMatrix: {[pairKey('left', 'right')]: -0.7}};
  const first = simulateSameGameMulti(legs, options);
  const second = simulateSameGameMulti(legs, options);
  assert.deepEqual(first, second);
  assert.equal(first.pairCorrelations[0].correlation, -0.7);
  assert.ok(first.jointProbability < 0.36, 'negative correlation should reduce the independent joint rate');
});

test('simulated marginal probabilities stay calibrated for every leg', () => {
  const result = simulateSameGameMulti([
    {id: 'first', probability: 0.5, correlation: 0},
    {id: 'second', probability: 0.5, correlation: 0},
    {id: 'third', probability: 0.5, correlation: 0},
  ], {iterations: 100000, seed: 11});
  assert.ok(result.legs.every(leg => Math.abs(leg.simulatedProbability - 0.5) < 0.02));
});

test('reports when a non-positive-semidefinite correlation matrix is repaired', () => {
  const matrix = {
    [pairKey('a', 'b')]: -0.9,
    [pairKey('a', 'c')]: -0.9,
    [pairKey('b', 'c')]: -0.9,
  };
  const result = simulateSameGameMulti([
    {id: 'a', probability: 0.5},
    {id: 'b', probability: 0.5},
    {id: 'c', probability: 0.5},
  ], {iterations: 1000, correlationMatrix: matrix});
  assert.equal(result.correlationMatrixRepaired, true);
  assert.ok(result.pairCorrelations.every(pair => pair.correlation > -0.9));
});

test('rejects oversized same-game multi requests', () => {
  assert.throws(() => simulateSameGameMulti(
    Array.from({length: 13}, (_, index) => ({id: `leg-${index}`, probability: 0.5})),
    {iterations: 100},
  ), /at most 12 legs/);
});

test('flips pair correlation signs when pairing an over leg with an under leg and reads personalFouls', () => {
  const db = seedCorrelationDb();
  for (let index = 1; index <= 10; index++) {
    db.prepare('UPDATE player_game_lines SET counts_json = ? WHERE game_id = ? AND player_id = ?')
      .run(JSON.stringify({reb: 5, ast: 4, tov: 2, pf: index, q1pts: index * 2}), `corr-game-${index}`, 'corr-player-a');
  }
  const overOver = learnSameGameCorrelations(db, {
    season: '2026/27', before: '2026-11-20T00:00:00.000Z', minSamples: 5,
    legs: [
      {id: 'pts-over', playerId: 'corr-player-a', metric: 'points', side: 'over'},
      {id: 'pf-over', playerId: 'corr-player-a', metric: 'personalFouls', side: 'over'},
    ],
  });
  const overUnder = learnSameGameCorrelations(db, {
    season: '2026/27', before: '2026-11-20T00:00:00.000Z', minSamples: 5,
    legs: [
      {id: 'pts-over', playerId: 'corr-player-a', metric: 'points', side: 'over'},
      {id: 'pf-under', playerId: 'corr-player-a', metric: 'personalFouls', side: 'under'},
    ],
  });
  assert.equal(overOver.pairs[0].samples, 10);
  assert.ok(overOver.pairs[0].correlation > 0);
  assert.equal(overUnder.pairs[0].correlation, -overOver.pairs[0].correlation);

  const fallbackMixed = simulateSameGameMulti([
    {id: 'o', probability: 0.6, side: 'over'},
    {id: 'u', probability: 0.6, side: 'under'},
  ], {iterations: 2000, seed: 5});
  assert.equal(fallbackMixed.pairCorrelations[0].correlation, -0.25);
  db.close();
});

test('falls back across prior NBA seasons when current-season sample is below minSamples', () => {
  const db = seedCorrelationDb();
  const game = db.prepare(`INSERT INTO games
    (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES (?, 'basketball', 'NBA', '2025/26', ?, 'final', 'corr-home', 'corr-away', 100, 100, 'fixture', ?)`);
  const line = db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, minutes, points, counts_json, updated_at, played)
    VALUES (?, ?, ?, 'fixture', 30, ?, ?, ?, 1)`);
  for (let index = 1; index <= 12; index++) {
    const date = `2026-02-${String(index).padStart(2, '0')}T10:00:00.000Z`;
    const gameId = `prior-game-${index}`;
    game.run(gameId, date, date);
    line.run(gameId, 'corr-player-a', 'corr-home', 10 + index, JSON.stringify({reb: 5, ast: 4, tov: 2}), date);
    line.run(gameId, 'corr-player-b', 'corr-home', 22 - index, JSON.stringify({reb: 4, ast: 5, tov: 2}), date);
  }
  const learned = learnSameGameCorrelations(db, {
    season: '2026/27',
    before: '2026-11-20T00:00:00.000Z',
    minSamples: 15,
    legs: [
      {id: 'a-pts', playerId: 'corr-player-a', metric: 'points', side: 'over'},
      {id: 'b-pts', playerId: 'corr-player-b', metric: 'points', side: 'over'},
    ],
  });
  assert.equal(learned.pairs[0].seasonSamples, 10);
  assert.equal(learned.pairs[0].samples, 22);
  assert.equal(learned.pairs[0].ready, true);
  assert.ok(learned.pairs[0].correlation < 0);
  assert.equal(learned.source, 'settled player-game box scores (cross-season fallback)');
  db.close();
});
