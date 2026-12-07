'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openDb} = require('../server/db');
const {readExportedFbrefSeason, importFbrefParquetSeason} = require('../server/import-fbref-parquet');
const {resolve} = require('../server/football-entities');

const NOW = () => '2026-11-28T12:00:00.000Z';

function csv(headers, rows) {
  const quote = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return [headers.join(','), ...rows.map(row => headers.map(header => quote(row[header])).join(','))].join('\n');
}

function fixtureDir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-fbref-export-'));
  const season = path.join(root, 'ENG_2024');
  fs.mkdirSync(season);
  const metadataHeaders = ['fbref_id', 'match_url', 'match_date', 'home_team', 'away_team', 'home_score', 'away_score', 'home_team_id', 'away_team_id', 'kickoff_time', 'league', 'season'];
  fs.writeFileSync(path.join(season, 'metadata.csv'), csv(metadataHeaders, [
    {fbref_id: 'm-1', match_url: 'https://fbref/m-1', match_date: '2024-01-10', home_team: 'Arsenal', away_team: 'Chelsea', home_score: 2, away_score: 1, home_team_id: 'ars', away_team_id: 'che', kickoff_time: '20:00', league: 'ENG', season: '2023-2024'},
    {fbref_id: 'm-2', match_url: 'https://fbref/m-2', match_date: '2024-01-17', home_team: 'Chelsea', away_team: 'Arsenal', home_score: 0, away_score: 0, home_team_id: 'che', away_team_id: 'ars', kickoff_time: '15:00', league: 'ENG', season: '2023-2024'},
  ]));
  const common = {match_url: 'https://fbref/m-1', league: 'ENG', season: '2023-2024', player: 'Bukayo Saka', age: '22-100', min: 90, pos: 'FW', team: 'Arsenal', is_home: 'true'};
  const writeStat = (type, headers, rows) => fs.writeFileSync(path.join(season, `ENG_M_1st_${type}_player_advanced_match_stats.csv`), csv(headers, rows));
  writeStat('summary', ['player', 'age', 'min', 'pos', 'gls', 'ast', 'sh', 'so_t', 'crd_y', 'crd_r', 'og', 'x_g', 'x_ag', 'team', 'is_home', 'match_url', 'league', 'season'], [
    {...common, gls: 1, ast: 1, sh: 4, so_t: 2, crd_y: 0, crd_r: 0, og: 0, x_g: 0.8, x_ag: 0.3},
    {match_url: 'https://fbref/m-2', league: 'ENG', season: '2023-2024', player: 'Bukayo Saka', age: '22-107', min: 90, pos: 'FW', team: 'Arsenal', is_home: 'false', gls: 0, ast: 0, sh: 2, so_t: 1, crd_y: 0, crd_r: 0, og: 0, x_g: 0.2, x_ag: 0.1},
  ]);
  writeStat('passing', ['player', 'age', 'min', 'pos', 'cmp', 'att', 'x_a', 'kp', 'team', 'is_home', 'match_url', 'league', 'season'], [
    {...common, cmp: 40, att: 50, x_a: 0.4, kp: 3},
    {match_url: 'https://fbref/m-2', league: 'ENG', season: '2023-2024', player: 'Bukayo Saka', age: '22-107', min: 90, pos: 'FW', team: 'Arsenal', is_home: 'false', cmp: 35, att: 45, x_a: 0.2, kp: 1},
  ]);
  writeStat('defense', ['player', 'age', 'min', 'pos', 'tkl', 'int', 'team', 'is_home', 'match_url', 'league', 'season'], [
    {...common, tkl: 1, int: 2},
    {match_url: 'https://fbref/m-2', league: 'ENG', season: '2023-2024', player: 'Bukayo Saka', age: '22-107', min: 90, pos: 'FW', team: 'Arsenal', is_home: 'false', tkl: 0, int: 1},
  ]);
  writeStat('misc', ['player', 'age', 'min', 'pos', 'crd_y', 'crd_r', 'fls', 'off', 'won', 'lost', 'team', 'is_home', 'match_url', 'league', 'season'], [
    {...common, crd_y: 0, crd_r: 0, fls: 1, off: 0, won: 2, lost: 1},
    {match_url: 'https://fbref/m-2', league: 'ENG', season: '2023-2024', player: 'Bukayo Saka', age: '22-107', min: 90, pos: 'FW', team: 'Arsenal', is_home: 'false', crd_y: 0, crd_r: 0, fls: 0, off: 1, won: 1, lost: 1},
  ]);
  writeStat('keeper', ['player', 'age', 'min', 'pos', 'so_ta', 'saves', 'team', 'is_home', 'match_url', 'league', 'season'], []);
  return root;
}

test('reads an exported FBref season with metadata and merged stat tables', async () => {
  const root = fixtureDir();
  try {
    const data = await readExportedFbrefSeason({dataDir: root, country: 'ENG', seasonEndYear: 2024, competition: 'Premier League'});
    assert.equal(data.source, 'fbref');
    assert.equal(data.competition, 'Premier League');
    assert.equal(data.seasonLabel, '2023/24');
    assert.equal(data.matches.length, 2);
    assert.equal(data.matches[0].home.score, 2);
    assert.equal(data.matches[0].lines[0].stats.goals, 1);
    assert.equal(data.matches[0].lines[0].stats.passes, 50);
    assert.equal(data.matches[0].lines[0].stats.xg, 0.8);
    assert.equal(data.matches[0].lines[0].ageDays, 8136);
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('imports FBref exports through the canonical football tables with official scores', async () => {
  const root = fixtureDir();
  const db = openDb(':memory:');
  try {
    const result = await importFbrefParquetSeason(db, {dataDir: root, country: 'ENG', seasonEndYear: 2024,
      competition: 'Premier League', now: NOW});
    assert.equal(result.source, 'fbref');
    assert.equal(result.seasonLabel, '2023/24');
    assert.equal(result.matchesWritten, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 2);
    const score = db.prepare('SELECT home_score AS h, away_score AS a, score_source AS source FROM football_matches ORDER BY match_date LIMIT 1').get();
    assert.deepEqual({...score}, {h: 2, a: 1, source: 'fbref'});
    const line = db.prepare(`SELECT goals, passes, xg, age_days AS ageDays FROM football_player_lines WHERE source = 'fbref'`).get();
    assert.deepEqual({...line}, {goals: 1, passes: 50, xg: 0.8, ageDays: 8136});
    assert.ok(resolve(db, 'fbref', 'player', 'bukayo saka|2001-10-02'));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_import_runs WHERE status = \'succeeded\'').get().n, 1);
  } finally {
    db.close();
    fs.rmSync(root, {recursive: true, force: true});
  }
});
