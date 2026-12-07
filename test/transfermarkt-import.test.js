'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openDb} = require('../server/db');
const {importTransfermarktDirectory, parseArgs, csvFields, seasonLabel, lineupRole, canonicalCompetition, birthDateValue} = require('../server/import-transfermarkt');

function writeDrop() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-tm-'));
  const files = {
    competitions: 'competition_id,competition_code,name,domestic_league_code\nGB1,premier-league,premier-league,GB1\nFAC,fa-cup,fa-cup,GB1\n',
    players: 'player_id,name,date_of_birth,position\n11,Alpha Player,2000-01-02,Attack\n12,Beta Player,1999-03-04,Midfield\n',
    games: 'game_id,competition_id,season,date,home_club_id,away_club_id,home_club_goals,away_club_goals,home_club_name,away_club_name,url\n101,GB1,2024,2024-08-17,1,2,2,1,Alpha FC,Beta FC,https://tm.test/game/101\n102,FAC,2024,2024-08-18,1,2,1,0,Alpha FC,Beta FC,https://tm.test/game/102\n',
    appearances: 'appearance_id,game_id,player_id,player_club_id,date,player_name,competition_id,yellow_cards,red_cards,goals,assists,minutes_played\n1,101,11,1,2024-08-17,Alpha Player,GB1,1,0,1,0,90\n2,101,12,2,2024-08-17,Beta Player,GB1,0,0,0,1,75\n',
    game_lineups: 'game_lineups_id,game_id,player_id,club_id,type,player_name,position,date\nl1,101,11,1,starting_lineup,Alpha Player,Attack,2024-08-17\nl2,101,12,2,substitutes,Beta Player,Midfield,2024-08-17\n',
  };
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, `${name}.csv`), content);
  return dir;
}

test('Transfermarkt parser normalizes CSV, seasons, and lineup roles', () => {
  assert.deepEqual(csvFields('a,"b,c","d""e"'), ['a', 'b,c', 'd"e']);
  assert.equal(seasonLabel('Premier League', 2024), '2024/25');
  assert.equal(seasonLabel('MLS', 2024), '2024');
  assert.equal(lineupRole('starting_lineup', 0), 'starter');
  assert.equal(lineupRole('substitutes', 12), 'sub_used');
  assert.equal(lineupRole('substitutes', 0), 'sub_unused');
  assert.deepEqual(parseArgs(['--from-season', '2022', '--dry-run']).fromSeason, 2022);
  assert.equal(canonicalCompetition({competition_code: 'bundesliga', domestic_league_code: 'A1'}), 'Austrian Bundesliga');
  assert.equal(canonicalCompetition({competition_code: 'fa-cup', domestic_league_code: 'GB1'}), null);
  assert.equal(birthDateValue('1978-06-09 00:00:00'), '1978-06-09');
  assert.equal(birthDateValue('2015'), null);
});

test('Transfermarkt dry-run reports an empty local drop instead of throwing', async () => {
  const db = openDb(':memory:');
  try {
    const result = await importTransfermarktDirectory(db, {dir: path.join(os.tmpdir(), 'psl-no-transfermarkt-drop'), dryRun: true});
    assert.deepEqual(result.groups, []);
    assert.match(result.warnings[0], /missing Transfermarkt file/);
  } finally {
    db.close();
  }
});

test('Transfermarkt local drop imports canonical matches, lines, and lineups', async () => {
  const dir = writeDrop();
  const db = openDb(':memory:');
  try {
    const dry = await importTransfermarktDirectory(db, {dir, fromSeason: 2024, competition: null, dryRun: true});
    assert.deepEqual(dry.groups, [{competition: 'Premier League', season: '2024/25', matches: 1, lines: 2, lineups: 2}]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 0);
    const result = await importTransfermarktDirectory(db, {dir, fromSeason: 2024, competition: null, dryRun: false});
    assert.equal(result.results[0].linesWritten, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM football_source_matches WHERE source = 'transfermarkt' AND match_id IS NOT NULL").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM football_player_lines WHERE source = 'transfermarkt'").get().n, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM football_lineups WHERE source = 'transfermarkt' AND role = 'starter'").get().n, 1);
    assert.deepEqual({...db.prepare("SELECT goals, assists, yellow_cards, red_cards, minutes FROM football_player_lines WHERE source = 'transfermarkt' AND source_player_id = 'tm-11'").get()},
      {goals: 1, assists: 0, yellow_cards: 1, red_cards: 0, minutes: 90});
  } finally {
    db.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
