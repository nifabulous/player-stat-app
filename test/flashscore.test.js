'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {parseFlashscoreMatchPage, parseFlashscorePlayerProfile, parseMinutes, parseScoreText} = require('../server/providers/flashscore');
const {openDb, readHistoricalDataset} = require('../server/db');
const {importHistoricalDataset} = require('../server/history');

test('parses Flashscore scores and minute values', () => {
  assert.deepEqual(parseScoreText('Los Angeles Lakers\n109\n-\n94\nFINISHED\nUtah Jazz'), [109, 94]);
  assert.equal(parseMinutes('32:51'), 33);
  assert.equal(parseMinutes('-'), 0);
});

test('maps a Flashscore player row into the app basketball counts', () => {
  const match = parseFlashscoreMatchPage({
    id: 'flashscore-game-xjQq4cFc',
    date: '2026-11-24T04:00:00.000Z',
    sourceUrl: 'https://www.flashscore.com.ng/match/basketball/example/?mid=xjQq4cFc',
    teams: [
      {id: 'flashscore-team-ngegZ8bg', name: 'Los Angeles Lakers'},
      {id: 'flashscore-team-hGuCX5Su', name: 'Utah Jazz'},
    ],
    scoreText: 'Los Angeles Lakers\n109\n-\n94\nFINISHED\nUtah Jazz',
    playerRows: [{
      href: 'https://www.flashscore.com.ng/player/doncic-luka/abc123/',
      name: 'Doncic L.', team: 'LAL',
      values: ['28', '4', '8', '32:51', '8', '24', '5', '10', '3', '14', '9', '10', '14', '-', '4', '4', '1', '4', '-', '-', '-'],
    }],
  });

  assert.deepEqual(match.score, {home: 109, away: 94});
  assert.deepEqual(match.lines[0], {
    playerId: 'flashscore-player-abc123',
    name: 'Luka Doncic',
    teamId: 'flashscore-team-ngegZ8bg',
    pos: null,
    rating: null,
    points: 28,
    counts: {gp: 1, min: 33, fga: 24, fgm: 8, tpa: 14, tpm: 3, fta: 10, ftm: 9, reb: 4, ast: 8, stl: 1, blk: 0, tov: 4},
  });
});

test('parses age from a Flashscore player profile', () => {
  assert.equal(parseFlashscorePlayerProfile('Shai Gilgeous-Alexander\nAge: \n28\n(12.07.1998)'), 28);
});

test('expands Flashscore surname-first abbreviations from the player URL slug', () => {
  const match = parseFlashscoreMatchPage({
    id: 'flashscore-game-shai', date: '2026-11-24', sourceUrl: 'https://flashscore.example/match',
    teams: [{id: 'a', name: 'Indiana Pacers'}, {id: 'b', name: 'Oklahoma City Thunder'}],
    scoreText: 'Indiana Pacers\n125\n-\n120\nFINISHED\nOklahoma City Thunder',
    playerRows: [{href: 'https://www.flashscore.com.ng/player/gilgeous-alexander-shai/d6TE5wgc/', name: 'Gilgeous-Alexander S.', team: 'OKC', values: ['38', '5', '7', '36:12', '12', '22', '8', '12', '4', '10', '10', '11', '8', '-', '5', '2', '1', '3', '-', '-', '-']}],
  });
  assert.equal(match.lines[0].name, 'Shai Gilgeous-Alexander');
});

test('stores Flashscore team and player scores alongside the aggregate snapshot', () => {
  const parsed = parseFlashscoreMatchPage({
    id: 'flashscore-game-xjQq4cFc', date: '2026-11-24', sourceUrl: 'https://flashscore.example/match',
    teams: [{id: 'a', name: 'Los Angeles Lakers'}, {id: 'b', name: 'Utah Jazz'}],
    scoreText: 'Los Angeles Lakers\n109\n-\n94\nFINISHED\nUtah Jazz',
    playerRows: [{href: '/player/luka-doncic/abc123/', name: 'Doncic L.', team: 'LAL', values: ['28', '4', '8', '32:51', '8', '24', '5', '10', '3', '14', '9', '10', '14', '-', '4', '4', '1', '4', '-', '-', '-']}],
  });
  const db = openDb(':memory:');
  importHistoricalDataset(db, {sport: 'basketball', source: 'flashscore-web', competition: 'NBA', season: '2026/27', teams: [{id: 'a', name: 'Los Angeles Lakers'}, {id: 'b', name: 'Utah Jazz'}], matches: [parsed]});
  const stored = readHistoricalDataset(db, 1);
  assert.deepEqual(stored.data.matches[0].score, {home: 109, away: 94});
  assert.equal(stored.data.matches[0].lines[0].points, 28);
  assert.equal(stored.data.dataset.players[0].points, 28);
  assert.equal(stored.data.dataset.splits[0].points, 28);
  assert.equal(stored.data.matches[0].sourceUrl, 'https://flashscore.example/match');
});

test('2026/27 snapshot has complete points, ages, and score reconciliation', t => {
  const snapshotPath = path.join(__dirname, '..', 'data', 'flashscore-nba-2026-27.json');
  if (!fs.existsSync(snapshotPath)) {
    t.skip('gitignored data/flashscore-nba-2026-27.json is absent in clean checkout');
    return;
  }
  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  const playerIds = new Set(snapshot.matches.flatMap(match => match.lines.map(line => line.playerId)));
  assert.equal(snapshot.matches.length, 257);
  assert.equal(Object.keys(snapshot.ages).length, playerIds.size);
  for (const match of snapshot.matches) {
    const totals = Object.fromEntries(match.teams.map(teamId => [teamId, 0]));
    for (const line of match.lines) {
      assert.equal(typeof line.points, 'number');
      assert.ok(Object.values(line.counts).every(value => typeof value === 'number'));
      totals[line.teamId] += line.points;
    }
    assert.equal(totals[match.teams[0]], match.score.home, match.id);
    assert.equal(totals[match.teams[1]], match.score.away, match.id);
  }
  assert.equal(snapshot.matches.flatMap(match => match.lines).some(line => line.name === 'Williams C.'), false);
});

