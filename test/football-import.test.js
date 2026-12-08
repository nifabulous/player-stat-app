'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const linking = require('../server/football-linking');

const NOW = () => '2026-11-28T12:00:00.000Z';

function fixtures(source, {names, withLines = false, dateShift = 0}) {
  const pairs = [['ars', 'wol', '2023-08-12', 2, 1], ['che', 'ars', '2023-08-19', 0, 0], ['wol', 'che', '2023-08-26', 1, 3],
    ['wol', 'ars', '2024-01-13', 1, 1], ['ars', 'che', '2024-02-03', 3, 0], ['che', 'wol', '2024-03-09', 2, 2]];
  return pairs.map(([home, away, date, homeScore, awayScore], index) => {
    const day = new Date(`${date}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() + dateShift);
    return {
      sourceMatchId: `${source}-${index}`,
      date: day.toISOString().slice(0, 10),
      status: 'finished',
      home: {sourceTeamId: `${source}-${home}`, name: names[home], score: source === 'fbref' ? undefined : homeScore},
      away: {sourceTeamId: `${source}-${away}`, name: names[away], score: source === 'fbref' ? undefined : awayScore},
      lines: withLines ? [
        {sourcePlayerId: `${source}-p-${home}`, sourceTeamId: `${source}-${home}`, name: `Captain ${home}`, minutes: 90, stats: {goals: homeScore, xg: 1.25, shots: 3}},
        {sourcePlayerId: `${source}-p-${away}`, sourceTeamId: `${source}-${away}`, name: `Captain ${away}`, minutes: 90, stats: {goals: awayScore}},
      ] : undefined,
    };
  });
}

const FBREF_NAMES = {ars: 'Arsenal', wol: 'Wolverhampton Wanderers', che: 'Chelsea'};
const FLASH_NAMES = {ars: 'Arsenal', wol: 'Wolves', che: 'Chelsea'};

test('two sources for one season give one match per fixture, FBref lines, and the official score', () => {
  const db = openDb(':memory:');
  const fbref = linking.importSourceSeason(db, {source: 'fbref', competition: 'Premier League', seasonLabel: '2024',
    matches: fixtures('fbref', {names: FBREF_NAMES, withLines: true})}, {now: NOW});
  assert.equal(fbref.seasonLabel, '2023/24');
  assert.equal(fbref.seasonId, linking.FOOTBALL_ID_FLOOR);
  const flash = linking.importSourceSeason(db, {source: 'flashscore', competition: 'Premier League', seasonLabel: '2023/24',
    matches: fixtures('flashscore', {names: FLASH_NAMES, dateShift: 1}),
    teamLinkOverrides: [{source: 'flashscore', sourceTeamId: 'flashscore-wol', sameAs: {source: 'fbref', sourceTeamId: 'fbref-wol'}}]}, {now: NOW});
  assert.equal(flash.seasonId, fbref.seasonId);
  assert.deepEqual(flash.held, []);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 6);
  const opener = db.prepare(`SELECT m.home_score AS h, m.away_score AS a, m.score_source AS s, m.lines_source AS l, m.match_date AS d
    FROM football_matches m JOIN football_teams t ON t.id = m.home_team_id WHERE t.name = 'Arsenal' ORDER BY m.match_date LIMIT 1`).get();
  assert.deepEqual({...opener}, {h: 2, a: 1, s: 'flashscore', l: 'fbref', d: '2023-08-12'});
  const xg = db.prepare("SELECT xg, passes FROM football_player_lines WHERE source = 'fbref' AND source_player_id = 'fbref-p-ars' LIMIT 1").get();
  assert.deepEqual({...xg}, {xg: 1.25, passes: null});
  const season = db.prepare('SELECT start_date AS s, end_date AS e FROM football_seasons WHERE id = ?').get(fbref.seasonId);
  assert.deepEqual({...season}, {s: '2023-08-12', e: '2024-03-10'});
  assert.equal(linking.orphanReport(db).ok, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_import_runs WHERE status = \'succeeded\'').get().n, 2);
  db.close();
});

test('re-importing a season replaces that source lines without duplicating players or matches', () => {
  const db = openDb(':memory:');
  const input = {source: 'fbref', competition: 'Premier League', seasonLabel: '2024', matches: fixtures('fbref', {names: FBREF_NAMES, withLines: true})};
  linking.importSourceSeason(db, input, {now: NOW});
  const counts = () => db.prepare(`SELECT (SELECT COUNT(*) FROM football_matches) AS m, (SELECT COUNT(*) FROM football_players) AS p,
    (SELECT COUNT(*) FROM football_player_lines) AS l`).get();
  const before = {...counts()};
  linking.importSourceSeason(db, input, {now: NOW});
  assert.deepEqual({...counts()}, before);
  db.close();
});

test('Flashscore match ids are stable when an older import used the provider prefix', () => {
  const db = openDb(':memory:');
  const match = source => ({sourceMatchId: source, date: '2026-08-01', kickoffTime: '2026-08-01T12:00:00.000Z', status: 'finished',
    home: {sourceTeamId: 'fs-home', name: 'Home FC', score: 1}, away: {sourceTeamId: 'fs-away', name: 'Away FC', score: 0}, lines: []});
  linking.importSourceSeason(db, {source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27', matches: [match('flashscore-football-match-stable')]}, {now: NOW});
  linking.importSourceSeason(db, {source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27', matches: [match('stable')]}, {now: NOW});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM football_source_matches WHERE source = 'flashscore'").get().n, 1);
  db.close();
});

test('imports collapse duplicate source fixtures for the same teams and date', () => {
  const db = openDb(':memory:');
  const match = sourceMatchId => ({sourceMatchId, date: '2026-08-02', kickoffTime: '2026-08-02T12:00:00.000Z', status: 'scheduled',
    home: {sourceTeamId: 'dup-home', name: 'Home FC'}, away: {sourceTeamId: 'dup-away', name: 'Away FC'},
    lines: [{sourcePlayerId: 'dup-player', sourceTeamId: 'dup-home', name: 'Home Player', minutes: 1, stats: {goals: 0}}]});
  linking.importSourceSeason(db, {source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27', matches: [match('one'), match('two')]}, {now: NOW});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM football_source_matches WHERE source = 'flashscore'").get().n, 2);
  db.close();
});

test('an unknown stat key fails the whole season and leaves nothing behind', () => {
  const db = openDb(':memory:');
  const matches = fixtures('fbref', {names: FBREF_NAMES, withLines: true});
  matches[5].lines[0].stats.sotf = 4;
  assert.throws(() => linking.importSourceSeason(db, {source: 'fbref', competition: 'Premier League', seasonLabel: '2024', matches}, {now: NOW}),
    /unknown football stat sotf from fbref/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_seasons').get().n, 0);
  assert.equal(db.prepare('SELECT status FROM football_import_runs').get().status, 'failed');
  db.close();
});

test('matches with an unlinked team are reported as held, and their lines are not written', () => {
  const db = openDb(':memory:');
  linking.importSourceSeason(db, {source: 'fbref', competition: 'Premier League', seasonLabel: '2024', matches: fixtures('fbref', {names: FBREF_NAMES})}, {now: NOW});
  const flash = linking.importSourceSeason(db, {source: 'flashscore', competition: 'Premier League', seasonLabel: '2023/24',
    matches: fixtures('flashscore', {names: FLASH_NAMES, withLines: true})}, {now: NOW});
  assert.equal(flash.held.length, 4);
  assert.deepEqual(flash.teamReview.map(entry => entry.sourceTeamId), ['flashscore-wol']);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM football_player_lines WHERE source = 'flashscore'").get().n, 4);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 6);
  db.close();
});

test('import runs record start, finish and resume point', () => {
  const db = openDb(':memory:');
  const runId = linking.startRun(db, {source: 'flashscore', competitionId: 'premier-league', seasonLabel: '2025/26', now: NOW});
  linking.finishRun(db, runId, {status: 'stopped', matchesWritten: 12, lastSourceMatchId: 'fs-123', warnings: ['HTTP 429'], now: NOW});
  const run = db.prepare('SELECT status, matches_written AS m, last_source_match_id AS last, warnings_json AS w FROM football_import_runs WHERE id = ?').get(runId);
  assert.deepEqual({...run}, {status: 'stopped', m: 12, last: 'fs-123', w: '["HTTP 429"]'});
  assert.throws(() => linking.finishRun(db, runId, {status: 'done', now: NOW}), /invalid final run status/);
  db.close();
});

test('confirmed lineup imports preserve the provider observation timestamp', () => {
  const db = openDb(':memory:');
  linking.importSourceSeason(db, {
    source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27',
    matches: [{sourceMatchId: 'lineup-match', date: '2026-11-29', kickoffTime: '15:00', status: 'scheduled',
      home: {sourceTeamId: 'fs-home', name: 'Home FC'}, away: {sourceTeamId: 'fs-away', name: 'Away FC'},
      lineups: [{sourcePlayerId: 'fs-player', sourceTeamId: 'fs-home', name: 'Home Player', role: 'starter'}],
      lineupsObservedAt: '2026-11-29T13:00:00.000Z'}],
  }, {now: NOW});
  assert.equal(db.prepare('SELECT lineups_observed_at AS observed FROM football_matches').get().observed, '2026-11-29T13:00:00.000Z');
  db.close();
});

test('finished match imports store result_observed_at and keep the earliest observation', () => {
  const db = openDb(':memory:');
  const base = {
    source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27',
    matches: [{sourceMatchId: 'result-match', date: '2026-11-29', kickoffTime: '15:00', status: 'finished',
      home: {sourceTeamId: 'fs-home', name: 'Home FC', score: 2}, away: {sourceTeamId: 'fs-away', name: 'Away FC', score: 1},
      resultObservedAt: '2026-11-29T17:05:00.000Z'}],
  };
  linking.importSourceSeason(db, base, {now: NOW});
  linking.importSourceSeason(db, {
    ...base,
    matches: [{...base.matches[0], resultObservedAt: '2026-11-30T10:00:00.000Z'}],
  }, {now: NOW});
  assert.equal(db.prepare('SELECT result_observed_at AS observed FROM football_matches').get().observed, '2026-11-29T17:05:00.000Z');
  db.close();
});
