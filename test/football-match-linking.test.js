'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {FOOTBALL_ID_FLOOR, ensureCompetition, ensureSeason, createTeam, mapSourceId, resolveOrCreatePlayer} = require('../server/football-entities');
const {stageSourceMatch, attachSourceMatch, recomputeMatch, seasonMatchCounts} = require('../server/football-match-linking');

const NOW = '2026-11-28T12:00:00.000Z';

function setup({competition = 'Premier League'} = {}) {
  const db = openDb(':memory:');
  const comp = ensureCompetition(db, competition);
  const seasonId = ensureSeason(db, {competitionId: comp.id, label: '2023/24', format: 'split'});
  const arsenal = createTeam(db, {name: 'Arsenal'});
  const wolves = createTeam(db, {name: 'Wolverhampton Wanderers'});
  for (const [source, ids] of Object.entries({fbref: ['fb-ars', 'fb-wol'], flashscore: ['fs-ars', 'fs-wol'], 'football-data': ['fd-ars', 'fd-wol']})) {
    mapSourceId(db, {source, kind: 'team', sourceId: ids[0], entityId: arsenal, confidence: 'exact', now: NOW});
    mapSourceId(db, {source, kind: 'team', sourceId: ids[1], entityId: wolves, confidence: 'exact', now: NOW});
  }
  return {db, seasonId, arsenal, wolves};
}

function stage(db, seasonId, source, overrides = {}) {
  const prefix = source === 'fbref' ? 'fb' : source === 'flashscore' ? 'fs' : 'fd';
  const row = {
    source, sourceMatchId: `${prefix}-m1`, seasonId, seasonLabel: '2023/24', matchDate: '2023-08-12',
    homeSourceTeamId: `${prefix}-ars`, awaySourceTeamId: `${prefix}-wol`, homeName: 'Arsenal', awayName: 'Wolves',
    status: 'finished', homeScore: 2, awayScore: 1, ...overrides,
  };
  stageSourceMatch(db, row);
  return attachSourceMatch(db, {source, sourceMatchId: row.sourceMatchId});
}

test('the same fixture from three sources, a day apart, becomes one entity match', () => {
  const {db, seasonId} = setup();
  const a = stage(db, seasonId, 'flashscore', {matchDate: '2023-08-12', homeScore: 2, awayScore: 1});
  const b = stage(db, seasonId, 'fbref', {matchDate: '2023-08-13', homeScore: 2, awayScore: 1, kickoffTime: '2023-08-13T15:00:00.000Z'});
  const c = stage(db, seasonId, 'football-data', {matchDate: '2023-08-12'});
  assert.equal(a.held, false);
  assert.equal(b.matchId, a.matchId);
  assert.equal(c.matchId, a.matchId);
  const match = db.prepare('SELECT match_date AS d, kickoff_time AS k, score_source AS s, status FROM football_matches').get();
  assert.deepEqual({...match}, {d: '2023-08-13', k: '2023-08-13T15:00:00.000Z', s: 'fbref', status: 'finished'});
  assert.deepEqual(seasonMatchCounts(db, seasonId).entityMatches, 1);
  db.close();
});

test('two matches from one source are never merged, even on adjacent days', () => {
  const {db, seasonId} = setup();
  const first = stage(db, seasonId, 'flashscore', {sourceMatchId: 'fs-m1', matchDate: '2023-08-12'});
  const second = stage(db, seasonId, 'flashscore', {sourceMatchId: 'fs-m2', matchDate: '2023-08-13'});
  assert.notEqual(first.matchId, second.matchId);
  assert.equal(seasonMatchCounts(db, seasonId).entityMatches, 2);
  db.close();
});

test('swapped home and away only merge for neutral venues', () => {
  const {db, seasonId} = setup();
  const home = stage(db, seasonId, 'fbref');
  const swapped = stage(db, seasonId, 'flashscore', {homeSourceTeamId: 'fs-wol', awaySourceTeamId: 'fs-ars', homeName: 'Wolves', awayName: 'Arsenal'});
  assert.notEqual(home.matchId, swapped.matchId);
  const neutral = setup({competition: 'FIFA World Cup'});
  const x = stage(neutral.db, neutral.seasonId, 'fbref', {neutralVenue: true});
  const y = stage(neutral.db, neutral.seasonId, 'flashscore', {homeSourceTeamId: 'fs-wol', awaySourceTeamId: 'fs-ars', homeName: 'Wolves', awayName: 'Arsenal', neutralVenue: true});
  assert.equal(x.matchId, y.matchId);
  db.close();
  neutral.db.close();
});

