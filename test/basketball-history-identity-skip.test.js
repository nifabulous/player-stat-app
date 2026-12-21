'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importBasketballBatch} = require('../server/basketball/history-import');

test('skips a result when provider teams resolve to the same canonical team', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('same-team', 'basketball', 'Chinese Basketball Association', 'Beijing', 1)").run();
  db.prepare('INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id) VALUES (?, ?, ?, ?)').run('flashscore-web', 'team-home', '2026/27', 'same-team');
  db.prepare('INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id) VALUES (?, ?, ?, ?)').run('flashscore-web', 'team-away', '2026/27', 'same-team');
  const result = importBasketballBatch(db, {
    sport: 'basketball', league: 'Chinese Basketball Association', season: '2026/27', provider: 'flashscore-web', fetchedAt: '2026-12-21T00:00:00.000Z',
    teams: [{providerTeamId: 'team-home', name: 'Beijing'}, {providerTeamId: 'team-away', name: 'Beijing Royal Fighters'}],
    games: [{providerGameId: 'same-team-game', scheduledAt: '2026-12-20T18:00:00.000Z', status: 'final', homeProviderTeamId: 'team-home', awayProviderTeamId: 'team-away', homeScore: 80, awayScore: 70, playerLines: []}],
  }, {now: '2026-12-21T00:00:00.000Z'});
  assert.equal(result.skippedIdentityGames, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM games WHERE league='Chinese Basketball Association'").get().n, 0);
  db.close();
});

test('quarantines an existing scheduled provider game on identity collision', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('old-home', 'basketball', 'Chinese Basketball Association', 'Old Home', 1),
      ('old-away', 'basketball', 'Chinese Basketball Association', 'Old Away', 1),
      ('same-team', 'basketball', 'Chinese Basketball Association', 'Beijing', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('old-game', 'basketball', 'Chinese Basketball Association', '2026/27', '2026-12-20T18:00:00.000Z', 'scheduled', 'old-home', 'old-away', 'flashscore-web', '2026-12-20T00:00:00.000Z');
    INSERT INTO game_sources (game_id, provider, provider_game_id, status, scheduled_at, payload_json, payload_hash, fetched_at)
      VALUES ('old-game', 'flashscore-web', 'same-team-game', 'scheduled', '2026-12-20T18:00:00.000Z', '{}', 'hash', '2026-12-20T00:00:00.000Z');
    INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id) VALUES
      ('flashscore-web', 'team-home', '2026/27', 'same-team'),
      ('flashscore-web', 'team-away', '2026/27', 'same-team');
  `);
  const result = importBasketballBatch(db, {
    sport: 'basketball', league: 'Chinese Basketball Association', season: '2026/27', provider: 'flashscore-web', fetchedAt: '2026-12-21T00:00:00.000Z',
    teams: [{providerTeamId: 'team-home', name: 'Beijing'}, {providerTeamId: 'team-away', name: 'Beijing Royal Fighters'}],
    games: [{providerGameId: 'same-team-game', scheduledAt: '2026-12-20T18:00:00.000Z', status: 'scheduled', homeProviderTeamId: 'team-home', awayProviderTeamId: 'team-away', playerLines: []}],
  }, {now: '2026-12-21T00:00:00.000Z'});
  assert.equal(result.quarantinedIdentityGames, 1);
  assert.equal(db.prepare("SELECT status FROM games WHERE id='old-game'").get().status, 'cancelled');
  assert.equal(db.prepare("SELECT status FROM game_sources WHERE provider_game_id='same-team-game'").get().status, 'cancelled');
  db.close();
});

test('quarantines an existing final import and preserves its player evidence', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('old-home-final', 'basketball', 'Chinese Basketball Association', 'Old Home', 1),
      ('old-away-final', 'basketball', 'Chinese Basketball Association', 'Old Away', 1),
      ('same-team-final', 'basketball', 'Chinese Basketball Association', 'Beijing', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('old-player', 'basketball', 'Old Player', '2026-12-20T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES ('old-final-game', 'basketball', 'Chinese Basketball Association', '2026/27', '2026-12-20T18:00:00.000Z', 'final', 'old-home-final', 'old-away-final', 80, 70, 'flashscore-web', '2026-12-20T00:00:00.000Z');
    INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, availability_status, counts_json, updated_at)
      VALUES ('old-final-game', 'old-player', 'old-home-final', 'flashscore-web', 1, 'played', '{}', '2026-12-20T00:00:00.000Z');
    INSERT INTO game_sources (game_id, provider, provider_game_id, status, scheduled_at, home_score, away_score, payload_json, payload_hash, fetched_at)
      VALUES ('old-final-game', 'flashscore-web', 'same-team-final', 'final', '2026-12-20T18:00:00.000Z', 80, 70, '{}', 'hash-final', '2026-12-20T00:00:00.000Z');
    INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id) VALUES
      ('flashscore-web', 'team-home-final', '2026/27', 'same-team-final'),
      ('flashscore-web', 'team-away-final', '2026/27', 'same-team-final');
  `);
  const result = importBasketballBatch(db, {
    sport: 'basketball', league: 'Chinese Basketball Association', season: '2026/27', provider: 'flashscore-web', fetchedAt: '2026-12-21T00:00:00.000Z',
    teams: [{providerTeamId: 'team-home-final', name: 'Beijing'}, {providerTeamId: 'team-away-final', name: 'Beijing Royal Fighters'}],
    games: [{providerGameId: 'same-team-final', scheduledAt: '2026-12-20T18:00:00.000Z', status: 'final', homeProviderTeamId: 'team-home-final', awayProviderTeamId: 'team-away-final', homeScore: 80, awayScore: 70, playerLines: []}],
  }, {now: '2026-12-21T00:00:00.000Z'});
  assert.equal(result.quarantinedIdentityGames, 1);
  assert.equal(db.prepare("SELECT status FROM games WHERE id='old-final-game'").get().status, 'cancelled');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM player_game_lines WHERE game_id='old-final-game'").get().n, 1);
  db.close();
});

