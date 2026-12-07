'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('./fixtures/fbref-mini.json');
const {fbrefAssetUrl, parseFbrefDataset, fbrefPosition, filterPannadataMatches} = require('../server/providers/fbref');

test('FBref asset URLs point to the worldfootballR advanced match release', () => {
  assert.equal(
    fbrefAssetUrl('passing', 'ENG', '1st'),
    'https://github.com/JaseZiv/worldfootballR_data/releases/download/fb_advanced_match_stats/ENG_M_1st_passing_player_advanced_match_stats.csv',
  );
});

test('FBref positions map to the dashboard positions', () => {
  assert.equal(fbrefPosition('GK'), 'GK');
  assert.equal(fbrefPosition('DF'), 'DF');
  assert.equal(fbrefPosition('MF'), 'MF');
  assert.equal(fbrefPosition('FW'), 'FW');
  assert.equal(fbrefPosition('ST'), 'FW');
});

test('FBref rows merge into match lines and preserve missing fields', () => {
  const data = parseFbrefDataset(fixture);
  assert.equal(data.source, 'fbref-worldfootballR');
  assert.equal(data.competition, 'Premier League');
  assert.equal(data.season, '2025');
  assert.deepEqual(data.teams.map(t => t.name), ['Alpha', 'Beta']);
  assert.equal(data.matches.length, 1);
  assert.equal(data.matches[0].teams.length, 2);

  const midfielder = data.matches[0].lines.find(line => line.name === 'Alex Midfielder');
  assert.equal(data.ages[midfielder.playerId], 24);
  assert.deepEqual(midfielder.counts, {
    apps: 1, min: 90, sh: 3, sot: 2, sob: null, g: 1, a: 1, kp: 4, pa: 35, pcomp: 30,
    tk: 2, ic: 1, awatt: 3, awon: 2, fo: 1, off: 0, yc: 1, rc: 0, xgT: 4.2, xaT: 2.1,
    sotf: null, sv: null,
  });

  const keeper = data.matches[0].lines.find(line => line.name === 'Ben Keeper');
  assert.equal(data.ages[keeper.playerId], 29);
  assert.deepEqual(keeper.counts, {
    apps: 1, min: 90, sh: 0, sot: 0, sob: null, g: 0, a: 0, kp: 0, pa: 25, pcomp: 18,
    tk: 0, ic: 0, awatt: 0, awon: 0, fo: 0, off: 0, yc: 0, rc: 0, xgT: 0, xaT: 0,
    sotf: 4, sv: 3,
  });
});

test('FBref keeps an empty stat cell unknown instead of converting it to zero', () => {
  const summary = {...fixture.rowsByType.summary[0], Gls: '', Sh: '', SoT: ''};
  const data = parseFbrefDataset({...fixture, rowsByType: {summary: [summary]}});
  const line = data.matches[0].lines[0];
  assert.equal(line.counts.g, null);
  assert.equal(line.counts.sh, null);
  assert.equal(line.counts.sot, null);
});

test('FBref fallback player identity stays stable when player hrefs are unavailable', () => {
  const first = {...fixture.rowsByType.summary[0]};
  delete first.Player_Href;
  const second = {
    ...first,
    MatchURL: 'https://fbref.com/en/matches/fb-mini-2/Beta-Gamma-August-8-2024-Premier-League',
    Match_Date: '2024-08-08',
    Home_Team: 'Beta',
    Away_Team: 'Gamma',
    Team: 'Beta',
  };
  const data = parseFbrefDataset({
    country: fixture.country,
    tier: fixture.tier,
    competition: fixture.competition,
    seasonEndYear: fixture.seasonEndYear,
    rowsByType: {summary: [first, second]},
  });
  assert.equal(data.matches.length, 2);
  assert.equal(data.matches[0].lines[0].playerId, data.matches[1].lines[0].playerId);
});

test('pannadata full-season imports remove promotion playoffs and duplicate replay legs', () => {
  const regularTeams = Array.from({length: 20}, (_, i) => `regular-${i}`);
  const matches = [];
  let id = 0;
  for (let home = 0; home < regularTeams.length && matches.length < 300; home++) {
    for (let away = 0; away < regularTeams.length && matches.length < 300; away++) {
      if (home === away) continue;
      matches.push({id: `regular-${id++}`, date: `2023-01-${String((id % 28) + 1).padStart(2, '0')}`, teams: [regularTeams[home], regularTeams[away]]});
    }
  }
  matches.push(
    {id: 'playoff-1', date: '2023-06-01', teams: [regularTeams[0], 'playoff-team']},
    {id: 'playoff-2', date: '2023-06-04', teams: ['playoff-team', regularTeams[0]]},
    {id: 'replay', date: '2023-06-11', teams: [regularTeams[0], regularTeams[1]]},
  );

  const filtered = filterPannadataMatches(matches, 'fbref-pannadata');
  assert.equal(filtered.length, 300);
  assert.equal(filtered.some(match => match.teams.includes('playoff-team')), false);
  assert.equal(filtered.some(match => match.id === 'replay'), false);
  assert.equal(filterPannadataMatches(matches, 'fbref-worldfootballR').length, matches.length);
});
