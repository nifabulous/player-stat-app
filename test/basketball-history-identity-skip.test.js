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