test('keeps a shared canonical game active when another source remains valid', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('shared-home', 'basketball', 'EuroLeague', 'Shared Home', 1),
      ('shared-away', 'basketball', 'EuroLeague', 'Shared Away', 1),
      ('same-shared', 'basketball', 'EuroLeague', 'Shared', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('shared-game', 'basketball', 'EuroLeague', '2026/27', '2026-12-20T18:00:00.000Z', 'scheduled', 'shared-home', 'shared-away', 'euroleague-api', '2026-12-20T00:00:00.000Z');
    INSERT INTO game_sources (game_id, provider, provider_game_id, status, scheduled_at, payload_json, payload_hash, fetched_at) VALUES
      ('shared-game', 'flashscore-web', 'shared-provider-game', 'scheduled', '2026-12-20T18:00:00.000Z', '{}', 'hash-shared', '2026-12-20T00:00:00.000Z'),
      ('shared-game', 'euroleague-api', 'euro-provider-game', 'scheduled', '2026-12-20T18:00:00.000Z', '{}', 'hash-euro', '2026-12-20T00:00:00.000Z');
    INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id) VALUES
      ('flashscore-web', 'shared-home-provider', '2026/27', 'same-shared'),
      ('flashscore-web', 'shared-away-provider', '2026/27', 'same-shared');
  `);
  const result = importBasketballBatch(db, {
    sport: 'basketball', league: 'EuroLeague', season: '2026/27', provider: 'flashscore-web', fetchedAt: '2026-12-21T00:00:00.000Z',
    teams: [{providerTeamId: 'shared-home-provider', name: 'Shared'}, {providerTeamId: 'shared-away-provider', name: 'Shared Royal'}],
    games: [{providerGameId: 'shared-provider-game', scheduledAt: '2026-12-20T18:00:00.000Z', status: 'scheduled', homeProviderTeamId: 'shared-home-provider', awayProviderTeamId: 'shared-away-provider', playerLines: []}],
  }, {now: '2026-12-21T00:00:00.000Z'});
  assert.equal(result.quarantinedIdentityGames, 0);
  assert.equal(db.prepare("SELECT status FROM games WHERE id='shared-game'").get().status, 'scheduled');
  assert.equal(db.prepare("SELECT status FROM game_sources WHERE provider_game_id='shared-provider-game'").get().status, 'cancelled');
  db.close();
});

test('reselects an alternate source when the quarantined source was selected', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('selected-home', 'basketball', 'EuroLeague', 'Selected Home', 1),
      ('selected-away', 'basketball', 'EuroLeague', 'Selected Away', 1),
      ('same-selected', 'basketball', 'EuroLeague', 'Selected', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES ('selected-game', 'basketball', 'EuroLeague', '2026/27', '2026-12-20T18:00:00.000Z', 'final', 'selected-home', 'selected-away', 90, 80, 'flashscore-web', '2026-12-20T00:00:00.000Z');
    INSERT INTO game_sources (game_id, provider, provider_game_id, status, scheduled_at, home_score, away_score, payload_json, payload_hash, fetched_at) VALUES
      ('selected-game', 'flashscore-web', 'selected-provider-game', 'final', '2026-12-20T18:00:00.000Z', 90, 80, '{}', 'hash-selected', '2026-12-20T00:00:00.000Z'),
      ('selected-game', 'euroleague-api', 'selected-euro-game', 'scheduled', '2026-12-21T18:00:00.000Z', NULL, NULL, '{}', 'hash-selected-euro', '2026-12-20T00:00:00.000Z');
    INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id) VALUES
      ('flashscore-web', 'selected-home-provider', '2026/27', 'same-selected'),
      ('flashscore-web', 'selected-away-provider', '2026/27', 'same-selected');
  `);
  const result = importBasketballBatch(db, {
    sport: 'basketball', league: 'EuroLeague', season: '2026/27', provider: 'flashscore-web', fetchedAt: '2026-12-21T00:00:00.000Z',
    teams: [{providerTeamId: 'selected-home-provider', name: 'Selected'}, {providerTeamId: 'selected-away-provider', name: 'Selected Royal'}],
    games: [{providerGameId: 'selected-provider-game', scheduledAt: '2026-12-20T18:00:00.000Z', status: 'final', homeProviderTeamId: 'selected-home-provider', awayProviderTeamId: 'selected-away-provider', homeScore: 90, awayScore: 80, playerLines: []}],
  }, {now: '2026-12-21T00:00:00.000Z'});
  assert.equal(result.quarantinedIdentityGames, 0);
  const game = db.prepare("SELECT status,selected_source,home_score AS homeScore,away_score AS awayScore FROM games WHERE id='selected-game'").get();
  assert.equal(game.status, 'scheduled');
  assert.equal(game.selected_source, 'euroleague-api');
  assert.equal(game.homeScore, null);
  assert.equal(game.awayScore, null);
  db.close();
});
