'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openDb} = require('../server/db');
const {importFootballDataDirectory, parseFootballDataCsv, parseArgs, seasonLabel} = require('../server/import-football-data');

const CSV = '\ufeffDate,HomeTeam,AwayTeam,FTHG,FTAG,FTR,HS,AS,HST,AST,HF,AF,HC,AC,HY,AY,HR,AR,HxG,AxG,B365H,B365D,B365A,B365>2.5,B365<2.5\n28/08/2026,Arsenal,Chelsea,2,1,H,12,8,5,2,10,11,6,3,1,2,0,0,1.7,0.8,1.80,3.60,4.20,1.90,1.90\n';

function writeDrop() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-fd-'));
  fs.mkdirSync(path.join(dir, 'mmz4281', '2627'), {recursive: true});
  fs.writeFileSync(path.join(dir, 'mmz4281', '2627', 'E0.csv'), CSV);
  return dir;
}

test('football-data parser handles BOM, dates, seasons, and headers', () => {
  const rows = parseFootballDataCsv(CSV);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].HomeTeam, 'Arsenal');
  assert.equal(seasonLabel('2627'), '2026/27');
  assert.deepEqual(parseArgs(['--dir', 'data/football-data', '--from-season', '2021', '--dry-run']).fromSeason, 2021);
});

test('football-data dry-run reports a missing local drop instead of throwing', () => {
  const db = openDb(':memory:');
  try {
    const result = importFootballDataDirectory(db, {dir: path.join(os.tmpdir(), 'psl-no-football-data-drop'), dryRun: true});
    assert.deepEqual(result.groups, []);
    assert.match(result.warnings[0], /football-data directory does not exist/);
  } finally {
    db.close();
  }
});

test('football-data local drop imports results, team stats, odds, and is idempotent', () => {
  const dir = writeDrop();
  const db = openDb(':memory:');
  try {
    const dry = importFootballDataDirectory(db, {dir, fromSeason: 2020, dryRun: true});
    assert.deepEqual(dry.groups, [{competition: 'Premier League', season: '2026/27', matches: 1}]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 0);
    const result = importFootballDataDirectory(db, {dir, fromSeason: 2020, dryRun: false});
    assert.equal(result.results[0].matchesWritten, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM football_source_matches WHERE source = 'football-data.co.uk'").get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_match_team_stats').get().n, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_match_odds').get().n, 2);
    assert.deepEqual({...db.prepare('SELECT shots, shots_on_target, corners, fouls, yellow_cards, xg FROM football_match_team_stats WHERE team_id = (SELECT home_team_id FROM football_matches LIMIT 1)').get()},
      {shots: 12, shots_on_target: 5, corners: 6, fouls: 10, yellow_cards: 1, xg: 1.7});
    const second = importFootballDataDirectory(db, {dir, fromSeason: 2020, dryRun: false});
    assert.equal(second.results[0].matchesWritten, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_match_odds').get().n, 2);
  } finally {
    db.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
