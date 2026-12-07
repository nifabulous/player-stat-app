'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {startImportRun, finishImportRun} = require('../server/canonical-store');
const {promoteNbaBatch} = require('../server/promote-nba-batch');
const {getPlayerGameLog, getGameCenter, listBasketballGames, getDataHealth} = require('../server/research-queries');

function fixtureBatch() {
  return {
    sport: 'basketball', league: 'NBA', season: '2026/27', provider: 'fixture-provider',
    fetchedAt: '2026-11-24T09:00:00.000Z', requestedDate: '2026-11-24',
    teams: [
      {providerTeamId: 't-home', name: 'Home Team', sourceUrl: 'https://example.test/home'},
      {providerTeamId: 't-away', name: 'Away Team', sourceUrl: 'https://example.test/away'},
    ],
    games: [
      {
        providerGameId: 'g-older', scheduledAt: '2026-11-23T10:00:00.000Z', status: 'final',
        homeProviderTeamId: 't-home', awayProviderTeamId: 't-away', homeScore: 19, awayScore: 18,
        sourceUrl: 'https://example.test/game/g-older', payload: {id: 'g-older'},
        playerLines: [
          {providerPlayerId: 'p-home', providerName: 'Home Player', providerTeamId: 't-home', started: true, rawPosition: null, minutes: 20, points: 19, counts: {gp: 1, min: 20, fga: 10, fgm: 6, tpa: 3, tpm: 2, fta: 3, ftm: 3, reb: 4, ast: 3, stl: 1, blk: 0, tov: 1}, rating: 7.1, sourceUrl: 'https://example.test/player/p-home'},
          {providerPlayerId: 'p-away', providerName: 'Away Player', providerTeamId: 't-away', started: false, rawPosition: 'C', minutes: 20, points: 18, counts: {gp: 1, min: 20, fga: 10, fgm: 6, tpa: 2, tpm: 1, fta: 5, ftm: 5, reb: 6, ast: 2, stl: 0, blk: 1, tov: 2}, rating: 6.8, sourceUrl: 'https://example.test/player/p-away'},
        ],
      },
      {
        providerGameId: 'g-newer', scheduledAt: '2026-11-24T10:00:00.000Z', status: 'final',
        homeProviderTeamId: 't-home', awayProviderTeamId: 't-away', homeScore: 20, awayScore: 18,
        sourceUrl: 'https://example.test/game/g-newer', payload: {id: 'g-newer'},
        playerLines: [
          {providerPlayerId: 'p-home', providerName: 'Home Player', providerTeamId: 't-home', started: true, rawPosition: null, minutes: 21, points: 20, counts: {gp: 1, min: 21, fga: 0, fgm: 0, tpa: 0, tpm: 0, fta: 0, ftm: 0, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0}, rating: null, sourceUrl: null},
          {providerPlayerId: 'p-away', providerName: 'Away Player', providerTeamId: 't-away', started: false, rawPosition: 'C', minutes: 21, points: 18, counts: {gp: 1, min: 21, fga: 10, fgm: 6, tpa: 2, tpm: 1, fta: 5, ftm: 5, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0}, rating: 6.9, sourceUrl: 'https://example.test/player/p-away'},
        ],
      },
    ],
  };
}

function promoteCanonicalFixture(db) {
  const ids = ['ct-home', 'ct-away', 'game-older', 'cp-home', 'cp-away', 'game-newer'];
  const run = startImportRun(db, {id: 'fixture-run', season: '2026/27', requestedSource: 'fixture', selectedSource: 'fixture-provider', now: '2026-11-24T09:00:00.000Z'});
  promoteNbaBatch(db, fixtureBatch(), {
    importRunId: run.id,
    now: '2026-11-24T09:00:00.000Z',
    idFactory: () => ids.shift(),
  });
  return {
    playerId: db.prepare("SELECT id FROM canonical_players WHERE display_name = 'Home Player'").get().id,
    newerGameId: db.prepare("SELECT game_id AS id FROM game_sources WHERE provider_game_id = 'g-newer'").get().id,
    olderGameId: db.prepare("SELECT game_id AS id FROM game_sources WHERE provider_game_id = 'g-older'").get().id,
    homeTeamId: db.prepare("SELECT id FROM canonical_teams WHERE name = 'Home Team'").get().id,
    awayTeamId: db.prepare("SELECT id FROM canonical_teams WHERE name = 'Away Team'").get().id,
  };
}

