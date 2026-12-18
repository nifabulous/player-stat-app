'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {projectTeamMarkets, calibrateTeamScore, availabilityWeight, winnerDecision} = require('../server/team-prediction');
const {importMarketLines} = require('../server/market-lines');

function fixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('team-home', 'basketball', 'NBA', 'Team Home', 1),
      ('team-away', 'basketball', 'NBA', 'Team Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('team-player-home', 'basketball', 'Home Player', NULL, '2026-11-20T00:00:00.000Z'),
      ('team-player-away', 'basketball', 'Away Player', NULL, '2026-11-20T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES
      ('team-final-1', 'basketball', 'NBA', '2026/27', '2026-11-20T01:00:00.000Z', 'final', 'team-home', 'team-away', 110, 100, 'fixture', '2026-11-20T01:00:00.000Z'),
      ('team-final-2', 'basketball', 'NBA', '2026/27', '2026-11-22T01:00:00.000Z', 'final', 'team-home', 'team-away', 108, 104, 'fixture', '2026-11-22T01:00:00.000Z'),
      ('team-upcoming', 'basketball', 'NBA', '2026/27', '2026-11-28T01:00:00.000Z', 'scheduled', 'team-home', 'team-away', NULL, NULL, 'fixture', '2026-11-27T01:00:00.000Z');
  `);
  const insert = db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
    VALUES (?, ?, ?, 'fixture', 1, 'PG', 30, ?, ?, NULL, NULL, ?)`);
  for (const game of ['team-final-1', 'team-final-2']) {
    const updatedAt = game === 'team-final-1' ? '2026-11-20T04:00:00.000Z' : '2026-11-22T04:00:00.000Z';
    insert.run(game, 'team-player-home', 'team-home', game === 'team-final-1' ? 20 : 18, JSON.stringify({tpm: 3, stl: 2, blk: 1, tov: 2}), updatedAt);
    insert.run(game, 'team-player-away', 'team-away', game === 'team-final-1' ? 16 : 17, JSON.stringify({tpm: 2, stl: 1, blk: 2, tov: 3}), updatedAt);
  }
}

test('projects team and match markets from pre-cutoff game context', () => {
  const db = openDb(':memory:');
  fixture(db);
  const result = projectTeamMarkets(db, {gameId: 'team-upcoming', season: '2026/27', cutoffAt: '2026-11-27T09:00:00.000Z'});
  assert.ok(result.home.points.estimate > 0);
  assert.ok(result.away.points.estimate > 0);
  assert.equal(result.match.points.estimate, result.home.points.estimate + result.away.points.estimate);
  assert.ok(result.home.threes.estimate > 0);
  assert.equal(result.winner.winnerTeamId, 'team-home');
  assert.equal(result.winner.winnerTeamName, 'Team Home');
  db.close();
});

test('includes the latest cutoff-aware Stake moneyline in the team projection', () => {
  const db = openDb(':memory:');
  fixture(db);
  importMarketLines(db, {
    provider: 'stake-sportsbook', capturedAt: '2026-11-27T08:00:00.000Z', now: '2026-11-27T08:01:00.000Z',
    rows: [
      {gameId: 'team-upcoming', teamId: 'team-home', market: 'moneyline', selection: 'home', odds: 1.7},
      {gameId: 'team-upcoming', teamId: 'team-away', market: 'moneyline', selection: 'away', odds: 2.2},
      {gameId: 'team-upcoming', market: 'points', selection: 'match', line: 215.5, overOdds: 1.9, underOdds: 1.9},
    ],
  });
  const result = projectTeamMarkets(db, {gameId: 'team-upcoming', season: '2026/27', cutoffAt: '2026-11-27T09:00:00.000Z'});
  assert.equal(result.moneyline.available, true);
  assert.equal(result.moneyline.provider, 'stake-sportsbook');
  assert.equal(result.moneyline.home.odds, 1.7);
  assert.equal(result.moneyline.away.odds, 2.2);
  assert.equal(result.match.markets.points.line, 215.5);
  db.close();
});

