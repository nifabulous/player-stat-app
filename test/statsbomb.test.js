'use strict';
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {parseStatsBombDataset, statsBombPosition, statsBombUrl} = require('../server/providers/statsbomb');

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'statsbomb-mini.json'), 'utf8'));

test('parses StatsBomb match, lineup, and event data into football player lines', () => {
  const data = parseStatsBombDataset(fixture);
  assert.equal(data.sport, 'football');
  assert.equal(data.source, 'statsbomb-open-data');
  assert.equal(data.competition, 'FIFA World Cup');
  assert.equal(data.season, '2018');
  assert.equal(data.finishedMatches, 1);
  assert.deepEqual(data.teams, [
    {id: 'sb-team-10', name: 'North'},
    {id: 'sb-team-20', name: 'South'},
  ]);

  const lines = data.matches[0].lines;
  assert.equal(lines.length, 2);
  const keeper = lines.find(line => line.playerId === 'sb-player-101');
  const forward = lines.find(line => line.playerId === 'sb-player-202');
  assert.equal(keeper.pos, 'GK');
  assert.equal(keeper.counts.min, 90);
  assert.deepEqual(keeper.counts, {
    apps: 1, min: 90, sh: 0, sot: 0, sob: null, g: 0, a: 0, kp: 1, pa: 3, pcomp: 2,
    tk: 1, ic: 1, awatt: null, awon: null, fo: 0, off: 0, yc: 1, rc: 0, xgT: 0, xaT: null, sotf: null, sv: 1,
  });
  assert.equal(forward.pos, 'FW');
  assert.equal(forward.counts.sh, 2);
  assert.equal(forward.counts.sot, 2);
  assert.equal(forward.counts.g, 1);
  assert.equal(forward.counts.a, 0);
  assert.equal(forward.counts.xgT, 3);
  assert.equal(forward.counts.xaT, null);
  assert.equal(forward.counts.fo, 1);
  assert.equal(forward.counts.off, 1);
  assert.equal(forward.counts.sotf, null);
  assert.equal(forward.counts.sv, null);
});

test('maps StatsBomb positions and public URLs', () => {
  assert.equal(statsBombPosition('Goalkeeper'), 'GK');
  assert.equal(statsBombPosition('Left Back'), 'DF');
  assert.equal(statsBombPosition('Center Midfield'), 'MF');
  assert.equal(statsBombPosition('Center Forward'), 'FW');
  assert.equal(statsBombPosition('Unknown role'), 'MF');
  assert.equal(statsBombUrl('matches', 43, 3), 'https://raw.githubusercontent.com/hudl/open-data/master/data/matches/43/3.json');
  assert.equal(statsBombUrl('lineups', 43, 3, 1), 'https://raw.githubusercontent.com/hudl/open-data/master/data/lineups/1.json');
  assert.equal(statsBombUrl('events', 43, 3, 1), 'https://raw.githubusercontent.com/hudl/open-data/master/data/events/1.json');
});

test('excludes penalty-shootout events from match lines', () => {
  const shootoutShot = {period: 5, type: {name: 'Shot'}, player: {id: 202}, shot: {outcome: {name: 'Goal'}, statsbomb_xg: 1}};
  const data = parseStatsBombDataset({...fixture, eventsByMatch: {1: [...fixture.eventsByMatch['1'], shootoutShot]}});
  const forward = data.matches[0].lines.find(line => line.playerId === 'sb-player-202');
  assert.equal(forward.counts.g, 1);
  assert.equal(forward.counts.xgT, 3);
});

test('keeps StatsBomb lineup roles and official scores for canonical imports', () => {
  const input = JSON.parse(JSON.stringify(fixture));
  input.matches[0].home_score = 2;
  input.matches[0].away_score = 1;
  input.lineupsByMatch['1'][0].lineup.push({player_id: 303, player_name: 'Unused Sub', positions: [], cards: []});
  const data = parseStatsBombDataset(input);
  assert.deepEqual(data.matches[0].score, {home: 2, away: 1});
  assert.equal(data.matches[0].lineups.find(row => row.sourcePlayerId === 'sb-player-101').role, 'starter');
  assert.equal(data.matches[0].lineups.find(row => row.sourcePlayerId === 'sb-player-303').role, 'sub_unused');
});