function insertGame(db, {id, scheduledAt, status = 'scheduled', homeScore = null, awayScore = null, homeTeamId, awayTeamId}) {
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES (?, 'basketball', 'NBA', '2026/27', ?, ?, ?, ?, ?, ?, 'fixture-provider', '2026-11-24T09:00:00.000Z')`)
    .run(id, scheduledAt, status, homeTeamId, awayTeamId, homeScore, awayScore);
}

test('returns newest-first player rows with team and opponent context', () => {
  const db = openDb(':memory:');
  const fixture = promoteCanonicalFixture(db);
  const result = getPlayerGameLog(db, {
    playerId: fixture.playerId, season: '2026/27', limit: 1, offset: 0,
    now: '2026-11-24T12:00:00.000Z',
  });
  assert.equal(result.pagination.total, 2);
  assert.equal(result.games[0].gameId, fixture.newerGameId);
  assert.equal(result.games[0].team.name, 'Home Team');
  assert.equal(result.games[0].opponent.name, 'Away Team');
  assert.equal(result.games[0].result, 'W');
  assert.equal(result.recentForm[0].gameId, fixture.newerGameId);
  const secondPage = getPlayerGameLog(db, {
    playerId: fixture.playerId, season: '2026/27', limit: 1, offset: 1,
    now: '2026-11-24T12:00:00.000Z',
  });
  assert.equal(secondPage.games.length, 1);
  assert.equal(secondPage.games[0].gameId, fixture.olderGameId);
  assert.equal(secondPage.pagination.hasMore, false);
  db.close();
});

test('preserves zero counts, fills position from stronger season evidence, and limits schedules', () => {
  const db = openDb(':memory:');
  const fixture = promoteCanonicalFixture(db);
  db.prepare(`INSERT INTO player_positions (player_id, season, primary_position, secondary_position, source, confidence, source_url, retrieved_at)
    VALUES (?, '2026/27', 'PG', NULL, 'official', 1, 'https://example.test/position', '2026-11-24T12:00:00.000Z')`).run(fixture.playerId);
  for (let i = 0; i < 7; i++) insertGame(db, {id: `previous-${i}`, scheduledAt: `2026-11-${String(16 - i).padStart(2, '0')}T10:00:00.000Z`, status: 'final', homeScore: 18, awayScore: 17, homeTeamId: fixture.homeTeamId, awayTeamId: fixture.awayTeamId});
  for (let i = 0; i < 7; i++) insertGame(db, {id: `upcoming-${i}`, scheduledAt: `2026-11-${String(25 + i).padStart(2, '0')}T10:00:00.000Z`, status: 'scheduled', homeTeamId: fixture.homeTeamId, awayTeamId: fixture.awayTeamId});
  insertGame(db, {id: 'live-earlier', scheduledAt: '2026-11-24T08:00:00.000Z', status: 'live', homeScore: 10, awayScore: 11, homeTeamId: fixture.homeTeamId, awayTeamId: fixture.awayTeamId});
  const result = getPlayerGameLog(db, {playerId: fixture.playerId, season: '2026/27', limit: 50, offset: 0, now: '2026-11-24T12:00:00.000Z'});
  assert.equal(result.games[0].position, 'PG');
  assert.deepEqual(result.games[0].counts.reb, 0);
  assert.equal(result.teamSchedule.previous.length, 5);
  assert.equal(result.teamSchedule.upcoming.length, 5);
  assert.equal(result.teamSchedule.upcoming[0].gameId, 'live-earlier');
  db.close();
});

test('exposes verified primary and secondary positions to lineup consumers', () => {
  const db = openDb(':memory:');
  const fixture = promoteCanonicalFixture(db);
  db.prepare(`INSERT INTO player_positions (player_id, season, primary_position, secondary_position, source, confidence, source_url, retrieved_at)
    VALUES (?, '2026/27', 'SG', 'PF', 'verified', 1, 'https://example.test/verified', '2026-11-26T20:00:00.000Z')`).run(fixture.playerId);
  const center = getGameCenter(db, {gameId: fixture.newerGameId});
  assert.equal(center.home.players.find(player => player.playerId === fixture.playerId).position, 'SG / PF');
  assert.equal(center.home.players.find(player => player.playerId === fixture.playerId).primaryPosition, 'SG');
  assert.equal(center.home.players.find(player => player.playerId === fixture.playerId).secondaryPosition, 'PF');
  const log = getPlayerGameLog(db, {playerId: fixture.playerId, season: '2026/27', limit: 1, offset: 0});
  assert.equal(log.games[0].position, 'SG / PF');
  db.close();
});

test('returns unavailable coverage for known players without season rows and notFound for unknown players', () => {
  const db = openDb(':memory:');
  const fixture = promoteCanonicalFixture(db);
  const unavailable = getPlayerGameLog(db, {playerId: fixture.playerId, season: '2025/26', limit: 50, offset: 0, now: '2026-11-24T12:00:00.000Z'});
  assert.equal(unavailable.coverage.available, false);
  assert.deepEqual(unavailable.games, []);
  assert.equal(getPlayerGameLog(db, {playerId: 'missing-player', season: '2026/27', limit: 50, offset: 0, now: '2026-11-24T12:00:00.000Z'}).notFound, true);
  db.close();
});

test('groups Match Center lines, preserves source URLs, and excludes invalid team lines', () => {
  const db = openDb(':memory:');
  const fixture = promoteCanonicalFixture(db);
  db.prepare("INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES ('corrupt-player', 'basketball', 'Corrupt Player', NULL, '2026-11-24T12:00:00.000Z')").run();
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
    VALUES (?, 'corrupt-player', 'not-a-team', 'fixture-provider', NULL, NULL, NULL, NULL, '{}', NULL, NULL, '2026-11-24T12:00:00.000Z')`).run(fixture.newerGameId);
  db.exec('PRAGMA foreign_keys = ON');
  const result = getGameCenter(db, {gameId: fixture.newerGameId});
  assert.equal(result.game.id, fixture.newerGameId);
  assert.deepEqual(result.sourceUrls, ['https://example.test/game/g-newer']);
  assert.equal(result.home.players.length, 1);
  assert.equal(result.away.players.length, 1);
  assert.equal(result.dataQuality.excludedPlayerLines, 1);
  assert.equal(result.home.players[0].position, null);
  db.close();
});

