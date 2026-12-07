'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {
  FOOTBALL_ID_FLOOR, ensureCompetition, ensureSeason, resolve, mapSourceId, createTeam,
  resolveOrCreatePlayer, mergePlayers, splitSourcePlayer, orphanReport, mapTeamAlias, resolveTeamAlias,
} = require('../server/football-entities');

const NOW = '2026-11-28T12:00:00.000Z';

function seedMatch(db, {matchId = 'fm_1', source, sourcePlayerId, playerId, teamId}) {
  db.prepare(`INSERT OR IGNORE INTO football_matches (id, season_id, match_date, home_team_id, away_team_id, status)
    VALUES (?, ?, '2026-08-21', ?, ?, 'finished')`).run(matchId, FOOTBALL_ID_FLOOR, 'ft_home', 'ft_away');
  db.prepare(`INSERT INTO football_player_lines (match_id, source, source_player_id, player_id, source_team_id, team_id, minutes)
    VALUES (?, ?, ?, ?, 'src-team', ?, 90)`).run(matchId, source, sourcePlayerId, playerId, teamId);
}

function freshDb() {
  const db = openDb(':memory:');
  const competition = ensureCompetition(db, 'Premier League');
  ensureSeason(db, {competitionId: competition.id, label: '2026/27', format: 'split'});
  db.prepare("INSERT INTO football_teams (id, name) VALUES ('ft_home', 'Home'), ('ft_away', 'Away')").run();
  return db;
}

test('season ids start at the shared minimum and are reused for the same competition and label', () => {
  const db = openDb(':memory:');
  const pl = ensureCompetition(db, 'Premier League');
  assert.deepEqual(pl, {id: 'premier-league', name: 'Premier League', country: 'England', kind: 'league'});
  const first = ensureSeason(db, {competitionId: pl.id, label: '2026/27', format: 'split'});
  assert.equal(first, FOOTBALL_ID_FLOOR);
  assert.equal(ensureSeason(db, {competitionId: pl.id, label: '2026/27', format: 'split'}), first);
  assert.equal(ensureSeason(db, {competitionId: pl.id, label: '2025/26', format: 'split'}), first + 1);
  assert.throws(() => ensureCompetition(db, 'Isthmian League'), /unknown football competition/);
  db.close();
});

test('resolve before write: a known source id always returns its entity', () => {
  const db = freshDb();
  const id = resolveOrCreatePlayer(db, {source: 'flashscore', sourcePlayerId: 'nkVV0IXb', name: 'Raya David', now: NOW});
  assert.equal(resolveOrCreatePlayer(db, {source: 'flashscore', sourcePlayerId: 'nkVV0IXb', name: 'Raya David', birthDate: '1995-09-15', now: NOW}), id);
  assert.equal(db.prepare('SELECT birth_date AS b FROM football_players WHERE id = ?').get(id).b, '1995-09-15');
  assert.equal(resolve(db, 'flashscore', 'player', 'nkVV0IXb'), id);
  assert.equal(resolve(db, 'flashscore', 'player', 'missing'), null);
  db.close();
});

test('mapSourceId rejects unknown kinds and confidence levels', () => {
  const db = freshDb();
  const team = createTeam(db, {name: 'Arsenal', country: 'England'});
  assert.throws(() => mapSourceId(db, {source: 'fbref', kind: 'match', sourceId: 'x', entityId: team, confidence: 'exact', now: NOW}), /unknown source id kind/);
  assert.throws(() => mapSourceId(db, {source: 'fbref', kind: 'team', sourceId: 'x', entityId: team, confidence: 'guess', now: NOW}), /unknown link confidence/);
  db.close();
});

test('competition-scoped aliases resolve only inside their competition', () => {
  const db = freshDb();
  const team = createTeam(db, {name: 'United'});
  mapTeamAlias(db, {competitionId: 'premier-league', source: 'flashscore', sourceTeamId: 'fs-united', entityTeamId: team, confidence: 'manual', now: NOW});
  assert.equal(resolveTeamAlias(db, {competitionId: 'premier-league', source: 'flashscore', sourceTeamId: 'fs-united'}), team);
  assert.equal(resolveTeamAlias(db, {competitionId: 'uefa-champions-league', source: 'flashscore', sourceTeamId: 'fs-united'}), null);
  db.close();
});