test('returns null projections when a team has no pre-cutoff observations', () => {
  const db = openDb(':memory:');
  fixture(db);
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('team-new', 'basketball', 'NBA', 'Team New', 1),
      ('team-new-away', 'basketball', 'NBA', 'Team New Away', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('team-missing-history', 'basketball', 'NBA', '2026/27', '2026-11-28T01:00:00.000Z', 'scheduled', 'team-new', 'team-new-away', 'fixture', '2026-11-27T01:00:00.000Z');
  `);
  const result = projectTeamMarkets(db, {gameId: 'team-missing-history', season: '2026/27', cutoffAt: '2026-11-27T09:00:00.000Z'});
  assert.equal(result.home.points, null);
  db.close();
});

test('reduces a team forecast for a recent contributor reported out', () => {
  const db = openDb(':memory:');
  fixture(db);
  const baseline = projectTeamMarkets(db, {gameId: 'team-upcoming', season: '2026/27', cutoffAt: '2026-11-27T09:00:00.000Z'});
  db.prepare(`INSERT INTO player_availability_evidence
    (game_id, player_id, status, expected_role, starter_status, source, source_url, observed_at, confidence, payload_json)
    VALUES (?, ?, 'out', 'starter', 'confirmed', 'fixture', NULL, ?, 0.99, '{}')`)
    .run('team-upcoming', 'team-player-home', '2026-11-27T08:00:00.000Z');
  const adjusted = projectTeamMarkets(db, {gameId: 'team-upcoming', season: '2026/27', cutoffAt: '2026-11-27T09:00:00.000Z'});
  assert.ok(adjusted.home.availabilityAdjustment.points > 0);
  assert.ok(adjusted.home.points.estimate < baseline.home.points.estimate);
  assert.equal(adjusted.home.availabilityAdjustment.players[0].status, 'out');
  db.close();
});

test('credits replacement offense instead of subtracting every missing point one-for-one', () => {
  const db = openDb(':memory:');
  fixture(db);
  db.prepare(`INSERT INTO player_availability_evidence
    (game_id, player_id, status, expected_role, starter_status, source, source_url, observed_at, confidence, payload_json)
    VALUES (?, ?, 'out', 'starter', 'confirmed', 'fixture', NULL, ?, 0.99, '{}')`)
    .run('team-upcoming', 'team-player-home', '2026-11-27T08:00:00.000Z');
  const result = projectTeamMarkets(db, {gameId: 'team-upcoming', season: '2026/27', cutoffAt: '2026-11-27T09:00:00.000Z'});
  assert.ok(result.home.availabilityAdjustment.replacementCredit > 0);
  assert.ok(result.home.availabilityAdjustment.points < result.home.availabilityAdjustment.rawPoints);
  db.close();
});

test('does not subtract production for a long-term absence already outside the recent sample', () => {
  const db = openDb(':memory:');
  fixture(db);
  db.exec(`
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at)
      VALUES ('team-player-long-term', 'basketball', 'Long Term Player', NULL, '2026-11-20T00:00:00.000Z');
  `);
  db.prepare(`INSERT INTO player_availability_evidence
    (game_id, player_id, status, expected_role, starter_status, source, source_url, observed_at, confidence, payload_json)
    VALUES (?, ?, 'out', 'starter', 'confirmed', 'fixture', NULL, ?, 0.99, '{}')`)
    .run('team-upcoming', 'team-player-long-term', '2026-11-27T08:00:00.000Z');
  const result = projectTeamMarkets(db, {gameId: 'team-upcoming', season: '2026/27', cutoffAt: '2026-11-27T09:00:00.000Z'});
  assert.equal(result.home.availabilityAdjustment.points, 0);
  assert.equal(result.home.availabilityAdjustment.players.length, 0);
  db.close();
});

test('weights a questionable recent contributor at half strength', () => {
  const db = openDb(':memory:');
  fixture(db);
  const baseline = projectTeamMarkets(db, {gameId: 'team-upcoming', season: '2026/27', cutoffAt: '2026-11-27T09:00:00.000Z'});
  db.prepare(`INSERT INTO player_availability_evidence
    (game_id, player_id, status, expected_role, starter_status, source, source_url, observed_at, confidence, payload_json)
    VALUES (?, ?, 'questionable', 'starter', 'confirmed', 'fixture', NULL, ?, 0.9, '{}')`)
    .run('team-upcoming', 'team-player-home', '2026-11-27T08:00:00.000Z');
  const result = projectTeamMarkets(db, {gameId: 'team-upcoming', season: '2026/27', cutoffAt: '2026-11-27T09:00:00.000Z'});
  assert.equal(result.home.availabilityAdjustment.players[0].status, 'questionable');
  assert.ok(result.home.availabilityAdjustment.players[0].weight > 0);
  assert.ok(result.home.availabilityAdjustment.players[0].weight < 1);
  assert.ok(result.home.points.estimate < baseline.home.points.estimate);
  db.close();
});

test('anchors low team-score forecasts toward the current league scoring baseline', () => {
  const result = calibrateTeamScore({
    ownPoints: 82,
    opponentAllowed: 84,
    leagueAverage: 112,
    home: true,
  });
  assert.equal(result.method, 'league-anchor-v2');
  assert.ok(result.estimate > 84);
  assert.ok(result.estimate < 112);
  assert.equal(result.anchorWeight, 0.35);
});

test('decays team availability impact as evidence ages', () => {
  const cutoffAt = '2026-11-27T09:00:00.000Z';
  const fresh = availabilityWeight({status: 'out', observedAt: '2026-11-27T08:00:00.000Z'}, cutoffAt);
  const stale = availabilityWeight({status: 'out', observedAt: '2026-11-25T08:00:00.000Z'}, cutoffAt);
  assert.equal(fresh.status, 'out');
  assert.ok(fresh.weight > stale.weight);
  assert.equal(stale.weight, 0);
});

test('blocks a winner recommendation when availability adjustment flips the raw winner', () => {
  const result = winnerDecision({
    home: {teamId: 'blazers', teamName: 'Portland Trail Blazers', rawPoints: {estimate: 113.7}, points: {estimate: 95.2}, availabilityAdjustment: {points: 18.5}},
    away: {teamId: 'jazz', teamName: 'Utah Jazz', rawPoints: {estimate: 109.0}, points: {estimate: 101.8}, availabilityAdjustment: {points: 7.2}},
  });
  assert.equal(result.rawWinnerTeamId, 'blazers');
  assert.equal(result.winnerTeamId, 'jazz');
  assert.equal(result.availabilityFlip, true);
  assert.equal(result.recommendationAllowed, false);
  assert.equal(result.reason, 'availability-adjustment-flip');
});