test('adds pre-game team context and availability summary to Match Center detail', () => {
  const db = openDb(':memory:');
  const fixture = promoteCanonicalFixture(db);
  insertGame(db, {id:'context-older', scheduledAt:'2026-11-20T10:00:00.000Z', status:'final', homeScore:120, awayScore:100, homeTeamId:fixture.homeTeamId, awayTeamId:fixture.awayTeamId});
  const result = getGameCenter(db, {gameId: fixture.newerGameId});
  assert.equal(result.game.teamContext.home.games, 2);
  assert.ok(Number.isFinite(result.game.teamContext.home.pointsPerGame));
  assert.ok(Number.isFinite(result.game.teamContext.home.pointsAllowedPerGame));
  assert.ok(result.game.teamContext.home.attackRank >= 1);
  assert.deepEqual(result.game.availabilitySummary, {});
  assert.ok(result.sourceMeta);
  db.close();
});

test('lists basketball Match Center fixtures independently of a selected player', () => {
  const db = openDb(':memory:');
  const fixture = promoteCanonicalFixture(db);
  insertGame(db, {
    id: 'scheduled-game', scheduledAt: '2026-11-25T10:00:00.000Z',
    status: 'scheduled', homeTeamId: fixture.homeTeamId, awayTeamId: fixture.awayTeamId,
  });
  const result = listBasketballGames(db, {season: '2026/27'});
  assert.deepEqual(result.games.map(game => game.gameId), ['scheduled-game', fixture.newerGameId, fixture.olderGameId]);
  assert.deepEqual(result.games[0].homeTeam, {id: fixture.homeTeamId, name: 'Home Team'});
  assert.equal(result.games[0].lineupAvailable, false);
  assert.equal(result.games[1].lineupAvailable, true);
  assert.equal(result.games[1].homePlayers, 1);
  assert.equal(result.games[1].awayPlayers, 1);
  assert.equal(result.games[1].status, 'final');
  db.close();
});