test('a merge moves lines and source ids, and splitSourcePlayer undoes it', () => {
  const db = freshDb();
  const fbref = resolveOrCreatePlayer(db, {source: 'fbref', sourcePlayerId: 'tammy abraham|1997-10-02', name: 'Tammy Abraham', birthDate: '1997-10-02', now: NOW});
  const flash = resolveOrCreatePlayer(db, {source: 'flashscore', sourcePlayerId: 'fs-abraham', name: 'Abraham Tammy', now: NOW});
  seedMatch(db, {matchId: 'fm_1', source: 'fbref', sourcePlayerId: 'tammy abraham|1997-10-02', playerId: fbref, teamId: 'ft_home'});
  seedMatch(db, {matchId: 'fm_2', source: 'flashscore', sourcePlayerId: 'fs-abraham', playerId: flash, teamId: 'ft_home'});
  mergePlayers(db, {fromId: flash, intoId: fbref});
  assert.equal(resolve(db, 'flashscore', 'player', 'fs-abraham'), fbref);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_player_lines WHERE player_id = ?').get(fbref).n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_players WHERE id = ?').get(flash).n, 0);
  const restored = splitSourcePlayer(db, {source: 'flashscore', sourcePlayerId: 'fs-abraham', name: 'Abraham Tammy', now: NOW});
  assert.equal(resolve(db, 'flashscore', 'player', 'fs-abraham'), restored);
  assert.equal(db.prepare("SELECT player_id AS p FROM football_player_lines WHERE match_id = 'fm_2'").get().p, restored);
  assert.equal(db.prepare("SELECT player_id AS p FROM football_player_lines WHERE match_id = 'fm_1'").get().p, fbref);
  assert.equal(orphanReport(db).ok, true);
  db.close();
});

test('a merge is refused when both players have lines from one source in the same match', () => {
  const db = freshDb();
  const a = resolveOrCreatePlayer(db, {source: 'fbref', sourcePlayerId: 'nacho|1990-01-18', name: 'Nacho', now: NOW});
  const b = resolveOrCreatePlayer(db, {source: 'fbref', sourcePlayerId: 'nacho|1986-05-18', name: 'Nacho', now: NOW});
  seedMatch(db, {matchId: 'fm_1', source: 'fbref', sourcePlayerId: 'nacho|1990-01-18', playerId: a, teamId: 'ft_home'});
  seedMatch(db, {matchId: 'fm_1', source: 'fbref', sourcePlayerId: 'nacho|1986-05-18', playerId: b, teamId: 'ft_away'});
  assert.throws(() => mergePlayers(db, {fromId: b, intoId: a}), /both appear in fbref match fm_1/);
  db.close();
});

test('a merge is refused when both players already hold an id from the same non-FBref source', () => {
  const db = freshDb();
  const a = resolveOrCreatePlayer(db, {source: 'flashscore', sourcePlayerId: 'fs-1', name: 'Player One', now: NOW});
  const b = resolveOrCreatePlayer(db, {source: 'flashscore', sourcePlayerId: 'fs-2', name: 'Player One', now: NOW});
  assert.throws(() => mergePlayers(db, {fromId: b, intoId: a}), /both hold flashscore ids/);
  const c = resolveOrCreatePlayer(db, {source: 'fbref', sourcePlayerId: 'one|2000-01-01', name: 'Player One', now: NOW});
  const d = resolveOrCreatePlayer(db, {source: 'fbref', sourcePlayerId: 'one|2000-01-01|alt', name: 'Player One', now: NOW});
  assert.equal(mergePlayers(db, {fromId: d, intoId: c}), c);
  db.close();
});

test('orphanReport flags a source id whose entity is gone', () => {
  const db = freshDb();
  mapSourceId(db, {source: 'fbref', kind: 'team', sourceId: '18bb7c10', entityId: 'ft_missing', confidence: 'exact', now: NOW});
  const report = orphanReport(db);
  assert.equal(report.ok, false);
  assert.deepEqual(report.teams, [{source: 'fbref', sourceId: '18bb7c10', entityId: 'ft_missing'}]);
  db.close();
});
