'use strict';

// F05 starting point: the recorded Flashscore team statistics feed carries goal kicks and throw-ins per match
// and per half, and the parser captures the match figures.

const test = require('node:test');
const assert = require('node:assert/strict');

const fixture = require('./fixtures/flashscore-team-stats-goal-kicks.json');
const {parseFlashscoreTeamStats} = require('../server/football-team-stats');

function statBlocks(section) {
  const blocks = new Map();
  for (const block of section.split('~').filter(b => b.includes('SG÷'))) {
    const get = key => (block.match(new RegExp(`(?:^|¬)${key}÷([^¬]*)`)) || [])[1];
    blocks.set(get('SG'), {id: get('SD'), home: Number(get('SH')), away: Number(get('SI'))});
  }
  return blocks;
}

function periods() {
  const sections = fixture.text.split(/(?:^|~)SE÷/).filter(Boolean);
  return Object.fromEntries(sections.map(section => [section.split('¬')[0], statBlocks(section)]));
}

test('the recorded feed lists goal kicks and throw-ins for the match and each half', () => {
  const {Match, '1st Half': first, '2nd Half': second} = periods();
  assert.deepEqual(Match.get('Goal kicks'), {id: '20', home: 14, away: 7});
  assert.deepEqual(Match.get('Throw ins'), {id: '18', home: 12, away: 16});
  for (const label of ['Goal kicks', 'Throw ins']) {
    assert.equal(first.get(label).home + second.get(label).home, Match.get(label).home, `${label} home halves`);
    assert.equal(first.get(label).away + second.get(label).away, Match.get(label).away, `${label} away halves`);
  }
});

test('the feed omits the Red cards label when there were none, while Yellow cards is listed', () => {
  const {Match} = periods();
  assert.ok(Match.has('Yellow cards'));
  assert.equal(Match.has('Red cards'), false);
});

test('the parser reads goal kicks and throw-ins from the recorded feed', () => {
  const parsed = parseFlashscoreTeamStats(fixture.text);
  assert.equal(parsed.home.corners, 5);
  assert.equal(parsed.away.corners, 12);
  assert.equal(parsed.home.yellowCards, 4);
  assert.equal(parsed.away.yellowCards, 3);
  assert.deepEqual([parsed.home.goalKicks, parsed.away.goalKicks], [14, 7]);
  assert.deepEqual([parsed.home.throwIns, parsed.away.throwIns], [12, 16]);
});

test('a feed without the labels leaves goal kicks and throw-ins unknown, not zero', () => {
  const withoutLabels = fixture.text.split('~').filter(block => !/SG÷(Goal kicks|Throw ins)¬/.test(block)).join('~');
  const parsed = parseFlashscoreTeamStats(withoutLabels);
  assert.equal(parsed.home.corners, 5);
  for (const side of [parsed.home, parsed.away]) {
    assert.equal(side.goalKicks, null);
    assert.equal(side.throwIns, null);
  }
});
