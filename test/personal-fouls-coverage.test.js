'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {applyPersonalFoulRows, coverageReport, personalFoulsFromCounts} = require('../server/personal-fouls-coverage');

function seed(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('pf-home', 'basketball', 'NBA', 'PF Home', 1), ('pf-away', 'basketball', 'NBA', 'PF Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('pf-player', 'basketball', 'PF Player', '2026-10-01T00:00:00Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
      VALUES ('pf-game', 'basketball', 'NBA', '2026/27', '2026-12-10T00:00:00Z', 'final', 'pf-home', 'pf-away', 100, 90, 'fixture', '2026-12-10T03:00:00Z');
    INSERT INTO player_game_lines (game_id, player_id, team_id, provider, played, minutes, points, counts_json, updated_at)
      VALUES ('pf-game', 'pf-player', 'pf-home', 'fixture', 1, 30, 10, '{"reb":4}', '2026-12-10T03:00:00Z');
  `);
}

test('personal foul parsing preserves genuine zero and leaves null missing', () => {
  assert.equal(personalFoulsFromCounts({pf: 0}), 0);
  assert.equal(personalFoulsFromCounts({pf: null}), null);
  assert.equal(personalFoulsFromCounts('{}'), null);
});

test('personal foul coverage and idempotent backfill update only pf', () => {
  const db = openDb(':memory:');
  try {
    seed(db);
    const before = coverageReport(db, {season: '2026/27'});
    assert.equal(before.gamesMissingPersonalFouls, 1);
    const first = applyPersonalFoulRows(db, [{gameId: 'pf-game', playerId: 'pf-player', counts: {pf: 0}, payload: {source: 'fixture'}}], {provider: 'fixture', observedAt: '2026-12-11T00:00:00Z', importedAt: '2026-12-20T00:00:00Z'});
    assert.equal(first.updated, 1);
    const counts = JSON.parse(db.prepare('SELECT counts_json AS counts FROM player_game_lines WHERE game_id = ? AND player_id = ?').get('pf-game', 'pf-player').counts);
    assert.equal(counts.pf, 0);
    assert.equal(counts.reb, 4);
    const second = applyPersonalFoulRows(db, [{gameId: 'pf-game', playerId: 'pf-player', counts: {pf: 0}}], {provider: 'fixture'});
    assert.equal(second.updated, 0);
    assert.equal(second.unchanged, 1);
    const after = coverageReport(db, {season: '2026/27'});
    assert.equal(after.gamesWithCompletePersonalFouls, 1);
  } finally { db.close(); }
});

test('matchProviderGames matches canonical games by team names within window', () => {
  const {matchProviderGames} = require('../server/personal-fouls-espn-source');
  const missing = [
    {gameId: 'c1', home: 'boston celtics', away: 'miami heat', scheduledAt: '2026-11-10T00:00:00Z'},
  ];
  const batches = [{
    teams: [{providerTeamId: '1', name: 'Boston Celtics'}, {providerTeamId: '2', name: 'Miami Heat'}],
    games: [
      {providerGameId: 'e_far', homeProviderTeamId: '1', awayProviderTeamId: '2', scheduledAt: '2026-11-20T00:00:00Z'},
      {providerGameId: 'e_hit', homeProviderTeamId: '1', awayProviderTeamId: '2', scheduledAt: '2026-11-10T04:00:00Z'},
    ],
  }];
  const res = matchProviderGames(missing, batches);
  assert.equal(res.matched.length, 1);
  assert.equal(res.matched[0].canonicalGameId, 'c1');
  assert.equal(res.matched[0].providerGameId, 'e_hit');
  assert.equal(res.unmatchedProviderGames, 1);
  assert.equal(res.unmatchedCanonicalGames, 0);
});
