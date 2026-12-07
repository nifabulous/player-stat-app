'use strict';
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {parseHoopRCsv, parseHoopRMinutes, hoopRSeasonUrl} = require('../server/providers/hoopr');

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'hoopr-player-game-logs.csv'), 'utf8');

test('parses hoopR player-game logs into basketball matches and count lines', () => {
  const data = parseHoopRCsv(fixture, {endingYear: '2025'});

  assert.equal(data.sport, 'basketball');
  assert.equal(data.source, 'hoopR-nba-stats');
  assert.equal(data.competition, 'NBA');
  assert.equal(data.season, '2024/25');
  assert.equal(data.finishedMatches, 2);
  assert.equal(data.matches.length, 2);
  assert.deepEqual(data.teams, [
    {id: 'hoopr-team-100', name: 'Alpha Club'},
    {id: 'hoopr-team-200', name: 'Beta Club'},
  ]);
  const regular = data.matches[0];
  assert.deepEqual(regular.teams, ['hoopr-team-100', 'hoopr-team-200']);
  assert.equal(regular.lines.length, 2, 'zero-minute DNP rows are excluded');
  assert.equal(regular.lines[0].name, 'Alpha, Guard');
  assert.equal(regular.lines[0].pos, null);
  assert.equal(regular.lines[0].points, 15);
  assert.deepEqual(regular.lines[0].counts, {
    gp: 1, min: 30, fga: 10, fgm: 5, tpa: 5, tpm: 2, fta: 4, ftm: 3,
    reb: 5, ast: 6, stl: 2, blk: 1, tov: 2,
  });
  assert.equal(regular.lines[0].rating, null);
});

test('filters hoopR rows by season type and parses the public release URL', () => {
  assert.equal(parseHoopRMinutes('32'), 32);
  assert.equal(parseHoopRMinutes('12:30'), 13);
  assert.equal(parseHoopRMinutes(''), 0);
  assert.equal(parseHoopRCsv(fixture, {endingYear: 2025, seasonType: 'regular'}).matches.length, 1);
  assert.equal(parseHoopRCsv(fixture, {endingYear: 2025, seasonType: 'playoffs'}).matches.length, 1);
  assert.equal(hoopRSeasonUrl(2025),
    'https://github.com/sportsdataverse/sportsdataverse-data/releases/download/nba_stats_player_game_logs/player_game_logs_2025.csv');
});

test('rejects hoopR CSV files with missing required columns', () => {
  const broken = fixture.replace(',fgm,fga,fg_pct,', ',fgm,fg_pct,');
  assert.throws(() => parseHoopRCsv(broken, {endingYear: 2025}), /missing required column "fga"/);
});
