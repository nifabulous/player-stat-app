'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {computeCrossCompetitionWorkload} = require('../server/basketball/workload');
const {generatePredictions} = require('../server/prediction-generation');

test('computeCrossCompetitionWorkload aggregates minutes across competitions while isolating per-competition production', () => {
  const db = openDb(':memory:');
  try {
    db.exec(`
      INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
        ('rmb-el', 'basketball', 'EuroLeague', 'Real Madrid', 1),
        ('oly-el', 'basketball', 'EuroLeague', 'Olympiacos', 1),
        ('rmb-acb', 'basketball', 'Spanish Liga ACB', 'Real Madrid', 1),
        ('bar-acb', 'basketball', 'Spanish Liga ACB', 'FC Barcelona', 1);
      INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
        ('p-hezonja', 'basketball', 'Mario Hezonja', '2026-10-01T00:00:00.000Z');
      INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES
        ('el-g1', 'basketball', 'EuroLeague', '2026/27', '2026-12-08T19:00:00.000Z', 'final', 'rmb-el', 'oly-el', 88, 82, 'fixture', '2026-12-08T22:00:00.000Z'),
        ('acb-g1', 'basketball', 'Spanish Liga ACB', '2026/27', '2026-12-13T18:00:00.000Z', 'final', 'rmb-acb', 'bar-acb', 92, 85, 'fixture', '2026-12-13T21:00:00.000Z'),
        ('el-g2', 'basketball', 'EuroLeague', '2026/27', '2026-12-17T19:00:00.000Z', 'final', 'rmb-el', 'oly-el', 95, 93, 'fixture', '2026-12-17T22:00:00.000Z'),
        ('el-next', 'basketball', 'EuroLeague', '2026/27', '2026-12-19T19:00:00.000Z', 'scheduled', 'rmb-el', 'oly-el', NULL, NULL, 'fixture', '2026-12-18T10:00:00.000Z'),
        ('acb-post', 'basketball', 'Spanish Liga ACB', '2026/27', '2026-12-16T18:00:00.000Z', 'final', 'rmb-acb', 'bar-acb', 80, 75, 'fixture', '2026-12-18T15:00:00.000Z'),
        ('acb-space-post', 'basketball', 'Spanish Liga ACB', '2026/27', '2026-12-15 18:00:00', 'final', 'rmb-acb', 'bar-acb', 82, 70, 'fixture', '2026-12-18 15:00:00');
      INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, started, position, minutes, points, counts_json, updated_at) VALUES
        ('el-g1', 'p-hezonja', 'rmb-el', 'fixture', 1, 1, 'SF', 30, 18, '{"reb":5,"ast":2,"tpm":2}', '2026-12-08T22:00:00.000Z'),
        ('acb-g1', 'p-hezonja', 'rmb-acb', 'fixture', 1, 0, 'SF', 28, 22, '{"reb":6,"ast":3,"tpm":4}', '2026-12-13T21:00:00.000Z'),
        ('el-g2', 'p-hezonja', 'rmb-el', 'fixture', 1, 1, 'SF', 43, 25, '{"reb":7,"ast":4,"tpm":3}', '2026-12-17T22:00:00.000Z'),
        ('acb-post', 'p-hezonja', 'rmb-acb', 'fixture', 1, 1, 'SF', 35, 30, '{"reb":9,"ast":5,"tpm":5}', '2026-12-18T15:00:00.000Z'),
        ('acb-space-post', 'p-hezonja', 'rmb-acb', 'fixture', 1, 1, 'SF', 32, 20, '{"reb":4,"ast":2,"tpm":2}', '2026-12-18 15:00:00');
    `);

    const cutoffAt = '2026-12-18T12:00:00.000Z';
    const workload = computeCrossCompetitionWorkload(db, {
      playerId: 'p-hezonja',
      cutoffAt,
      targetLeague: 'EuroLeague',
    });

    // acb-post (updated 15:00Z > cutoffAt 12:00Z) must be excluded!
    assert.equal(workload.minutes3d, 43);
    assert.equal(workload.minutes7d, 71);
    assert.equal(workload.minutes14d, 101);
    assert.equal(workload.appearances7d, 2);
    assert.equal(workload.appearances14d, 3);
    assert.equal(workload.consecutiveGames, 3);
    assert.equal(workload.overtimeGames14d, 1);
    assert.equal(workload.competitionsPlayed14d, 2);
    assert.equal(workload.rotationChanges, 2);
    assert.equal(workload.startingFrequency, 0.667);
    assert.ok(workload.daysSinceLastAppearance < 1);
    assert.equal(workload.fatigueRisk, 'moderate');
    assert.equal(workload.competitionBreakdown.length, 2);

    // EuroLeague forecast attaches cross-competition workload while keeping EuroLeague-only production history (2 games, not 3)
    const generated = generatePredictions(db, {
      league: 'EuroLeague',
      season: '2026/27',
      now: cutoffAt,
    });
    assert.equal(generated.predictions.length, 1);
    assert.equal(generated.predictions[0].featureSnapshot.recentGames, 2);
    assert.equal(generated.predictions[0].featureSnapshot.workload.minutes7d, 71);
    assert.equal(generated.predictions[0].featureSnapshot.workload.competitionsPlayed14d, 2);
  } finally {
    db.close();
  }
});