test('a source match with an unlinked team is held and creates no entity match', () => {
  const {db, seasonId} = setup();
  const held = stage(db, seasonId, 'flashscore', {homeSourceTeamId: 'fs-unknown', homeName: 'Unknown FC'});
  assert.deepEqual(held, {matchId: null, held: true, reason: 'team not linked'});
  assert.equal(seasonMatchCounts(db, seasonId).entityMatches, 0);
  assert.deepEqual(seasonMatchCounts(db, seasonId).bySource.flashscore, {total: 1, attached: 0, held: 1});
  db.close();
});

test('lines_source follows priority, and a later higher-priority source takes over without deleting lines', () => {
  const {db, seasonId, arsenal} = setup();
  const {matchId} = stage(db, seasonId, 'flashscore');
  stage(db, seasonId, 'fbref');
  const line = (source, sourcePlayerId) => {
    const playerId = resolveOrCreatePlayer(db, {source, sourcePlayerId, name: 'Bukayo Saka', now: NOW});
    db.prepare(`INSERT INTO football_player_lines (match_id, source, source_player_id, player_id, source_team_id, team_id, minutes, goals)
      VALUES (?, ?, ?, ?, 'x', ?, 90, 1)`).run(matchId, source, sourcePlayerId, playerId, arsenal);
    recomputeMatch(db, matchId);
  };
  line('transfermarkt', 'tm-433177');
  assert.equal(db.prepare('SELECT lines_source AS s FROM football_matches').get().s, 'transfermarkt');
  line('fbref', 'bukayo saka|2001-09-05');
  assert.equal(db.prepare('SELECT lines_source AS s FROM football_matches').get().s, 'fbref');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_player_lines').get().n, 2);
  db.close();
});

test('lineups_source prefers a source with 11 starters per side, else the fullest source', () => {
  const {db, seasonId, arsenal, wolves} = setup();
  const {matchId} = stage(db, seasonId, 'flashscore');
  const lineup = (source, teamId, role, count) => {
    for (let i = 0; i < count; i += 1) {
      const id = `${source}-${teamId}-${role}-${i}`;
      const playerId = resolveOrCreatePlayer(db, {source, sourcePlayerId: id, name: id, now: NOW});
      db.prepare(`INSERT INTO football_lineups (match_id, source, source_player_id, player_id, source_team_id, team_id, role)
        VALUES (?, ?, ?, ?, 'x', ?, ?)`).run(matchId, source, id, playerId, teamId, role);
    }
    recomputeMatch(db, matchId);
  };
  lineup('flashscore', arsenal, 'sub_unused', 9);
  assert.equal(db.prepare('SELECT lineups_source AS s FROM football_matches').get().s, 'flashscore');
  lineup('transfermarkt', arsenal, 'starter', 11);
  lineup('transfermarkt', wolves, 'starter', 11);
  assert.equal(db.prepare('SELECT lineups_source AS s FROM football_matches').get().s, 'transfermarkt');
  db.close();
});

test('re-staging changed teams reconciles the old canonical match instead of leaving a ghost', () => {
  const {db, seasonId, arsenal, wolves} = setup();
  const first = stage(db, seasonId, 'flashscore');
  assert.ok(first.matchId);
  stageSourceMatch(db, {source: 'flashscore', sourceMatchId: 'fs-m1', seasonId, seasonLabel: '2023/24', matchDate: '2023-08-12',
    homeSourceTeamId: 'fs-wol', awaySourceTeamId: 'fs-ars', homeName: 'Wolves', awayName: 'Arsenal', status: 'finished'});
  const repaired = attachSourceMatch(db, {source: 'flashscore', sourceMatchId: 'fs-m1'});
  assert.equal(repaired.held, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 1);
  const match = db.prepare('SELECT home_team_id AS home, away_team_id AS away FROM football_matches').get();
  assert.deepEqual({...match}, {home: wolves, away: arsenal});
  assert.equal(seasonMatchCounts(db, seasonId).entityMatches, 1);
  db.close();
});
