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