test('returns ties and unfinished scores without inventing results', () => {
  const db = openDb(':memory:');
  const fixture = promoteCanonicalFixture(db);
  db.prepare('UPDATE games SET home_score = 18, away_score = 18 WHERE id = ?').run(fixture.newerGameId);
  const tied = getPlayerGameLog(db, {playerId: fixture.playerId, season: '2026/27', limit: 50, offset: 0, now: '2026-11-24T12:00:00.000Z'});
  assert.equal(tied.games[0].result, 'T');
  db.prepare('UPDATE games SET home_score = NULL, away_score = NULL, status = \'live\' WHERE id = ?').run(fixture.newerGameId);
  const live = getPlayerGameLog(db, {playerId: fixture.playerId, season: '2026/27', limit: 50, offset: 0, now: '2026-11-24T12:00:00.000Z'});
  assert.equal(live.games[0].result, null);
  db.close();
});

test('does not report a live lead as a completed result', () => {
  const db = openDb(':memory:');
  const fixture = promoteCanonicalFixture(db);
  db.prepare("UPDATE games SET status = 'live', home_score = 21, away_score = 20 WHERE id = ?").run(fixture.newerGameId);
  const live = getPlayerGameLog(db, {playerId: fixture.playerId, season: '2026/27', limit: 50, offset: 0, now: '2026-11-24T12:00:00.000Z'});
  assert.equal(live.games[0].result, null);
  db.close();
});

test('does not expose non-NBA canonical games through Match Center', () => {
  const db = openDb(':memory:');
  promoteCanonicalFixture(db);
  db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('ft-home', 'football', 'EPL', 'Football Home', 1), ('ft-away', 'football', 'EPL', 'Football Away', 1)").run();
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES ('football-game', 'football', 'EPL', '2026/27', '2026-11-24T10:00:00.000Z', 'final', 'ft-home', 'ft-away', 2, 1, 'football-provider', '2026-11-24T12:00:00.000Z')`).run();
  assert.deepEqual(getGameCenter(db, {gameId: 'football-game'}), {notFound: true});
  db.close();
});

test('reports canonical coverage, source freshness, import runs, and warnings', () => {
  const db = openDb(':memory:');
  promoteCanonicalFixture(db);
  finishImportRun(db, 'fixture-run', {
    status: 'succeeded',
    finishedAt: '2026-11-24T09:02:00.000Z',
    counters: {fixturesSeen: 2, finalGamesSeen: 2, canonicalGamesChanged: 2, playerLinesChanged: 4, warningCount: 1},
    summary: {warnings: ['one reviewed warning']},
  });
  const health = getDataHealth(db, {now: '2026-11-24T10:00:00.000Z', runLimit: 10});
  assert.equal(health.sports.basketball.canonical.games.total, 2);
  assert.equal(health.sports.basketball.canonical.games.final, 2);
  assert.equal(health.sports.basketball.canonical.playerLines, 4);
  assert.equal(health.sports.basketball.unresolvedIdentities, 2);
  assert.deepEqual(health.sports.basketball.unknownPositionPlayers, [{id: 'cp-home', name: 'Home Player', lines: 2}]);
  assert.equal(health.sources[0].provider, 'fixture-provider');
  assert.equal(health.sources[0].games, 2);
  assert.equal(health.runs.length, 1);
  assert.equal(health.runs[0].status, 'succeeded');
  assert.deepEqual(health.warnings, [
    {severity: 'warning', kind: 'import-run', runId: 'fixture-run', message: 'one reviewed warning'},
    {severity: 'warning', kind: 'unresolved-identity', sport: 'basketball', message: '2 player identity(ies) remain unresolved'},
    {severity: 'info', kind: 'unknown-position', sport: 'basketball', message: '2 player-game line(s) have no resolved position'},
  ]);
  db.close();
});

test('flags stale legacy data and missing canonical coverage with actionable metadata', () => {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO meta (key, value) VALUES
    ('football.source', 'API-Football'),
    ('football.season', '2024/25'),
    ('football.syncedAt', '2026-11-20T10:00:00.000Z')`).run();
  const health = getDataHealth(db, {now: '2026-11-25T10:00:00.000Z', runLimit: 10});
  assert.equal(health.sports.football.legacy.stale, true);
  assert.equal(health.sports.football.legacy.ageHours, 120);
  assert.ok(health.warnings.some(warning => warning.kind === 'stale-legacy-source' && warning.sport === 'football'));
  assert.ok(health.warnings.some(warning => warning.kind === 'no-canonical-coverage' && warning.sport === 'football'));
  db.close();
});

test('reports football canonical-table coverage instead of only the basketball read model', () => {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO football_competitions (id, name, country, kind) VALUES ('england', 'Premier League', 'England', 'league')`).run();
  db.prepare(`INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'england', '2025/26', 'split')`).run();
  db.prepare(`INSERT INTO football_teams (id, name, country) VALUES ('ft-home', 'Home FC', 'England'), ('ft-away', 'Away FC', 'England')`).run();
  db.prepare(`INSERT INTO football_matches (id, season_id, match_date, home_team_id, away_team_id, status, home_score, away_score, score_source, lines_source)
    VALUES ('ft-match', 1000001, '2026-01-01', 'ft-home', 'ft-away', 'finished', 2, 1, 'transfermarkt', 'transfermarkt')`).run();
  db.prepare(`INSERT INTO football_players (id, display_name, birth_date) VALUES ('ft-player', 'Player One', '2000-01-01')`).run();
  db.prepare(`INSERT INTO football_player_lines (match_id, source, source_player_id, player_id, source_team_id, team_id, minutes, position)
    VALUES ('ft-match', 'transfermarkt', 'tm-player', 'ft-player', 'tm-home', 'ft-home', 90, 'FW')`).run();

  const health = getDataHealth(db, {now: '2026-01-02T00:00:00.000Z'});
  assert.equal(health.sports.football.canonical.games.total, 1);
  assert.equal(health.sports.football.canonical.games.final, 1);
  assert.equal(health.sports.football.canonical.playerLines, 1);
  assert.equal(health.sports.football.canonical.players, 1);
  assert.equal(health.sports.football.canonical.teams, 2);
  assert.equal(health.warnings.some(warning => warning.kind === 'no-canonical-coverage' && warning.sport === 'football'), false);
  db.close();
});

test('collapses structured import warnings into readable health messages', () => {
  const db = openDb(':memory:');
  startImportRun(db, {id: 'structured-run', season: '2026/27', requestedSource: 'fixture', now: '2026-11-24T09:00:00.000Z'});
  finishImportRun(db, 'structured-run', {
    status: 'succeeded',
    finishedAt: '2026-11-24T09:02:00.000Z',
    summary: {warnings: [
      {type: 'unresolved-position', providerPlayerId: 'p1'},
      {type: 'unresolved-position', providerPlayerId: 'p2'},
      {type: 'unresolved-identity', providerPlayerId: 'p3'},
    ]},
  });
  const health = getDataHealth(db, {runLimit: 10});
  assert.deepEqual(health.warnings.slice(0, 2), [
    {severity: 'warning', kind: 'import-run', runId: 'structured-run', message: '2 unresolved-position warning(s)'},
    {severity: 'warning', kind: 'import-run', runId: 'structured-run', message: 'unresolved-identity'},
  ]);
  db.close();
});
